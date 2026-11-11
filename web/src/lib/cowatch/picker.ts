/** Which blocks a mesh peer asks of whom: the order it wants pieces in, and the neighbour to ask for each. Pure, no
 * connections: the swarm feeds it what it knows and takes as many requests as it has room for. */

import { BLOCK, META, PIECE, VIDEO } from './protocol';

export const EXTRA_CRITICAL = 3; // a seek landed here or playback is stalled on it
export const CRITICAL = 2; // the next seconds of playback
export const SOON = 1; // a minute or so ahead
export const LATER = 0; // the rest, nearest stretches first, rarest first within each
export type Priority = 0 | 1 | 2 | 3;

const CRITICAL_S = 10;
const SOON_S = 60;
const SOON_MID_S = 120; // with under 30 s buffered
const SOON_MAX_S = 180; // with under 15 s buffered
const SOON_MIN = 32; // pieces
const CRITICAL_UNKNOWN = 4; // pieces, when the bitrate isn't known

/** How far ahead of the playhead, in pieces from the playhead's, is critical and soon. `bitrate` is bytes/s (0 if
 * unknown), `buffered` the seconds of film contiguous from the playhead. `start`: before the video plays, the seconds it
 * buffers to start, which critical covers too. `offset`: the playhead's bytes into its piece. `span`: the bytes the
 * film's seconds from the playhead take, where its index gives them (head.ts); else seconds × bitrate. Critical covers
 * every byte of its seconds from the playhead: the pieces those bytes touch, a part piece at either end included
 * (rounded down, a start window left out the end of what the player waits for, and nothing asked it sooner than the
 * rest). */
export function windows(o: { bitrate: number; buffered: number; start?: number; offset?: number; span?: (seconds: number) => number }): { critical: number; soon: number } {
	if (!(o.bitrate > 0)) return { critical: CRITICAL_UNKNOWN, soon: SOON_MIN };
	const seconds = o.buffered >= 30 ? SOON_S : o.buffered >= 15 ? SOON_MID_S : SOON_MAX_S, span = o.span ?? ((s: number) => s * o.bitrate);
	return {
		critical: Math.max(1, Math.ceil(((o.offset ?? 0) + span(Math.max(CRITICAL_S, o.start ?? 0))) / PIECE)),
		soon: Math.max(SOON_MIN, Math.round(span(seconds) / PIECE))
	};
}

/** The video piece the playhead is in, at the film's average bitrate: null until both the playhead and the duration
 * are known. */
export function headPiece(seconds: number | null, duration: number, size: number): number | null {
	const at = headByte(seconds, duration, size);
	return at === null ? null : Math.floor(at / PIECE);
}
/** The video byte the playhead is at, at the film's average bitrate (within the film): null as headPiece. */
export function headByte(seconds: number | null, duration: number, size: number): number | null {
	if (seconds === null || !(duration > 0) || !(size > 0)) return null;
	return Math.min(size - 1, Math.max(0, Math.floor((seconds / duration) * size)));
}

/** Whether the video reading piece `i` waits for it: with no playhead yet, always; otherwise only within `critical`
 * pieces of the playhead, either side, as an average bitrate places it only roughly. Reads further ahead are soon. */
export function extraCriticalRead(i: number, head: number | null, critical: number): boolean {
	return head === null || Math.abs(i - head) < critical;
}

/** Of `pieces`, those a playhead at `head` makes extra critical: within `critical` of it, as extraCriticalRead. None
 * without one. */
export function nearHead(pieces: readonly number[], head: number | null, critical: number): number[] {
	return head === null ? [] : pieces.filter((i) => extraCriticalRead(i, head, critical));
}

export const RATE_FLOOR = 125_000; // B/s: what a holder with no measured rate or capacity is taken to deliver

export type Holder = {
	id: string;
	/** Room for asks: a holder with none takes nothing (weight). */
	weight: number;
	/** Bytes asked of it at priority `p` or above and not come (it sends those first); what its lanes deliver here (B/s,
	 * 0 until measured); what it is taken to deliver until they are (design-start-speed.md §3). */
	owed(p: Priority): number;
	rate: number;
	prior: number;
	/** Its fastest lane's rate, B/s (the whole rate if not given): a lone block comes on one lane. */
	lane?: number;
	/** It has the file. */
	source?: boolean;
	/** It has the piece; or, with `b`, has that block of it (of a piece it is still fetching, from its blocks). */
	has(r: number, i: number, b?: number): boolean;
	fetching(r: number, i: number): boolean;
};

/** A neighbour's worth as a source: its free lanes, more if it says it has upload to spare, less if it is saturated. */
export function weight(room: number, spare: boolean, saturated: boolean): number {
	return room * (spare ? 1.5 : saturated ? 0.5 : 1);
}

/** Whether a viewer (not the source) has video piece `i` whole. */
export const heldByViewer = (holders: readonly Holder[], i: number) => holders.some((h) => !h.source && h.has(VIDEO, i));

const PLAYED = Number.MAX_SAFE_INTEGER;
/** The band of a later piece `d` pieces past the end of a soon window `w` pieces long: ⌊log₂(1 + d/w)⌋, so each band
 * is twice as long as the one before (design-start-speed.md §3b). */
export const band = (d: number, w: number) => Math.floor(Math.log2(1 + d / w));

/** The pieces to ask for, most wanted first. Lazy: the caller stops when the holders have no room left. */
export function* order(o: {
	n: number;
	at: number;
	critical: number;
	soon: number;
	reach: number;
	extraCritical: ReadonlySet<number>;
	meta: number[];
	lacks: (i: number) => boolean;
	holders: readonly Holder[];
	tie: Uint32Array;
	/** Buffering to start: the critical window is wanted whole, in any order. */
	spread?: boolean;
	/** The later pieces in order (laterOrder), kept from an earlier call: those it no longer lacks are passed over. */
	later?: readonly number[];
}): Generator<{ r: number; i: number; p: Priority }> {
	const { n, at, extraCritical } = o;
	// The meta is extra critical while it lacks it: the player isn't made until it has come.
	for (const i of o.meta) yield { r: META, i, p: EXTRA_CRITICAL };
	for (const i of extraCritical) if (o.lacks(i)) yield { r: VIDEO, i, p: EXTRA_CRITICAL };
	const near = Math.min(n, o.soon), critical = Math.min(near, o.critical, n - at); // not wrapping into the film's start
	// While it buffers to start: first what another viewer already has whole, in film order (held: nothing of it is left
	// to share out, it is asked of that viewer, and the video needs the first of it first: a viewer coming in to a room
	// that holds the window, in its own order, had its link full of pieces far from where its video waits). Then what no
	// other viewer has or fetches (only the source can send it), then what fewest do: the source's upload goes to pieces
	// nobody else is bringing, and the rest come from the viewers that are (I2, I3).
	const peers = (i: number) => o.holders.reduce((k, h) => k + (!h.source && (h.has(VIDEO, i) || h.fetching(VIDEO, i)) ? 1 : 0), 0);
	const start: { i: number; k: number; peers: number; held: boolean }[] = [];
	for (let k = 0; k < critical; k++) {
		const i = (at + k) % n;
		if (!extraCritical.has(i) && o.lacks(i)) start.push({ i, k, peers: o.spread ? peers(i) : 0, held: !!o.spread && heldByViewer(o.holders, i) });
	}
	// ... and among those nobody has, in this peer's own order, so two viewers starting together fetch different pieces at once.
	if (o.spread) start.sort((a, b) => Number(b.held) - Number(a.held) || (a.held ? 0 : a.peers - b.peers || o.tie[a.i] - o.tie[b.i]) || a.k - b.k);
	for (const { i } of start) yield { r: VIDEO, i, p: CRITICAL };
	for (let k = critical; k < near; k++) {
		const i = (at + k) % n;
		if (!extraCritical.has(i) && o.lacks(i)) yield { r: VIDEO, i, p: SOON };
	}
	for (const i of o.later ?? laterOrder(o)) if (!extraCritical.has(i) && o.lacks(i)) yield { r: VIDEO, i, p: LATER };
}

/** The pieces past the soon window, up to `reach`, it lacks: by band (doubling stretches past the soon window, the
 * pieces already played last), then rarest first, then this peer's own order, so peers fetch different pieces of a
 * stretch and can trade them. With nobody to trade with (only the source), in film order. `held`: only those some
 * holder has or fetches (nobody can be asked for the others). */
export function laterOrder(o: { n: number; at: number; soon: number; reach: number; lacks: (i: number) => boolean; holders: readonly Holder[]; tie: Uint32Array; held?: boolean }): number[] {
	const { n, at } = o, near = Math.min(n, o.soon), soon = Math.max(1, o.soon);
	const later: { i: number; k: number; band: number; count: number }[] = [];
	const trade = o.holders.some((h) => !h.source);
	for (let k = near; k < Math.min(n, o.reach); k++) {
		const i = (at + k) % n;
		if (!o.lacks(i)) continue;
		let count = 0, fetched = false;
		for (const h of o.holders) if (h.has(VIDEO, i)) count++; else if (o.held && !fetched) fetched = h.fetching(VIDEO, i);
		if (o.held && !count && !fetched) continue;
		later.push({ i, k, band: at + k >= n ? PLAYED : band(k - near, soon), count });
	}
	later.sort((a, b) => a.band - b.band || a.count - b.count || (trade ? o.tie[a.i] - o.tie[b.i] : 0) || a.k - b.k);
	return later.map((x) => x.i);
}

/** When a holder would deliver one more block at priority `p` (its EEC, seconds): what is owed it at `p` or above and
 * the block, over its measured rate, else its prior, else RATE_FLOOR; one still fetching the piece sends the block on
 * once it has come: one block's time more. And never sooner than the block takes on its fastest lane. */
export function eec(h: Pick<Holder, 'owed' | 'rate' | 'prior' | 'lane'>, p: Priority, fetching = false): number {
	const rate = h.rate || h.prior || RATE_FLOOR;
	return Math.max((h.owed(p) + BLOCK * (fetching ? 2 : 1)) / rate, BLOCK / (h.lane || rate));
}

/** How a block is chosen for: `b`, the block (a holder that has it, of a piece it is still fetching, counts as having
 * it); `start`, it is of a start window wanted whole, while buffering; `held`, only one that has it will do: asked of
 * one fetching it, it brought nothing (see `request` in swarm.ts). */
export type For = { b?: number; start?: boolean; held?: boolean };
/** Whether another holder than the source has or fetches the piece: then, for a block that can wait (`p` soon or
 * later), the source counts as KAPPA times as slow, so its upload goes to what only it has. */
export const KAPPA = 2;
/** ... and KAPPA_START for a start block (`start`, critical) another viewer has: every byte the source sends twice is
 * one the start windows wait for. A viewer measured far slower still loses to the source. */
export const KAPPA_START = 4;
export function contested(r: number, i: number, holders: readonly Holder[], p: Priority, o: For = {}): boolean {
	if (p < CRITICAL) return holders.some((h) => !h.source && (h.has(r, i, o.b) || h.fetching(r, i)));
	return !!o.start && p === CRITICAL && holders.some((h) => !h.source && h.has(r, i, o.b));
}
/** A holder's EEC for a block of piece `i`, the source's biased when the piece is `contested`. Infinity if it doesn't
 * have the block, unless it fetches the piece and the block can wait (soon or later): an extra critical or critical
 * block isn't left waiting on another peer's fetch. */
export function cost(h: Holder, r: number, i: number, p: Priority, biased: boolean, o: For = {}): number {
	const has = h.has(r, i, o.b);
	if (!has && (p >= CRITICAL || o.held || !h.fetching(r, i))) return Infinity;
	return eec(h, p, !has) * (biased && h.source ? (o.start && p === CRITICAL ? KAPPA_START : KAPPA) : 1);
}

/** The neighbour to ask: of those with room that have the block (or, for one that can wait, fetch the piece), the one
 * with the earliest estimated completion (cost), a complete holder winning ties; none of those `skip` says. Null only
 * when nobody who has or fetches it has room. */
export function choose<H extends Holder>(r: number, i: number, holders: readonly H[], p: Priority = EXTRA_CRITICAL, skip?: (h: H) => boolean, o: For = {}): H | null {
	const biased = contested(r, i, holders, p, o);
	let best: H | null = null, soonest = Infinity, complete = false;
	for (const h of holders) {
		if (!(h.weight > 0) || skip?.(h)) continue;
		const t = cost(h, r, i, p, biased, o), has = h.has(r, i);
		if (t < soonest || (t === soonest && t < Infinity && has && !complete)) {
			best = h;
			soonest = t;
			complete = has;
		}
	}
	return best;
}
