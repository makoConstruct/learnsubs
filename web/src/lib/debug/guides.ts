import type { Item } from './bundle';
import { reasonColours, sized, type Palette } from './draw';
import { BOX, boxTop, index, place, range, x, type Laid, type View } from './view';

/** The most boundary lines drawn through the lanes: one for every this many px across. */
export const GUIDE_PX = 4;

// The boundaries drawn through the lanes (the timeline's boundaries toggle): each boundaries.* lane's ticks as thin
// lines down the lanes of its own variant and translation, coloured by reason, and a transcript line cut for a line of
// the supplied translation joined to that line.

/** A boundary lane (its place in `laid`) and the lanes its lines run through: from the top of the first lane of its
 * variant and translation to the bottom of the last (px in the lanes' area). */
export type Guide = { lane: number; top: number; bottom: number };

/** The boundary lanes of `laid` and the extent of their variant's and translation's lanes. */
export function guides(laid: Laid[], variants: string[]): Guide[] {
	const group = (k: number) => { const p = place(laid[k].track.id, variants); return `${p.variant} ${p.translation}`; };
	const out: Guide[] = [];
	laid.forEach((l, k) => {
		if (l.track.kind !== 'point' || !place(l.track.id, variants).what.startsWith('boundaries.')) return;
		let first = k, last = k;
		while (first > 0 && group(first - 1) === group(k)) first--;
		while (last + 1 < laid.length && group(last + 1) === group(k)) last++;
		out.push({ lane: k, top: laid[first].top, bottom: laid[last].top + laid[last].height });
	});
	return out;
}

/** Whether a lane's ticks in the view are too many to tell apart: more than one every GUIDE_PX px. */
export function crowded(items: Item[], view: View): boolean {
	const [from, to] = range(items, view);
	return to - from > view.width / GUIDE_PX;
}

/** A boundary's reason, as the lanes and the legend name it. */
export const reasonOf = (i: Item) => String(i.attrs.reason ?? '');

/** Each reason of a boundary lane, how many boundaries have it, and its colour, in the order the lane colours them. */
export function legend(items: Item[], pal: Palette): { reason: string; count: number; colour: string }[] {
	const counts = new Map<string, number>();
	for (const i of items) counts.set(reasonOf(i), (counts.get(reasonOf(i)) ?? 0) + 1);
	return [...reasonColours(items, pal)].map(([reason, colour]) => ({ reason, count: counts.get(reason) ?? 0, colour }));
}

/** The joins of a boundary to the items it was cut for: for each boundary in view (or with its target in view) whose
 * from names an item of another lane than the first it names (a transcript line's cut names its line, then the
 * supplied translation's line it was cut before), from that item's start to the boundary, x and y in the lanes' area;
 * `inferred` as the boundary's attrs say (the line was found by a text that wasn't exact and unique). */
export function joins(laid: Laid[], g: Guide, view: View): { a: number; ya: number; b: number; yb: number; reason: string; inferred: boolean }[] {
	const lane = laid[g.lane], items = lane.track.items ?? [], refs = index(laid), out = [];
	const span = view.t1 - view.t0, [from, to] = range(items, { t0: view.t0 - span, t1: view.t1 + span });
	for (let k = from; k < to; k++) {
		const i = items[k];
		for (const ref of i.from.slice(1)) {
			const t = refs.get(ref);
			if (!t) continue;
			const target = laid[t.lane], a = x(view, t.item.t0), b = x(view, i.t0);
			if ((a < 0 && b < 0) || (a > view.width && b > view.width)) continue;
			const ya = target.top + (target.track.kind === 'interval' ? boxTop(target.stack?.row[t.at] ?? 0) + BOX / 2 : target.height / 2);
			out.push({ a, ya, b, yb: lane.top + lane.height / 2, reason: reasonOf(i), inferred: i.attrs.inferred === true });
		}
	}
	return out;
}

/** The guides on a canvas `h` high showing the lanes' area from `top` down: each lane not `crowded` (its index in
 * `withheld`) as thin lines from its group's top to its bottom, where they are in sight, and its joins, wherever they
 * run: solid where recorded, dashed where inferred. A crowded lane's joins are withheld with its lines. */
export function drawGuides(canvas: HTMLCanvasElement, laid: Laid[], all: Guide[], withheld: Set<number>, view: View, h: number, top: number, pal: Palette) {
	const ctx = sized(canvas, view.width, h);
	ctx.translate(0, -top);
	for (const g of all) {
		if (withheld.has(g.lane)) continue;
		const items = laid[g.lane].track.items ?? [], colours = reasonColours(items, pal);
		if (g.bottom >= top && g.top <= top + h) {
			const [from, to] = range(items, view);
			ctx.globalAlpha = 0.45;
			for (let k = from; k < to; k++) {
				ctx.fillStyle = colours.get(reasonOf(items[k])) ?? pal.ink;
				ctx.fillRect(Math.round(x(view, items[k].t0)) - 0.5, g.top, 1, g.bottom - g.top);
			}
		}
		ctx.globalAlpha = 0.9;
		ctx.lineWidth = 1.5;
		for (const j of joins(laid, g, view)) {
			ctx.setLineDash(j.inferred ? [4, 3] : []);
			ctx.strokeStyle = colours.get(j.reason) ?? pal.moved;
			ctx.beginPath();
			ctx.moveTo(j.a, j.ya);
			ctx.lineTo(j.b, j.yb);
			ctx.stroke();
		}
		ctx.setLineDash([]);
	}
	ctx.globalAlpha = 1;
}
