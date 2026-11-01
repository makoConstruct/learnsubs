/** How a mesh peer estimates what each neighbour delivers it, and decides when to move or duplicate an ask
 * (design-start-speed.md §2–§3). Pure, no connections: the swarm and its neighbours feed it what they measure. */

import type { Lane, Neighbour } from './neighbour';
import { choose, contested, cost, CRITICAL, RATE_FLOOR, SOON, EXTRA_CRITICAL, type Holder, type Priority } from './picker';
import { BLOCK, blockKey } from './protocol';
import { FRAME } from './webrtc';

/** What a holder not yet measured is taken to deliver this peer, B/s: its upload capacity, shared with the `others` it
 * serves; else RATE_FLOOR. Conservative, so a measured holder wins until it proves faster. */
export function prior(capacity: number, others: number): number {
	return capacity > 0 ? capacity / (1 + Math.max(0, others)) : RATE_FLOOR;
}

type Bytes = Uint8Array<ArrayBuffer>;
/** Why a block was asked: first; again, its asks having gone stuck or closed; moved to another holder or lane
 * (reroute, move); hedged on another holder or lane; moved off a holder still fetching it as it became extra critical
 * or critical (escalate), or as it waited on that fetch (unwait, which also hedges); moved as nothing of it came
 * (quiet). A block that comes twice is put down to the later ask's reason. */
export type Why = 'ask' | 'reask' | 'reroute' | 'move' | 'hedge' | 'hedge-lane' | 'escalate' | 'unwait' | 'quiet';
/** Of whom a block was asked, on which of its lanes, when, and why; `got`: frames of it that lane has brought, the
 * last `last`; `eta`: when it was expected to come, seconds after it was asked (its holder's EEC then). */
export type Asked = { n: Neighbour; lane: Lane; at: number; why?: Why; got?: number; last?: number; eta?: number };
export type Holding = Holder & { n: Neighbour };
/** A piece on its way: which of its frames have come, and of whom each of its blocks was asked. `missing`: frames
 * still to come of each block; `moved`: how often each block's ask moved to another holder. `waiting`: neighbours'
 * asks for its blocks, sent on as they come. `away`: no neighbour has it or is fetching it. */
export type Pending = {
	r: number; i: number; buf: Bytes; frames: Uint8Array; left: number; missing: number[]; asked: Asked[][]; moved: Uint8Array; born: number;
	extraCritical: boolean; waiting: { res: () => void; rej: (e: Error) => void }[][]; away: boolean;
	promise: Promise<Bytes>; resolve: (b: Bytes) => void; reject: (e: Error) => void
};

const RTT_GUESS_MS = 100; // a lane's round trip, until measured
export const HEDGE_MS = 600; // an extra critical or critical block on a lane that has sent nothing for this long is asked elsewhere too
const SILENT_FRAMES = 3; // a lane that has sent nothing for this many frames' time at its rate, and a round trip, has stalled
const MOVE = 0.7; // an ask not yet arriving moves to a holder that would bring it in under this share of the time ...
export const MAX_MOVES = 2; // ... at most this many times

/** A lane's round trip, seconds. */
export const rtt = (lane: Lane) => (lane.link.rtt ?? RTT_GUESS_MS) / 1000;
/** A neighbour's round trip, on its first lane. */
const rttOf = (n: Neighbour) => (n.link?.rtt ?? RTT_GUESS_MS) / 1000;
/** Whether some of block `b` has come. */
export const started = (p: Pending, b: number) => p.missing[b] < Math.ceil(Math.min(BLOCK, p.buf.length - b * BLOCK) / FRAME);

/** From when an ask's lane could be sending block `b`: when it was asked, or, of a holder that was still fetching the
 * piece, when it said it had it (or, having said it had the block, when asked). Null while it still fetches it: its
 * silence means nothing yet. */
export const clock = (a: Asked, p: Pending, b?: number): number | null =>
	a.n.has(p.r, p.i) ? Math.max(a.at, a.n.hadSince(p.r, p.i)) : b !== undefined && a.n.hasBlock?.(p.r, p.i, b) ? a.at : null;

/** When block `b` of `p`, asked as `a`, would have come, seconds from now: the blocks ahead of it on that lane in the
 * sender's order (higher priority, or as high and asked before; none once it has started) and what is left of it, at
 * the lane's rate, and a block's time more while the holder still fetches the piece. Infinity on a lane that no
 * longer owes it, is stuck or closed, or has sent nothing for SILENT_FRAMES frames' time and a round trip since it
 * could (`clock`). */
export function remaining(a: Asked, p: Pending, b: number, now: number): number {
	const own = a.lane.owed.get(blockKey(p.r, p.i, b)), from = clock(a, p, b);
	if (!own || a.lane.stuck || a.lane.link.closed) return Infinity;
	const rate = a.n.laneRate(a.lane), recent = a.n.recent?.(a.lane, now) ?? null;
	if (from !== null && (now - Math.max(a.lane.last, from)) / 1000 > SILENT_FRAMES * FRAME / rate + rtt(a.lane)) return Infinity;
	let ahead = 0, before = true;
	if (!started(p, b)) for (const o of a.lane.owed.values()) {
		if (o === own) before = false;
		else if (o.p > own.p || (o.p === own.p && before)) ahead += BLOCK;
	}
	// At what the lane delivered lately, once it has owed long enough to tell; nothing lately: it doesn't come.
	return (ahead + p.missing[b] * FRAME + (from === null ? BLOCK : 0)) / (recent ?? rate);
}

/** Seconds of silence after which a lane that owes has stopped: SILENT_FRAMES frames' time at its rate and a round trip. */
const silence = (n: Neighbour, l: Lane) => SILENT_FRAMES * FRAME / n.laneRate(l) + rtt(l);
/** Whether a lane that owes has locked up while its holder still sends: nothing from it for its `silence`, and a needed
 * frame on another of the holder's lanes after that. An association recovering from a loss (a burst into a full queue
 * at the start, then retransmission timeouts) sends nothing for seconds; a sender holding every lane for another's
 * extra critical block leaves them all quiet. */
export function locked(n: Neighbour, l: Lane, now: number): boolean {
	if (!l.owed.size) return false;
	const quiet = Math.max(l.last, l.since) + silence(n, l) * 1000;
	return now > quiet && n.lanes.some((o) => o !== l && o.last > quiet);
}
/** Whether a lane owes and has sent nothing for its `silence`: no lane to copy a block onto. */
const quiet = (n: Neighbour, l: Lane, now: number) => l.owed.size > 0 && now - Math.max(l.last, l.since) > silence(n, l) * 1000;

/** Whether an ask not yet arriving, due in `current` seconds, moves to a holder that would bring it in `best` and a
 * round trip (`to`) for the ask to reach it: under MOVE of the time, and sooner by more than either holder's round
 * trip (I4; `from` is the current one's). */
export const moves = (current: number, best: number, from: number, to: number) =>
	best + to < MOVE * current && current - (best + to) > Math.max(from, to);

/** Whether a block is asked of one more holder (I5): its lane has gone silent, or it would come after its deadline
 * (`remaining` > `slack`, seconds from now) and the other holder would bring it within it, or clearly sooner (as
 * `moves`): so the last start block, and one the video already waits on, are hedged too. */
export const hedges = (silent: boolean, remaining: number, slack: number, other: number, rtt = 0) =>
	silent || (remaining > slack && other < Math.max(slack, MOVE * remaining - rtt));

/** What the scheduler's ticks need of the swarm. `due`: how long until the video plays a block, seconds; null while
 * it buffers to start (or without a bitrate), when the start buffer's own completion is the deadline. */
export interface Plan {
	pending: readonly Pending[];
	priority(p: Pending): Priority;
	holders(extraCritical: boolean): Holding[];
	ask(n: Neighbour, p: Pending, b: number, priority: Priority, lane?: Lane, why?: Why): void;
	due(p: Pending, b: number): number | null;
}

/** Whether an ask's lane has sent nothing it needed for HEDGE_MS since it could send it (`clock`). */
const silentFor = (a: Asked, p: Pending, b: number, now: number) => {
	const from = clock(a, p, b);
	return from !== null && now - Math.max(from, a.lane.last) >= HEDGE_MS;
};

/** Soon, critical and extra critical asks that haven't started arriving move to a holder that has the piece and would
 * bring them sooner (`moves`): dropped where they were, asked there. Else, off a lane that has locked up (stuck, or
 * slow against its siblings), to the holder's lane that would bring them soonest, if that is clearly sooner: what waits
 * behind a send that can't go would wait as long. (Not between lanes that deliver: a block not yet arriving may be
 * wholly in flight, and would come twice.) A block moves at most MAX_MOVES times. */
export function reroute(plan: Plan, now: number): void {
	const all = plan.holders(false), any = plan.holders(true);
	for (const p of plan.pending) {
		const priority = plan.priority(p), hs = priority === EXTRA_CRITICAL ? any : all;
		if (priority < SOON) continue;
		for (let b = 0; b < p.missing.length; b++) {
			const asked = p.asked[b];
			if (!p.missing[b] || !asked.length || p.moved[b] >= MAX_MOVES || started(p, b)) continue;
			const current = Math.min(...asked.map((a) => remaining(a, p, b, now)));
			const best = choose(p.r, p.i, hs, priority, (h) => !h.has(p.r, p.i, b) || asked.some((a) => a.n === h.n) || (!!h.source && priority < EXTRA_CRITICAL), { b }); // the source only for what the video waits on: else each viewer's block fetched of another comes to it (swarm.ts defers)
			if (best && moves(current, cost(best, p.r, p.i, priority, contested(p.r, p.i, hs, priority, { b }), { b }), rtt(asked[0].lane), rttOf(best.n))) {
				for (const n of new Set(asked.map((a) => a.n))) n.drop(p.r, p.i, b);
				p.asked[b] = [];
				p.moved[b]++;
				plan.ask(best.n, p, b, priority, undefined, 'reroute');
				continue;
			}
			const a = asked.length === 1 ? asked[0] : undefined;
			if (!a || !(a.lane.stuck || a.n.slow(a.lane))) continue;
			const lane = a.n.best(priority, (l) => l === a.lane);
			if (!lane || !moves(current, a.n.eta(lane, priority), rtt(a.lane), rtt(lane))) continue;
			a.n.drop(p.r, p.i, b);
			p.asked[b] = [];
			p.moved[b]++;
			plan.ask(a.n, p, b, priority, lane, 'move');
		}
	}
}

/** An extra critical or critical block is asked of one more holder that has the piece (else on another of its lane's
 * neighbour's lanes) when its lane has sent nothing for HEDGE_MS since it could (`clock`), or by `hedges` against its
 * deadline; while buffering to start, when the other would bring it clearly sooner (`moves`).
 * Only one more, unless that one's lane goes silent or stuck too. */
export function hedge(plan: Plan, now: number): void {
	const all = plan.holders(false), any = plan.holders(true);
	type Due = { p: Pending; b: number; priority: Priority; at: number };
	const due: Due[] = [];
	for (const p of plan.pending) {
		const priority = plan.priority(p);
		if (priority >= CRITICAL) for (let b = 0; b < p.missing.length; b++)
			if (p.missing[b] && p.asked[b].length) due.push({ p, b, priority, at: Math.min(...p.asked[b].map((a) => remaining(a, p, b, now))) });
	}
	for (const d of due) {
		const { p, b, priority } = d, asked = p.asked[b], a = asked.at(-1)!;
		const silent = silentFor(a, p, b, now);
		if (asked.length > 1 && !silent && !a.lane.stuck) continue;
		const hs = priority === EXTRA_CRITICAL ? any : all;
		const other = choose(p.r, p.i, hs, priority, (h) => !h.has(p.r, p.i, b) || asked.some((x) => x.n === h.n) || (!!h.source && priority < EXTRA_CRITICAL), { b });
		// Another lane of the same holder shares its uplink: a copy there only helps when this lane has locked up (stuck,
		// slow against its siblings, or silent while they deliver), not when it is merely quiet: the sender may be holding
		// it for another's extra critical block.
		const lane = other || !(a.lane.stuck || a.n.slow(a.lane) || (silent && locked(a.n, a.lane, now))) ? undefined :
			a.n.best(priority, (l) => asked.some((x) => x.lane === l) || quiet(a.n, l, now)) ?? undefined;
		const eta = other ? cost(other, p.r, p.i, priority, contested(p.r, p.i, hs, priority, { b }), { b }) : lane ? a.n.eta(lane, priority) : Infinity;
		// Playing, against the block's deadline; buffering to start, a start block is to come as soon as any holder could
		// bring it: a copy where it would come clearly sooner (as moves).
		const deadline = plan.due(p, b);
		if (eta === Infinity || !(deadline === null ? moves(d.at, eta, rtt(a.lane), other ? rttOf(other.n) : rtt(a.lane)) : hedges(silent, d.at, deadline, eta, rtt(a.lane)))) continue;
		if (other) plan.ask(other.n, p, b, priority, undefined, 'hedge');
		else plan.ask(a.n, p, b, priority, lane, 'hedge-lane');
	}
}
