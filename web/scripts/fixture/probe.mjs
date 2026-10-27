// The kernel fixture's UDP delay probe (design note §3; the PoC's probe.mjs with a sender id). Every packet carries
// [seq u32][send time u64 ns, CLOCK_MONOTONIC][from u8]: every container on one kernel shares that clock, so one-way delay
// is exact. A sender first sends `warm` s of warm-up (from 255, nobody: k < 200) that receivers drop: it resolves each
// hop's neighbours, whose replies cross the shaped links, so the probe doesn't measure that.
//   node probe.mjs recv <port> <seconds>   -> JSON by sender k: n, lost, reorder, mbit (payload), owdMs { min, p50, p99, max },
//                                             worst: the 3 longest one-way delays as [seq, ms]
//   node probe.mjs send <host> <port> <mbit> <seconds> <size> <from> [warm s, 1]   -> JSON: sent, send errors, max send queue
import dgram from 'node:dgram';
const [mode, ...a] = process.argv.slice(2);
const now = () => process.hrtime.bigint();
const WARM = 255, HEADER = 13;
/** Nearest-rank quantile of sorted values (as cowatch-bench-lib's quantiles). */
const q = (xs, p) => xs[Math.min(xs.length - 1, Math.max(0, Math.ceil(p * xs.length) - 1))];
const r3 = (x) => +x.toFixed(3);
if (mode === 'recv') {
	const [port, seconds] = a.map(Number);
	const s = dgram.createSocket({ type: 'udp4', recvBufferSize: 32 << 20 });
	const by = new Map();
	s.on('message', (m) => {
		const t = now();
		if (m.length < HEADER) return;
		const seq = m.readUInt32BE(0), sent = m.readBigUInt64BE(4), from = m.readUInt8(12);
		if (from === WARM) return;
		let f = by.get(from);
		if (!f) by.set(from, f = { owd: [], n: 0, bytes: 0, maxSeq: -1, reorder: 0, first: t, last: t });
		f.owd.push([Number(t - sent) / 1e6, seq]);
		f.n++; f.bytes += m.length; f.last = t;
		if (seq < f.maxSeq) f.reorder++; else f.maxSeq = seq;
	});
	s.bind(port, '0.0.0.0');
	setTimeout(() => {
		const out = {};
		for (const [from, f] of [...by].sort((x, y) => x[0] - y[0])) {
			const sorted = f.owd.sort((x, y) => x[0] - y[0]), owd = sorted.map((x) => x[0]), span = Number(f.last - f.first) / 1e9;
			out[from] = { n: f.n, lost: f.maxSeq + 1 - f.n, reorder: f.reorder, mbit: span > 0 ? r3(f.bytes * 8 / span / 1e6) : 0,
				owdMs: { min: r3(owd[0]), p50: r3(q(owd, 0.5)), p99: r3(q(owd, 0.99)), max: r3(owd.at(-1)) },
				worst: sorted.slice(-3).reverse().map(([ms, seq]) => [seq, r3(ms)]) };
		}
		console.log(JSON.stringify(out));
		process.exit(0);
	}, seconds * 1000);
} else if (mode === 'send') {
	const [host, port, mbit, seconds, size, from, warm = 1] = [a[0], ...a.slice(1).map(Number)];
	if (!(size >= HEADER) || !(from >= 0 && from < WARM) || [port, mbit, seconds, warm].some((x) => !Number.isFinite(x))) throw new Error('send <host> <port> <mbit> <seconds> <size ≥ 13> <from 0–254> [warm s]');
	const s = dgram.createSocket({ type: 'udp4', sendBufferSize: 8 << 20 });
	const pps = mbit * 1e6 / 8 / size;
	let errors = 0, maxQueue = 0, sent = 0;
	// A connected socket hears "port unreachable" for packets that arrive before the receiver binds: counted, not fatal.
	s.on('error', () => { errors++; });
	/** `secs` s of packets from `id` at pps (secs × pps of them: 1 s at 100/s is 100), numbered from 0, then `next`. */
	const run = (id, secs, next) => {
		let seq = 0;
		const t0 = now(), end = t0 + BigInt(Math.round(secs * 1e9)), total = Math.round(secs * pps);
		const step = () => {
			const t = now();
			if (seq >= total && t >= end) return next();
			const due = t >= end ? total : Math.min(total, Math.floor(Number(t - t0) / 1e9 * pps) + 1);
			while (seq < due) {
				const buf = Buffer.alloc(size);
				buf.writeUInt32BE(seq++, 0); buf.writeBigUInt64BE(now(), 4); buf.writeUInt8(id, 12);
				if (id !== WARM) sent++;
				s.send(buf, (e) => { if (e) errors++; });
			}
			maxQueue = Math.max(maxQueue, s.getSendQueueSize());
			if (pps < 5000) setTimeout(step, 1); else setImmediate(step); // low rates: no busy loop
		};
		step();
	};
	s.connect(port, host, () => run(WARM, warm, () => run(from, seconds, () =>
		setTimeout(() => { console.log(JSON.stringify({ sent, mbitAsked: mbit, errors, maxSendQueueBytes: maxQueue })); process.exit(0); }, 300))));
} else throw new Error('recv | send');
