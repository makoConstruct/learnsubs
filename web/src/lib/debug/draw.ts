import type { Item, Track } from './bundle';
import { BOX, FAR, MOVED, PICKED, UNTIMED, boxTop, clock, range, ticks, x, type Laid, type Links, type View } from './view';

// The timeline's drawing: a lane's items on its canvas, the ruler, and the from links over the lanes. Colours are the
// page's CSS variables (readPalette), so a lane follows the light or dark scheme.

export type Palette = {
	bg: string; ink: string; dim: string; rule: string; soft: string; pick: string; moved: string; warn: string;
	differ: string; reasons: string[]; font: string;
};

/** The colours and font `el` is drawn with: the site's --bg, --ink, --dim, --rule and --soft, and the timeline's own
 * --tl-pick (the selection), --tl-moved (a link whose item moved), --tl-warn, --tl-differ (a compared pair of
 * different words) and --tl-reason-1.. (boundary reasons). */
export function readPalette(el: Element): Palette {
	const css = getComputedStyle(el), v = (name: string) => css.getPropertyValue(name).trim();
	const reasons: string[] = [];
	for (let k = 1; v(`--tl-reason-${k}`); k++) reasons.push(v(`--tl-reason-${k}`));
	return {
		bg: v('--bg'), ink: v('--ink'), dim: v('--dim'), rule: v('--rule'), soft: v('--soft'), pick: v('--tl-pick'),
		moved: v('--tl-moved'), warn: v('--tl-warn'), differ: v('--tl-differ'), reasons, font: `11px system-ui, ${v('--jp') || 'sans-serif'}`
	};
}

/** The canvas sized to w × h CSS px at the screen's pixel ratio, cleared, its context scaled to CSS px. */
export function sized(canvas: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
	const r = window.devicePixelRatio || 1, W = Math.max(1, Math.round(w * r)), H = Math.max(1, Math.round(h * r));
	if (canvas.width !== W) canvas.width = W;
	if (canvas.height !== H) canvas.height = H;
	const ctx = canvas.getContext('2d')!;
	ctx.setTransform(r, 0, 0, r, 0, 0);
	ctx.clearRect(0, 0, w, h);
	return ctx;
}

// Text widths by font and text: a lane of words measures each once.
const widths = new Map<string, number>();
function width(ctx: CanvasRenderingContext2D, text: string): number {
	const key = ctx.font + '\0' + text;
	let w = widths.get(key);
	if (w === undefined) {
		if (widths.size > 50_000) widths.clear();
		widths.set(key, (w = ctx.measureText(text).width));
	}
	return w;
}

const hatches = new WeakMap<CanvasRenderingContext2D, { colour: string; pattern: CanvasPattern }>();
/** Diagonal stripes in `colour`: an item whose times were spread, not measured. */
function hatch(ctx: CanvasRenderingContext2D, colour: string): CanvasPattern {
	const had = hatches.get(ctx);
	if (had?.colour === colour) return had.pattern;
	const tile = document.createElement('canvas');
	tile.width = tile.height = 6;
	const t = tile.getContext('2d')!;
	t.strokeStyle = colour;
	t.globalAlpha = 0.55;
	t.beginPath();
	for (const o of [-6, 0, 6]) { t.moveTo(o, 6); t.lineTo(o + 6, 0); }
	t.stroke();
	const pattern = ctx.createPattern(tile, 'repeat')!;
	hatches.set(ctx, { colour, pattern });
	return pattern;
}

const peaks = new WeakMap<(number | null)[], number>();
/** The loudest of a level's values (at least 1e-6), by a loop: a feature film's level has hundreds of thousands. */
export function peak(values: (number | null)[]): number {
	let most = peaks.get(values);
	if (most === undefined) {
		most = 1e-6;
		for (const v of values) if (v !== null && v > most) most = v;
		peaks.set(values, most);
	}
	return most;
}

/** The audio's level as bars from the bottom, the loudest step of each pixel, scaled to the track's loudest. */
function drawLevel(ctx: CanvasRenderingContext2D, track: Track, view: View, h: number, pal: Palette) {
	const values = track.values ?? [], step = track.step_ms ?? 20, loudest = peak(values);
	ctx.fillStyle = pal.dim;
	const msPerPx = (view.t1 - view.t0) / view.width;
	for (let px = 0; px < view.width; px++) {
		const a = Math.max(0, Math.floor((view.t0 + px * msPerPx) / step)), b = Math.min(values.length, Math.ceil((view.t0 + (px + 1) * msPerPx) / step));
		let v = 0;
		for (let k = a; k < Math.max(b, a + 1) && k < values.length; k++) v = Math.max(v, values[k] ?? 0);
		const bar = Math.sqrt(v / loudest) * (h - 2);
		if (bar > 0.3) ctx.fillRect(px, h - bar, 1, bar);
	}
}

const colours = new WeakMap<Item[], { pal: Palette; by: Map<string, string> }>();
/** Distinct colours for a lane's reasons, by first appearance (kept by items array and palette). */
export function reasonColours(items: Item[], pal: Palette): Map<string, string> {
	const had = colours.get(items);
	if (had?.pal === pal) return had.by;
	const by = new Map<string, string>();
	for (const i of items) {
		const r = String(i.attrs.reason ?? '');
		if (!by.has(r)) by.set(r, pal.reasons[by.size % pal.reasons.length] ?? pal.ink);
	}
	colours.set(items, { pal, by });
	return by;
}

/** The id of the selected item if it is in this track (no string made per item to compare). */
const pickedIn = (track: Track, selected: string | null) =>
	selected && selected.length > track.id.length && selected.startsWith(track.id) && selected[track.id.length] === '/' ? selected.slice(track.id.length + 1) : null;

const fits = (ctx: CanvasRenderingContext2D, text: string, room: number) => room > 8 && width(ctx, text) <= room;

/** Ticks across the lane, coloured by reason, the reason written beside each where it fits before the next. */
function drawPoints(ctx: CanvasRenderingContext2D, track: Track, view: View, h: number, pal: Palette, selected: string | null) {
	const items = track.items ?? [], by = reasonColours(items, pal), [from, to] = range(items, view), mine = pickedIn(track, selected);
	ctx.font = pal.font;
	ctx.textBaseline = 'middle';
	for (let k = from; k < to; k++) {
		const i = items[k], px = x(view, i.t0), next = k + 1 < items.length ? x(view, items[k + 1].t0) : view.width;
		const reason = String(i.attrs.reason ?? ''), picked = i.id === mine;
		ctx.fillStyle = picked ? pal.pick : by.get(reason)!;
		ctx.fillRect(Math.round(px) - (picked ? 1.5 : 1), 0, picked ? 3 : 2, h);
		if (reason && px >= 0 && fits(ctx, reason, next - px - 6)) ctx.fillText(reason, px + 3, h / 2 + 0.5);
	}
}

/** Boxes, stacked by `lane.stack`, with their text where it fits. A word with a score is filled as deep as its score;
 * one whose times were spread over its line (attrs.timed false) is hatched; one on its file's own timeline is dashed;
 * an unlinked one has a corner mark; one drawn over a full stack is translucent, without its text; one that `differs`
 * (attrs) is outlined in the warning colour. */
function drawIntervals(ctx: CanvasRenderingContext2D, lane: Laid, view: View, pal: Palette, selected: string | null) {
	const { track, stack } = lane, items = track.items ?? [], [from, to] = range(items, view), mine = pickedIn(track, selected);
	ctx.font = pal.font;
	ctx.textBaseline = 'middle';
	ctx.lineWidth = 1;
	for (let k = from; k < to; k++) {
		const i = items[k];
		if (i.t1 < view.t0) continue;
		const x0 = x(view, i.t0), x1 = x(view, i.t1), w = Math.max(1, x1 - x0), y = boxTop(stack?.row[k] ?? 0);
		const picked = i.id === mine, score = i.attrs.score, file = i.attrs.timeline === 'file';
		ctx.globalAlpha = stack?.over[k] ? 0.35 : 1;
		if (i.attrs.timed === false) {
			ctx.fillStyle = hatch(ctx, pal.dim);
			ctx.fillRect(x0, y, w, BOX);
		} else {
			ctx.fillStyle = pal.ink;
			ctx.globalAlpha *= typeof score === 'number' ? 0.08 + 0.42 * Math.max(0, Math.min(1, score)) : 0.12;
			ctx.fillRect(x0, y, w, BOX);
			ctx.globalAlpha = stack?.over[k] ? 0.35 : 1;
		}
		if (w > 2 || picked) {
			const differs = i.attrs.differs === true; // a page made again with other limits that the bundle hasn't
			ctx.strokeStyle = picked ? pal.pick : differs ? pal.warn : pal.dim;
			ctx.lineWidth = picked || differs ? 2 : 1;
			ctx.setLineDash(file && !picked ? [3, 2] : []);
			ctx.strokeRect(x0 + 0.5, y + 0.5, Math.max(0, w - 1), BOX - 1);
			ctx.setLineDash([]);
			ctx.lineWidth = 1;
		}
		if (i.attrs.unlinked) {
			ctx.fillStyle = pal.warn;
			ctx.beginPath();
			ctx.moveTo(x0, y); ctx.lineTo(x0 + 6, y); ctx.lineTo(x0, y + 6);
			ctx.fill();
		}
		if (i.text && !stack?.over[k] && fits(ctx, i.text, w - 6)) { // none over a full stack: it would cover the others'
			ctx.fillStyle = pal.ink;
			const from = Math.max(x0, 0) + 3; // kept in sight when the box starts before the view, while it fits
			ctx.fillText(i.text, from + width(ctx, i.text) <= x1 - 3 ? from : x0 + 3, y + BOX / 2 + 0.5);
		}
	}
	ctx.globalAlpha = 1;
}

/** A lane's canvas: its items, over the soft background of a lane of the selected stage (`focused`). */
export function drawLane(canvas: HTMLCanvasElement, lane: Laid, view: View, pal: Palette, selected: string | null, focused: boolean) {
	const ctx = sized(canvas, view.width, lane.height);
	if (focused) {
		ctx.fillStyle = pal.soft;
		ctx.fillRect(0, 0, view.width, lane.height);
	}
	if (lane.track.kind === 'level') drawLevel(ctx, lane.track, view, lane.height, pal);
	else if (lane.track.kind === 'point') drawPoints(ctx, lane.track, view, lane.height, pal, selected);
	else drawIntervals(ctx, lane, view, pal, selected);
}

/** The time ruler: a tick and its time every 1, 2 or 5 of a power of ten, at least 90 px apart, and the cursor. */
export function drawRuler(canvas: HTMLCanvasElement, view: View, h: number, pal: Palette, cursor: number) {
	const ctx = sized(canvas, view.width, h), times = ticks(view, 90), step = times.length > 1 ? times[1] - times[0] : 1000;
	ctx.font = pal.font;
	ctx.textBaseline = 'top';
	ctx.fillStyle = pal.dim;
	for (const t of times) {
		const px = Math.round(x(view, t));
		ctx.fillRect(px, h - 6, 1, 6);
		ctx.fillText(clock(t, step), px + 3, 3);
	}
	const c = x(view, cursor);
	ctx.fillStyle = pal.pick;
	ctx.beginPath();
	ctx.moveTo(c - 5, h - 7); ctx.lineTo(c + 5, h - 7); ctx.lineTo(c, h);
	ctx.fill();
}

/** The from links over the lanes, on a canvas `h` high showing the lanes' area from `top` down: faint where the item
 * starts and ends where its target does, strong and slanted where it moved (lighter when the link crosses other lanes,
 * as a unit's from its source line does), and in the selection's colour for the selected item's. `show`: which of them
 * (linksShown). */
export function drawLinks(canvas: HTMLCanvasElement, links: Links, w: number, h: number, top: number, pal: Palette, show: 'all' | 'moved' | 'selected' = 'all') {
	const ctx = sized(canvas, w, h);
	ctx.translate(0, -top);
	const passes = [[pal.dim, 0.3, 1], [pal.moved, 0.35, 1], [pal.moved, 0.9, 1.5], [pal.pick, 1, 2]] as const;
	const pass = (f: number) => f & PICKED ? 3 : !(f & MOVED) ? 0 : f & FAR ? 1 : 2;
	for (let p = show === 'selected' ? 3 : show === 'moved' ? 1 : 0; p < passes.length; p++) {
		ctx.beginPath();
		for (let k = 0; k < links.n; k++) {
			const a = links.a[k], b = links.b[k];
			if (pass(links.flags[k]) !== p || (a < 0 && b < 0) || (a > w && b > w)) continue;
			ctx.moveTo(a, links.y0[k]);
			ctx.lineTo(b, links.y1[k]);
		}
		[ctx.strokeStyle, ctx.globalAlpha, ctx.lineWidth] = passes[p];
		ctx.stroke();
	}
	ctx.globalAlpha = 1;
}

/** The compared pairs' links (pairLinks) over the lanes, as drawLinks draws links: an equal pair's faint, and as faint
 * a pair of the same word spelled differently or of two vocal sounds (comparePairs), a different pair's (flagged MOVED)
 * in --tl-differ, the selected word's in the selection's colour; each dotted when one of its words
 * is untimed (UNTIMED), as its slant was never measured. `show`: which (linksShown: 'moved' is the different pairs and
 * the selected word's). */
export function drawPairLinks(canvas: HTMLCanvasElement, links: Links, w: number, h: number, top: number, pal: Palette, show: 'all' | 'moved' | 'selected' = 'all') {
	const ctx = sized(canvas, w, h);
	ctx.translate(0, -top);
	const passes = [[pal.dim, 0.35, 1], [pal.differ, 0.9, 1.5], [pal.pick, 1, 2]] as const;
	const pass = (f: number) => f & PICKED ? 2 : f & MOVED ? 1 : 0;
	for (let p = show === 'selected' ? 2 : show === 'moved' ? 1 : 0; p < passes.length; p++) for (const untimed of [0, UNTIMED]) {
		ctx.beginPath();
		for (let k = 0; k < links.n; k++) {
			if (pass(links.flags[k]) !== p || (links.flags[k] & UNTIMED) !== untimed) continue;
			ctx.moveTo(links.a[k], links.y0[k]);
			ctx.lineTo(links.b[k], links.y1[k]);
		}
		[ctx.strokeStyle, ctx.globalAlpha, ctx.lineWidth] = passes[p];
		ctx.setLineDash(untimed ? [1, 3] : []);
		ctx.stroke();
	}
	ctx.setLineDash([]);
	ctx.globalAlpha = 1;
}
