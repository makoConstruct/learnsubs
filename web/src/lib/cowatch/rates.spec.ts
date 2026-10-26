import { describe, expect, it } from 'vitest';
import { arrive, measure, meter, sample, type Rate } from './rates';
import { FRAME } from './webrtc';

/** Frames at `rate` B/s from `from` to `to` ms, measured as they come and every 200 ms between. */
function feed(m: ReturnType<typeof meter>, rate: number, from: number, to: number, busy = true) {
	const gap = FRAME / rate * 1000;
	let next = from, tick = from;
	while (Math.min(next, tick) <= to) {
		if (rate > 0 && next <= tick) { arrive(m, FRAME, next); measure(m, next, busy); next += gap; }
		else { measure(m, tick, busy); tick += 200; }
		if (!(rate > 0)) next = Infinity;
	}
	return measure(m, to, busy);
}

describe('meter', () => {
	it('is 0 until four frames have come or 200 ms have passed since the first', () => {
		const m = meter();
		expect(measure(m, 1000, true)).toBe(0);
		for (const t of [1000, 1010, 1020]) arrive(m, FRAME, t);
		expect(measure(m, 1030, true)).toBe(0); // three frames
		arrive(m, FRAME, 1040);
		expect(measure(m, 1040, true)).toBeCloseTo(3 * FRAME / 0.04);
		const slow = meter();
		arrive(slow, FRAME, 0);
		arrive(slow, FRAME, 150);
		expect(measure(slow, 190, true)).toBe(0);
		expect(measure(slow, 200, true)).toBeCloseTo(FRAME / 0.2);
	});
	it('measures a young lane over all it delivered since its first frame', () => {
		const m = meter();
		expect(feed(m, 1e6, 0, 300) / 1e6).toBeGreaterThan(0.8);
		expect(m.rate / 1e6).toBeLessThan(1.2);
	});
	it('reflects a step from 0 to 2 MB/s within 500 ms', () => {
		const m = meter();
		arrive(m, FRAME, 0);
		feed(m, 0, 0, 2000); // owed, nothing came
		expect(m.rate).toBeLessThan(1e5);
		feed(m, 2e6, 2000, 2250);
		expect(m.rate / 2e6).toBeGreaterThan(0.4);
		feed(m, 2e6, 2250, 2500);
		expect(m.rate / 2e6).toBeGreaterThan(0.7);
		feed(m, 2e6, 2500, 3500);
		expect(m.rate / 2e6).toBeGreaterThan(0.95);
	});
	it('falls when a lane that owes delivers less, and keeps its rate while idle', () => {
		const m = meter();
		feed(m, 2e6, 0, 2000);
		feed(m, 0, 2000, 4000, false); // asked for nothing
		expect(m.rate / 2e6).toBeGreaterThan(0.95);
		feed(m, 0, 4000, 4500); // owed, and silent
		expect(m.rate / 2e6).toBeLessThan(0.3);
	});
});

describe('sample', () => {
	it('weighs the last 250 ms half, however often it samples', () => {
		const every = (ms: number) => {
			const m: Rate = { rate: 1e6, at: 0, mark: 0 };
			for (let t = ms; t <= 250; t += ms) sample(m, t * 3e3, t); // 3 MB/s from 0
			return m.rate;
		};
		expect(every(250)).toBeCloseTo(2e6);
		expect(every(50)).toBeCloseTo(2e6);
	});
	it('takes no sample under 50 ms after the last', () => {
		const m: Rate = { rate: 1e6, at: 0, mark: 0 };
		expect(sample(m, 1e6, 40)).toBe(1e6);
		expect(m.at).toBe(0);
	});
	it('keeps the rate of what wasn’t busy unless it delivered more', () => {
		const m: Rate = { rate: 1e6, at: 0, mark: 0 };
		expect(sample(m, 0, 250, false)).toBe(1e6);
		expect(sample(m, 3e3 * 250, 500, false)).toBeCloseTo(2e6);
	});
});
