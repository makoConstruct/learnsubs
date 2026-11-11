import { describe, expect, it } from 'vitest';
import { BLOCK, PIECE } from './protocol';
import { CRITICAL, LATER, RATE_FLOOR, SOON, EXTRA_CRITICAL, band, choose, eec, headByte, headPiece, nearHead, order, extraCriticalRead, weight, windows, type Holder, type Priority } from './picker';

/** `owed`: bytes owed at each priority, LATER first; a number is owed at LATER. */
const holder = (id: string, w: number, has: number[] = [], fetching: number[] = [], o: Partial<Omit<Holder, 'owed'>> & { owed?: number | number[] } = {}): Holder => {
	const owed = typeof o.owed === 'number' ? [o.owed] : o.owed ?? [];
	return {
		id,
		weight: w,
		rate: 0, prior: 0,
		has: (r, i) => r === 1 && has.includes(i),
		fetching: (r, i) => r === 1 && fetching.includes(i),
		...o,
		owed: (p: Priority) => owed.slice(p).reduce((a, b) => a + b, 0)
	};
};
const mbit = (m: number) => m * 125_000;

describe('windows', () => {
	it('covers 10 s critical and 60 s soon at the bitrate', () => {
		expect(windows({ bitrate: PIECE, buffered: 60 })).toEqual({ critical: 10, soon: 60 });
		expect(windows({ bitrate: 0, buffered: 60 })).toEqual({ critical: 4, soon: 32 });
	});
	it('looks further ahead while the buffer is short', () => {
		expect(windows({ bitrate: PIECE, buffered: 10 }).soon).toBe(180);
		expect(windows({ bitrate: PIECE, buffered: 20 }).soon).toBe(120);
		expect(windows({ bitrate: PIECE, buffered: 30 }).soon).toBe(60);
	});
	it('keeps soon at 32 pieces or more and critical at 1 or more', () => {
		expect(windows({ bitrate: 1e5, buffered: 60 })).toEqual({ critical: 1, soon: 32 });
	});
	it('stretches critical over the start buffer until the video plays', () => {
		expect(windows({ bitrate: PIECE, buffered: 60, start: 20 }).critical).toBe(20);
		expect(windows({ bitrate: PIECE, buffered: 60, start: 5 }).critical).toBe(10);
		expect(windows({ bitrate: 0, buffered: 0, start: 20 }).critical).toBe(4);
	});
	it('covers every byte of critical from the playhead: a part piece at either end, rounding up', () => {
		const b = mbit(6); // 20 s are 15e6 bytes, 14.3 pieces
		expect(windows({ bitrate: b, buffered: 0, start: 20 }).critical).toBe(15);
		expect(windows({ bitrate: b, buffered: 0, start: 20, offset: 0.8 * PIECE }).critical).toBe(16);
		expect(windows({ bitrate: PIECE, buffered: 0, start: 20, offset: 1 }).critical).toBe(21);
	});
	it('takes the bytes its seconds span where the film’s index gives them, not seconds at the bitrate', () => {
		// 2 pieces a second for the next 20 s, then half a piece: the bitrate (1 piece a second) is the film's average.
		const span = (s: number) => (Math.min(s, 20) * 2 + Math.max(0, s - 20) * 0.5) * PIECE;
		expect(windows({ bitrate: PIECE, buffered: 0, start: 20, span })).toEqual({ critical: 40, soon: 120 });
		expect(windows({ bitrate: PIECE, buffered: 60, span })).toEqual({ critical: 20, soon: 60 });
		expect(windows({ bitrate: PIECE, buffered: 60, offset: 0.5 * PIECE, span }).critical).toBe(21);
	});
	it('caps soon at 180 s', () => {
		expect(windows({ bitrate: 10 * PIECE, buffered: 0 }).soon).toBe(1800);
	});
});

describe('order', () => {
	const base = {
		n: 1000,
		at: 5,
		critical: 2,
		soon: 4,
		reach: 50,
		extraCritical: new Set<number>(),
		meta: [] as number[],
		lacks: () => true,
		holders: [] as Holder[],
		tie: new Uint32Array(1000)
	};
	it('yields extra critical, then critical, then soon', () => {
		const got = [...order({ ...base, extraCritical: new Set([40]) })].slice(0, 5);
		expect(got).toEqual([
			{ r: 1, i: 40, p: EXTRA_CRITICAL },
			{ r: 1, i: 5, p: CRITICAL },
			{ r: 1, i: 6, p: CRITICAL },
			{ r: 1, i: 7, p: SOON },
			{ r: 1, i: 8, p: SOON }
		]);
	});
	it('yields meta first, extra critical, and never repeats a piece', () => {
		const got = [...order({ ...base, meta: [40, 1], extraCritical: new Set([40]) })];
		expect(got.slice(0, 2)).toEqual([
			{ r: 0, i: 40, p: EXTRA_CRITICAL },
			{ r: 0, i: 1, p: EXTRA_CRITICAL } // the meta is extra critical while it lacks it
		]);
		const video = got.filter((x) => x.r === 1).map((x) => x.i);
		expect(new Set(video).size).toBe(video.length);
		expect(video.length).toBe(50);
	});
	it('buffering to start (`spread`), yields the start window what no other viewer has or fetches first, in this peer’s own order', () => {
		const peer = holder('b', 1, [6], [8]), source = holder('src', 1, Array.from({ length: 1000 }, (_, i) => i), [], { source: true });
		const tie = new Uint32Array(1000);
		[9, 7, 5, 8, 6].forEach((i, k) => (tie[i] = k));
		const crit = (o: Partial<Parameters<typeof order>[0]>) => [...order({ ...base, critical: 5, soon: 6, ...o })].filter((x) => x.p === CRITICAL).map((x) => x.i);
		expect(crit({ holders: [source, peer], tie, spread: true })).toEqual([6, 9, 7, 5, 8]); // 6, which b has, first (below)
		expect(crit({ holders: [source, peer, holder('c', 1, [9])], tie, spread: true })).toEqual([6, 9, 7, 5, 8]);
		expect(crit({ holders: [source, peer], tie })).toEqual([5, 6, 7, 8, 9]); // playing: film order
	});
	it('buffering to start, yields what another viewer already has whole first, in film order: there is nothing of it to share out, and the video needs the first of it first', () => {
		const source = holder('src', 1, Array.from({ length: 1000 }, (_, i) => i), [], { source: true });
		const tie = new Uint32Array(1000);
		[9, 7, 5, 8, 6].forEach((i, k) => (tie[i] = k));
		const crit = (holders: Holder[]) => [...order({ ...base, critical: 5, soon: 6, holders, tie, spread: true })].filter((x) => x.p === CRITICAL).map((x) => x.i);
		// A viewer coming in late, or on a slow link, in a room that holds it all: the window from its start on.
		expect(crit([source, holder('b', 1, [5, 6, 7, 8, 9]), holder('c', 1, [5, 6, 7, 8, 9])])).toEqual([5, 6, 7, 8, 9]);
		// What one has, then what nobody has or fetches (this peer's own order), then what another only fetches.
		expect(crit([source, holder('b', 1, [8, 5], [6])])).toEqual([5, 8, 9, 7, 6]);
	});
	it('doesn’t wrap the critical window past the film’s end into its start', () => {
		const got = [...order({ ...base, n: 10, at: 8, critical: 5, soon: 6, reach: 10, tie: new Uint32Array(10) })];
		expect(got.filter((x) => x.p === CRITICAL).map((x) => x.i)).toEqual([8, 9]);
	});
	describe('later pieces', () => {
		// The soon window is 4 pieces from 5: later starts at piece 9, d = 0.
		const later = (o: Partial<Parameters<typeof order>[0]> = {}) => [...order({ ...base, ...o })].filter((x) => x.p === LATER).map((x) => x.i);
		const source = holder('src', 1, Array.from({ length: 1000 }, (_, i) => i), [], { source: true });
		const tie = (ranks: Record<number, number>) => { const t = new Uint32Array(1000); for (const [i, r] of Object.entries(ranks)) t[Number(i)] = r; return t; };
		it('bands double past the soon window', () => {
			expect([0, 3, 4, 11, 12, 27, 28].map((d) => band(d, 4))).toEqual([0, 0, 1, 1, 2, 2, 3]);
		});
		it('come band by band, nearest first, whatever their rank', () => {
			const t = tie({ 9: 9, 10: 8, 11: 7, 12: 6, 13: 1, 20: 0, 21: 2, 30: 0 });
			const got = later({ holders: [holder('a', 1)], tie: t });
			expect(got.slice(0, 4).sort((a, b) => a - b)).toEqual([9, 10, 11, 12]); // band 0: d < 4
			expect(got.slice(4, 12).sort((a, b) => a - b)).toEqual([13, 14, 15, 16, 17, 18, 19, 20]); // band 1: 4 ≤ d < 12
			expect(got.slice(12, 28).sort((a, b) => a - b)).toEqual(Array.from({ length: 16 }, (_, k) => 21 + k)); // band 2
			expect(got.indexOf(30)).toBeGreaterThan(got.indexOf(20));
		});
		it('come rarest first within a band, then in this peer’s order', () => {
			const holders = [holder('a', 1, [9, 10]), holder('b', 1, [9])];
			expect(later({ holders, tie: tie({ 9: 0, 10: 0, 11: 5, 12: 1 }) }).slice(0, 4)).toEqual([12, 11, 10, 9]);
			expect(later({ holders, tie: tie({ 11: 1, 12: 5 }) }).slice(0, 4)).toEqual([11, 12, 10, 9]);
			const ranks = tie({ 13: 9, 14: 9, 15: 1, 16: 0, 17: 9, 18: 9, 19: 9, 20: 9 }), other = tie({ 13: 9, 14: 9, 15: 0, 16: 1, 17: 9, 18: 9, 19: 9, 20: 9 });
			expect(later({ holders, tie: ranks }).slice(4, 6)).toEqual([16, 15]); // band 1: equally rare, by rank
			expect(later({ holders, tie: other }).slice(4, 6)).toEqual([15, 16]); // another peer's rank, another order
		});
		it('leave the pieces already played to the end', () => {
			const got = later({ n: 40, at: 30, reach: 40, holders: [holder('a', 1)] });
			// From 30: soon 30–33, later 34–39 then, wrapped round, 0–29.
			expect(got.slice(0, 6).sort((a, b) => a - b)).toEqual([34, 35, 36, 37, 38, 39]);
			expect(got.slice(6).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, k) => k));
		});
		it('with only the source to ask, come in film order', () => {
			expect(later({ holders: [source], tie: tie({ 9: 9, 10: 3, 30: 0 }) }).slice(0, 30)).toEqual(Array.from({ length: 30 }, (_, k) => 9 + k));
		});
	});
	it('wraps at n and respects lacks and reach', () => {
		const got = [...order({ ...base, n: 10, at: 8, reach: 4, lacks: (i) => i !== 9 })].map((x) => x.i);
		expect(got).toEqual([8, 0, 1]);
	});
	it('follows the playhead rather than pieces it passed', () => {
		const lacks = (i: number) => i < 6 || i >= 10;
		const got = [...order({ ...base, at: 900, lacks, tie: new Uint32Array(1000) })].slice(0, 3);
		expect(got.map((x) => x.i)).toEqual([900, 901, 902]);
	});
	it('yields extra critical pieces past reach', () => {
		const got = [...order({ ...base, reach: 10, extraCritical: new Set([500]) })];
		expect(got[0]).toEqual({ r: 1, i: 500, p: EXTRA_CRITICAL });
		expect(got.filter((x) => x.i === 500).length).toBe(1);
	});
	it('is lazy', () => {
		const it = order({ ...base, n: 1e9, reach: 1e9, tie: new Uint32Array(0) });
		expect(it.next().value).toEqual({ r: 1, i: 5, p: CRITICAL });
	});
});

describe('choose', () => {
	it('returns null when nobody has or fetches it, or nobody who does can take it', () => {
		expect(choose(1, 3, [holder('a', 2)])).toBeNull();
		expect(choose(1, 3, [holder('a', 0, [3])])).toBeNull();
	});
	it('estimates completion as what is owed it and the block, over its measured rate, else its prior, else a floor', () => {
		expect(eec(holder('a', 1, [], [], { rate: mbit(8), prior: mbit(80) }), LATER)).toBeCloseTo(BLOCK / mbit(8));
		expect(eec(holder('a', 1, [], [], { owed: BLOCK, prior: mbit(4) }), LATER)).toBeCloseTo(2 * BLOCK / mbit(4));
		expect(eec(holder('a', 1), LATER)).toBeCloseTo(BLOCK / RATE_FLOOR);
		expect(eec(holder('a', 1, [], [], { rate: mbit(1) / 10 }), LATER)).toBeCloseTo(BLOCK / (mbit(1) / 10)); // no floor under a measured rate
	});
	it('takes a lone block no sooner than its holder’s fastest lane brings it', () => {
		// Eight lanes of 1 Mbit/s: a lone block comes at 1 Mbit/s, not 8; a queue of them at 8.
		expect(eec(holder('a', 1, [], [], { rate: mbit(8), lane: mbit(1) }), LATER)).toBeCloseTo(BLOCK / mbit(1));
		expect(eec(holder('a', 1, [], [], { rate: mbit(8), lane: mbit(1), owed: 15 * BLOCK }), LATER)).toBeCloseTo(16 * BLOCK / mbit(8));
		const wide = holder('wide', 1, [3], [], { rate: mbit(8), lane: mbit(1) }), one = holder('one', 1, [3], [], { rate: mbit(4), lane: mbit(4) });
		expect(choose(1, 3, [wide, one], CRITICAL)?.id).toBe('one');
	});
	it('counts only what is owed at the block’s priority or above, as the holder sends those first', () => {
		const h = holder('a', 1, [], [], { rate: mbit(8), owed: [8 * BLOCK, 0, 2 * BLOCK, 0] });
		expect(eec(h, EXTRA_CRITICAL)).toBeCloseTo(BLOCK / mbit(8));
		expect(eec(h, CRITICAL)).toBeCloseTo(3 * BLOCK / mbit(8));
		expect(eec(h, LATER)).toBeCloseTo(11 * BLOCK / mbit(8));
		const source = holder('src', 1, [3], [], { source: true, rate: mbit(10), owed: [20 * BLOCK] }), other = holder('a', 1, [3], [], { rate: mbit(8) });
		expect(choose(1, 3, [source, other], EXTRA_CRITICAL)?.id).toBe('src');
		expect(choose(1, 3, [source, other], LATER)?.id).toBe('a');
	});
	it('adds one block’s time for a holder still fetching the piece', () => {
		expect(eec(holder('a', 1, [], [], { rate: mbit(8) }), LATER, true)).toBeCloseTo(2 * BLOCK / mbit(8));
		const fetching = holder('f', 1, [], [3], { rate: mbit(8) });
		expect(choose(1, 3, [fetching, holder('h', 1, [3], [], { rate: mbit(8), owed: [0, BLOCK / 2] })], SOON)?.id).toBe('h');
		expect(choose(1, 3, [fetching, holder('h', 1, [3], [], { rate: mbit(8), owed: [0, 1.5 * BLOCK] })], SOON)?.id).toBe('f');
	});
	it('asked again, leaves a viewer only fetching the block for one that has it', () => {
		const source = holder('src', 1, [3], [], { source: true, rate: mbit(1) }), fetching = holder('f', 1, [], [3], { rate: mbit(100) });
		expect(choose(1, 3, [source, fetching], SOON)?.id).toBe('f');
		expect(choose(1, 3, [source, fetching], SOON, undefined, { held: true })?.id).toBe('src');
		expect(choose(1, 3, [fetching], SOON, undefined, { held: true })).toBeNull();
	});
	it('asks only holders that have the piece for an extra critical or critical block, the source over a fetching viewer', () => {
		const source = holder('src', 1, [3], [], { source: true, rate: mbit(1) }), fetching = holder('f', 1, [], [3], { rate: mbit(100) });
		for (const p of [CRITICAL, EXTRA_CRITICAL] as const) expect(choose(1, 3, [source, fetching], p)?.id).toBe('src');
		expect(choose(1, 3, [fetching], CRITICAL)).toBeNull();
		expect(choose(1, 3, [source, fetching], SOON)?.id).toBe('f'); // cut-through for what can wait
	});
	it('buffering to start, takes a critical block from a viewer that has it (of a piece it still fetches), the source four times as slow for it', () => {
		const source = holder('src', 1, [3, 4], [], { source: true, rate: mbit(10) });
		const partial: Holder = { ...holder('f', 1, [], [3], { rate: mbit(10) }), has: (r, i, b) => r === 1 && i === 3 && b === 2 };
		expect(choose(1, 3, [source, partial], CRITICAL, undefined, { b: 2, start: true })?.id).toBe('f');
		expect(choose(1, 3, [source, partial], CRITICAL, undefined, { b: 1, start: true })?.id).toBe('src'); // a block it hasn't got: not waited for
		expect(choose(1, 3, [source, partial], CRITICAL, undefined, { b: 2 })?.id).toBe('src'); // playing: as fast as the source, it ties
		const slow = { ...partial, rate: mbit(2) };
		expect(choose(1, 3, [source, slow], CRITICAL, undefined, { b: 2, start: true })?.id).toBe('src'); // one measured far slower loses
	});
	it('asks the source alone when it is the only neighbour, whatever it owes', () => {
		const source = holder('src', 1, [3], [], { source: true, owed: [64 * BLOCK, 0, 0, 8 * BLOCK] });
		for (const p of [LATER, SOON, CRITICAL, EXTRA_CRITICAL] as const) expect(choose(1, 3, [source], p)?.id).toBe('src');
	});
	it('asks a viewer faster than the source’s share of its upload, and the source over a slow viewer for a critical block', () => {
		// The source's 20 Mbit/s shared by two viewers: 10 each.
		const source = holder('src', 1, [3], [], { source: true, rate: mbit(10) });
		for (const p of [CRITICAL, SOON] as const) expect(choose(1, 3, [source, holder('v', 1, [3], [], { rate: mbit(20) })], p)?.id).toBe('v');
		expect(choose(1, 3, [source, holder('v', 1, [3], [], { rate: mbit(2) })], CRITICAL)?.id).toBe('src');
	});
	it('asks the holder that would deliver soonest, whatever its room, a complete one winning ties', () => {
		const slow = holder('slow', 9, [3], [], { rate: mbit(2) }), fast = holder('fast', 1, [3], [], { rate: mbit(20) });
		expect(choose(1, 3, [slow, fast], LATER)?.id).toBe('fast');
		const busy = holder('fast', 1, [3], [], { rate: mbit(20), owed: 20 * BLOCK });
		expect(choose(1, 3, [slow, busy], LATER)?.id).toBe('slow');
		expect(choose(1, 3, [holder('f', 1, [], [3], { rate: mbit(5) }), holder('h', 1, [3], [], { rate: mbit(5) })])?.id).toBe('h');
	});
	it('counts the source twice as slow for a block that can wait, when someone else has or fetches the piece', () => {
		const source = holder('src', 1, [3], [], { source: true, rate: mbit(20) });
		expect(choose(1, 3, [source, holder('a', 1, [3], [], { rate: mbit(2) })], SOON)?.id).toBe('src'); // a 2 Mbit/s idle holder is slower still
		expect(choose(1, 3, [source, holder('a', 1, [3], [], { rate: mbit(20) }), holder('b', 1, [], [3], { rate: mbit(20) })], SOON)?.id).toBe('a');
		expect(choose(1, 3, [source, holder('a', 1, [], [3], { rate: mbit(25) })], LATER)?.id).toBe('a'); // cut-through: a block's time more
		expect(choose(1, 3, [source, holder('a', 0, [3], [], { rate: mbit(20) })], SOON)?.id).toBe('src'); // a has no room: never wait
	});
	it('asks the soonest for extra critical and critical blocks, the source included', () => {
		const source = holder('src', 1, [3], [], { source: true, rate: mbit(20) }), a = holder('a', 1, [3], [], { rate: mbit(15) });
		expect(choose(1, 3, [source, a], CRITICAL)?.id).toBe('src');
		expect(choose(1, 3, [source, a], EXTRA_CRITICAL)?.id).toBe('src');
	});
	it('weighs room for spare above saturated', () => {
		expect(weight(2, true, false)).toBe(3);
		expect(weight(3, false, true)).toBe(1.5);
		expect(weight(2, false, false)).toBe(2);
	});
});

describe('the playhead', () => {
	it('after a jump, takes the pending pieces within the critical window of the new head', () => {
		expect(nearHead([3, 40, 41, 44, 45, 90], 41, 4)).toEqual([40, 41, 44]);
		expect(nearHead([3, 40], null, 4)).toEqual([]);
	});
	it('is the piece its time falls in at the film’s average bitrate, once the duration is known', () => {
		expect(headPiece(null, 100, 100 * PIECE)).toBeNull();
		expect(headPiece(5, 0, 100 * PIECE)).toBeNull();
		expect(headPiece(10.5, 100, 100 * PIECE)).toBe(10);
		expect(headPiece(1e9, 100, 100 * PIECE)).toBe(99);
		expect(headPiece(-1, 100, 100 * PIECE)).toBe(0);
		expect(headByte(10.5, 100, 100 * PIECE)).toBe(10.5 * PIECE);
		expect(headByte(1e9, 100, 100 * PIECE)).toBe(100 * PIECE - 1);
	});
	it('makes a read extra critical only within the critical window of it, either side, or with no playhead yet', () => {
		expect(extraCriticalRead(40, null, 4)).toBe(true);
		expect(extraCriticalRead(10, 10, 4)).toBe(true);
		expect(extraCriticalRead(13, 10, 4)).toBe(true);
		expect(extraCriticalRead(14, 10, 4)).toBe(false); // read ahead: soon
		expect(extraCriticalRead(7, 10, 4)).toBe(true); // just behind: an average bitrate places the playhead roughly
		expect(extraCriticalRead(6, 10, 4)).toBe(false);
	});
});
