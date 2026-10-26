import { describe, expect, it } from 'vitest';
import { Drr, targets, type Want } from './share';

const M = 1e6 / 8; // B/s in a Mbit/s
const want = (id: string, mbit: number, o: Partial<Want> = {}): Want => ({ id, capacity: mbit * M, rx: null, ...o });
const mbit = (t: Map<string, number>) => Object.fromEntries([...t].map(([id, r]) => [id, +(r / M).toFixed(3)]));

describe('targets: the source’s upload split by forwarding capacity (design note §1)', () => {
	it('gives one neighbour everything', () => {
		expect(mbit(targets(6 * M, [want('a', 50)]))).toEqual({ a: 6 });
	});
	it('splits evenly among equal capacities', () => {
		expect(mbit(targets(20 * M, [want('a', 20), want('b', 20)]))).toEqual({ a: 10, b: 10 });
	});
	it('source-bound, uneven (U 6.48, big 64.8, smalls 1.296 ×4): by capacity, the forwarder nearly all', () => {
		const t = mbit(targets(6.48 * M, [want('big', 64.8), ...['a', 'b', 'c', 'd'].map((id) => want(id, 1.296))]));
		expect(t.big).toBeCloseTo(6.0, 1);
		for (const id of ['a', 'b', 'c', 'd']) expect(t[id]).toBeCloseTo(0.12, 2);
	});
	it('source-bound, share3 (U 30 < 90/2): 10 each', () => {
		expect(mbit(targets(30 * M, ['a', 'b', 'c'].map((id) => want(id, 30))))).toEqual({ a: 10, b: 10, c: 10 });
	});
	it('network-bound (U 100, u 10 ×3): u/(N−1) each, and the rest evenly', () => {
		const t = mbit(targets(100 * M, ['a', 'b', 'c'].map((id) => want(id, 10))));
		for (const id of ['a', 'b', 'c']) expect(t[id]).toBeCloseTo(5 + 85 / 3, 2);
	});
	it('takes a capacity only known as a lower bound as at least the largest known', () => {
		const t = mbit(targets(6.48 * M, [want('big', 0.5, { min: true }), want('small', 1.296), want('other', 64.8)]));
		expect(t.big).toBeCloseTo(t.other, 3);
		expect(t.small).toBeLessThan(t.big / 10);
	});
	it('is even with no capacity known', () => {
		expect(mbit(targets(9 * M, ['a', 'b', 'c'].map((id) => want(id, 0, { min: true }))))).toEqual({ a: 3, b: 3, c: 3 });
	});
	it('gives a neighbour receiving under U/N in all at least U/N, the others sharing what is left in their ratio (I1)', () => {
		const ws = [want('big', 64.8, { rx: 50 * M }), ...['a', 'b', 'c'].map((id) => want(id, 1.296, { rx: 6 * M })), want('d', 1.296, { rx: 0.5 * M })];
		const t = mbit(targets(6.48 * M, ws));
		expect(t.d).toBeCloseTo(6.48 / 5, 3);
		expect(Object.values(t).reduce((a, b) => a + b)).toBeCloseTo(6.48, 2);
		expect(t.big / t.a).toBeCloseTo(6.0 / 0.12, 0);
		const fed = mbit(targets(6.48 * M, ws.map((w) => (w.id === 'd' ? { ...w, rx: 2 * M } : w))));
		expect(fed.d).toBeCloseTo(0.12, 2); // fed by the others: no floor
	});
});

describe('Drr: deficit round robin over frames', () => {
	/** Every contender asks to send a frame in turn, as their lanes do; who sends, over `frames` frames. */
	function run(quanta: Record<string, number>, frames = 1000, bytes = 32 << 10) {
		const d = new Drr(), q = new Map(Object.entries(quanta)), sent: Record<string, number> = {};
		let now = 0, total = 0;
		for (let k = 0; total < frames; k++) {
			const id = [...q.keys()][k % q.size];
			if (d.take(id, bytes, q, now)) { sent[id] = (sent[id] ?? 0) + 1; total++; now += 1; }
		}
		return sent;
	}
	it('shares frames in the ratio of the quanta, within 5% over 1000 frames', () => {
		const s = run({ a: 3 * (32 << 10), b: 32 << 10 });
		expect(s.a / s.b).toBeGreaterThan(3 * 0.95);
		expect(s.a / s.b).toBeLessThan(3 * 1.05);
		const u = run({ big: 6.0 * M / 4, a: 0.12 * M / 4, b: 0.12 * M / 4, c: 0.12 * M / 4, d: 0.12 * M / 4 }); // quanta under a frame carry over
		const smalls = (u.a + u.b + u.c + u.d) / 4;
		expect(u.big / smalls).toBeGreaterThan(50 * 0.95);
		expect(u.big / smalls).toBeLessThan(50 * 1.05);
	});
	it('lets one alone, or one no other can match, go at once', () => {
		const d = new Drr();
		expect(d.take('a', 32 << 10, new Map([['a', 1]]), 0)).toBe(true);
		expect(d.take('x', 32 << 10, new Map([['a', 1]]), 0)).toBe(true); // not contending: not shared
	});
	it('holds one that has had its share while another has its own to send, but not past a round’s time', () => {
		const d = new Drr(), q = new Map([['a', 32 << 10], ['b', 32 << 10]]);
		expect(d.take('a', 32 << 10, q, 0)).toBe(true); // a new round: a one frame, b one
		expect(d.take('a', 32 << 10, q, 1)).toBe(false); // b hasn't sent its
		expect(d.take('a', 32 << 10, q, 600)).toBe(true); // b's lanes didn't take it in a round's time: another round
	});
	it('starts afresh one that stopped contending', () => {
		const d = new Drr(), q = new Map([['a', 32 << 10], ['b', 32 << 10]]);
		expect(d.take('a', 32 << 10, q, 0)).toBe(true);
		expect(d.take('a', 32 << 10, new Map([['a', 32 << 10]]), 1)).toBe(true); // b has nothing to send now
	});
});
