import type { Card } from './cards';
import type { PeerRow } from './session.svelte';
import type { LinkTelemetry, Rate, Telemetry } from './telemetry';
import type { Reach } from './webrtc';

// The swarm map (SwarmMap.svelte): who is linked to whom, from this browser's links and everyone's cards.

/** A room peer. `known`: this browser has a link to them, holds their card, or is them; `nat`, `ip`, `buffer` as the
 * compact panel shows them (this browser's own value first, the card's second); `share`: how much of the film they have. */
export type MapNode = { id: string; name: string; hue: number; angle: number; me: boolean; known: boolean; nat?: string; ip?: Reach; share?: number; buffer?: number };
export type MapLane = { rate: number }; // bits per second, one direction
/** One linked pair, `a < b`; `ab`: the lane a→b, `ba`: b→a, each absent without data. */
export type MapEdge = { a: string; b: string; rtt?: number; relayed: boolean; ab?: MapLane; ba?: MapLane };
/** `fastest`: the largest lane rate in the graph, 0 if none. */
export type MapGraph = { nodes: MapNode[]; edges: MapEdge[]; fastest: number };

type Report = { at: number; rtt?: number; relayed: boolean; ab?: number; ba?: number }; // ab/ba: bits per second

/** The graph of the room (`peers`, in room order) as this browser sees it (`snap`, and `rates` measured against the
 * previous snapshot). An edge's report comes from this browser's own link where it is an end, else from the end whose
 * card is newer; its round trip from that report, or else the newest that has one (a path not measured yet, a browser
 * that never reports it); it is relayed if either report says so. Nothing to or from someone not in the room. */
export function swarmGraph(o: { me: string; peers: readonly PeerRow[]; snap: Telemetry | null; rates: ReadonlyMap<string, Rate>;
	reach?: Reach; progress: (p: PeerRow) => number | undefined }): MapGraph {
	const { me, snap } = o, room = new Set<string>(o.peers.map((p) => p._id));
	const links = new Map<string, LinkTelemetry>(snap?.links.map((l) => [l.peer, l]));
	const cards = new Map<string, Card>(snap?.cards.map((c) => [c.id, c]));
	const reports = new Map<string, Report[]>();
	const report = (x: string, y: string, at: number, rtt: number | undefined, relayed: boolean, xy: number | undefined, yx: number | undefined) => {
		if (x === y || !room.has(x) || !room.has(y)) return;
		const [a, b, ab, ba] = x < y ? [x, y, xy, yx] : [y, x, yx, xy], key = `${a}\n${b}`;
		reports.set(key, [...(reports.get(key) ?? []), { at, rtt, relayed, ab, ba }]);
	};
	for (const l of links.values()) {
		const r = o.rates.get(l.peer), relayed = l.path?.local === 'relay' || l.path?.remote === 'relay';
		report(me, l.peer, Infinity, l.path?.rttMs, relayed, r?.up, r?.down); // this browser's own measurement always wins
	}
	for (const c of cards.values()) for (const l of c.links) report(c.id, l.peer, c.at, l.rtt, l.relayed, l.up, l.down);
	const edges: MapEdge[] = [];
	let fastest = 0;
	const newest = (rs: Report[]) => rs.reduce((x, y) => (y.at > x.at ? y : x));
	for (const [key, rs] of reports) {
		const [a, b] = key.split('\n'), best = newest(rs), timed = rs.filter((r) => r.rtt !== undefined), rtt = best.rtt ?? (timed.length ? newest(timed).rtt : undefined);
		edges.push({ a, b, ...(rtt !== undefined && { rtt }), relayed: rs.some((r) => r.relayed),
			...(best.ab && { ab: { rate: best.ab } }), ...(best.ba && { ba: { rate: best.ba } }) }); // a lane of rate 0 is absent
		fastest = Math.max(fastest, best.ab ?? 0, best.ba ?? 0);
	}
	const nodes = o.peers.map((p): MapNode => {
		const id = p._id, mine = id === me, link = links.get(id), card = cards.get(id), share = o.progress(p);
		const nat = mine ? snap?.nat : (snap?.nats[id] ?? card?.nat ?? card?.mapping);
		const ip = mine ? o.reach : (link?.ip ?? card?.ip), buffer = mine ? snap?.buffer : (link?.buffer ?? card?.buffer);
		return { id, name: p.name, hue: p.hue, angle: p.angle, me: mine, known: mine || !!link || !!card,
			...(nat !== undefined && { nat }), ...(ip !== undefined && { ip }), ...(share !== undefined && { share }), ...(buffer !== undefined && { buffer }) };
	});
	return { nodes, edges, fastest };
}

/** Each node's centre in the map's box, `MAP_W` wide. */
export type Placed = Map<string, { x: number; y: number }>;
export const MAP_W = 1000;
export const MARGIN = { x: 60, top: 45, bottom: 75 }; // room for a node's labels

export const ROW = 110; // between a tree's rows: a node's labels reach 64 below it, the next ring 22 above the next

/** The map's height, from 340 up to 640: for a tree of `rows`, `ROW` between each two inside the margins; for a mesh,
 * 340 plus 60 per 8 people past 8. */
export function mapHeight(graph: MapGraph, rows?: number): number {
	const h = rows !== undefined ? MARGIN.top + Math.max(0, rows - 1) * ROW + MARGIN.bottom : 340 + 60 * Math.max(0, Math.ceil((graph.nodes.length - 8) / 8));
	return Math.min(640, Math.max(340, h));
}

/** The rows of the tree hanging from `source` (none if it isn't in the graph), each in room order. */
function depths(graph: MapGraph, parentOf: (id: string) => string | undefined, source: string | null): string[][] {
	const ids = graph.nodes.map((n) => n.id), seen = new Set<string>(), rows: string[][] = [];
	for (let row = source !== null && ids.includes(source) ? [source] : []; row.length; ) {
		rows.push(row);
		for (const id of row) seen.add(id);
		const above = new Set(row);
		row = ids.filter((id) => !seen.has(id) && above.has(parentOf(id) ?? '')); // `seen`: a loop can't reach back
	}
	return rows;
}

/** The tree's rows by depth from `source`, each in room order; those it never reaches (no parent, a parent loop, no
 * source) go on a last row of their own. */
export function treeRows(graph: MapGraph, parentOf: (id: string) => string | undefined, source: string | null): string[][] {
	const rows = depths(graph, parentOf, source), seen = new Set(rows.flat()), rest = graph.nodes.map((n) => n.id).filter((id) => !seen.has(id));
	return rest.length ? [...rows, rest] : rows;
}

/** The tree drawn top down from `source`, its rows evenly spaced: leaves spread across the width in order, each parent
 * centred over its children, and those it never reaches after the leaves on the last row. */
export function treeLayout(graph: MapGraph, parentOf: (id: string) => string | undefined, source: string | null, h: number): Placed {
	const tree = depths(graph, parentOf, source), rows = treeRows(graph, parentOf, source);
	const row = new Map<string, number>(rows.flatMap((r, d) => r.map((id): [string, number] => [id, d])));
	const children = new Map<string, string[]>(tree.flat().map((id) => [id, []]));
	for (const r of tree.slice(1)) for (const id of r) children.get(parentOf(id)!)!.push(id); // rows are in room order
	const order: string[] = [], x = new Map<string, number>();
	const leaves = (id: string): void => { const cs = children.get(id)!; if (!cs.length) order.push(id); cs.forEach(leaves); };
	if (tree.length) leaves(tree[0][0]);
	order.push(...rows.slice(tree.length).flat());
	const slot = (MAP_W - 2 * MARGIN.x) / order.length;
	order.forEach((id, i) => x.set(id, MARGIN.x + (i + 0.5) * slot));
	const centre = (id: string): number => {
		const cs = children.get(id)!.map(centre);
		if (cs.length) x.set(id, (cs[0] + cs[cs.length - 1]) / 2);
		return x.get(id)!;
	};
	if (tree.length) centre(tree[0][0]);
	const gap = rows.length > 1 ? (h - MARGIN.top - MARGIN.bottom) / (rows.length - 1) : 0;
	return new Map(graph.nodes.map((n) => [n.id, { x: x.get(n.id)!, y: MARGIN.top + gap * row.get(n.id)! }]));
}

const ITERATIONS = 200; // steps of the mesh's force layout, each time it is laid out
const SPACING = 110; // centre to centre, the distance at which two nodes' labels stop crowding each other
const REPEL = 12; // push between two nodes `SPACING` apart, per step; it falls with the square of the distance
const SPRING = 160; // an edge's rest length
const STIFFNESS = 0.02; // an edge's pull (or push) per step, per unit off its rest length
const GRAVITY = 0.03; // a linked node's pull to the centre per step, per unit away from it
const MOMENTUM = 0.9; // the share of its last step a node carries into the next, so slow drifts finish in time
const MAX_STEP = 24; // the furthest a new node moves in the first step, cooling to nothing by the last
const SETTLED = 0.1; // the share of that a node already placed (in `previous`) may move, so it settles, not jumps

/** A small string hash (FNV-1a), for where a new node starts. */
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

/** The mesh as a force layout in a box `h` tall: nodes push each other apart, edges pull their ends together and linked
 * nodes drift to the centre, so the unlinked keep to the edges. This browser stays pinned top centre; the others start
 * from `previous` or, if new, from a spot on a circle round the centre picked by their id, so the drawing settles
 * instead of jumping. Deterministic. */
export function meshLayout(graph: MapGraph, h: number, previous: Placed): Placed {
	const top = MARGIN.top, bottom = h - MARGIN.bottom, cx = MAP_W / 2, cy = (top + bottom) / 2, r = Math.min(cx - MARGIN.x, cy - top) * 0.8;
	const clamp = (p: { x: number; y: number }) => ({ x: Math.min(MAP_W - MARGIN.x, Math.max(MARGIN.x, p.x)), y: Math.min(bottom, Math.max(top, p.y)) });
	const ids = graph.nodes.map((n) => n.id), index = new Map(ids.map((id, i) => [id, i]));
	const pos = graph.nodes.map((n) => {
		if (n.me) return { x: cx, y: top };
		const was = previous.get(n.id), a = (hash(n.id) / 2 ** 32) * 2 * Math.PI;
		return clamp(was ?? { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
	});
	const pace = graph.nodes.map((n) => (n.me ? 0 : previous.has(n.id) ? SETTLED : 1));
	const edges = graph.edges.flatMap((e) => (index.has(e.a) && index.has(e.b) ? [[index.get(e.a)!, index.get(e.b)!]] : []));
	const linked = new Set(edges.flat()), last = pos.map(() => ({ x: 0, y: 0 }));
	for (let step = 0; step < ITERATIONS; step++) {
		const force = pos.map(() => ({ x: 0, y: 0 }));
		const push = (i: number, j: number, f: (d: number) => number) => {
			let dx = pos[j].x - pos[i].x, dy = pos[j].y - pos[i].y, d = Math.hypot(dx, dy);
			if (d < 1) [dx, dy, d] = [j - i, 1, Math.hypot(j - i, 1)]; // on top of each other: split them apart by order
			const k = f(d) / d;
			force[i].x -= k * dx; force[i].y -= k * dy; force[j].x += k * dx; force[j].y += k * dy;
		};
		for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) push(i, j, (d) => REPEL * (SPACING / d) ** 2);
		for (const [i, j] of edges) push(i, j, (d) => STIFFNESS * (SPRING - d));
		for (const i of linked) { force[i].x += GRAVITY * (cx - pos[i].x); force[i].y += GRAVITY * (cy - pos[i].y); }
		const heat = MAX_STEP * (1 - step / ITERATIONS);
		pos.forEach((p, i) => {
			const f = { x: force[i].x + MOMENTUM * last[i].x, y: force[i].y + MOMENTUM * last[i].y };
			const len = Math.hypot(f.x, f.y), most = heat * pace[i], k = len > most ? most / len : 1;
			pos[i] = clamp({ x: p.x + k * f.x, y: p.y + k * f.y });
			last[i] = { x: pos[i].x - p.x, y: pos[i].y - p.y }; // what the walls let through
		});
	}
	return new Map(ids.map((id, i) => [id, pos[i]]));
}

/** An edge's colour by its round trip in ms: under 50 green, 50–150 yellow, over 150 red, grey without one. */
export const rttColour = (rtt?: number) => (rtt === undefined ? '#7d858e' : rtt < 50 ? '#5fd3b5' : rtt <= 150 ? '#e3c867' : '#ff7a6b');
/** A lane's stroke width for its rate in bits/s. */
export const laneWidth = (rate: number) => 1.5 + 1.1 * Math.log2(1 + rate / 100_000);
/** The rate in bits/s whose lane flows at full speed, and the rate the log scale starts from (the panel's least unit). */
const FULL_RATE = 1_000_000_000, LEAST_RATE = 1000;
/** How fast a lane's dashes flow, in px/s: the graph's `fastest` lane at 60 for 1 Gb/s or more, less on a log10 scale
 * of its rate from 1 kb/s (30 at 1 Mb/s), and the others in proportion to it. */
export const laneSpeed = (rate: number, fastest: number) =>
	fastest > 0 ? ((60 * Math.min(1, Math.log10(1 + fastest / LEAST_RATE) / Math.log10(1 + FULL_RATE / LEAST_RATE))) * rate) / fastest : 0;
/** A rate in bits/s in the panel's units: whole kb/s while they round under 1000, else Mb/s to one decimal; `format` writes
 * the number (the panel's, for the locale). */
export function rateText(bits: number, format?: (n: number) => string): string {
	const kb = Math.round(bits / 1000);
	return kb < 1000 ? `${format ? format(kb) : kb} kb/s` : `${format ? format(bits / 1_000_000) : (bits / 1_000_000).toFixed(1)} Mb/s`;
}

/** A round trip in ms as its pill writes it; `format` writes the number. */
export const rttText = (rtt: number, format?: (n: number) => string) => `${format ? format(rtt) : rtt} ms`;
/** A label's halo (SwarmMap.svelte): a stroke of the ground round its letters, half of it outside them, so lanes stop short. */
export const HALO = 4;
/** A line of the mono font's width at `size` in the map's units, from its advance (0.6 em), its halo included. */
export const textWidth = (text: string, size: number) => text.length * size * 0.6 + HALO;
/** A name's width in the sans font at `size`, its halo included: 0.6 em a letter, a whole em for the wide (Chinese,
 * Japanese, Korean, emoji), so it errs wide. */
export const nameWidth = (text: string, size: number) =>
	[...text].reduce((w, c) => w + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\uff00-\uffef]/u.test(c) ? 1 : 0.6), 0) * size + HALO;
/** A round-trip pill's width for its text; it is `PILL_H` tall, centred on its spot. */
export const pillWidth = (text: string) => textWidth(text, 11) + 12;
export const PILL_H = 17;
export type Box = { x0: number; y0: number; x1: number; y1: number };
const overlap = (p: Box, q: Box) => p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1;

/** The point a share `t` of the way along an edge, from `a` to `b`; none if an end has no place. */
export function pointOn(edge: MapEdge, at: Placed, t: number): { x: number; y: number } | undefined {
	const a = at.get(edge.a), b = at.get(edge.b);
	return a && b ? { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) } : undefined;
}

/** One direction of an edge as drawn: `from` sends to `to`, along (x1, y1)→(x2, y2); `label` its rate and arrow, its
 * text anchored on the side away from the edge. */
export type LaneShape = { from: string; to: string; x1: number; y1: number; x2: number; y2: number; width: number; rate: number;
	label: { x: number; y: number; text: string; anchor: 'start' | 'middle' | 'end' } };
const LANE_GAP = 6; // between a lane's end and its node's disc
const LANE_OFFSET = 4; // a lane's distance from the centre line when its edge has two
const LABEL_OFFSET = 19; // a lane's label's distance from the edge's midpoint
const LABEL_ANCHOR = 4; // further than this to one side of the midpoint, a label starts (or ends) there instead of centring

/** An edge's lanes between its ends' centres in `at`, each stopping `radius + LANE_GAP` short of a node; with two, each
 * keeps to its sender's right (as it travels, on screen). Its label (`format` writes its number) sits to that side of
 * the edge's spot, a share `t` of the way along it (spotsOf), the arrow on the side it points; beside an edge running
 * up or down, clear of the edge's round-trip pill too. None if an end has no place, or the ends are too close for a
 * lane to clear both. */
export function lanesOf(edge: MapEdge, at: Placed, radius: number, format?: (n: number) => string, t = 0.5): LaneShape[] {
	const pa = at.get(edge.a), pb = at.get(edge.b);
	if (!pa || !pb || Math.hypot(pb.x - pa.x, pb.y - pa.y) < 2 * (radius + LANE_GAP)) return []; // it would run backwards
	const both = !!edge.ab && !!edge.ba, end = radius + LANE_GAP, mid = pointOn(edge, at, t)!;
	const clear = edge.rtt === undefined ? 0 : pillWidth(rttText(edge.rtt, format)) / 2 + 3; // a label's least x from the spot, beside the pill
	const lane = (from: string, to: string, p: { x: number; y: number }, q: { x: number; y: number }, rate: number): LaneShape => {
		const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy), ux = dx / d, uy = dy / d, nx = -uy, ny = ux; // n: right of travel, y down
		const off = both ? LANE_OFFSET : 0, text = rateText(rate, format), side = LABEL_OFFSET * nx; // side: the label's x from the midpoint
		return { from, to, x1: p.x + end * ux + off * nx, y1: p.y + end * uy + off * ny, x2: q.x - end * ux + off * nx, y2: q.y - end * uy + off * ny,
			width: laneWidth(rate), rate, label: { x: mid.x + (Math.abs(side) > LABEL_ANCHOR ? Math.sign(side) * Math.max(Math.abs(side), clear) : side), y: mid.y + LABEL_OFFSET * ny,
				text: Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? `${text} →` : `← ${text}`) : dy > 0 ? `${text} ↓` : `↑ ${text}`,
				anchor: side > LABEL_ANCHOR ? 'start' : side < -LABEL_ANCHOR ? 'end' : 'middle' } };
	};
	return [...(edge.ab ? [lane(edge.a, edge.b, pa, pb, edge.ab.rate)] : []), ...(edge.ba ? [lane(edge.b, edge.a, pb, pa, edge.ba.rate)] : [])];
}

/** A lane's label as drawn, its halo included: 14 tall round its y, reaching from its x the way its anchor says. */
export function labelBox(l: LaneShape['label']): Box {
	const w = textWidth(l.text, 10), x0 = l.anchor === 'start' ? l.x - HALO / 2 : l.anchor === 'end' ? l.x + HALO / 2 - w : l.x - w / 2;
	return { x0, x1: x0 + w, y0: l.y - 7, y1: l.y + 7 };
}

// Where along an edge its pill and labels may go, in the order tried: from the middle out, 0.05 at a time, to 0.2 and 0.8;
// `COARSE`, the few tried before, packs some dense meshes better, so both are tried (spotsOf).
export const SPOTS = [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7, 0.25, 0.75, 0.2, 0.8];
export const COARSE = [0.5, 0.4, 0.6, 0.3, 0.7];
const NODE_HALF = 52, NODE_BELOW = 64; // a node's labels beneath it (SwarmMap.svelte): the share and buffer line's half-width, down to here

/** A node's middle line beneath it: its NAT class and IP families, `—` for each unknown, or alone if the node isn't known. */
export const natLine = (n: MapNode) => (n.known ? `${n.nat ?? '—'} · ${n.ip ?? '—'}` : '—');

/** What a node at `p` covers: its ring (`radius` and the ring beyond it) and its labels beneath. */
export function nodeBox(n: MapNode, p: { x: number; y: number }, radius: number): Box {
	const half = Math.max(NODE_HALF, nameWidth(n.name, 12) / 2, textWidth(natLine(n), 11) / 2);
	return { x0: p.x - half, x1: p.x + half, y0: p.y - radius - 7, y1: p.y + NODE_BELOW };
}

/** Where along each edge (a share of the way from `a` to `b`) its round-trip pill and its lanes' labels go together:
 * a spot where they clear every node (its ring and labels) and every other edge's. Placed four ways, on `SPOTS` and on
 * `COARSE`, each with the edges with the fewest spots clear of the nodes first and with them by their ends alone (ties
 * by their ends, so the order holds from one measure to the next): each edge keeps its spot in `previous` (by its ends)
 * while that is still clear, else takes the first clear one; one with none clear may take one that a single edge placed
 * before it blocks, if that edge can move to another of its own. Whichever labels the most edges wins, then whichever
 * keeps the most where they were, then the finer spots, then the fewest first. An edge still without one is left out:
 * it is drawn without them, since piled up they can't be read. */
export function spotsOf(graph: MapGraph, at: Placed, radius: number, format?: (n: number) => string, previous?: ReadonlyMap<MapEdge, number>): Map<MapEdge, number> {
	const nodes = graph.nodes.flatMap((n) => { const p = at.get(n.id); return p ? [nodeBox(n, p, radius)] : []; });
	const pair = (e: MapEdge) => `${e.a}\n${e.b}`, was = new Map([...(previous ?? [])].map(([e, t]) => [pair(e), t]));
	const boxes = (e: MapEdge, t: number): Box[] => {
		const p = pointOn(e, at, t);
		if (!p) return [];
		const w = e.rtt === undefined ? 0 : pillWidth(rttText(e.rtt, format));
		return [...(w ? [{ x0: p.x - w / 2, x1: p.x + w / 2, y0: p.y - PILL_H / 2, y1: p.y + PILL_H / 2 }] : []), ...lanesOf(e, at, radius, format, t).map((l) => labelBox(l.label))];
	};
	const clear = new Map(graph.edges.map((e) => [e, new Map(SPOTS.map((t) => [t, boxes(e, t)] as const).filter(([, bs]) => bs.every((b) => !nodes.some((o) => overlap(b, o)))))]));
	const ends = [...graph.edges].sort((e, f) => (pair(e) < pair(f) ? -1 : 1));
	const place = (list: number[], fewest: boolean) => {
		const free = new Map(ends.map((e) => [e, new Map(list.flatMap((t) => { const bs = clear.get(e)!.get(t); return bs ? [[t, bs] as const] : []; }))]));
		const order = fewest ? [...ends].sort((e, f) => free.get(e)!.size - free.get(f)!.size) : ends; // the sort is stable: ties stay by their ends
		const spots = new Map<MapEdge, number>();
		const clashes = (bs: Box[], skip?: MapEdge) => [...spots].filter(([f, t]) => f !== skip && free.get(f)!.get(t)!.some((o) => bs.some((b) => overlap(b, o)))).map(([f]) => f);
		for (const e of order) { const t = was.get(pair(e)), bs = t === undefined ? undefined : free.get(e)!.get(t); if (bs && !clashes(bs).length) spots.set(e, t!); }
		for (const e of order) {
			if (spots.has(e)) continue;
			const t = [...free.get(e)!].find(([, bs]) => !clashes(bs).length)?.[0];
			if (t !== undefined) { spots.set(e, t); continue; }
			repair: for (const [t, bs] of free.get(e)!) { // one edge in the way: move it, if it has another spot clear of the rest and of this one
				const [f, ...more] = clashes(bs);
				if (more.length) continue;
				for (const [u, fs] of free.get(f)!) if (u !== spots.get(f) && !clashes(fs, f).length && !fs.some((b) => bs.some((o) => overlap(b, o)))) { spots.set(f, u); spots.set(e, t); break repair; }
			}
		}
		return spots;
	};
	const kept = (spots: Map<MapEdge, number>) => [...spots].filter(([e, t]) => was.get(pair(e)) === t).length;
	return [place(SPOTS, true), place(SPOTS, false), place(COARSE, true), place(COARSE, false)] // in order of preference on a tie
		.reduce((best, s) => (s.size > best.size || (s.size === best.size && kept(s) > kept(best)) ? s : best));
}

/** Below this, the distance a node moved isn't a move: the mesh's layout nudges by less. */
const STILL = 0.5;
/** Whether `to` differs from `from`, so a glide starts: someone in one and not the other, or moved more than `STILL`. */
export const shifted = (from: Placed, to: Placed) =>
	from.size !== to.size || [...to].some(([id, p]) => { const f = from.get(id); return !f || Math.hypot(p.x - f.x, p.y - f.y) > STILL; });

/** A glide's progress `k` (0 to 1, held there outside it) eased out on a cubic: 0.875 of the way at half time. */
export const easeOut = (k: number) => 1 - (1 - Math.min(1, Math.max(0, k))) ** 3;

/** Where each node in `to` is drawn a share `k` of the way through its glide from `from` (eased); one new to `to` is
 * already there, and one not in `to` is gone. */
export function glide(from: Placed, to: Placed, k: number): Placed {
	const e = easeOut(k);
	return new Map([...to].map(([id, p]) => { const f = from.get(id) ?? p; return [id, { x: f.x + (p.x - f.x) * e, y: f.y + (p.y - f.y) * e }]; }));
}
