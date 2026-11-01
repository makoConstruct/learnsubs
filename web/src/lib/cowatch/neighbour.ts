import { t } from '../i18n/index.svelte';
import { BLOCK, blockKey, MAX_LANES, message, pack, PIECE, unbitmap, type Hello, type Msg } from './protocol';
import { CRITICAL, LATER, EXTRA_CRITICAL, SOON, type Priority } from './picker';
import { arrive, measure, meter, young, type Meter } from './rates';
import { Pacer, PACE_RTT_MS, REPORT_MS, tuning } from './pace';
import { prior as fallback } from './scheduler';
import { CHANNEL, DIAL_MS, Link, type FrameView } from './transport';
import { ConnectionError, failure, FRAME, type SignalBody } from './webrtc';

/** One neighbour in the mesh: the peer connections ("lanes") to it, what it has, and the blocks it has asked this peer
 * for. Every link is symmetric: a neighbour asks this peer for blocks and this peer asks it, on the same lanes.
 *
 * Each lane is its own SCTP association with its own congestion window: a single one collapses on a lossy or long path
 * (after a loss it can send almost nothing for seconds). The first lane is the link the neighbour was met on, ordered,
 * and carries the control messages; the side that dialled opens further, unordered lanes, signalled over the first,
 * as many as both ends allow (lanesFor), all at once.
 * The swarm decides what to ask for; a Neighbour picks the lane, and serves what it is asked in priority order. */

export { MAX_LANES } from './protocol';
/** Lanes a peer keeps in all, over every neighbour, both ways: lanes are for loss on one path, and a peer with many
 * neighbours already has many associations. Each of them, sending, overflows the queue on the uplink they share: at 56
 * of them, 5 % of packets were lost, its upload half used. */
export const LANE_BUDGET = 14;
const MIN_LANES = 2;
/** The lanes a peer allows each of its `neighbours`: an even share of LANE_BUDGET, MIN_LANES to MAX_LANES (7 each of 2, 2 each from 5). */
export const lanesFor = (neighbours: number) => Math.min(MAX_LANES, Math.max(MIN_LANES, Math.floor(LANE_BUDGET / Math.max(1, neighbours))));
const LANE_S = 1; // a lane is kept this many seconds of what it delivers asked for
const MIN_ASKED = Math.max(1, PIECE / BLOCK / 2), MAX_ASKED = 64; // ... in blocks
const NEIGHBOUR_S = 1, MIN_OWED = Math.max(2, PIECE / BLOCK); // a neighbour is kept this many seconds of what all its lanes deliver asked for, at each priority and above, and at least this many blocks
const SLOW = 4; // a lane delivering under 1/SLOW of its siblings' median takes only asks nothing waits for ...
const PROBE_MS = 1000; // ... and one other, once it has owed nothing for this long (probe)
export const STUCK_MS = 2500; // a lane that owes and has sent nothing for this long is left out of asks, as is one ...
const STUCK_BLOCKS = 4; // ... whose oldest owed extra critical or critical block has waited this many blocks' time at its rate
// A further lane silent this long while it owes an extra critical or critical block (a sender serves those first; one
// asked below may wait its turn behind others' for as long as they last), and three frames' time at its share of what
// the neighbour delivers, while another of its lanes has delivered since: its association is stuck. It is closed and
// opened afresh, one a neighbour at most this often.
const LANE_STALL_MS = 5000, STALL_FRAMES = 3;
// Nothing at all from a neighbour, frames or messages, this long while it owes: it is given up on. Quiet PING_QUIET_MS
// while it owes, it is pinged, once a PING_MS at most: a sender withholding this peer's frames still answers at once.
// A first lane whose association is stuck sending is left to room()'s 30 s (transport.ts): on a thin uplink one can be
// silent past 20 s in retransmission backoff and come back (S6: given up on at 10 s, then 20 s, it dropped 4-15
// neighbours in an uneven run, where room() dropped 0-2).
const NEIGHBOUR_STALL_MS = 10_000, PING_MS = 1000, PING_QUIET_MS = 2000;
const HISTORY_MS = 30_000; // what the neighbour delivered is kept this far back
const RECENT_MS = 2000; // a lane owing this long is judged by what it delivered over this long (recent)
const RX_MS = 3000; // what a neighbour said it received is taken as current this long (it says so every second)
const NOTHING = 1e-3; // B/s: what a neighbour whose lanes brought nothing over RECENT_MS is taken to deliver (rate)
const REOPEN_MS = 1000; // a further lane that closed is opened again after this
const REFUSED_MS = 10_000; // after the other end refused a lane for want of room, no more are asked for this long
const WAIT_MS = 100; // a block that can wait looks again this often for extra critical ones elsewhere to finish
const RTT_REFRESH_MS = 5000; // one of its lanes' round trips is measured again this often, in turn, from when it was adopted

type Ask = Link['asks'][number];

const rid = () => Math.random().toString(36).slice(2, 10);
/** This page's tab is hidden (its timers come once a second). */
const hiddenTab = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/** A block asked for on a lane and not yet arrived: when it was asked, and at what priority. */
export type Owing = { at: number; p: Priority };
/** A lane as the asking side sees it. `owed`: blocks asked for on it and not yet arrived, oldest first. `last`: when a
 * frame last came; `since`: when it last began to owe. Its meter: what it has delivered here, and how fast. */
export type Lane = { link: Link; owed: Map<string, Owing>; last: number; since: number; stuck: boolean; window: [number, number][] } & Meter;

/** How long a lane's oldest owed extra critical or critical block may wait before the lane counts as stuck: a few
 * blocks' time at what it delivers (its rate, or its share of its holder's prior). */
export const stuckAfter = (rate: number) => rate > 0 ? Math.max(STUCK_MS, STUCK_BLOCKS * BLOCK / rate * 1000) : Infinity;

/** A block owed goes up to priority `p`; one now extra critical or critical, which the sender serves first, is timed from
 * now. */
function raise(o: Owing, p: Priority, now: number) {
	if (o.p < CRITICAL && p >= CRITICAL) o.at = now;
	o.p = Math.max(o.p, p) as Priority;
}

/** A block this peer was asked for, of a piece no neighbour can now bring it: the asker is told `none`. */
export class Unavailable extends Error {}

/** What a Neighbour needs of the swarm. `nudge`: wake every neighbour's waiting sends (each one's `nudge()`). */
export interface NeighbourHost {
	/** `relay`: as the neighbour's first link asked for the session's relays. */
	connect(remote: string, id: string, role: 'offerer' | 'answerer', publish: (s: SignalBody) => Promise<unknown>, relay: boolean): Promise<Link>;
	/** A frame came: false if it was one already had (a duplicate). */
	frame(n: Neighbour, lane: Lane, b: ArrayBuffer): boolean | void;
	message(n: Neighbour, m: Msg): void;
	/** Block `b` of a piece, for the neighbour `to`. */
	/** Block `b` of a piece, for the neighbour `to`, to send frame by frame: at once from what this peer holds, or as
	 * its frames come on a piece this peer is fetching itself (fetching it again if it no longer holds it). Unavailable
	 * if nobody can bring it. */
	view(r: number, i: number, b: number, extraCritical: boolean, to: Neighbour): Promise<FrameView>;
	/** Whether frame `f` of block `b` of a piece can go at once, without looking it up. */
	ready(r: number, i: number, b: number, f: number): boolean;
	/** How many viewers other than `to` this peer has begun sending this block to, if it counts (the source): it serves
	 * the blocks with the fewest first. `giving` notes one begun. */
	copies(r: number, i: number, b: number, to: string): number;
	giving(r: number, i: number, b: number, to: string): void;
	/** The neighbour has a piece or block it didn't: it can be asked for it now. */
	heard(): void;
	/** The neighbour said, on `lane`, it can't send this block: nobody can bring it the piece. */
	none(n: Neighbour, lane: Lane, r: number, i: number, b: number): void;
	/** What the neighbour has, fetches, or asks of this peer changed for these pieces. */
	changed(pieces: readonly [number, number][]): void;
	/** Whether another link should send first, before `link` sends a block of priority `p`. */
	outranked(link: Link, p: number, ask?: Ask): boolean;
	/** Whether `link` may send a frame of priority `p` now, as this uplink is shared among the neighbours (share.ts). */
	fair(link: Link, p: number): boolean;
	nudge(): void;
	onclose(n: Neighbour): void;
	/** A further lane was closed as stuck, or the neighbour given up on: counted. */
	stalled(what: 'lane' | 'neighbour'): void;
	/** A neighbour went for a failure in transfer: given up on here as silent (`by`: 'here'), or by the other end, or
	 * failing otherwise ('there'). `state`: its lanes as they were then (a diagnostic for the bench). */
	lost(by: 'here' | 'there', state: Record<string, unknown>): void;
}

/** The frame of its block an ask sends next: from the start, or (a second copy) from the end. */
export const nextFrame = (a: { e?: boolean; sent?: number }, frames: number) => (a.e ? frames - 1 - (a.sent ?? 0) : a.sent ?? 0);

export class Neighbour {
	/** When it became a neighbour. */
	readonly adopted = performance.now();
	/** Open lanes; the first is `link`. */
	lanes: Lane[] = [];
	/** What it last said of its NAT and upload (what it can forward, `min` if only a lower bound: hello, then its rate
	 * messages), whether it has the file, and whether it takes cards. */
	info: Pick<Hello, 'nat' | 'capacity' | 'min' | 'spare' | 'source' | 'cards'>;
	private sizes: [number, number];
	private bits: Uint8Array[]; // per resource: the pieces it has, bit i of byte i >> 3
	private fetchingNow = new Map<string, number>(); // the pieces it is fetching, and since when
	private partial = new Map<string, number>(); // of pieces it is fetching, the blocks it has (bit b), from its blocks ...
	private blocked = new Map<string, number>(); // ... and since when, by block
	private had = new Map<string, number>(); // when it said it had each piece it didn't have at hello
	private further = new Map<string, Link>(); // lanes besides the first, opening or open, by lane id
	private own: number; // lanes this peer allows a neighbour (lanesFor its neighbours)
	private told: number; // ... as it last told this one, if this one dialled it
	private remote: number; // lanes the other end allows
	private opening = 0; // further lanes this side is making, not yet connected
	private retiring = new Set<Link>(); // further lanes beyond what both ends allow: closed once they owe and send nothing
	private stalled = new Set<Link>(); // further lanes closed for silence: opened again at once
	private stallAt = -Infinity; // ... when one last was
	private heard = performance.now(); // when anything (a frame or a message) last came on any lane
	private pinged = -Infinity;
	private received = 0; // bytes of frames it needed, over every lane ...
	private history: [number, number][] = []; // ... at each tick, HISTORY_MS back
	private reopenAt = 0; // a further lane that closed is opened again from then
	private failed = 0; // further lanes that closed before they opened: at 2 × MAX_LANES it stops, in case the path refuses them
	private refused = new Set<string>(); // further lanes the other end had no room for
	private cancelled = new Set<string>(); // further lanes the other end let go of before this side had made them ...
	private dropping = new Set<string>(); // ... or that the other end closed: it needn't be told
	private refusedAt = -Infinity; // ... when it last refused one, and how many lanes it had then
	private refusedWidth = MAX_LANES;
	private nudges: (() => void)[] = [];
	private closed = false;
	private gaveUp = false; // this side gave up on it (tick): its first lane's close isn't logged again
	private prior = fallback(0, 0); // what it is taken to deliver here, B/s, until its lanes are measured
	private owing: number[] | null = null; // owedBytes by priority, until what it owes changes
	private measured = 0; // the RTT_REFRESH_MS since adoption in which a lane's round trip was last measured
	private received2 = { rx: 0, at: -Infinity }; // what it said it received over its last 2 s, and when
	/** What this peer writes to it, kept to what the path carries (pace.ts): with `got` reports from it, if both say so. */
	readonly pacer = new Pacer();
	private paced: boolean;
	private hidden = false; // its tab was hidden at its last paced send
	private reports: ReturnType<typeof setInterval> | undefined; // this peer's `got` reports to it, if it takes them
	private reported = 0; // ... the bytes the last said, and when it went
	private reportedAt = -Infinity;
	private turn = 0; // ... and which lane, of those with the least queued, the next goes on
	private bytesIn = 0; // bytes of frames received from it, over every lane

	/** `hello`: the neighbour's; `dialled`: this side dialled it, so opens the further lanes. `own`: the lanes this peer
	 * allows a neighbour, and `told`, what its hello said. A hello whose bitmaps don't fit its sizes is a failure. */
	constructor(readonly id: string, readonly link: Link, hello: Hello, readonly dialled: boolean, private host: NeighbourHost, own = MAX_LANES, told = own) {
		this.own = own;
		this.told = told;
		this.remote = hello.lanes;
		this.info = { nat: hello.nat, capacity: hello.capacity, ...(hello.min && { min: true as const }), spare: hello.spare, source: hello.source,
			...(hello.cards && { cards: true as const }) };
		this.sizes = hello.sizes;
		this.bits = hello.have.map((b, r) => unbitmap(b, this.count(r)));
		this.lanes.push(this.attach(link));
		this.paced = tuning.pace && hello.got === true;
		if (hello.got) this.reports = setInterval(() => this.report(), REPORT_MS);
		const cleanup = link.onclose;
		link.onclose = () => {
			cleanup();
			clearInterval(this.reports);
			if (link.problem?.stage === 'transfer' && !this.closed && !this.gaveUp) this.host.lost('there', { ...this.state(performance.now()), problem: link.problem.message });
			this.closed = true;
			for (const l of [...this.further.values(), ...this.lanes.map((l) => l.link)]) l.close();
			this.lanes = [];
			this.nudge();
			this.host.onclose(this);
		};
		link.setStage('transfer');
		this.allow(own);
	}

	private count(r: number) { return Math.ceil(this.sizes[r] / PIECE); }

	has(r: number, i: number): boolean {
		return i >= 0 && i < this.count(r) && !!(this.bits[r][i >> 3] & (1 << (i & 7)));
	}
	fetching(r: number, i: number): boolean { return this.fetchingNow.has(`${r}:${i}`); }
	/** Since when it has said it fetches a piece (NaN if it doesn't). */
	fetchingSince(r: number, i: number): number { return this.fetchingNow.get(`${r}:${i}`) ?? NaN; }
	/** It has block `b` of a piece it is still fetching (its blocks message): asked for it, it sends it at once. */
	hasBlock(r: number, i: number, b: number): boolean { return !!((this.partial.get(`${r}:${i}`) ?? 0) & (1 << b)); }
	/** When it said it had a piece (0 if it had it at hello): an ask made while it fetched it can come from then on. */
	hadSince(r: number, i: number): number { return this.had.get(`${r}:${i}`) ?? 0; }
	private forgetBlocks(key: string) {
		this.partial.delete(key);
		for (let b = 0; b < PIECE / BLOCK; b++) this.blocked.delete(`${key}:${b}`);
	}
	/** When it said it had block `b` of a piece it fetches (0 if not known). */
	private blockSince(r: number, i: number, b: number): number { return this.blocked.get(`${r}:${i}:${b}`) ?? 0; }

	/** Pieces it now has, everything it is fetching now, or blocks it has of pieces it fetches. The host hears which
	 * pieces changed. A piece it no longer fetches or now has forgets its blocks. */
	learn(m: { t: 'have' | 'fetching'; pieces: [number, number][] } | { t: 'blocks'; blocks: [number, number, number][] }): void {
		const changed: [number, number][] = [];
		if (m.t === 'blocks') {
			for (const [r, i, b] of m.blocks) {
				const key = `${r}:${i}`;
				if (i >= this.count(r) || this.has(r, i) || i * PIECE + b * BLOCK >= this.sizes[r]) continue;
				this.partial.set(key, (this.partial.get(key) ?? 0) | (1 << b));
				if (!this.blocked.has(`${key}:${b}`)) this.blocked.set(`${key}:${b}`, performance.now());
				changed.push([r, i]);
			}
		} else if (m.t === 'fetching') {
			const ok = m.pieces.filter(([r, i]) => i < this.count(r)), now = performance.now(), next = new Map<string, number>();
			for (const [r, i] of ok) next.set(`${r}:${i}`, this.fetchingNow.get(`${r}:${i}`) ?? now);
			for (const key of this.fetchingNow.keys()) if (!next.has(key)) {
				changed.push(key.split(':').map(Number) as [number, number]);
				this.forgetBlocks(key);
			}
			for (const [r, i] of ok) if (!this.fetchingNow.has(`${r}:${i}`)) changed.push([r, i]);
			this.fetchingNow = next;
		} else for (const [r, i] of m.pieces.filter(([r, i]) => i < this.count(r))) {
			const was = this.has(r, i);
			if (!was) this.had.set(`${r}:${i}`, performance.now());
			this.bits[r][i >> 3] |= 1 << (i & 7);
			this.forgetBlocks(`${r}:${i}`);
			if (this.fetchingNow.delete(`${r}:${i}`) || !was) changed.push([r, i]);
		}
		if (changed.length) this.host.changed(changed);
		if (m.t !== 'fetching') this.host.heard();
	}

	/** Lanes that can take asks: open and not stuck. */
	private usable(): Lane[] { return this.lanes.filter((l) => !l.link.closed && !l.stuck && !this.retiring.has(l.link)); }
	/** Blocks a lane is kept asked for, what it delivers in LANE_S, less those it owes. A young lane is kept MIN_ASKED:
	 * a first estimate deepens one association's queue at once, and a single association sending flat out collapses
	 * (on loopback, a 4 MiB start took 2.5 s instead of 0.2 s); the deployed tree's 1 s windows grew it that slowly. */
	private space(l: Lane, p?: Priority): number {
		const rate = young(l, performance.now()) ? 0 : l.rate;
		return Math.min(MAX_ASKED, Math.max(MIN_ASKED, Math.ceil(rate * LANE_S / BLOCK))) - this.ahead(l, p ?? 0);
	}
	/** Blocks a lane owes at priority `p` or above: those the sender serves before a block asked at `p`. */
	private ahead(l: Lane, p: Priority): number {
		let k = 0;
		for (const o of l.owed.values()) if (o.p >= p) k++;
		return k;
	}
	/** Whether a lane delivers far less than its siblings: measured (not young), under 1/SLOW of the median measured
	 * rate of the neighbour's usable lanes. An association can lock up on a shared, full bottleneck (it lost a burst, and
	 * its retransmissions keep finding the queue full while the others keep it full) and trickle for many seconds, too
	 * slowly to look stuck. */
	slow(l: Lane, now = performance.now()): boolean {
		if (young(l, now)) return false;
		const rates = this.usable().filter((o) => !young(o, now)).map((o) => o.rate).sort((a, b) => a - b);
		return rates.length >= 2 && l.rate * SLOW < rates[rates.length >> 1];
	}
	/** The usable lanes that take an ask at priority `p`: a slow lane only the lowest (LATER) ones, which nothing waits
	 * for; what it delivers of them measures it again. */
	private fit(p: Priority): Lane[] {
		const now = performance.now(), pool = this.usable();
		return p === LATER ? pool : pool.filter((l) => !this.slow(l, now) || this.probe(l, now));
	}
	/** A slow lane that owes nothing and has been idle PROBE_MS takes one ask of any priority, and is measured again from
	 * what it delivers: while buffering to start there are no later asks, and it could never return otherwise. */
	private probe(l: Lane, now: number): boolean {
		return l.owed.size === 0 && now - Math.max(l.last, l.since) >= PROBE_MS && this.slow(l, now);
	}
	/** Blocks it can be asked for now at priority `p`, over the lanes that take them. An extra critical block is served
	 * before anything else a lane owes, so only the extra critical ones count against its room; it goes to a slow lane too
	 * when no other is left. */
	room(p: Priority = CRITICAL): number {
		const pool = p === EXTRA_CRITICAL && !this.fit(p).length ? this.usable() : this.fit(p), now = performance.now();
		const lanes = pool.reduce((n, l) => n + (p !== LATER && this.slow(l, now) ? 1 : Math.max(0, this.space(l, p))), 0);
		// What is asked of it waits its turn at its sender: past what it delivers in a moment, the ask only holds the block
		// back from whoever gets it first.
		return Math.min(lanes, Math.max(MIN_OWED, Math.ceil(this.rate() * NEIGHBOUR_S / BLOCK)) - this.owedBytes(p) / BLOCK);
	}
	/** What a lane delivered over the last RECENT_MS, B/s, once it has owed that long (on a thin lane frames come
	 * seconds apart, and its moving average follows the last of them); null before. */
	recent(l: Lane, now = performance.now()): number | null {
		const w = l.window[0];
		if (!l.owed.size || now - l.since < RECENT_MS || !w || now - w[0] < RECENT_MS - 250) return null;
		return (l.got - w[1]) / (now - w[0]) * 1000;
	}
	/** What its usable lanes deliver here, B/s (0 until measured): each at what it delivered lately once it has owed
	 * RECENT_MS (recent), as the time left of a block on it is judged (scheduler remaining), else its moving average.
	 * Measured to bring nothing lately (recent 0), and nothing from the rest: NOTHING, so that what it is asked doesn't
	 * come (eec), as remaining() has it, not the prior an unmeasured one is taken at. */
	rate(): number { return this.nothing(this.usable().reduce((n, l) => n + (this.recent(l) ?? l.rate), 0)); }
	private nothing(rate: number): number { return rate > 0 || !this.usable().some((l) => this.recent(l) === 0) ? rate : NOTHING; }
	/** Bytes asked of it at priority `p` or above that haven't come. */
	owedBytes(p: Priority = 0): number {
		if (!this.owing) {
			const k = [0, 0, 0, 0];
			for (const l of this.lanes) for (const o of l.owed.values()) k[o.p]++;
			for (let q = 2; q >= 0; q--) k[q] += k[q + 1];
			this.owing = k.map((n) => n * BLOCK);
		}
		return this.owing[p];
	}
	/** Lanes besides the first, opening or open. */
	get furtherLanes(): number { return this.further.size; }
	/** What it said it received over its last 2 s while buffering to start, B/s; null if it hasn't said so lately. */
	rx(now = performance.now()): number | null { return now - this.received2.at <= RX_MS ? this.received2.rx : null; }
	/** Its fastest usable lane's rate (laneRate): a lone block comes on one lane. */
	fastest(): number { return this.nothing(this.usable().reduce((n, l) => Math.max(n, this.recent(l) ?? this.laneRate(l)), 0)); }
	/** What a lane delivers here, B/s: as measured; else what its measured siblings deliver (the median: they share its
	 * path), else its share of the neighbour's prior. */
	laneRate(l: Lane): number {
		if (l.rate) return l.rate;
		const rates = this.usable().map((o) => o.rate).filter((r) => r > 0).sort((a, b) => a - b);
		return rates.length ? rates[rates.length >> 1] : this.prior / Math.max(1, this.lanes.length);
	}

	/** When a lane would deliver one more block asked at priority `p`, seconds: what it owes at `p` or above (the sender
	 * serves those first) and the block, at its rate. */
	eta(l: Lane, p: Priority): number {
		return (this.ahead(l, p) + 1) * BLOCK / this.laneRate(l);
	}
	/** The lane to ask a block at priority `p` of, of those that take it and aren't `except`: the one that would bring
	 * it soonest (of two as soon, the one with more room), with room if any has; null if none. */
	best(p: Priority, except: (l: Lane) => boolean = () => false): Lane | null {
		const pool = this.fit(p).filter((l) => !except(l) && (p === LATER || !this.slow(l)));
		const roomy = pool.filter((l) => this.space(l, p) > 0);
		const from = roomy.length ? roomy : pool;
		const better = (c: Lane, a: Lane) => { const x = this.eta(c, p), y = this.eta(a, p); return x < y || (x === y && this.space(c, p) > this.space(a, p)); };
		return from.length ? from.reduce((a, c) => (better(c, a) ? c : a)) : null;
	}

	/** Ask for a block on `lane`: by default the best one for it. Null, and nothing asked, if there is none (or `lane`
	 * has closed). `start`: asked while buffering to start; `back`: a second copy, sent last frame first; `probe`: a
	 * first ask (or a re-ask), which may go to a slow lane to measure it again. */
	ask(r: number, i: number, b: number, p: Priority, lane?: Lane, o: { start?: boolean; back?: boolean; probe?: boolean } = {}): Lane | null {
		if (!lane) {
			// A slow lane idle PROBE_MS takes one first ask below extra critical, to measure it again; reroutes, moves and
			// hedges (best, by eta) and extra critical asks don't go to one.
			const now = performance.now(), probe = o.probe && p !== LATER && p < EXTRA_CRITICAL ? this.usable().find((l) => this.probe(l, now)) : undefined;
			const best = probe ?? this.best(p) ?? this.best(LATER); // an extra critical ask goes even if only a slow lane is left
			if (!best) return null;
			lane = best;
		} else if (lane.link.closed) return null;
		const now = performance.now(), key = blockKey(r, i, b), owing = lane.owed.get(key);
		if (!lane.owed.size) lane.since = now;
		if (owing) raise(owing, p, now);
		else lane.owed.set(key, { at: now, p });
		this.owing = null;
		try { lane.link.send({ t: 'req', r, i, b, p, ...(o.start && { s: true }), ...(o.back && { e: true }) }); }
		catch (e) { lane.link.fail(e instanceof ConnectionError ? e : failure('transfer', t('cowatch.failure.pieceRequest'), e)); }
		return lane;
	}
	/** It needn't send this block: tell the lanes that owe it (`only` that one). */
	drop(r: number, i: number, b: number, only?: Lane): void {
		const key = blockKey(r, i, b);
		this.owing = null;
		for (const l of only ? [only] : this.lanes) {
			if (!l.owed.delete(key) || l.link.closed) continue;
			try { l.link.send({ t: 'drop', r, i, b }); } catch { /* it's going anyway */ }
		}
	}

	/** A block asked for is wanted at a higher priority: tell the lanes that owe it, which raise it if it is still queued. */
	up(r: number, i: number, b: number, p: Priority): void {
		const key = blockKey(r, i, b);
		for (const l of this.lanes) {
			const owing = l.owed.get(key);
			if (!owing || l.link.closed) continue;
			raise(owing, p, performance.now());
			this.owing = null;
			try { l.link.send({ t: 'up', r, i, b, p }); } catch { /* it will be hedged */ }
		}
	}

	/** A message on the first lane; a failure there closes the neighbour. */
	send(m: Msg): void {
		try { if (m.t === 'pex') this.link.sendPacked(pack(m)); else this.link.send(m); }
		catch (e) { this.link.fail(e instanceof ConnectionError ? e : failure('transfer', t('cowatch.failure.sendMessageFail'), e)); }
	}

	/** The lanes this peer allows a neighbour changed (its neighbours did): one that dialled it is told; to one it
	 * dialled, lanes open or close to match (reconcile). */
	allow(own: number): void {
		this.own = own;
		if (!this.dialled && own !== this.told && !this.closed) {
			this.told = own;
			this.send({ t: 'allow', lanes: own });
		}
		this.reconcile(performance.now());
	}
	/** Lanes the dialling side keeps: what both ends allow; within REFUSED_MS of the other end refusing one, no more
	 * than it had then (each try is a peer connection). */
	private wanted(now: number): number {
		return Math.min(this.own, this.remote, now - this.refusedAt < REFUSED_MS ? this.refusedWidth : MAX_LANES);
	}
	/** The dialling side: the lanes missing open at once (but within REOPEN_MS of one closing, and not once
	 * 2 × MAX_LANES never opened); those beyond what is wanted, the idle and newest first, take no more asks, and close
	 * once they owe nothing and send nothing: never part way through a block, either way. */
	private reconcile(now: number): void {
		if (!this.dialled || this.closed) return;
		const want = this.wanted(now);
		let kept = 1 + this.further.size - this.retiring.size;
		for (const l of this.retiring) if (kept < want) { this.retiring.delete(l); kept++; void this.serve(l); } // wanted again: it serves on
		// Owes a block, or has begun one for the other end: closing it would cut that block off.
		const busy = (l: Link) => this.lanes.some((x) => x.link === l && x.owed.size > 0) || l.asks.some((a) => a.sent);
		if (kept > want) {
			const surplus = [...this.further.values()].reverse().filter((l) => !this.retiring.has(l)).sort((a, b) => Number(busy(a)) - Number(busy(b)));
			for (const l of surplus.slice(0, kept - want)) {
				this.retiring.add(l);
				// What the other end asked of it and it hasn't begun: asked elsewhere at once. What it has begun, it finishes.
				l.asks = l.asks.filter((a) => a.sent || (this.decline(l, a), false));
			}
		}
		for (const l of [...this.retiring]) if (!busy(l)) this.shut(l);
		if (now >= this.reopenAt && this.failed < 2 * MAX_LANES) for (let k = kept + this.opening; k < want; k++) void this.openLane();
	}

	/** Every TICK while it is open: measure the lanes; leave out those that owe and have sent nothing for STUCK_MS, or
	 * whose oldest owed extra critical or critical block has waited too long (until it comes, or they owe none: the sender
	 * serves those first, so what waits behind them doesn't count); close a further lane silent LANE_STALL_MS since it
	 * owed one, and the neighbour once all its lanes have been NEIGHBOUR_STALL_MS. `prior`: what the neighbour is taken
	 * to deliver here until its lanes are measured. */
	tick(now: number, prior = this.prior): void {
		this.prior = prior;
		this.owing = null;
		// One lane at a time, each neighbour on its own phase: not every association's stats at once.
		const slot = Math.floor((now - this.adopted) / RTT_REFRESH_MS);
		if (slot > this.measured && this.lanes.length) {
			this.measured = slot;
			void this.lanes[slot % this.lanes.length].link.refreshRtt();
		}
		this.sampleRtt();
		this.history.push([now, this.received]);
		for (const l of this.lanes) {
			l.window.push([now, l.got]);
			while (l.window.length > 1 && l.window[1][0] <= now - RECENT_MS) l.window.shift();
		}
		while (this.history.length > 1 && this.history[1][0] <= now - HISTORY_MS) this.history.shift();
		let owing = Infinity; // since when it has owed anything
		for (const lane of [...this.lanes]) {
			measure(lane, now, lane.owed.size > 0);
			const quiet = now - Math.max(lane.last, lane.since);
			// The oldest extra critical or critical block owed; and of those it has (the piece, or the block), since it could
			// send it: silence while it still fetches one itself means nothing yet (as scheduler.ts clock).
			let oldest = Infinity, ready = Infinity;
			for (const [key, o] of lane.owed) if (o.p >= CRITICAL) {
				oldest = Math.min(oldest, o.at);
				const [r, i, b] = key.split(':').map(Number);
				ready = Math.min(ready, this.has(r, i) ? Math.max(o.at, this.hadSince(r, i)) : this.hasBlock(r, i, b) ? Math.max(o.at, this.blockSince(r, i, b)) : Infinity);
			}
			if (lane.owed.size) owing = Math.min(owing, lane.since);
			if (!lane.owed.size) lane.stuck = false; // what it owed came another way: it may be asked again
			else lane.stuck = (quiet > STUCK_MS && this.ahead(lane, SOON) > 0) || now - oldest > stuckAfter(this.laneRate(lane)); // only later asks: they wait their turn at the sender
			if (lane.link !== this.link && ready < Infinity && this.locked(lane, Math.max(lane.last, ready), now)) {
				this.stallAt = now;
				this.host.stalled('lane');
				this.stalled.add(lane.link); // a fresh association, at once
				this.shut(lane.link);
			}
		}
		if (owing < Infinity && now - Math.max(this.heard, owing) > NEIGHBOUR_STALL_MS) {
			this.host.stalled('neighbour');
			this.host.lost('here', { ...this.state(now), heard: Math.round(now - this.heard), owing: Math.round(now - owing), pinged: Math.round(now - this.pinged) });
			this.gaveUp = true;
			return this.link.fail(failure('transfer', t('cowatch.failure.pieceStalled')));
		}
		if (owing < Infinity && now - this.heard >= PING_QUIET_MS && now - this.pinged >= PING_MS) {
			this.pinged = now;
			this.send({ t: 'ping' });
		}
		this.reconcile(now);
	}

	/** Its lanes as they are, for a diagnostic: the first lane's send state, and what every lane owes. */
	private state(now: number): Record<string, unknown> {
		const l = this.link, ms = (t: number) => (t ? Math.round(now - t) : null);
		return { id: this.id, first: { blocked: l.blocked, blockedFor: l.blocked ? ms(l.blockedSince) : null, buffered: l.dc?.bufferedAmount ?? null,
			sinceSent: ms(l.lastSent), sending: l.sending, asks: l.asks.length },
			lanes: this.lanes.map((x) => ({ first: x.link === l, owed: x.owed.size, sinceFrame: ms(x.last), stuck: x.stuck })) };
	}
	/** Whether a further lane silent since `from` has locked up (LANE_STALL_MS and STALL_FRAMES above), and no other has
	 * been closed for it lately. */
	private locked(lane: Lane, from: number, now: number): boolean {
		const silent = now - from;
		if (silent <= LANE_STALL_MS || now - this.stallAt < LANE_STALL_MS || !this.lanes.some((o) => o !== lane && o.last > from)) return false;
		const past = this.history.findLast(([t]) => t <= from) ?? this.history[0];
		const share = (this.received - past[1]) / ((now - past[0]) / 1000) / this.lanes.length; // B/s
		return share > 0 && silent > STALL_FRAMES * FRAME / share * 1000;
	}
	/** An ask on a lane it is shedding: the other end is told `none`, and asks again elsewhere. */
	private decline(l: Link, a: { r: number; i: number; b: number }): void {
		try { l.send({ t: 'none', r: a.r, i: a.i, b: a.b }); } catch { /* its close tells it */ }
	}
	/** A further lane closes: the other end is told as it does (extra), so it frees the lane's place before the offer
	 * of one opened afresh comes. */
	private shut(link: Link): void { link.close(); }

	/** Frames came since the last report, on a path long enough to pace: the bytes of them in all, on a lane with the
	 * least queued, in turn (the first's may be stuck behind a lost packet). Long enough as the sender's pacer has it:
	 * the least round trip its lanes' ICE checks measured, on both ends, so a queue's delay doesn't make a short path
	 * long at one end and not the other. */
	private report(now = performance.now()): void {
		this.sampleRtt();
		if (this.bytesIn === this.reported || !(this.pacer.rtt >= PACE_RTT_MS)) return;
		if (now - this.reportedAt < REPORT_MS / 2) return; // one went with a frame a moment ago (frameReport)
		const open = this.lanes.filter((l) => !l.link.closed);
		if (!open.length) return;
		const least = Math.min(...open.map((l) => l.link.dc?.bufferedAmount ?? 0));
		const ties = open.filter((l) => (l.link.dc?.bufferedAmount ?? 0) === least), lane = ties[this.turn++ % ties.length].link;
		this.reported = this.bytesIn;
		this.reportedAt = now;
		try { lane.send({ t: 'got', n: this.bytesIn, at: Math.round(now) }); } catch { /* its close tells */ }
	}
	/** A frame came: a report goes with it once REPORT_MS has passed since the last. A frame is a network event, on time
	 * in a hidden tab, where the timer (`reports`) comes once a second and would hold the sender's pacer to its floor;
	 * the timer is left for the frames that came after the last report, once they stop. */
	private frameReport(now: number): void {
		if (this.reports !== undefined && now - this.reportedAt >= REPORT_MS) this.report(now);
	}
	/** Each lane's latest ICE round trip, into the least (pacer.rtt). */
	private sampleRtt(): void { for (const l of this.lanes) this.pacer.rttSample(l.link.rtt); }

	/** Nothing asked of this peer is queued or being sent, on any lane. */
	idle(): boolean {
		return [this.link, ...this.further.values()].every((l) => !l.asks.length && !l.sending);
	}

	close(): void { this.link.close(); }

	/** Wake sends waiting for extra critical blocks elsewhere to finish. */
	nudge(): void { for (const n of this.nudges.splice(0)) n(); }
	/** A wait for a nudge, or `ms`; its timer goes once it is nudged (a hidden tab would otherwise gather them all to
	 * its next second). */
	private nudged(ms: number) {
		return new Promise<void>((res) => {
			const timer = setTimeout(done, ms);
			function done() { clearTimeout(timer); res(); }
			this.nudges.push(done);
		});
	}

	/** An ask, or a drop, on one of its lanes: queue it, or forget it, and serve that lane. */
	upload(lane: Link, m: Extract<Msg, { t: 'req' } | { t: 'drop' }>): void {
		const key = blockKey(m.r, m.i, m.b);
		if (m.t === 'drop') {
			const k = lane.asks.findIndex((a) => a.r === m.r && a.i === m.i && a.b === m.b);
			if (k >= 0) lane.asks.splice(k, 1);
			if (lane.sending === key) lane.dropped = key; // the rest of it isn't needed
			this.host.changed([[m.r, m.i]]);
			return;
		}
		if (m.i >= this.count(m.r) || m.i * PIECE + m.b * BLOCK >= this.sizes[m.r]) throw failure('transfer', t('cowatch.failure.pastEnd'));
		if (this.retiring.has(lane)) return this.decline(lane, m);
		const ask = lane.asks.find((a) => a.r === m.r && a.i === m.i && a.b === m.b);
		if (ask) { ask.p = Math.max(ask.p, m.p); if (m.s) ask.s = true; }
		else lane.asks.push({ r: m.r, i: m.i, b: m.b, p: m.p, ...(m.s && { s: true }), ...(m.e && { e: true }) });
		this.host.changed([[m.r, m.i]]);
		void this.serve(lane);
		this.host.nudge(); // an extra critical ask wakes sends that wait for extra critical ones elsewhere
	}

	/** An ask on a lane, being sent or not yet, goes up to `p`; one not asked is left as it is (never queued again). */
	private raise(lane: Link, m: Extract<Msg, { t: 'up' }>): void {
		const ask = lane.asks.find((a) => a.r === m.r && a.i === m.i && a.b === m.b);
		if (!ask || ask.p >= m.p) return;
		ask.p = m.p;
		this.host.nudge();
	}

	/** Frames in block `b` of a piece. */
	private frames(a: Ask): number { return Math.ceil(Math.min(BLOCK, this.sizes[a.r] - a.i * PIECE - a.b * BLOCK) / FRAME); }
	/** Whether the next frame of an ask can go now. */
	private servable(a: Ask): boolean {
		const f = nextFrame(a, this.frames(a));
		return a.view ? a.view.has(f) : this.host.ready(a.r, a.i, a.b, f);
	}
	/** An ask's block looked up; of one nobody can bring, the other end is told `none` and the ask goes. */
	private load(link: Link, a: Ask): Promise<void> {
		a.loading = true;
		return this.host.view(a.r, a.i, a.b, a.p === EXTRA_CRITICAL, this).then((v) => { a.view = v; }, (e: unknown) => {
			if (!(e instanceof Unavailable)) throw e;
			a.gone = true;
		}).finally(() => {
			a.loading = false;
			this.nudge(); // the lane looks again: its frames may be there, or come, now it watches them
		});
	}

	/** Send a lane what is asked of it, frame by frame (work-conserving): at each frame, the next of the highest-priority
	 * ask whose next frame is there (one begun first, else the fewest copies out, then the nearest in the film), so an ask waiting on this peer's own fetch of its block keeps
	 * its place and resumes as its frames come, while the others go meanwhile; it idles only while none of them has a
	 * frame to send. A frame waits while another link has one of higher priority it can send now (`outranked`). A block
	 * sent whole is told to the host (`gave`). */
	private async serve(link: Link) {
		if (link.serving) return;
		link.serving = true;
		const h = this.host;
		const done = (a: Ask) => {
			if (link.sending === blockKey(a.r, a.i, a.b)) link.sending = null;
			link.asks.splice(link.asks.indexOf(a), 1);
			h.changed([[a.r, a.i]]);
			h.nudge();
		};
		try {
			const fail = (e: unknown) => link.fail(e instanceof ConnectionError ? e : failure('transfer', t('cowatch.failure.pieceSend'), e));
			// Of the highest priority, one begun goes on before another begins: a block whole is one that can be sent on.
			const pick = (xs: Ask[]) => {
				const top = xs.reduce((m, x) => Math.max(m, x.p), 0), tier = xs.filter((x) => x.p === top), begun = tier.find((x) => x.sent);
				if (begun) return begun;
				const copies = (x: Ask) => h.copies(x.r, x.i, x.b, this.id), fewest = tier.reduce((m, x) => Math.min(m, copies(x)), Infinity), few = tier.filter((x) => copies(x) === fewest);
				return few.reduce((m, x) => (x.i < m.i ? x : m)); // the nearest in the film: it goes soonest
			};
			for (;;) {
				// Shedding, it finishes only what it has begun (reconcile).
				const asks = this.retiring.has(link) ? link.asks.filter((a) => a.sent) : link.asks;
				if (link.closed || this.closed || !asks.length) break;
				for (const a of [...asks]) if (a.gone) { this.decline(link, a); done(a); }
				// Blocks it doesn't hold: looked up now, so their frames are watched for as they come (or fetched again).
				for (const a of asks) if (!a.view && !a.loading && !this.servable(a)) void this.load(link, a).catch(fail);
				const ready = asks.filter((a) => !a.gone && this.servable(a));
				if (!ready.length) {
					link.sending = 'waiting';
					link.extraCriticalSince = 0;
					await Promise.race([this.nudged(WAIT_MS), ...asks.flatMap((a) => (a.view ? [a.view.next().catch(() => { a.gone = true; })] : []))]);
					continue;
				}
				// A held block not yet looked up (a read from disk, maybe) is looked up meanwhile, not waited for: others
				// with their bytes at hand go first.
				let a = pick(ready);
				if (!a.view) {
					if (!a.loading) void this.load(link, a).catch(fail);
					const loaded = ready.filter((x) => x.view);
					if (!loaded.length) {
						link.sending = 'waiting';
						await this.nudged(WAIT_MS);
						continue;
					}
					a = pick(loaded);
				}
				if (h.outranked(link, a.p, a)) {
					link.sending = 'waiting';
					await this.nudged(WAIT_MS);
					continue;
				}
				const view = a.view!;
				link.sending = blockKey(a.r, a.i, a.b); // from here: its next frame is on its way (waiting for room, maybe)
				await link.room();
				if (!link.asks.includes(a) || link.closed) continue; // dropped meanwhile
				if (!h.fair(link, a.p)) { // another neighbour's share of this tier goes first
					link.sending = 'waiting';
					await this.nudged(WAIT_MS);
					continue;
				}
				// Not while its tab is hidden: its timers come once a second there, and a paced send would wait for them (as
				// before pacing, then); afresh from starting once it is visible again. With wake, its sends are woken by
				// network events too, and it paces on, unless the neighbour's reports come late (pace.ts).
				const now = performance.now(), tab = hiddenTab();
				const hidden = tab && (!tuning.wake || (this.paced && this.pacer.late(now)));
				if (this.hidden && !hidden) this.pacer.restart();
				this.hidden = hidden;
				link.lean = this.paced && !hidden && this.pacer.active;
				const paced = this.paced && !hidden ? this.pacer.take(now, FRAME, tab) : 0;
				if (paced > 0) { // written at what the path carries (pace.ts)
					await this.nudged(Math.max(1, Math.ceil(paced)));
					continue;
				}
				const f = nextFrame(a, this.frames(a));
				if (!a.sent) h.giving(a.r, a.i, a.b, this.id);
				// Sending an extra critical block: since its first frame (others hold back for the first second of it, outranked).
				link.extraCriticalSince = a.p !== EXTRA_CRITICAL ? 0 : link.extraCriticalSince || performance.now();
				link.sendFrame(a.r, a.i, a.b * BLOCK + f * FRAME, view.bytes.subarray(f * FRAME, (f + 1) * FRAME));
				a.sent = (a.sent ?? 0) + 1;
				if (a.sent >= this.frames(a)) {
					link.extraCriticalSince = 0;
					done(a);
				}
			}
		} catch (e) {
			link.fail(e instanceof ConnectionError ? e : failure('transfer', t('cowatch.failure.pieceSend'), e));
		} finally {
			link.serving = false;
			link.sending = link.dropped = null;
			link.extraCriticalSince = 0;
		}
	}

	/** A lane's handlers: its frames go to the host, its messages where they belong. */
	private attach(link: Link): Lane {
		const now = performance.now();
		const lane: Lane = { link, owed: new Map(), last: now, since: now, stuck: false, window: [], ...meter() };
		link.onlow = () => { if (this.paced && tuning.wake) this.nudge(); }; // ... as is a lane's queue running low
		link.onbinary = (b) => {
			// Only a frame that was needed counts as the lane delivering: one that came twice is a send it no longer
			// waited for, trickling out of an association that may be locked up, while what it owes waits behind it.
			const now = performance.now(), busy = lane.owed.size > 0;
			this.heard = now;
			this.bytesIn += b.byteLength;
			this.frameReport(now);
			if (this.host.frame(this, lane, b) !== false) {
				this.received += b.byteLength;
				lane.last = now;
				arrive(lane, b.byteLength, now);
				measure(lane, now, busy);
			}
			this.owing = null; // the frame may have completed a block it owed
		};
		link.onjson = (v) => {
			const m = message(v);
			this.heard = performance.now();
			if (m.t === 'ping') return this.send({ t: 'pong' });
			if (m.t === 'got') {
				if (!this.paced) return;
				this.sampleRtt();
				this.pacer.got(m.n, m.at);
				if (tuning.wake) this.nudge(); // a send waiting for the pacer looks again: what came is a clock that isn't throttled
				return;
			}
			if (m.t === 'pong') return;
			if (m.t === 'rate') {
				this.info.capacity = m.capacity;
				if (m.min) this.info.min = true; else delete this.info.min;
				this.received2 = m.rx === undefined ? { rx: 0, at: -Infinity } : { rx: m.rx, at: this.heard };
				return;
			}
			if (m.t === 'lane') { if (link === this.link) void this.signal(m.lane, m.s); }
			else if (m.t === 'req' || m.t === 'drop') this.upload(link, m);
			else if (m.t === 'up') this.raise(link, m);
			else if (m.t === 'none') {
				lane.owed.delete(blockKey(m.r, m.i, m.b));
				this.owing = null;
				this.fetchingNow.delete(`${m.r}:${m.i}`);
				this.host.changed([[m.r, m.i]]);
				this.host.none(this, lane, m.r, m.i, m.b);
			}
			else if (m.t === 'have' || m.t === 'fetching' || m.t === 'blocks') this.learn(m);
			else if (m.t === 'allow') {
				this.remote = m.lanes;
				this.reconcile(performance.now());
			}
			else this.host.message(this, m);
		};
		return lane;
	}

	/** A further lane: handled like the first, and forgotten when it closes; the dialling side then opens another
	 * after REOPEN_MS (reconcile), unless it was surplus, or refused for want of room. */
	private extra(id: string, link: Link): Lane {
		const lane = this.attach(link);
		this.further.set(id, link);
		const cleanup = link.onclose;
		link.onclose = () => {
			cleanup();
			// However it closed (shed, stalled, failed), the other end is told on the first lane, which is ordered: it frees
			// the lane's place before the offer of one opened afresh comes. Not if it was the other end that closed it. One
			// that failed before it opened says so (error): a cancel of a lane never opened reads as no room for it.
			const opened = this.lanes.includes(lane), now = performance.now(), stalled = this.stalled.delete(link);
			const s: SignalBody = !opened && link.problem ? { k: 'error', stage: link.problem.stage } : { k: 'cancel' };
			if (!this.dropping.delete(id) && !this.link.closed) try { this.link.send({ t: 'lane', lane: id, s }); } catch { /* the close tells it */ }
			this.further.delete(id);
			this.lanes = this.lanes.filter((l) => l !== lane);
			this.owing = null;
			this.host.nudge();
			if (this.retiring.delete(link)) return;
			// Refused for want of room: it keeps the lanes it has, and asks for no more for a while.
			if (this.refused.delete(id)) {
				this.refusedAt = now;
				this.refusedWidth = 1 + this.further.size;
				return;
			}
			if (!opened) this.failed++;
			this.reopenAt = stalled ? 0 : now + REOPEN_MS;
		};
		return lane;
	}

	/** The dialling side: another lane, signalled over the first; not if one fewer are wanted by the time it can be. */
	private async openLane(): Promise<void> {
		const id = rid();
		let link: Link;
		this.opening++;
		try { link = await this.host.connect(this.link.remote, id, 'offerer', async (s) => this.link.send({ t: 'lane', lane: id, s }), this.link.relay); }
		catch {
			this.failed++;
			this.reopenAt = performance.now() + REOPEN_MS;
			return;
		} finally { this.opening--; }
		if (this.closed || 1 + this.further.size - this.retiring.size >= this.wanted(performance.now())) return link.close();
		const lane = this.extra(id, link);
		try {
			link.channel(link.pc.createDataChannel(CHANNEL, { ordered: false }));
			await link.describe('offer');
			await this.opened(lane);
		} catch (e) { link.fail(e instanceof ConnectionError ? e : failure(link.stage, t('cowatch.failure.attemptFailed'), e)); }
	}

	/** The accepting side: as many lanes in all as this peer allows a neighbour. */
	private async accept(id: string, sdp: string): Promise<void> {
		const link = await this.host.connect(this.link.remote, id, 'answerer', async (s) => this.link.send({ t: 'lane', lane: id, s }), this.link.relay);
		if (this.cancelled.delete(id)) return link.close();
		if (this.closed || this.further.has(id) || 1 + this.further.size >= this.own) {
			if (!this.closed && !this.further.has(id)) try { this.link.send({ t: 'lane', lane: id, s: { k: 'cancel' } }); } catch { /* it gives up on its own */ }
			return link.close();
		}
		const lane = this.extra(id, link);
		try {
			link.pc.ondatachannel = (e) => link.channel(e.channel);
			await link.description('offer', sdp);
			await link.describe('answer');
			await this.opened(lane);
		} catch (e) { link.fail(e instanceof ConnectionError ? e : failure('answer', t('cowatch.failure.offerAnswer'), e)); }
	}

	private async opened(lane: Lane) {
		await lane.link.ready(DIAL_MS.mesh);
		if (this.closed || lane.link.closed) return;
		lane.link.setStage('transfer');
		this.lanes.push(lane);
	}

	/** A further lane's negotiation, over the first. */
	private async signal(id: string, s: SignalBody) {
		const link = this.further.get(id);
		if (!link) {
			if (s.k === 'cancel' && !this.dialled) { // it let go of a lane this side is still making: it isn't taken
				this.cancelled.add(id);
				while (this.cancelled.size > 64) this.cancelled.delete(this.cancelled.values().next().value!);
			}
			if (s.k !== 'offer' || this.dialled || this.closed) return;
			if (1 + this.further.size < this.own) await this.accept(id, s.sdp).catch(() => {});
			else try { this.link.send({ t: 'lane', lane: id, s: { k: 'cancel' } }); } catch { /* it gives up on its own */ }
			return;
		}
		try {
			if (s.k === 'answer' && link.role === 'offerer' && !link.pc.remoteDescription) await link.description('answer', s.sdp);
			else if (s.k === 'ice') for (const c of s.candidates) await link.candidate(c);
			else if (s.k === 'cancel' || s.k === 'error') {
				if (s.k === 'cancel' && !this.lanes.some((l) => l.link === link)) this.refused.add(id); // never opened: no room there
				this.dropping.add(id);
				link.close();
			}
		} catch (e) { link.fail(e instanceof ConnectionError ? e : failure('answer', t('cowatch.failure.answerApply'), e)); }
	}
}
