//! The watch-together bench's links (scripts/cowatch-bench.ts): every candidate a peer sends is replaced by a port here,
//! and what crosses it is shaped by both ends' links, as scripts/cowatch-proxy.ts asks over stdin.
//!
//! Each association's sockets belong to one worker, so its packets stay in order; only the links are shared.
mod link;
mod worker;

use link::{Link, Links};
use std::io::{BufRead, Write};
use std::sync::atomic::Ordering::Relaxed;
use std::sync::{mpsc, Arc, Mutex};
use worker::{Add, Counts, Shared, Worker};

fn main() {
	let arg = |name: &str, default: usize| {
		let args: Vec<String> = std::env::args().collect();
		args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).and_then(|v| v.parse().ok()).unwrap_or(default)
	};
	let workers = arg("--workers", 4).max(1);
	let shared = Arc::new(Shared {
		links: Mutex::new(Links::new(arg("--overhead", 42) as f64)),
		counts: Counts::default(),
		sockets: Mutex::new(Vec::new()),
		out: Mutex::new(std::io::stdout()),
	});
	let mut adds: Vec<(mpsc::Sender<Add>, Arc<mio::Waker>)> = Vec::new();
	for k in 0..workers {
		let (tx, rx) = mpsc::channel();
		let w = Worker::new(shared.clone(), rx, k as u64).expect("worker");
		adds.push((tx, w.waker()));
		std::thread::spawn(move || w.run());
	}
	let mut next = 0;
	for line in std::io::stdin().lock().lines() {
		let Ok(line) = line else { break };
		let p: Vec<&str> = line.split_whitespace().collect();
		let num = |i: usize| p.get(i).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
		match p.first().copied() {
			// link <name> <rtt ms> <loss %> <up Mbit/s> <down Mbit/s> <queue ms> <symmetric 0|1>
			Some("link") => shared.links.lock().unwrap().set(p[1], Link::new(num(2), num(3), num(4), num(5), num(6), num(7) != 0.0)),
			// proxy <id> <owner> <viewer> <address> <port>: answered with the port standing for it
			Some("proxy") => {
				let (from, to) = { let mut l = shared.links.lock().unwrap(); (l.index(p[3]), l.index(p[2])) };
				let (tx, waker) = &adds[next % adds.len()];
				next += 1;
				let _ = tx.send(Add { id: p[1].to_string(), viewer: from, owner: to, target: format!("{}:{}", p[4], p[5]) });
				let _ = waker.wake();
			}
			// stats <id>: answered with the counts as JSON
			Some("stats") => {
				let text = stats(&shared, p[1]);
				let mut out = shared.out.lock().unwrap();
				let _ = writeln!(out, "{text}");
				let _ = out.flush();
			}
			Some("reset-lateness") => shared.counts.lateness.reset(),
			_ => {}
		}
	}
}

fn stats(s: &Shared, id: &str) -> String {
	let c = &s.counts;
	let l = c.lateness.summary();
	let links = s.links.lock().unwrap();
	let pairs: Vec<String> = links.pairs().into_iter().map(|(a, b, blocked)| format!("[\"{a}\",\"{b}\",{blocked}]")).collect();
	let sockets: Vec<String> = s.sockets.lock().unwrap().iter().map(|k| format!("[{},\"{}\",\"{}\",{},{},{}]", k.port, links.name(k.from), links.name(k.to), k.fwd.load(Relaxed), k.drop.load(Relaxed), k.bytes.load(Relaxed))).collect();
	format!(
		"{{\"id\":\"{id}\",\"forwarded\":{},\"dropped\":{},\"queued\":{},\"downDrops\":{},\"blocked\":{},\"failed\":{},\"lateness\":{{\"n\":{},\"p50\":{},\"p99\":{},\"max\":{}}},\"pairs\":[{}],\"sockets\":[{}]}}",
		c.forwarded.load(Relaxed), c.dropped.load(Relaxed), c.queued.load(Relaxed), links.down_drops, c.blocked.load(Relaxed), c.failed.load(Relaxed), l.0, l.1, l.2, l.3, pairs.join(","), sockets.join(",")
	)
}
