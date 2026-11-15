import type { Item, StageFile, Track } from './bundle';

// The timeline's geometry: which part of the audio's timeline is shown and how wide (a View), which tracks are lanes
// and in what order, and how a lane's items stack. Times are ms on the audio's timeline; x is CSS px from the left of
// the lanes' drawing area.

export type View = { t0: number; t1: number; width: number };

/** The closest the timeline zooms: a second across the view. */
export const MIN_SPAN = 1000;
/** Intervals overlapping in one lane stack into at most this many rows; the rest are drawn over them, translucent. */
export const MAX_ROWS = 3;

export const x = (view: View, ms: number) => ((ms - view.t0) / (view.t1 - view.t0)) * view.width;
/** The time at `px`. */
export const at = (view: View, px: number) => view.t0 + (px / view.width) * (view.t1 - view.t0);

/** The whole film (`film` ms) across `width`. */
export const fit = (film: number, width: number): View => ({ t0: 0, t1: Math.max(film, MIN_SPAN), width });

/** `view` moved inside 0 .. film (where it fits; a span longer than the film starts at 0). */
function inside(view: View, film: number): View {
	const span = view.t1 - view.t0;
	const t0 = Math.max(0, Math.min(view.t0, film - span));
	return { t0, t1: t0 + span, width: view.width };
}

/** The view `factor` times closer (below 1: further), the time `atMs` kept under the same x; its span held between
 * MIN_SPAN and the film (`film` ms), and the view inside the film. */
export function zoom(view: View, factor: number, atMs: number, film = Infinity): View {
	const span = view.t1 - view.t0;
	const next = Math.min(Math.max(span / factor, MIN_SPAN), Math.max(film, MIN_SPAN));
	const share = (atMs - view.t0) / span;
	const t0 = atMs - share * next;
	return inside({ t0, t1: t0 + next, width: view.width }, film);
}

/** The view moved `ms` later (earlier when negative), inside the film. */
export const pan = (view: View, ms: number, film = Infinity): View =>
	inside({ t0: view.t0 + ms, t1: view.t1 + ms, width: view.width }, film);

/** The view moved so that `ms` is in it, a tenth of the way in, if it isn't already (the playhead's page turn). */
export function follow(view: View, ms: number, film = Infinity): View {
	if (ms >= view.t0 && ms <= view.t1) return view;
	return pan(view, ms - (view.t1 - view.t0) / 10 - view.t0, film);
}

// The longest item of each items array visible has seen, so a long item starting before the view is found without a
// scan of everything before it.
const longest = new WeakMap<object, number>();

/** The indices [from, to) of items (sorted by t0) that may overlap the view: every one that does is among them; those
 * that start too early to are not, and one in range may still have ended before the view (check t1). */
export function range(items: { t0: number; t1: number }[], view: Pick<View, 't0' | 't1'>): [number, number] {
	let most = longest.get(items);
	if (most === undefined) {
		most = 0;
		for (const i of items) most = Math.max(most, i.t1 - i.t0);
		longest.set(items, most);
	}
	const first = (t: number, strict: boolean) => { // the first index whose t0 is at least t (above it, when strict)
		let lo = 0, hi = items.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (items[mid].t0 < t || (strict && items[mid].t0 === t)) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	};
	return [first(view.t0 - most, false), first(view.t1, true)];
}

/** The items overlapping the view (touching counts, so a point on its edge is in it), of items sorted by t0. */
export function visible<T extends { t0: number; t1: number }>(items: T[], view: Pick<View, 't0' | 't1'>): T[] {
	const [from, to] = range(items, view), out: T[] = [];
	for (let k = from; k < to; k++) if (items[k].t1 >= view.t0) out.push(items[k]);
	return out;
}

// Lane order inside a variant, then inside a translation: what the source was made from, down to the pages. A track
// not named here follows those, in stage order.
const VARIANT_ORDER = ['sound', 'chunks', 'songs', 'support', 'dropped', 'src.dropped', 'tr.dropped', 'src.raw', 'src.lines', 'src.words', 'boundaries.lines'];
const TRANSLATION_ORDER = ['raw', 'dropped', 'lines', 'placed', 'words', 'units', 'boundaries.units', 'merged', 'boundaries.merged', 'pages', 'pages (tried)', 'boundaries.pages'];
const TRANSLATIONS = ['subtitles', 'gloss'];

/** Where a track belongs: its variant (null for the run's own, as audio.level), its translation, and the rest of its
 * id. A track id is <variant>.<side>.<what>. */
export function place(id: string, variants: Iterable<string>): { variant: string | null; translation: string | null; what: string } {
	const parts = id.split('.');
	if (![...variants].includes(parts[0])) return { variant: null, translation: null, what: id };
	if (TRANSLATIONS.includes(parts[1]) && parts.length > 2) return { variant: parts[0], translation: parts[1], what: parts.slice(2).join('.') };
	return { variant: parts[0], translation: null, what: parts.slice(1).join('.') };
}

const empty = (t: Track) => (t.kind === 'level' ? !t.values?.length : !t.items?.length);
const sorted = (items: Item[]) => items.every((i, k) => k === 0 || items[k - 1].t0 <= i.t0) ? items : [...items].sort((a, b) => a.t0 - b.t0);

/** Every track with something in it, as a lane: the run's audio first, then each variant in stage order, its own
 * tracks before its translations' (VARIANT_ORDER, TRANSLATION_ORDER), the run's other tracks last; the compare stage's
 * (compare.*) under the two sources it compares, when both are there. Items are sorted by t0 (a copy where they
 * weren't). */
export function lanes(stages: StageFile[]): Track[] {
	const variants: string[] = [], translations: string[] = [];
	for (const s of stages) {
		if (s.variant && !variants.includes(s.variant)) variants.push(s.variant);
		if (s.translation && !translations.includes(s.translation)) translations.push(s.translation);
	}
	const sources = ['subtitles', 'transcript'].map((v) => variants.indexOf(v));
	const compared = sources.every((k) => k >= 0) ? Math.max(...sources) + 0.5 : variants.length;
	const keyed = stages.flatMap((s, k) => s.tracks.filter((t) => !empty(t)).map((t, j) => {
		const p = place(t.id, variants);
		const v = p.variant !== null ? variants.indexOf(p.variant) : t.id.startsWith('audio.') ? -1 : t.id.startsWith('compare.') ? compared : variants.length;
		const tr = p.translation === null ? -1 : translations.indexOf(p.translation);
		const order = p.translation === null ? VARIANT_ORDER : TRANSLATION_ORDER;
		const rank = order.includes(p.what) ? order.indexOf(p.what) : order.length;
		return { key: [v, tr, rank, k, j], track: t.items ? { ...t, items: sorted(t.items) } : t };
	}));
	keyed.sort((a, b) => { for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i]; return 0; });
	return keyed.map((k) => k.track);
}

export type Group = { variant: string | null; translation: string | null; tracks: Track[] };
/** Consecutive lanes of one variant and translation. */
export function groups(tracks: Track[], variants: string[]): Group[] {
	const out: Group[] = [];
	for (const t of tracks) {
		const { variant, translation } = place(t.id, variants), last = out.at(-1);
		if (last && last.variant === variant && last.translation === translation) last.tracks.push(t);
		else out.push({ variant, translation, tracks: [t] });
	}
	return out;
}

export type Rows = { row: Uint8Array; over: Uint8Array; count: number };
/** Each item's row in its lane (items sorted by t0): the first whose last item has ended by its start; with none of
 * MAX_ROWS free, it is `over` and drawn in the row ending first. */
export function rows(items: Item[]): Rows {
	const row = new Uint8Array(items.length), over = new Uint8Array(items.length), ends: number[] = [];
	items.forEach((i, k) => {
		let r = ends.findIndex((end) => end <= i.t0);
		if (r < 0 && ends.length < MAX_ROWS) r = ends.push(i.t1) - 1;
		else if (r < 0) {
			over[k] = 1;
			r = ends.reduce((best, end, j) => (end < ends[best] ? j : best), 0);
		} else ends[r] = i.t1;
		row[k] = r;
	});
	return { row, over, count: Math.max(1, ends.length) };
}

export const ROW = 17; // an interval row's height, px
/** A lane's height in px: short for levels and points, a row per stacked row of intervals. */
export const laneHeight = (track: Track, rowCount: number) => track.kind === 'level' ? 30 : track.kind === 'point' ? 16 : 3 + rowCount * ROW;

/** The ruler's tick times: every 1, 2 or 5 of a power of ten ms, the smallest step at least `minPx` apart. */
export function ticks(view: View, minPx: number): number[] {
	const span = view.t1 - view.t0, least = (span * minPx) / view.width;
	let step = 1;
	for (let p = 1; step < least; p *= 10) step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= least) ?? 10 * p;
	const out: number[] = [];
	for (let t = Math.ceil(view.t0 / step) * step; t <= view.t1; t += step) out.push(t);
	return out;
}

/** A time as m:ss.s (to the ms below a tenth of a second's step). */
export function clock(ms: number, step = 100): string {
	const sign = ms < 0 ? '-' : '', a = Math.abs(ms), m = Math.floor(a / 60_000), s = (a % 60_000) / 1000;
	const digits = step < 100 ? 3 : step < 1000 ? 1 : 0;
	return `${sign}${m}:${s.toFixed(digits).padStart(digits ? 3 + digits : 2, '0')}`;
}

/** A lane as drawn: its track, its top in the lanes' area and its height (px), and how its intervals stack. */
export type Laid = { track: Track; top: number; height: number; stack: Rows | null };
/** The top of an interval in `row`, from its lane's top, and every interval's height. */
export const boxTop = (row: number) => 2 + row * ROW;
export const BOX = ROW - 3;

/** The lane's item under (px, py), py from the lane's top: an interval in that row holding px, else the nearest
 * within 3 px (one in its own row before one drawn over it); a point within 4 px. Nothing in a level. */
export function hit(lane: Laid, view: View, px: number, py: number): Item | undefined {
	const items = lane.track.items;
	if (!items || lane.track.kind === 'level') return undefined;
	const slack = lane.track.kind === 'point' ? 4 : 3, t = at(view, px), near = ((view.t1 - view.t0) / view.width) * slack;
	const [from, to] = range(items, { t0: t - near, t1: t + near });
	const row = lane.track.kind === 'point' ? 0 : Math.max(0, Math.floor((py - 2) / ROW));
	let best: Item | undefined, score = Infinity;
	for (let k = from; k < to; k++) {
		const i = items[k];
		if (i.t1 < t - near || (lane.stack && lane.stack.row[k] !== row)) continue;
		const off = t < i.t0 ? i.t0 - t : t > i.t1 ? t - i.t1 : 0;
		const s = off + (lane.stack?.over[k] ? near / 2 : 0) + (off === 0 ? -(1 / (1 + i.t1 - i.t0)) : 0); // inside first, shortest first
		if (s < score) [best, score] = [i, s];
	}
	return best;
}

/** The from links as lines, in parallel arrays (no object per link): the k-th runs from its target's start at the
 * middle of the target's box (a, y0) to its item's start at the middle of its own (b, y1). flags: MOVED, the item
 * doesn't start or end where its target does; FAR, it crosses an interval lane between; PICKED, either end is the
 * selected item; UNTIMED (a compared pair's, pairLinks), either end is a word without its own times. `moved` and `still`: how many links of every lane, in sight up and down or not, reach the view across,
 * moved or not (the selected item's are in neither). The arrays are reused from one call to the next. */
export class Links {
	n = 0; moved = 0; still = 0;
	a = new Float64Array(256); b = new Float64Array(256); y0 = new Float64Array(256); y1 = new Float64Array(256);
	flags = new Uint8Array(256);
	push(a: number, b: number, y0: number, y1: number, flags: number) {
		if (this.n === this.a.length) {
			const grow = <T extends Float64Array | Uint8Array>(old: T) => { const next = new (old.constructor as new (n: number) => T)(old.length * 2); next.set(old); return next; };
			[this.a, this.b, this.y0, this.y1, this.flags] = [grow(this.a), grow(this.b), grow(this.y0), grow(this.y1), grow(this.flags)];
		}
		const k = this.n++;
		this.a[k] = a; this.b[k] = b; this.y0[k] = y0; this.y1[k] = y1; this.flags[k] = flags;
	}
}
export const MOVED = 1, FAR = 2, PICKED = 4, UNTIMED = 8;

/** The middle of the k-th item's box, from its lane's top. */
const middle = (lane: Laid, k: number) => lane.track.kind === 'interval' ? boxTop(lane.stack?.row[k] ?? 0) + BOX / 2 : lane.height / 2;

const indexes = new WeakMap<Laid[], Map<string, { lane: number; at: number; item: Item }>>();
/** Each item's reference, to its lane, its place in its lane and itself. */
export function index(laid: Laid[]): Map<string, { lane: number; at: number; item: Item }> {
	let out = indexes.get(laid);
	if (!out) {
		out = new Map();
		laid.forEach((l, lane) => (l.track.items ?? []).forEach((item, at) => out!.set(`${l.track.id}/${item.id}`, { lane, at, item })));
		indexes.set(laid, out);
	}
	return out;
}

const reaches = new WeakMap<Laid[], Float64Array>();
/** For each lane, the longest of its from links (ms between its item's start and its target's): how far from the view
 * an item may be with its link still reaching into it. */
function reach(laid: Laid[]): Float64Array {
	let out = reaches.get(laid);
	if (!out) {
		const refs = index(laid), found = new Float64Array(laid.length);
		laid.forEach((l, lane) => {
			for (const i of l.track.items ?? []) for (const ref of i.from) {
				const t = refs.get(ref);
				if (t && t.lane < lane) found[lane] = Math.max(found[lane], Math.abs(i.t0 - t.item.t0));
			}
		});
		reaches.set(laid, (out = found));
	}
	return out;
}

/** The from links whose target is in a lane above and that reach the view across (an item as far from the view as its
 * lane's longest link is looked at), of those passing between y top and bottom (px in the lanes' area), into `out`;
 * with every lane's counted in out.moved and out.still. */
export function links(laid: Laid[], view: View, selected: string | null = null, ys = { top: -Infinity, bottom: Infinity }, out = new Links()): Links {
	const refs = index(laid), far = reach(laid);
	const picked = selected ? refs.get(selected) : undefined;
	const intervals = new Int32Array(laid.length + 1); // interval lanes above each lane
	laid.forEach((l, k) => { intervals[k + 1] = intervals[k] + (l.track.kind === 'interval' ? 1 : 0); });
	out.n = out.moved = out.still = 0;
	laid.forEach((l, lane) => {
		const items = l.track.items;
		if (!items) return;
		const near = { t0: view.t0 - far[lane], t1: view.t1 + far[lane] }, [from, to] = range(items, near);
		for (let k = from; k < to; k++) {
			const i = items[k];
			if (i.t1 < near.t0) continue;
			for (const ref of i.from) {
				const target = refs.get(ref);
				if (!target || target.lane >= lane) continue;
				const above = laid[target.lane], t = target.item;
				const a = x(view, t.t0), b = x(view, i.t0);
				if ((a < 0 && b < 0) || (a > view.width && b > view.width)) continue;
				const flags = (t.t0 !== i.t0 || t.t1 !== i.t1 ? MOVED : 0) | (intervals[lane] - intervals[target.lane + 1] > 0 ? FAR : 0) |
					(picked && ((picked.lane === lane && picked.at === k) || (picked.lane === target.lane && picked.at === target.at)) ? PICKED : 0);
				if (!(flags & PICKED)) { if (flags & MOVED) out.moved++; else out.still++; }
				const y0 = above.top + middle(above, target.at), y1 = l.top + middle(l, k); // y0 < y1: the target is above
				if (y1 >= ys.top && y0 <= ys.bottom) out.push(a, b, y0, y1, flags);
			}
		}
	});
	return out;
}

/** A pair of words joined across lanes (the source bench's compared words): a's and b's references, the earlier and
 * later of their starts (ms), whether the pair is one of different words, and whether either word is untimed (at its
 * line's times, so the gap between their starts wasn't measured). */
export type Joined = { a: string; b: string; t0: number; t1: number; different: boolean; untimed: boolean };

/** The joined pairs (sorted by t0) both of whose words are lanes and that reach the view across, of those passing
 * between y top and bottom, as links into `out`: from a's box middle to b's, a different pair flagged MOVED (counted in
 * out.moved, the equal ones in out.still, the selected word's in neither, as links counts them), the selected word's
 * PICKED, one with an untimed word UNTIMED. */
export function pairLinks(laid: Laid[], view: View, pairs: Joined[], selected: string | null = null, ys = { top: -Infinity, bottom: Infinity }, out = new Links()): Links {
	const refs = index(laid);
	out.n = out.moved = out.still = 0;
	const [from, to] = range(pairs, view);
	for (let k = from; k < to; k++) {
		const p = pairs[k];
		if (p.t1 < view.t0) continue;
		const s = refs.get(p.a), h = refs.get(p.b);
		if (!s || !h) continue;
		const flags = (p.different ? MOVED : 0) | (selected === p.a || selected === p.b ? PICKED : 0) | (p.untimed ? UNTIMED : 0);
		if (!(flags & PICKED)) { if (flags & MOVED) out.moved++; else out.still++; }
		const y0 = laid[s.lane].top + middle(laid[s.lane], s.at), y1 = laid[h.lane].top + middle(laid[h.lane], h.at);
		if (Math.max(y0, y1) >= ys.top && Math.min(y0, y1) <= ys.bottom) out.push(x(view, s.item.t0), x(view, h.item.t0), y0, y1, flags);
	}
	return out;
}

/** The most links drawn: one for every this many px across (2: a one-minute run's few hundred links across a laptop's
 * lanes all show; a film's tens of thousands don't). */
export const LINK_PX = 2;
/** Which links are drawn over lanes `width` px across: all while there are at most one per LINK_PX; past that the moved
 * ones and the selected item's while the moved alone are under it (the still ones would be a wash over the lanes);
 * else only the selected item's. hidden: how many links are not drawn. */
export function linksShown(l: Pick<Links, 'moved' | 'still'>, width: number): { show: 'all' | 'moved' | 'selected'; hidden: number } {
	const most = width / LINK_PX;
	if (l.moved + l.still <= most) return { show: 'all', hidden: 0 };
	if (l.moved <= most) return { show: 'moved', hidden: l.still };
	return { show: 'selected', hidden: l.moved + l.still };
}

const timelines = new WeakMap<object, 'file' | 'mixed' | null>();
/** Whether a track's items are on their file's own timeline (attrs.timeline "file"): all of them, some, or none. */
export function fileTimes(items: Item[]): 'file' | 'mixed' | null {
	let said = timelines.get(items);
	if (said === undefined) {
		const n = items.reduce((sum, i) => sum + (i.attrs.timeline === 'file' ? 1 : 0), 0);
		timelines.set(items, (said = n === 0 ? null : n === items.length ? 'file' : 'mixed'));
	}
	return said;
}
