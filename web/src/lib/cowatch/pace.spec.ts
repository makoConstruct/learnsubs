import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pacer, PACE_RTT_MS, tuning } from './pace';
import { message } from './protocol';

beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }); });
afterEach(() => { vi.useRealTimers(); });

/** A path that carries `cap` B/ms at rtt 200: every 50 ms the neighbour reports what arrived, the least of what the pacer
 * let through (writing all it may, or `ask` B/ms if the neighbour asks less) and what the path carries. */
function path(p: Pacer, cap: number, ask = Infinity) {
	let n = 0, at = 1000, k = 0;
	return (ms: number, now = cap) => {
		cap = now;
		for (let t = 0; t < ms; t += 10) {
			vi.advanceTimersByTime(10);
			const want = Math.min(ask, p.rate()) * 10;
			let wrote = 0;
			while (wrote < want && p.take(performance.now(), 1024) === 0) wrote += 1024;
			n += Math.min(wrote, cap * 10);
			at += 10;
			if (++k % 5 === 0) p.got(n, at);
		}
	};
}

/** A path with a delay, as the review's simulation (scratchpad d1rev/sim.ts) has it: every 1 ms the pacer writes what
 * the neighbour asks (`demand`, B/ms) and its rate lets through; the bottleneck carries `path(t)` B/ms, queueing the rest;
 * what it carries arrives rtt/2 later, and the neighbour's report of it (every 50 ms) rtt/2 after that. */
function delayed(p: Pacer, rtt: number, path: (t: number) => number, demand: (t: number) => number = () => Infinity) {
	const start = performance.now(), flight: [number, number][] = [], reports: [number, number, number][] = [];
	let credit = 0, q = 0, received = 0, said = -1, t = 0;
	p.rttSample(rtt);
	return (ms: number) => {
		for (const end = t + ms; t < end; t++) {
			vi.advanceTimersByTime(1);
			const now = performance.now();
			credit = Math.min(credit + demand(t), 4 << 20);
			while (credit >= 32768 && p.take(now, 32768) === 0) { credit -= 32768; q += 32768; }
			const d = Math.min(q, path(t));
			q -= d;
			if (d) flight.push([t + rtt / 2, d]);
			while (flight.length && flight[0][0] <= t) received += flight.shift()![1];
			if (t % 50 === 0 && received !== said) { said = received; reports.push([t + rtt / 2, received, start + t + 5000]); }
			while (reports.length && reports[0][0] <= t) { const [, n, at] = reports.shift()!; p.got(n, at); }
		}
	};
}
const mbit = (x: number) => x * 125; // Mbit/s in B/ms

describe('Pacer', () => {
	it('paces nothing on a short path, or before its round trip is measured', () => {
		const p = new Pacer();
		expect([p.rate(), p.take(0, 1 << 20)]).toEqual([Infinity, 0]);
		p.rttSample(PACE_RTT_MS - 1);
		expect(p.rate()).toBe(Infinity);
		p.rttSample(undefined);
		expect(p.rate()).toBe(Infinity);
	});
	it('starting, lets through 1.25 × what arrives, so it grows by that a round trip until the path is full, then runs under it', () => {
		const p = new Pacer(), run = path(p, 9000);
		p.rttSample(200);
		expect(p.rate()).toBeCloseTo(1.25 * (256 << 10) / 200); // the least, before anything arrived
		run(1000);
		expect(p.starting).toBe(true);
		const early = p.bw;
		run(1000);
		expect(p.bw).toBeGreaterThan(1.3 * early);
		run(8000);
		expect(p.starting).toBe(false);
		expect(p.cap).toBeGreaterThan(0.9 * 9000);
		expect(p.cap).toBeLessThanOrEqual(9000);
		expect(p.rate()).toBeCloseTo(0.9 * p.cap); // cruising
	});
	it('probes 5% above what the path carries for a second every 8 s, then drains at 80% for one', () => {
		const p = new Pacer(), run = path(p, 9000);
		p.rttSample(200);
		run(10_000);
		expect(p.starting).toBe(false);
		const rates: number[] = [];
		for (let k = 0; k < 120; k++) { run(100); rates.push(+(p.rate() / p.cap).toFixed(2)); }
		expect(new Set(rates)).toEqual(new Set([0.9, 1.05, 0.8]));
		const probe = rates.indexOf(1.05);
		expect(rates.slice(probe, probe + 10).every((r) => r === 1.05)).toBe(true);
		expect(rates.slice(probe + 10, probe + 20).every((r) => r === 0.8)).toBe(true);
	});
	it('takes what arrived as what the path carries once a second it wrote all it might brought under 80% of it', () => {
		const p = new Pacer();
		p.rttSample(200);
		const run = path(p, 9000);
		run(10_000);
		run(3000, 3000);
		expect(p.cap).toBeLessThan(4000);
	});
	it('doesn’t end starting while the neighbour asks less than the rate lets through', () => {
		const p = new Pacer();
		p.rttSample(200);
		path(p, 9000, 1000)(5000); // it asks 1000 B/ms: what arrives is flat, but not for want of room
		expect(p.starting).toBe(true);
	});
	it('with wake, refills from the time passed whenever it is asked, so a wake-up a second late writes at once, but no more than 60 ms of the rate', () => {
		const was = tuning.wake;
		tuning.wake = true;
		try {
			const p = new Pacer(), run = path(p, 9000);
			p.rttSample(200);
			run(10_000);
			const now = performance.now() + 1000; // its timer came a second late (a hidden tab)
			let wrote = 0;
			while (p.take(now, 1024) === 0) wrote += 1024;
			const rate = p.rate(now); // whichever phase it is in now: 0.8–1.1 × cap
			expect(wrote).toBeGreaterThan(0.95 * 60 * rate);
			expect(wrote).toBeLessThanOrEqual(60 * rate + 2048);
		} finally { tuning.wake = was; }
	});
	it('with wake, in a hidden tab, lets a wake write what the rate let through since the report before (2 round trips at most); visible, 60 ms of it', () => {
		const was = tuning.wake;
		tuning.wake = true;
		try {
			for (const [gap, hidden, ms] of [[30, true, 30], [150, true, 150], [1000, true, 400], [150, false, 60]] as const) {
				const p = new Pacer(), run = path(p, 9000);
				p.rttSample(200);
				run(10_000); // its last report, and its last write, came just now
				vi.advanceTimersByTime(gap);
				p.got(1e9, 1e9);
				const now = performance.now(), rate = p.rate(now);
				let wrote = 0;
				while (p.take(now, 1024, hidden) === 0) wrote += 1024;
				expect([gap, hidden, wrote / rate]).toEqual([gap, hidden, expect.closeTo(ms, -1)]);
			}
		} finally { tuning.wake = was; }
	});
	it('in a hidden tab, is late once reports stop for 2 round trips (and 250 ms) after it wrote, and on time again after two within that', () => {
		const p = new Pacer(), run = path(p, 9000);
		p.rttSample(200);
		run(10_000);
		expect(p.late()).toBe(false);
		vi.advanceTimersByTime(10);
		p.take(performance.now(), 1024); // it wrote since the report
		vi.advanceTimersByTime(380);
		expect(p.late()).toBe(false);
		vi.advanceTimersByTime(20);
		expect(p.late()).toBe(true);
		vi.advanceTimersByTime(600);
		p.got(1e9, 1e9); // a second after the one before: still late
		expect(p.late()).toBe(true);
		vi.advanceTimersByTime(50);
		p.got(1e9 + 1, 1e9 + 50);
		expect(p.late()).toBe(false);
		// Nothing written since the last report: not late, however long since (it has asked nothing of the path).
		vi.advanceTimersByTime(5000);
		expect(p.late()).toBe(false);
	});
	it('over a delayed path, ends starting at what the path carries, though the neighbour asked little at first (I3)', () => {
		for (const rtt of [200, 300, 400]) {
			const p = new Pacer(), run = delayed(p, rtt, () => mbit(80), (t) => (t < 10_000 ? mbit(3) : Infinity));
			run(60_000);
			expect([rtt, p.cap]).toEqual([rtt, expect.closeTo(mbit(80), -2)]); // within 50 B/ms of 10000
		}
	});
	it('over a delayed path, finds room that comes: a probe is judged on the second its frames arrived in (I3)', () => {
		for (const rtt of [200, 300]) {
			const p = new Pacer(), run = delayed(p, rtt, (t) => (t < 15_000 ? mbit(30) : mbit(80)));
			run(15_000);
			expect(p.cap).toBeLessThanOrEqual(mbit(30) * 1.01);
			run(135_000);
			expect([rtt, p.cap > 0.9 * mbit(80)]).toEqual([rtt, true]);
		}
	});
	it('writes unpaced once reports have been silent for 1.5 s (and 4 round trips) since it wrote, and starts afresh when they come again (I1)', () => {
		const p = new Pacer(), run = path(p, 9000);
		p.rttSample(200);
		run(10_000);
		expect(p.starting).toBe(false);
		for (let t = 0; t < 1400; t += 10) { vi.advanceTimersByTime(10); p.take(performance.now(), 1024); } // writes; no report
		expect(p.active).toBe(true);
		for (let t = 0; t < 200; t += 10) { vi.advanceTimersByTime(10); p.take(performance.now(), 1024); }
		expect([p.active, p.rate(), p.take(performance.now(), 1 << 20)]).toEqual([false, Infinity, 0]);
		p.got(1e9, 1e9);
		expect([p.active, p.starting, p.rtt]).toEqual([true, true, 200]);
	});
	it('isn’t silent while it writes nothing: a neighbour that asks nothing says nothing', () => {
		const p = new Pacer(), run = path(p, 9000);
		p.rttSample(200);
		run(10_000);
		vi.advanceTimersByTime(60_000);
		expect(p.active).toBe(true);
	});
	it('ignores a report overtaken by a later one on another lane', () => {
		const p = new Pacer();
		p.rttSample(200);
		p.got(0, 1000);
		p.got(1000, 1500);
		p.got(500, 1200);
		expect(p.bw).toBeCloseTo(2);
	});
});

describe('got reports', () => {
	it('parse with their counts and time, and nothing else', () => {
		expect(message({ t: 'got', n: 20, at: 1.5, x: 1 })).toEqual({ t: 'got', n: 20, at: 1.5 });
		expect(() => message({ t: 'got', n: -1, at: 0 })).toThrow();
		expect(() => message({ t: 'got', n: 1 })).toThrow();
	});
});
