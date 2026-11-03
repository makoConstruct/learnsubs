//! One thread's sockets and delay line. A packet waits in the line until its link's model delivers it; each direction
//! of an association leaves in the order it came (SCTP takes reordering for loss).
use crate::link::{Links, Verdict};
use mio::net::UdpSocket;
use mio::{Events, Interest, Poll, Token, Waker};
use socket2::{Domain, Protocol, Socket, Type};
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::io::{ErrorKind, Write};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

const WAKE: Token = Token(usize::MAX);
const BUFFER: usize = 8 << 20; // each socket's, as the kernel allows
const AHEAD_MS: f64 = 0.5; // what is due this soon goes now: a timer can't wait for less
const SPIN_MS: f64 = 0.25; // what is due this soon is waited for by polling, not by a timer that would overshoot it
const IDLE_MS: u64 = 100;
const DRAIN_EVERY: usize = 32; // packets read between looks at what is due

/// Delivery lateness: each packet's delivery time minus the time its link's model gave it, ms.
pub struct Lateness { bins: Vec<AtomicU64>, n: AtomicU64, max_us: AtomicU64 }
const STEP_MS: f64 = 0.05;
const TOP_MS: f64 = 1000.0;
impl Default for Lateness {
	fn default() -> Self {
		Lateness { bins: (0..=(TOP_MS / STEP_MS) as usize).map(|_| AtomicU64::new(0)).collect(), n: AtomicU64::new(0), max_us: AtomicU64::new(0) }
	}
}
impl Lateness {
	pub fn add(&self, ms: f64) {
		let x = ms.max(0.0);
		self.bins[((x / STEP_MS) as usize).min(self.bins.len() - 1)].fetch_add(1, Relaxed);
		self.n.fetch_add(1, Relaxed);
		self.max_us.fetch_max((x * 1000.0) as u64, Relaxed);
	}
	/// (n, p50, p99, max), ms.
	pub fn summary(&self) -> (u64, f64, f64, f64) {
		let (n, max) = (self.n.load(Relaxed), self.max_us.load(Relaxed) as f64 / 1000.0);
		let q = |q: f64| {
			if n == 0 { return 0.0; }
			let rank = ((q * n as f64).ceil() as u64).max(1);
			let mut seen = 0;
			for (i, b) in self.bins.iter().enumerate() {
				seen += b.load(Relaxed);
				if seen >= rank { return if i == self.bins.len() - 1 { max } else { max.min((i + 1) as f64 * STEP_MS) }; }
			}
			max
		};
		(n, q(0.5), q(0.99), max)
	}
	pub fn reset(&self) {
		for b in &self.bins { b.store(0, Relaxed); }
		self.n.store(0, Relaxed);
		self.max_us.store(0, Relaxed);
	}
}

#[derive(Default)]
pub struct Counts { pub forwarded: AtomicU64, pub dropped: AtomicU64, pub queued: AtomicU64, pub blocked: AtomicU64, pub failed: AtomicU64, pub lateness: Lateness }

/// A socket's packets: it takes those of `from`, going to `to`; `bytes`: the UDP payload of those it forwarded.
pub struct SocketCount { pub port: u16, pub from: usize, pub to: usize, pub fwd: AtomicU64, pub drop: AtomicU64, pub bytes: AtomicU64 }

pub struct Shared {
	pub links: Mutex<Links>,
	pub counts: Counts,
	pub sockets: Mutex<Vec<Arc<SocketCount>>>,
	pub out: Mutex<std::io::Stdout>,
}

pub struct Add { pub id: String, pub viewer: usize, pub owner: usize, pub target: String }

enum Kind {
	/// The port the viewer has for the owner's candidate.
	Listen { target: SocketAddr, back: HashMap<SocketAddr, usize> },
	/// Sends on to the owner for one of the viewer's addresses, and takes the owner's replies.
	Back { client: SocketAddr, listen: usize },
}
struct Sock { udp: UdpSocket, kind: Kind, viewer: usize, owner: usize, last: f64, count: Arc<SocketCount> }

struct Waiting { at: f64, seq: u64, sock: usize, to: SocketAddr, data: Vec<u8> }
impl PartialEq for Waiting { fn eq(&self, o: &Self) -> bool { self.seq == o.seq } }
impl Eq for Waiting {}
impl PartialOrd for Waiting { fn partial_cmp(&self, o: &Self) -> Option<Ordering> { Some(self.cmp(o)) } }
// Soonest first: BinaryHeap is a max-heap.
impl Ord for Waiting { fn cmp(&self, o: &Self) -> Ordering { o.at.total_cmp(&self.at).then(o.seq.cmp(&self.seq)) } }

pub struct Worker {
	shared: Arc<Shared>,
	adds: mpsc::Receiver<Add>,
	poll: Poll,
	waker: Arc<Waker>,
	socks: Vec<Sock>,
	line: BinaryHeap<Waiting>,
	seq: u64,
	spare: Vec<Vec<u8>>,
	start: Instant,
	rng: u64,
	/// COWATCH_PROXY_TRACE: every packet, 24 B: when it came and is delivered (wall ms), the association's port, from, to, size, verdict.
	trace: Option<std::io::BufWriter<std::fs::File>>,
	wall: f64,
	kernel: f64,
}

/// A datagram and when the kernel took it in (wall ms), as SO_TIMESTAMP says: the thread may read it much later.
fn recv_stamped(udp: &UdpSocket, buf: &mut [u8]) -> std::io::Result<(usize, SocketAddr, f64)> {
	use std::os::fd::AsRawFd;
	unsafe {
		let mut addr: libc::sockaddr_in = std::mem::zeroed();
		let mut iov = libc::iovec { iov_base: buf.as_mut_ptr() as *mut _, iov_len: buf.len() };
		let mut control = [0u8; 64];
		let mut m: libc::msghdr = std::mem::zeroed();
		m.msg_name = &mut addr as *mut _ as *mut _;
		m.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as _;
		m.msg_iov = &mut iov;
		m.msg_iovlen = 1;
		m.msg_control = control.as_mut_ptr() as *mut _;
		m.msg_controllen = control.len() as _;
		let n = libc::recvmsg(udp.as_raw_fd(), &mut m, 0);
		if n < 0 { return Err(std::io::Error::last_os_error()); }
		let mut kernel = 0.0;
		let mut c = libc::CMSG_FIRSTHDR(&m);
		while !c.is_null() {
			if (*c).cmsg_level == libc::SOL_SOCKET && (*c).cmsg_type == libc::SCM_TIMESTAMP {
				let tv = std::ptr::read_unaligned(libc::CMSG_DATA(c) as *const libc::timeval);
				kernel = tv.tv_sec as f64 * 1000.0 + tv.tv_usec as f64 / 1000.0;
			}
			c = libc::CMSG_NXTHDR(&m, c);
		}
		let from = SocketAddr::from((std::net::Ipv4Addr::from(u32::from_be(addr.sin_addr.s_addr)), u16::from_be(addr.sin_port)));
		Ok((n as usize, from, kernel))
	}
}

fn bound() -> std::io::Result<UdpSocket> {
	let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
	let _ = s.set_recv_buffer_size(BUFFER);
	let _ = s.set_send_buffer_size(BUFFER);
	s.set_nonblocking(true)?;
	{
		use std::os::fd::AsRawFd;
		let on: libc::c_int = 1;
		unsafe { libc::setsockopt(s.as_raw_fd(), libc::SOL_SOCKET, libc::SO_TIMESTAMP, &on as *const _ as *const _, std::mem::size_of::<libc::c_int>() as _); }
	}
	s.bind(&SocketAddr::from(([0, 0, 0, 0], 0)).into())?;
	Ok(UdpSocket::from_std(s.into()))
}

impl Worker {
	pub fn new(shared: Arc<Shared>, adds: mpsc::Receiver<Add>, seed: u64) -> std::io::Result<Self> {
		let poll = Poll::new()?;
		let waker = Arc::new(Waker::new(poll.registry(), WAKE)?);
		let time = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(1, |d| d.as_nanos() as u64);
		Ok(Worker { shared, adds, poll, waker, socks: Vec::new(), line: BinaryHeap::new(), seq: 0, spare: Vec::new(), start: Instant::now(), rng: (time ^ (seed + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15)) | 1 , trace: std::env::var("COWATCH_PROXY_TRACE").ok().and_then(|p| std::fs::File::create(format!("{p}.{seed}")).ok()).map(|f| std::io::BufWriter::with_capacity(1 << 12, f)), wall: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64() * 1000.0, kernel: 0.0 })
	}
	pub fn waker(&self) -> Arc<Waker> { self.waker.clone() }
	fn now(&self) -> f64 { self.start.elapsed().as_secs_f64() * 1000.0 }
	/// Uniform in [0, 1): xorshift64.
	fn chance(&mut self) -> f64 {
		self.rng ^= self.rng << 13;
		self.rng ^= self.rng >> 7;
		self.rng ^= self.rng << 17;
		(self.rng >> 11) as f64 / (1u64 << 53) as f64
	}

	fn add_sock(&mut self, mut udp: UdpSocket, kind: Kind, viewer: usize, owner: usize, from: usize, to: usize) -> std::io::Result<(usize, u16)> {
		let k = self.socks.len();
		self.poll.registry().register(&mut udp, Token(k), Interest::READABLE)?;
		let port = udp.local_addr()?.port();
		let count = Arc::new(SocketCount { port, from, to, fwd: AtomicU64::new(0), drop: AtomicU64::new(0), bytes: AtomicU64::new(0) });
		self.shared.sockets.lock().unwrap().push(count.clone());
		self.socks.push(Sock { udp, kind, viewer, owner, last: 0.0, count });
		Ok((k, port))
	}

	fn take_adds(&mut self) {
		while let Ok(a) = self.adds.try_recv() {
			let port = (|| -> std::io::Result<u16> {
				let target = a.target.parse().map_err(|_| std::io::Error::from(ErrorKind::InvalidInput))?;
				let (_, port) = self.add_sock(bound()?, Kind::Listen { target, back: HashMap::new() }, a.viewer, a.owner, a.viewer, a.owner)?;
				Ok(port)
			})().unwrap_or(0);
			let mut out = self.shared.out.lock().unwrap();
			let _ = writeln!(out, "{{\"id\":\"{}\",\"port\":{port}}}", a.id);
			let _ = out.flush();
		}
	}

	fn drain(&mut self) {
		while let Some(top) = self.line.peek() {
			let now = self.now();
			if top.at > now + AHEAD_MS { break; }
			let p = self.line.pop().unwrap();
			self.shared.counts.lateness.add(now - p.at);
			if self.socks[p.sock].udp.send_to(&p.data, p.to).is_err() { self.shared.counts.failed.fetch_add(1, Relaxed); }
			if self.spare.len() < 4096 { self.spare.push(p.data); }
		}
	}

	/// A packet that came to socket `k` from `from`: shaped, then in the line for the socket and address it goes on from.
	fn packet(&mut self, k: usize, from: SocketAddr, data: Vec<u8>) {
		let (viewer, owner) = (self.socks[k].viewer, self.socks[k].owner);
		let (src, dst, out, to) = match &self.socks[k].kind {
			Kind::Listen { target, back } => {
				let target = *target;
				match back.get(&from).copied() {
					Some(b) => (viewer, owner, b, target),
					None => {
						let Ok(udp) = bound() else { return };
						let Ok((b, _)) = self.add_sock(udp, Kind::Back { client: from, listen: k }, viewer, owner, owner, viewer) else { return };
						if let Kind::Listen { back, .. } = &mut self.socks[k].kind { back.insert(from, b); }
						(viewer, owner, b, target)
					}
				}
			}
			Kind::Back { client, listen } => (owner, viewer, *listen, *client),
		};
		// When it came, as the kernel says: this thread may have been kept from reading it, and to the link's model that
		// would look like a burst (p99 17 ms late at 8 × 50, max 85).
		let read = self.now();
		let now = if self.kernel > 0.0 { (self.kernel - self.wall).min(read) } else { read };
		let chance = self.chance();
		let (verdict, at_down) = {
			let mut l = self.shared.links.lock().unwrap();
			let before = l.down_drops;
			let v = l.shape(src, dst, data.len(), now, chance);
			let d = l.down_drops != before;
			(v, d)
		};
		if self.trace.is_some() {
			let port = match &self.socks[k].kind { Kind::Listen { .. } => self.socks[k].count.port, Kind::Back { listen, .. } => self.socks[*listen].count.port };
			let (at, code) = match verdict { Verdict::Deliver(a) => (a, 0u8), Verdict::Lost => (0.0, 1), Verdict::Queued => (0.0, if at_down { 3 } else { 2 }), Verdict::Blocked => (0.0, 4) };
			let wall = self.wall;
			let mut r = [0u8; 32];
			r[0..8].copy_from_slice(&(wall + now).to_le_bytes());
			r[8..16].copy_from_slice(&(if at > 0.0 { wall + at } else { 0.0 }).to_le_bytes());
			r[16..18].copy_from_slice(&port.to_le_bytes());
			r[18] = src as u8; r[19] = dst as u8;
			r[20..22].copy_from_slice(&(data.len() as u16).to_le_bytes());
			r[22] = code;
			r[24..32].copy_from_slice(&self.kernel.to_le_bytes());
			if let Some(t) = &mut self.trace { let _ = t.write_all(&r); }
		}
		let c = &self.shared.counts;
		match verdict {
			Verdict::Deliver(at) => {
				c.forwarded.fetch_add(1, Relaxed);
				self.socks[k].count.fwd.fetch_add(1, Relaxed);
				self.socks[k].count.bytes.fetch_add(data.len() as u64, Relaxed);
				let at = at.max(self.socks[k].last);
				self.socks[k].last = at;
				self.seq += 1;
				self.line.push(Waiting { at, seq: self.seq, sock: out, to, data });
				return;
			}
			Verdict::Lost => { c.dropped.fetch_add(1, Relaxed); }
			Verdict::Queued => { c.queued.fetch_add(1, Relaxed); }
			Verdict::Blocked => { c.blocked.fetch_add(1, Relaxed); }
		}
		self.socks[k].count.drop.fetch_add(1, Relaxed);
		if self.spare.len() < 4096 { self.spare.push(data); }
	}

	fn read(&mut self, k: usize) {
		let mut buf = [0u8; 65536];
		let mut since = 0;
		loop {
			match recv_stamped(&self.socks[k].udp, &mut buf) {
				Ok((n, from, kernel)) => {
					let mut data = self.spare.pop().unwrap_or_default();
					data.clear();
					data.extend_from_slice(&buf[..n]);
					self.kernel = kernel;
					self.packet(k, from, data);
					since += 1;
					if since % DRAIN_EVERY == 0 { self.drain(); }
				}
				Err(e) if e.kind() == ErrorKind::WouldBlock => break,
				Err(e) if e.kind() == ErrorKind::ConnectionRefused || e.kind() == ErrorKind::ConnectionReset => continue,
				Err(_) => break,
			}
		}
	}

	pub fn run(mut self) {
		let mut events = Events::with_capacity(1024);
		loop {
			let wait = match self.line.peek() {
				None => Duration::from_millis(IDLE_MS),
				Some(p) => {
					let ms = p.at - AHEAD_MS - self.now();
					if ms <= SPIN_MS { Duration::ZERO } else { Duration::from_secs_f64((ms - SPIN_MS) / 1000.0) }
				}
			};
			if self.poll.poll(&mut events, Some(wait)).is_err() { continue; }
			for e in events.iter() {
				if e.token() == WAKE { self.take_adds(); } else { self.read(e.token().0); }
			}
			self.drain();
		}
	}
}
