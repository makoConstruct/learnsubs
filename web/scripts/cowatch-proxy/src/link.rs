//! The link model: a peer's access link, as the bench's --net describes it. Rates are wire rates: a datagram counts its
//! payload and `overhead` bytes of headers.
use std::collections::HashMap;

#[derive(Clone, Debug, Default)]
pub struct Link {
	pub rtt: f64,
	pub loss: f64,
	pub up: f64,
	pub down: f64,
	pub queue: f64,
	pub symmetric: bool,
	up_busy: f64,
	down_busy: f64,
}
impl Link {
	pub fn new(rtt: f64, loss: f64, up: f64, down: f64, queue: f64, symmetric: bool) -> Self {
		Link { rtt, loss, up, down, queue, symmetric, up_busy: 0.0, down_busy: 0.0 }
	}
}

#[derive(Debug, PartialEq)]
pub enum Verdict {
	/// Goes on, delivered at this time (ms).
	Deliver(f64),
	Lost,
	/// A queue past its limit: tail drop.
	Queued,
	/// Two symmetric NATs never meet.
	Blocked,
}

pub struct Links {
	links: Vec<Link>,
	names: Vec<String>,
	by: HashMap<String, usize>,
	blocked: HashMap<(usize, usize), u64>,
	overhead: f64,
	/// Tail drops at a downlink, of those `Queued`.
	pub down_drops: u64,
}
impl Links {
	pub fn new(overhead: f64) -> Self {
		Links { links: Vec::new(), names: Vec::new(), by: HashMap::new(), blocked: HashMap::new(), overhead, down_drops: 0 }
	}
	pub fn index(&mut self, name: &str) -> usize {
		if let Some(&i) = self.by.get(name) { return i; }
		self.links.push(Link::default());
		self.names.push(name.to_string());
		self.by.insert(name.to_string(), self.links.len() - 1);
		self.links.len() - 1
	}
	/// A link set or changed: what its queues hold stays.
	pub fn set(&mut self, name: &str, link: Link) {
		let i = self.index(name);
		let (up_busy, down_busy) = (self.links[i].up_busy, self.links[i].down_busy);
		self.links[i] = Link { up_busy, down_busy, ..link };
	}
	pub fn name(&self, i: usize) -> &str { &self.names[i] }
	/// The pairs of symmetric peers, with the packets dropped between them.
	pub fn pairs(&self) -> Vec<(&str, &str, u64)> {
		let mut out = Vec::new();
		for a in 0..self.links.len() { for b in a + 1..self.links.len() {
			if self.links[a].symmetric && self.links[b].symmetric {
				out.push((self.names[a].as_str(), self.names[b].as_str(), self.blocked.get(&(a, b)).copied().unwrap_or(0)));
			}
		} }
		out
	}
	/// A packet of `size` bytes from peer `from` to peer `to`, at `now` (ms). `chance` is uniform in [0, 1).
	pub fn shape(&mut self, from: usize, to: usize, size: usize, now: f64, chance: f64) -> Verdict {
		let (x, y) = (&self.links[from], &self.links[to]);
		if x.symmetric && y.symmetric {
			*self.blocked.entry((from.min(to), from.max(to))).or_insert(0) += 1;
			return Verdict::Blocked;
		}
		if chance * 200.0 < x.loss + y.loss { return Verdict::Lost; }
		let (delay, bits) = ((x.rtt + y.rtt) / 4.0, (size as f64 + self.overhead) * 8.0);
		let mut t = now;
		if x.up > 0.0 {
			let start = t.max(x.up_busy);
			if start - t > x.queue { return Verdict::Queued; }
			t = start + bits / (x.up * 1000.0);
		}
		let up_busy = if x.up > 0.0 { Some(t) } else { None };
		t += delay;
		if y.down > 0.0 {
			let start = t.max(y.down_busy);
			if start - t > y.queue {
				if let Some(b) = up_busy { self.links[from].up_busy = b; } // it took up the uplink before it was dropped
				self.down_drops += 1;
				return Verdict::Queued;
			}
			t = start + bits / (y.down * 1000.0);
			self.links[to].down_busy = t;
		}
		if let Some(b) = up_busy { self.links[from].up_busy = b; }
		Verdict::Deliver(t)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	fn two(a: Link, b: Link) -> (Links, usize, usize) {
		let mut l = Links::new(42.0);
		l.set("a", a);
		l.set("b", b);
		let (x, y) = (l.index("a"), l.index("b"));
		(l, x, y)
	}
	const fn plain(rtt: f64) -> Link { Link { rtt, loss: 0.0, up: 0.0, down: 0.0, queue: 100.0, symmetric: false, up_busy: 0.0, down_busy: 0.0 } }
	#[test]
	fn delay_is_a_quarter_of_each_ends_rtt() {
		let (mut l, a, b) = two(plain(40.0), plain(80.0));
		assert_eq!(l.shape(a, b, 1200, 100.0, 0.5), Verdict::Deliver(130.0));
	}
	#[test]
	fn the_uplink_counts_wire_bytes_and_serializes() {
		let (mut l, a, b) = two(Link { up: 10.0, ..plain(0.0) }, plain(0.0));
		let one = (1200.0 + 42.0) * 8.0 / 10_000.0;
		assert_eq!(l.shape(a, b, 1200, 0.0, 0.5), Verdict::Deliver(one));
		assert_eq!(l.shape(a, b, 1200, 0.0, 0.5), Verdict::Deliver(2.0 * one));
	}
	#[test]
	fn a_full_queue_tail_drops() {
		let (mut l, a, b) = two(Link { up: 1.0, queue: 15.0, ..plain(0.0) }, plain(0.0));
		assert!(matches!(l.shape(a, b, 1200, 0.0, 0.5), Verdict::Deliver(_)));
		assert!(matches!(l.shape(a, b, 1200, 0.0, 0.5), Verdict::Deliver(_)));
		assert_eq!(l.shape(a, b, 1200, 0.0, 0.5), Verdict::Queued);
	}
	#[test]
	fn the_downlink_shapes_after_the_delay() {
		let (mut l, a, b) = two(plain(40.0), Link { down: 10.0, ..plain(40.0) });
		let one = (1200.0 + 42.0) * 8.0 / 10_000.0;
		assert_eq!(l.shape(a, b, 1200, 0.0, 0.5), Verdict::Deliver(20.0 + one));
		assert_eq!(l.shape(a, b, 1200, 0.0, 0.5), Verdict::Deliver(20.0 + 2.0 * one));
	}
	#[test]
	fn loss_is_each_ends_share() {
		let (mut l, a, b) = two(Link { loss: 1.0, ..plain(0.0) }, Link { loss: 1.0, ..plain(0.0) });
		assert_eq!(l.shape(a, b, 100, 0.0, 0.0099), Verdict::Lost); // 1 % in all
		assert!(matches!(l.shape(a, b, 100, 0.0, 0.0101), Verdict::Deliver(_)));
	}
	#[test]
	fn two_symmetric_peers_never_meet_and_are_counted() {
		let (mut l, a, b) = two(Link { symmetric: true, ..plain(0.0) }, Link { symmetric: true, ..plain(0.0) });
		assert_eq!(l.shape(a, b, 100, 0.0, 0.5), Verdict::Blocked);
		assert_eq!(l.shape(b, a, 100, 0.0, 0.5), Verdict::Blocked);
		assert_eq!(l.pairs(), vec![("a", "b", 2)]);
	}
	#[test]
	fn changing_a_link_keeps_what_its_queue_holds() {
		let (mut l, a, b) = two(Link { up: 1.0, ..plain(0.0) }, plain(0.0));
		let Verdict::Deliver(first) = l.shape(a, b, 1200, 0.0, 0.5) else { panic!() };
		l.set("a", Link { up: 1000.0, ..plain(0.0) });
		let Verdict::Deliver(next) = l.shape(a, b, 1200, 0.0, 0.5) else { panic!() };
		assert!(next > first);
	}
}
