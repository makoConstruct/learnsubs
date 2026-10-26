import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pacer, PACE_RTT_MS } from './pace';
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
	it('finds room it left: a probe that all arrives raises what the path is taken to carry', () => {
		const p = new Pacer();
		p.rttSample(200);
		const run = path(p, 3000);
		run(10_000); // starting ends at 3000
		expect(p.cap).toBeLessThanOrEqual(3000);
		run(40_000, 9000); // the path now carries 9000
		expect(p.cap).toBeGreaterThan(4000);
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
