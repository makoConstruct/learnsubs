import { describe, expect, it } from 'vitest';
import { RATE_FLOOR } from './picker';
import type { Lane, Neighbour } from './neighbour';
import { BLOCK, blockKey, PIECE, VIDEO } from './protocol';
import { hedge, hedges, moves, prior, remaining, reroute, type Asked, type Holding, type Pending, type Plan } from './scheduler';
import { CRITICAL, type Priority } from './picker';

describe('prior', () => {
	it('shares a holder’s capacity with the others it serves, else takes 1 Mbit/s', () => {
		expect(prior(3e6, 2)).toBe(1e6);
		expect(prior(3e6, 0)).toBe(3e6);
		expect(prior(0, 4)).toBe(RATE_FLOOR);
		expect(RATE_FLOOR).toBe(125_000);
	});
});

/** Block `b` of video piece 0, `left` frames of it to come, asked at `at` on a lane delivering `rate` B/s that owes
 * `owed` (key, priority) in the order asked, and last sent a frame at `last`. */
function asked(b: number, left: number, o: { rate: number; owed: [string, number][]; at?: number; last?: number; rtt?: number; has?: boolean; since?: number; recent?: number | null }) {
	const lane = { link: { closed: false, rtt: o.rtt }, owed: new Map(o.owed.map(([k, p], j) => [k, { at: j, p }])), last: o.last ?? 0, stuck: false } as unknown as Lane;
	const n = { laneRate: () => o.rate, recent: () => o.recent ?? null, has: () => o.has ?? true, hadSince: () => o.since ?? 0 } as unknown as Neighbour;
	const missing = [8, 8, 8, 8];
	missing[b] = left;
	const p = { r: VIDEO, i: 0, buf: new Uint8Array(PIECE), missing } as unknown as Pending;
	return { a: { n, lane, at: o.at ?? 0 } as Asked, p };
}

describe('remaining', () => {
	const owed: [string, number][] = [[blockKey(VIDEO, 5, 0), 0], [blockKey(VIDEO, 0, 0), 2], [blockKey(VIDEO, 0, 1), 2], [blockKey(VIDEO, 0, 2), 2], [blockKey(VIDEO, 6, 0), 3]];
	it('counts what the sender sends first: higher priority, or as high and asked before', () => {
		const { a, p } = asked(2, 8, { rate: BLOCK, owed });
		expect(remaining(a, p, 2, 0)).toBeCloseTo(4); // 0:0, 0:1 and the extra critical 6:0 ahead, then itself
	});
	it('counts only what is left of a block that has started', () => {
		const { a, p } = asked(2, 2, { rate: BLOCK, owed });
		expect(remaining(a, p, 2, 0)).toBeCloseTo(0.25);
	});
	it('is infinite on a lane silent for three frames’ time and a round trip since it was asked', () => {
		// 32 KiB frames at 256 KiB/s: 125 ms each; with the default 100 ms round trip, 475 ms.
		const { a, p } = asked(2, 8, { rate: BLOCK, owed, at: 1000, last: 0 });
		expect(remaining(a, p, 2, 1470)).toBeLessThan(Infinity);
		expect(remaining(a, p, 2, 1480)).toBe(Infinity);
		const late = asked(2, 8, { rate: BLOCK, owed, at: 1000, last: 1400 });
		expect(remaining(late.a, late.p, 2, 1480)).toBeLessThan(Infinity); // a frame came since
		const far = asked(2, 8, { rate: BLOCK, owed, at: 1000, last: 0, rtt: 400 });
		expect(remaining(far.a, far.p, 2, 1700)).toBeLessThan(Infinity);
	});
	it('starts the silence clock of an ask on a holder still fetching the piece when it says it has it', () => {
		const fetching = asked(2, 8, { rate: BLOCK, owed, at: 1000, last: 0, has: false });
		expect(remaining(fetching.a, fetching.p, 2, 5000)).toBeCloseTo(5); // 4 blocks' time, and one for its own fetch
		const had = asked(2, 8, { rate: BLOCK, owed, at: 1000, last: 0, since: 4800 });
		expect(remaining(had.a, had.p, 2, 5000)).toBeLessThan(Infinity);
		expect(remaining(had.a, had.p, 2, 5300)).toBe(Infinity);
	});
	it('goes by what the lane delivered in the last 2 s, once it has owed that long, not its moving average', () => {
		const slow = asked(2, 8, { rate: 100 * BLOCK, owed, recent: BLOCK / 50 }); // 5 KiB/s, in the last 2 s
		expect(remaining(slow.a, slow.p, 2, 0)).toBeCloseTo(200); // four blocks at 5 KiB/s
		const none = asked(2, 8, { rate: 100 * BLOCK, owed, recent: 0 });
		expect(remaining(none.a, none.p, 2, 0)).toBe(Infinity); // nothing in the last 2 s
		const young = asked(2, 8, { rate: BLOCK, owed, recent: null }); // owing for under 2 s: its rate
		expect(remaining(young.a, young.p, 2, 0)).toBeCloseTo(4);
	});
	it('is infinite where the block isn’t owed', () => {
		const { a, p } = asked(3, 8, { rate: BLOCK, owed });
		expect(remaining(a, p, 3, 0)).toBe(Infinity);
	});
});

describe('moves', () => {
	it('moves an ask to a holder 30% sooner, its round trip counted, by more than either round trip', () => {
		expect(moves(1, 0.5, 0.1, 0.1)).toBe(true);
		expect(moves(1, 0.65, 0.1, 0.1)).toBe(false); // 0.75 with the ask's trip there
		expect(moves(0.2, 0.05, 0.2, 0)).toBe(false);
		expect(moves(1, 0.3, 0.05, 0.4)).toBe(false); // 0.7 there: not under 0.7
		expect(moves(2, 0.3, 0.05, 0.4)).toBe(true);
		expect(moves(Infinity, 3, 0.1, 0.1)).toBe(true); // off a stalled lane
	});
});

describe('hedges', () => {
	it('hedges a silent lane’s block, or one that misses its deadline when the other holder meets it', () => {
		expect(hedges(true, 1, 5, Infinity)).toBe(true);
		expect(hedges(false, 4, 5, 0.1)).toBe(false); // it fits
		expect(hedges(false, 4, 2, 0.3)).toBe(true);
		expect(hedges(false, 4, 2, 2.9)).toBe(false); // the other would miss it too, and isn't much sooner
		expect(hedges(false, Infinity, 2, 0.3)).toBe(true);
		expect(hedges(false, 4, 0, 2.5, 0.1)).toBe(true); // late already, but much sooner there
		expect(hedges(false, 4, -1, 3.6, 0.1)).toBe(false);
	});
});

describe('hedge', () => {
	const NOW = 10_000, KIB = 1 << 10;
	/** A neighbour with one lane delivering `rate`, that last sent a frame at `last`. */
	function holder(id: string, rate: number, last = NOW, o: { has?: boolean; source?: boolean; since?: number } = {}) {
		const lane = { link: { closed: false }, owed: new Map(), last, stuck: false } as unknown as Lane;
		const has = o.has ?? true, n = { id, lanes: [lane], laneRate: () => rate, has: () => has, hadSince: () => o.since ?? 0, best: () => null, eta: () => Infinity, slow: () => false } as unknown as Neighbour;
		const h: Holding = { id, n, weight: 1, owed: () => 0, rate, prior: 0, source: o.source, has: () => has, fetching: () => !has };
		return { lane, n, h };
	}
	/** Video piece 0's blocks `blocks` (with `left` frames each to come) asked of `from` at NOW - 1000, the other
	 * holders as given; what `hedge` asks, as block → holder. */
	function run(from: ReturnType<typeof holder>, others: ReturnType<typeof holder>[], blocks: [number, number][], due: number | null, times = 1) {
		const missing = [0, 0, 0, 0], asked: Asked[][] = [[], [], [], []];
		for (const [b, left] of blocks) {
			missing[b] = left;
			from.lane.owed.set(blockKey(VIDEO, 0, b), { at: NOW - 1000, p: CRITICAL });
			asked[b].push({ n: from.n, lane: from.lane, at: NOW - 1000 });
		}
		const p = { r: VIDEO, i: 0, buf: new Uint8Array(PIECE), missing, asked, moved: new Uint8Array(4) } as unknown as Pending;
		const got: string[] = [];
		const plan: Plan = {
			pending: [p], priority: () => CRITICAL as Priority, holders: () => [from.h, ...others.map((o) => o.h)], due: () => due,
			ask: (n, q, b) => {
				got.push(`${b}:${n.id}`);
				const o = others.find((x) => x.n === n)!;
				o.lane.owed.set(blockKey(VIDEO, 0, b), { at: NOW, p: CRITICAL });
				q.asked[b].push({ n, lane: o.lane, at: NOW });
			}
		};
		for (let k = 0; k < times; k++) hedge(plan, NOW);
		return got;
	}
	it('leaves a block on a slow lane that is alive and will come in time', () => {
		// 64 KiB/s, the whole block to come: 4 s, due in 5.
		expect(run(holder('slow', 64 * KIB, NOW - 100), [holder('fast', 1e6)], [[0, 8]], 5)).toEqual([]);
	});
	it('asks a block that would come too late of a holder that brings it in time, once', () => {
		expect(run(holder('slow', 64 * KIB, NOW - 100), [holder('fast', 1e6)], [[0, 8]], 2, 3)).toEqual(['0:fast']);
		expect(run(holder('slow', 64 * KIB, NOW - 100), [holder('slower', 80 * KIB)], [[0, 8]], 2)).toEqual([]); // 3.2 s: misses it, and not much sooner
	});
	it('asks again a block whose lane has gone silent, whatever its deadline', () => {
		expect(run(holder('slow', 64 * KIB, NOW - 700), [holder('fast', 1e6)], [[0, 8]], 30)).toEqual(['0:fast']);
		// 1 MB/s: three frames' time and a round trip is about 200 ms.
		expect(run(holder('quiet', 1e6, NOW - 300), [holder('fast', 1e6)], [[0, 8]], 2)).toEqual(['0:fast']);
	});
	it('never hedges to a holder only fetching the piece', () => {
		expect(run(holder('slow', 64 * KIB, NOW - 700), [holder('fetching', 1e6, NOW, { has: false })], [[0, 8]], 30)).toEqual([]);
	});
	it('doesn’t hedge for silence an ask on a holder still fetching the piece, until it says it has it', () => {
		expect(run(holder('fetching', 64 * KIB, NOW - 700, { has: false }), [holder('fast', 1e6)], [[0, 8]], 30)).toEqual([]);
		expect(run(holder('fetched', 64 * KIB, NOW - 700, { since: NOW - 100 }), [holder('fast', 1e6)], [[0, 8]], 30)).toEqual([]);
		expect(run(holder('fetched', 64 * KIB, NOW - 700, { since: NOW - 650 }), [holder('fast', 1e6)], [[0, 8]], 30)).toEqual(['0:fast']);
	});
	it('while buffering to start, hedges a start block iff another holder would bring it in under 0.7 of its time where it is, by more than a round trip', () => {
		// Blocks 0 and 1 at 64 KiB/s, one behind the other: 4 s and 8 s; elsewhere a quarter of a second.
		expect(run(holder('slow', 64 * KIB, NOW - 100), [holder('fast', 1e6)], [[0, 8], [1, 8]], null)).toEqual(['0:fast', '1:fast']);
		expect(run(holder('slow', 64 * KIB, NOW - 100), [holder('same', 64 * KIB)], [[0, 8]], null)).toEqual([]);
		expect(run(holder('slow', 64 * KIB, NOW - 100), [holder('a bit', 90 * KIB)], [[0, 8]], null)).toEqual([]); // 2.8 s and a round trip against 4 s: not 30% sooner
	});
	it('hedges a block the video already waits on when the other holder is 30% sooner, not 10%', () => {
		// 4 s left on the slow lane; 30% sooner less a round trip is 2.7 s.
		expect(run(holder('slow', 64 * KIB, NOW - 100), [holder('other', BLOCK / 2.5)], [[0, 8]], 0)).toEqual(['0:other']);
		expect(run(holder('slow', 64 * KIB, NOW - 100), [holder('other', BLOCK / 3.6)], [[0, 8]], -1)).toEqual([]);
	});
});

describe('hedge on another lane', () => {
	it('copies a block onto another lane of its holder when its lane has gone silent while that one delivers since, not while the holder sends nothing', () => {
		const NOW = 10_000, key = blockKey(VIDEO, 0, 0), lane = (last: number) => ({ link: { closed: false }, owed: new Map(), last, since: last, stuck: false }) as unknown as Lane;
		const run = (sibling: number) => {
			const quiet = lane(NOW - 1000), free = lane(sibling), got: string[] = [];
			quiet.owed.set(key, { at: NOW - 1000, p: CRITICAL });
			const n = { id: 'src', lanes: [quiet, free], laneRate: () => 1e6, has: () => true, hadSince: () => 0, slow: () => false,
				best: (_p: Priority, except: (l: Lane) => boolean) => (except(free) ? null : free), eta: () => BLOCK / 1e6 } as unknown as Neighbour;
			const hs: Holding[] = [{ id: 'src', n, weight: 1, owed: () => 0, rate: 1e6, prior: 0, source: true, has: () => true, fetching: () => false }];
			const p = { r: VIDEO, i: 0, buf: new Uint8Array(PIECE), missing: [8, 0, 0, 0], asked: [[{ n, lane: quiet, at: NOW - 1000 }], [], [], []], moved: new Uint8Array(4) } as unknown as Pending;
			hedge({ pending: [p], priority: () => CRITICAL, holders: () => hs, due: () => null, ask: (_n, _p, _b, _q, l, why) => { got.push(`${l === free ? 'free' : '?'} ${why}`); } }, NOW);
			return got;
		};
		expect(run(NOW - 100)).toEqual(['free hedge-lane']); // an association recovering from a loss, the holder sending on its others
		expect(run(NOW - 1500)).toEqual([]); // nothing on either since: the sender may be holding both for an extra critical block
		expect(run(NOW - 850)).toEqual([]); // within this lane's own silence (three frames' time and a round trip) of its last
	});
});

describe('reroute', () => {
	it('never moves an ask to a holder only fetching the piece', () => {
		const lane = { link: { closed: false }, owed: new Map([[blockKey(VIDEO, 0, 0), { at: 0, p: CRITICAL }]]), last: 0, stuck: false } as unknown as Lane;
		const slow = { id: 'slow', lanes: [lane], laneRate: () => 1000, has: () => true, hadSince: () => 0, drop: () => {}, slow: () => false, best: () => null } as unknown as Neighbour;
		const f = { id: 'f', has: () => false, hadSince: () => 0 } as unknown as Neighbour;
		const hs: Holding[] = [
			{ id: 'slow', n: slow, weight: 1, owed: () => 0, rate: 1000, prior: 0, has: () => true, fetching: () => false },
			{ id: 'f', n: f, weight: 1, owed: () => 0, rate: 1e7, prior: 0, has: () => false, fetching: () => true }];
		const p = { r: VIDEO, i: 0, buf: new Uint8Array(PIECE), missing: [8, 0, 0, 0], asked: [[{ n: slow, lane, at: 0 }], [], [], []], moved: new Uint8Array(4) } as unknown as Pending;
		const got: string[] = [];
		for (const priority of [CRITICAL, 1] as Priority[])
			reroute({ pending: [p], priority: () => priority, holders: () => hs, due: () => null, ask: (n) => { got.push(n.id); } }, 10);
		expect(got).toEqual([]);
	});
	it('moves an ask off a lane that has locked up to another lane of the same holder, not off one that delivers', () => {
		const key = blockKey(VIDEO, 0, 0), lane = (last: number) => ({ link: { closed: false }, owed: new Map(), last, stuck: false }) as unknown as Lane;
		const run = (stuck: boolean) => {
			const locked = lane(9000), free = lane(10_000), got: string[] = [], dropped: string[] = [];
			locked.stuck = stuck;
			locked.owed.set(key, { at: 9000, p: CRITICAL });
			const n = { id: 'src', lanes: [locked, free], laneRate: () => 1e6, has: () => true, hadSince: () => 0, drop: () => { dropped.push('locked'); },
				slow: () => false, best: (_p: Priority, except: (l: Lane) => boolean) => (except(free) ? null : free), eta: () => BLOCK / 1e6 } as unknown as Neighbour;
			const hs: Holding[] = [{ id: 'src', n, weight: 1, owed: () => 0, rate: 1e6, prior: 0, source: true, has: () => true, fetching: () => false }];
			const p = { r: VIDEO, i: 0, buf: new Uint8Array(PIECE), missing: [8, 0, 0, 0], asked: [[{ n, lane: locked, at: 9000 }], [], [], []], moved: new Uint8Array(4) } as unknown as Pending;
			reroute({ pending: [p], priority: () => CRITICAL, holders: () => hs, due: () => null, ask: (_n, _p, _b, _q, l) => { got.push(l === free ? 'free' : String(l)); } }, 10_000);
			return [got, dropped];
		};
		expect(run(true)).toEqual([['free'], ['locked']]);
		expect(run(false)).toEqual([[], []]); // quiet for a second, but not stuck: the sender may be holding it for an extra critical block
	});
});
