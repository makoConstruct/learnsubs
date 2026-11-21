import type { Card } from './cards';
import type { PeerRow } from './session.svelte';
import type { LinkTelemetry, Rate, Telemetry } from './telemetry';
import type { Reach } from './webrtc';

// The swarm map (SwarmMap.svelte): who is linked to whom, from this browser's links and everyone's cards.

/** A room peer. `known`: this browser has a link to them, holds their card, or is them; `nat`, `ip`, `buffer` as the
 * compact panel shows them (this browser's own value first, the card's second); `share`: how much of the film they have. */
export type MapNode = { id: string; name: string; hue: number; angle: number; sat: number; shift: number; me: boolean; known: boolean; nat?: string; ip?: Reach; share?: number; buffer?: number };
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
		return { id, name: p.name, hue: p.hue, angle: p.angle, sat: p.sat, shift: p.shift, me: mine, known: mine || !!link || !!card,
			...(nat !== undefined && { nat }), ...(ip !== undefined && { ip }), ...(share !== undefined && { share }), ...(buffer !== undefined && { buffer }) };
	});
	return { nodes, edges, fastest };
}

/** Each node's centre in the map's box (`mapBox`). */
type Point = { x: number; y: number };
export type Placed = Map<string, Point>;
export const MAP_W = 1000;
export const MARGIN = { x: 60, top: 60, bottom: 75 }; // room for a node's caption above or below it

/** The map's height at its first zoom, from 355 up to 640: 355 plus 60 per 8 people past 8. */
export function mapHeight(graph: MapGraph): number {
	return Math.min(640, 355 + 60 * Math.max(0, Math.ceil((graph.nodes.length - 8) / 8)));
}
/** How far the map draws back as it crowds: 1 up to 8 people, then 3% more room each, up to 1.3 (18 people). */
export const mapZoom = (graph: MapGraph) => Math.min(1.3, 1 + 0.03 * Math.max(0, graph.nodes.length - 8));
/** The map's box in its units: `MAP_W` by `mapHeight`, both grown by `mapZoom`, so it takes the same room on the page
 * and draws everything in it smaller. */
export type MapBox = { w: number; h: number };
export const mapBox = (graph: MapGraph): MapBox => { const z = mapZoom(graph); return { w: MAP_W * z, h: mapHeight(graph) * z }; };

const ITERATIONS = 200; // steps of the mesh's force layout, each time it is laid out
const SPACING = 110; // centre to centre, the distance at which two nodes' labels stop crowding each other
const REPEL = 12; // push between two nodes `SPACING` apart, per step; it falls with the square of the distance
const SPRING = { x: 420, y: 170 }; // an edge's rest length lying flat and standing up, an ellipse between: the box is wide
const STIFFNESS = 0.02; // an edge's pull (or push) per step, per unit off its rest length
const GRAVITY = 0.012; // a linked node's pull to the centre per step, per unit away from it
const MOMENTUM = 0.9; // the share of its last step a node carries into the next, so slow drifts finish in time
const MAX_STEP = 24; // the furthest a new node moves in the first step, cooling to nothing by the last
const SETTLED = 0.1; // the share of that a node already placed (in `previous`) may move, so it settles, not jumps
const UNCROSS_MOST = 12; // past this many people, trying every swap (uncross) costs too much to run every measure

/** A small string hash (FNV-1a), for where a new node starts. */
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

const crosses = (p: Point, q: Point, r: Point, s: Point) => {
	const side = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
	return side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0;
};

/** Swaps the places of pairs of people, this browser's staying put, while a swap leaves fewer edges crossing. */
function uncross(pos: Point[], edges: number[][], pinned: (i: number) => boolean) {
	const count = () => { let c = 0; for (let e = 0; e < edges.length; e++) for (let f = e + 1; f < edges.length; f++) {
		const [a, b] = edges[e], [g, h] = edges[f];
		if (a !== g && a !== h && b !== g && b !== h && crosses(pos[a], pos[b], pos[g], pos[h])) c++;
	} return c; };
	let least = count();
	for (let better = pos.length <= UNCROSS_MOST; better && least; ) {
		better = false;
		for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) {
			if (pinned(i) || pinned(j)) continue;
			[pos[i], pos[j]] = [pos[j], pos[i]];
			const c = count();
			if (c < least) { least = c; better = true; } else [pos[i], pos[j]] = [pos[j], pos[i]];
		}
	}
}

/** The mesh as a force layout in `box`: nodes push each other apart, edges pull their ends together and linked
 * nodes drift to the centre, so the unlinked keep to the edges; then people swap places while that uncrosses edges. This browser stays pinned top centre; the others start
 * from `previous` or, if new, from a spot on a circle round the centre picked by their id, so the drawing settles
 * instead of jumping. Deterministic. */
export function meshLayout(graph: MapGraph, box: MapBox, previous: Placed): Placed {
	const { w, h } = box, top = MARGIN.top, bottom = h - MARGIN.bottom, cx = w / 2, cy = (top + bottom) / 2, r = Math.min(cx - MARGIN.x, cy - top) * 0.8;
	const clamp = (p: { x: number; y: number }) => ({ x: Math.min(w - MARGIN.x, Math.max(MARGIN.x, p.x)), y: Math.min(bottom, Math.max(top, p.y)) });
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
		for (const [i, j] of edges) push(i, j, (d) => {
			const c = (pos[j].x - pos[i].x) / d, s = (pos[j].y - pos[i].y) / d;
			return STIFFNESS * (Math.hypot(SPRING.x * c, SPRING.y * s) - d);
		});
		for (const i of linked) { force[i].x += GRAVITY * (cx - pos[i].x); force[i].y += GRAVITY * (cy - pos[i].y); }
		const heat = MAX_STEP * (1 - step / ITERATIONS);
		pos.forEach((p, i) => {
			const f = { x: force[i].x + MOMENTUM * last[i].x, y: force[i].y + MOMENTUM * last[i].y };
			const len = Math.hypot(f.x, f.y), most = heat * pace[i], k = len > most ? most / len : 1;
			pos[i] = clamp({ x: p.x + k * f.x, y: p.y + k * f.y });
			last[i] = { x: pos[i].x - p.x, y: pos[i].y - p.y }; // what the walls let through
		});
	}
	uncross(pos, edges, (i) => graph.nodes[i].me);
	return new Map(ids.map((id, i) => [id, pos[i]]));
}

/** An edge's colour by its round trip in ms: under 50 green, 50–150 yellow, over 150 red, grey without one. */
export const rttColour = (rtt?: number) => (rtt === undefined ? '#8e837d' : rtt < 50 ? '#5fd3b5' : rtt <= 150 ? '#e3c867' : '#ff7a6b');
/** A lane's stroke width for its rate in bits/s. */
export const laneWidth = (rate: number) => 1.5 + 0.55 * Math.log2(1 + rate / 100_000);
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
/** A label's halo (SwarmMap.svelte): a stroke of the ground round its letters, half of it outside them. */
export const HALO = 4;
/** A line's width in the sans font at `size` in the map's units, its halo included: 0.6 em a character, so it errs wide. */
export const textWidth = (text: string, size: number) => text.length * size * 0.6 + HALO;
/** A name's width in the sans font at `size`, its halo included: 0.6 em a letter, a whole em for the wide (Chinese,
 * Japanese, Korean, emoji), so it errs wide. */
export const nameWidth = (text: string, size: number) =>
	[...text].reduce((w, c) => w + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}＀-￯]/u.test(c) ? 1 : 0.6), 0) * size + HALO;
export type Box = { x0: number; y0: number; x1: number; y1: number };
const overlap = (p: Box, q: Box) => p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1;
/** How much of the segment p→q lies inside a box (Liang–Barsky). */
function within(p: Point, q: Point, b: Box): number {
	const dx = q.x - p.x, dy = q.y - p.y;
	let t0 = 0, t1 = 1;
	for (const [d, lo, hi] of [[dx, b.x0 - p.x, b.x1 - p.x], [dy, b.y0 - p.y, b.y1 - p.y]]) {
		if (d === 0) { if (lo > 0 || hi < 0) return 0; continue; }
		const [u, v] = d > 0 ? [lo / d, hi / d] : [hi / d, lo / d];
		t0 = Math.max(t0, u); t1 = Math.min(t1, v);
	}
	return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}

/** The point a share `t` of the way along an edge, from `a` to `b`; none if an end has no place. */
export function pointOn(edge: MapEdge, at: Placed, t: number): { x: number; y: number } | undefined {
	const a = at.get(edge.a), b = at.get(edge.b);
	return a && b ? { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) } : undefined;
}

/** One direction of an edge as drawn: `from` sends to `to`, along (x1, y1)→(x2, y2). */
export type LaneShape = { from: string; to: string; x1: number; y1: number; x2: number; y2: number; width: number; rate: number };
const LANE_GAP = 6; // between a lane's end and its node's disc
const LANE_OFFSET = 4; // a lane's distance from the centre line when its edge has two

/** An edge's lanes between its ends' centres in `at`, each stopping `radius + LANE_GAP` short of a node; with two, each
 * keeps to its sender's right (as it travels, on screen). None if an end has no place, or the ends are too close for a
 * lane to clear both. */
export function lanesOf(edge: MapEdge, at: Placed, radius: number): LaneShape[] {
	const pa = at.get(edge.a), pb = at.get(edge.b);
	if (!pa || !pb || Math.hypot(pb.x - pa.x, pb.y - pa.y) < 2 * (radius + LANE_GAP)) return []; // it would run backwards
	const both = !!edge.ab && !!edge.ba, end = radius + LANE_GAP;
	const lane = (from: string, to: string, p: Point, q: Point, rate: number): LaneShape => {
		const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy), ux = dx / d, uy = dy / d, nx = -uy, ny = ux; // n: right of travel, y down
		const off = both ? LANE_OFFSET : 0;
		return { from, to, x1: p.x + end * ux + off * nx, y1: p.y + end * uy + off * ny, x2: q.x - end * ux + off * nx, y2: q.y - end * uy + off * ny, width: laneWidth(rate), rate };
	};
	return [...(edge.ab ? [lane(edge.a, edge.b, pa, pb, edge.ab.rate)] : []), ...(edge.ba ? [lane(edge.b, edge.a, pb, pa, edge.ba.rate)] : [])];
}

/** The card on an edge, holding what is known of it as lines: its round trip (`rtt`) over its lanes' rates, each rate
 * after an arrow drawn along its lane (`lane`: which, and its heading in degrees clockwise from the right), the upper
 * (or, on an edge running up or down, the left) lane first, so the lines read as the lanes lie. `w` and `h` its size,
 * centred on its spot. None with nothing to say, or ends too close for lanes. */
export type CardLine = { text: string; rtt: boolean; lane?: { from: string; to: string; angle: number } };
export type EdgeCard = { lines: CardLine[]; w: number; h: number };
const CARD_LINE = 12, CARD_PAD = { x: 8, y: 5 };
/** A rate line's arrow, pointing right from its centre, 10 long; `ARROW_ROOM` what it and the gap after it take. */
export const ARROW = 'M-5 0H1M5 0L0.5 -3.5V3.5Z', ARROW_ROOM = 14;
/** A lane's heading in degrees, clockwise from the right as the map's y runs down. */
export const heading = (l: LaneShape) => (Math.atan2(l.y2 - l.y1, l.x2 - l.x1) * 180) / Math.PI;
export function cardOf(edge: MapEdge, at: Placed, radius: number, format?: (n: number) => string): EdgeCard | undefined {
	const lanes = lanesOf(edge, at, radius), flat = (l: LaneShape) => Math.abs(l.x2 - l.x1) >= Math.abs(l.y2 - l.y1);
	const rates = [...lanes].sort((l, m) => (flat(l) ? l.y1 - m.y1 : l.x1 - m.x1))
		.map((l): CardLine => ({ text: rateText(l.rate, format), rtt: false, lane: { from: l.from, to: l.to, angle: heading(l) } }));
	const lines = [...(edge.rtt === undefined ? [] : [{ text: rttText(edge.rtt, format), rtt: true }]), ...rates];
	if (!lines.length) return undefined;
	return { lines, w: Math.max(...lines.map((l) => (l.rtt ? textWidth(l.text, 11) : ARROW_ROOM + textWidth(l.text, 10)))) + CARD_PAD.x, h: lines.length * CARD_LINE + CARD_PAD.y };
}
/** The baseline of a card's line `i`, from its centre. */
export const cardLineY = (card: EdgeCard, i: number) => -card.h / 2 + CARD_PAD.y / 2 + CARD_LINE * i + 9.5;
/** Where a rate line's arrow is centred across its card, and where its text starts, from the card's centre: the
 * arrows in a column down the left, the rates after them. */
export const cardArrowX = (card: EdgeCard) => -card.w / 2 + CARD_PAD.x / 2 + HALO / 2 + 5;
export const cardTextX = (card: EdgeCard) => -card.w / 2 + CARD_PAD.x / 2 + ARROW_ROOM;
const cardBox = (p: Point, c: EdgeCard): Box => ({ x0: p.x - c.w / 2, x1: p.x + c.w / 2, y0: p.y - c.h / 2, y1: p.y + c.h / 2 });

// Where along an edge its card may go, in the order tried: from the middle out, 0.05 at a time, to 0.2 and 0.8;
// `COARSE`, the few tried before, packs some dense meshes better, so both are tried (spotsOf).
export const SPOTS = [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7, 0.25, 0.75, 0.2, 0.8];
export const COARSE = [0.5, 0.4, 0.6, 0.3, 0.7];
const NODE_HALF = 52; // the share and buffer line's half-width

/** A node's middle caption line: its NAT class and IP families, `—` for each unknown, or alone if the node isn't known. */
export const natLine = (n: MapNode) => (n.known ? `${n.nat ?? '—'} · ${n.ip ?? '—'}` : '—');

/** The side of its node a caption goes on, and in order of preference when all are clear. */
export type Side = 'below' | 'right' | 'left' | 'above';
const SIDES: Side[] = ['below', 'right', 'left', 'above'];
/** Where a caption's text goes from its node's centre: x, its anchor, and its three lines' baselines. */
export const CAPTION: Record<Side, { x: number; anchor: 'start' | 'middle' | 'end'; ys: number[] }> = {
	below: { x: 0, anchor: 'middle', ys: [35, 48, 61] },
	above: { x: 0, anchor: 'middle', ys: [-51, -38, -25] },
	right: { x: 27, anchor: 'start', ys: [-9, 4, 17] },
	left: { x: -27, anchor: 'end', ys: [-9, 4, 17] },
};
/** What a node's caption covers, on `side` of it at `p`. */
export function captionBox(n: MapNode, p: Point, side: Side): Box {
	const half = Math.max(NODE_HALF, nameWidth(n.name, 12) / 2, textWidth(natLine(n), 11) / 2), { x, ys } = CAPTION[side];
	const [x0, x1] = side === 'right' ? [x - 2, x + 2 * half] : side === 'left' ? [x - 2 * half, x + 2] : [-half, half];
	return { x0: p.x + x0, x1: p.x + x1, y0: p.y + ys[0] - 11, y1: p.y + ys[2] + 4 };
}
/** What a node's ring covers at `p`. */
export const ringBox = (p: Point, radius: number): Box => ({ x0: p.x - radius - 7, x1: p.x + radius + 7, y0: p.y - radius - 7, y1: p.y + radius + 7 });

const SIDE_MARGIN = 10; // how much less edge another side must have in its caption to move there, so captions don't flit
const COVERS_PERSON = 1000; // what a caption on someone else's ring or caption costs, against a unit of edge under it

/** Which side of each node its caption goes on in `box`: inside it, on the least edge and clear of other
 * people, keeping its side in `previous` unless another is plainly better. */
export function sidesOf(graph: MapGraph, at: Placed, radius: number, box: MapBox, previous?: ReadonlyMap<string, Side>): Map<string, Side> {
	const sides = new Map<string, Side>(), placed: Box[] = [];
	for (const n of graph.nodes) {
		const p = at.get(n.id);
		if (!p) continue;
		const cost = (side: Side) => {
			const b = captionBox(n, p, side);
			if (b.x0 < 0 || b.x1 > box.w || b.y0 < 0 || b.y1 > box.h) return Infinity;
			let c = 0;
			for (const e of graph.edges) { const u = at.get(e.a), v = at.get(e.b); if (u && v) c += within(u, v, b); }
			for (const m of graph.nodes) { const q = at.get(m.id); if (q && m !== n && overlap(b, ringBox(q, radius))) c += COVERS_PERSON; }
			return c + COVERS_PERSON * placed.filter((o) => overlap(b, o)).length;
		};
		const best = SIDES.reduce((x, y) => (cost(y) < cost(x) ? y : x)), was = previous?.get(n.id);
		const side = was && cost(was) <= cost(best) + SIDE_MARGIN ? was : best;
		sides.set(n.id, side);
		placed.push(captionBox(n, p, side));
	}
	return sides;
}

/** An edge's ends as one key, the same however it is drawn from one measure to the next. */
export const pairKey = (e: MapEdge) => `${e.a}\n${e.b}`;
/** What an edge carries: its lanes' rates added up, nothing without data. */
export const weight = (e: MapEdge) => (e.ab?.rate ?? 0) + (e.ba?.rate ?? 0);
const BESIDE = 14; // centre lines nearer than this: two edges' lanes run over each other
const CROWDED = 0.3; // the share of its length an edge may have under heavier edges
const UNCROWD = 0.05; // how much less a hidden edge must have to come back, so edges don't flit
const SAMPLE = 4; // how finely an edge is walked to measure what lies over it, in the map's units

/** The distance from `r` to the segment p→q. */
function off(p: Point, q: Point, r: Point): number {
	const dx = q.x - p.x, dy = q.y - p.y, d = dx * dx + dy * dy, t = d ? Math.max(0, Math.min(1, ((r.x - p.x) * dx + (r.y - p.y) * dy) / d)) : 0;
	return Math.hypot(p.x + t * dx - r.x, p.y + t * dy - r.y);
}

/** The edges left out of the drawing where it crowds, by their ends (`pairKey`): from the heaviest (`weight`) down, an
 * edge is drawn while no more than `CROWDED` of its lanes' length (between the discs, `radius` and the lanes' gap) runs
 * within `BESIDE` of a heavier edge drawn (so the heaviest always is); one in `previous` must clear that by `UNCROWD`
 * to come back. Ties by their ends, so the order holds from one measure to the next. */
export function hiddenOf(graph: MapGraph, at: Placed, radius: number, previous?: ReadonlySet<string>): Set<string> {
	const end = radius + LANE_GAP, hidden = new Set<string>(), drawn: [Point, Point][] = [];
	const span = (e: MapEdge): [Point, Point] | undefined => {
		const a = at.get(e.a), b = at.get(e.b);
		if (!a || !b) return undefined;
		const d = Math.hypot(b.x - a.x, b.y - a.y);
		if (d <= 2 * end) return [a, a];
		const ux = (b.x - a.x) / d, uy = (b.y - a.y) / d;
		return [{ x: a.x + end * ux, y: a.y + end * uy }, { x: b.x - end * ux, y: b.y - end * uy }];
	};
	const order = [...graph.edges].sort((e, f) => weight(f) - weight(e) || (pairKey(e) < pairKey(f) ? -1 : 1));
	for (const e of order) {
		const s = span(e);
		if (!s) continue;
		const [p, q] = s, length = Math.hypot(q.x - p.x, q.y - p.y);
		let under = 0;
		if (length > 0) {
			const steps = Math.max(1, Math.round(length / SAMPLE));
			const near = drawn.filter(([u, v]) => Math.min(u.x, v.x) - BESIDE < Math.max(p.x, q.x) && Math.min(p.x, q.x) < Math.max(u.x, v.x) + BESIDE
				&& Math.min(u.y, v.y) - BESIDE < Math.max(p.y, q.y) && Math.min(p.y, q.y) < Math.max(u.y, v.y) + BESIDE);
			for (const [u, v] of near) {
				let n = 0;
				for (let i = 0; i <= steps; i++) { const k = i / steps; if (off(u, v, { x: p.x + k * (q.x - p.x), y: p.y + k * (q.y - p.y) }) < BESIDE) n++; }
				under += (n / (steps + 1)) * length;
			}
		}
		const k = pairKey(e);
		if (under / Math.max(length, 1) > CROWDED - (previous?.has(k) ? UNCROWD : 0)) hidden.add(k);
		else drawn.push(s);
	}
	return hidden;
}

const CARD_ROOM = 18; // the gap wanted between two cards: nearer, one slides along its edge away from the other, if it can
const ROOM_GAIN = 4; // how much more room a slide must win, so cards don't flit
const ROOM_SWEEPS = 3;
const gap = (p: Box, q: Box) => Math.max(p.x0 - q.x1, q.x0 - p.x1, p.y0 - q.y1, q.y0 - p.y1);

/** Where along each edge (a share of the way from `a` to `b`) its card goes: a spot clear of every node (its ring and
 * caption, on its side in `sides`) and every other edge's card, and rather one not on another edge. Placed four ways, on
 * `SPOTS` and on `COARSE`, each with the edges with the fewest spots clear of the nodes first and with them by their ends
 * alone (ties by their ends, so the order holds from one measure to the next): each edge keeps its spot in `previous` (by
 * its ends) while that is still clear, else takes the first clear one; one with none clear may take one that a single
 * edge placed before it blocks, if that edge can move to another of its own. Whichever carries the most cards wins, then
 * whichever keeps the most where they were, then the finer spots, then the fewest first. Cards nearer than `CARD_ROOM`
 * then slide apart along their edges, none onto another edge it was clear of. An edge still without one is
 * left out: it is drawn without it, since piled up they can't be read. */
export function spotsOf(graph: MapGraph, at: Placed, radius: number, format?: (n: number) => string, previous?: ReadonlyMap<MapEdge, number>, sides?: ReadonlyMap<string, Side>): Map<MapEdge, number> {
	const nodes = graph.nodes.flatMap((n) => { const p = at.get(n.id); return p ? [ringBox(p, radius), captionBox(n, p, sides?.get(n.id) ?? 'below')] : []; });
	const pair = (e: MapEdge) => `${e.a}\n${e.b}`, was = new Map([...(previous ?? [])].map(([e, t]) => [pair(e), t]));
	const boxes = (e: MapEdge, t: number): Box[] => {
		const p = pointOn(e, at, t), c = cardOf(e, at, radius, format);
		return p && c ? [cardBox(p, c)] : [];
	};
	const onOther = (e: MapEdge, b: Box) => graph.edges.some((f) => { const u = at.get(f.a), v = at.get(f.b); return f !== e && u && v && within(u, v, b) > 0; });
	const clear = new Map(graph.edges.map((e) => {
		const open = SPOTS.map((t) => [t, boxes(e, t)] as const).filter(([, bs]) => bs.every((b) => !nodes.some((o) => overlap(b, o))));
		const rank = ([, bs]: (typeof open)[number]) => (bs.some((b) => onOther(e, b)) ? 1 : 0);
		return [e, new Map([...open].sort((x, y) => rank(x) - rank(y)))]; // the sort is stable: from the middle out, off other edges first
	}));
	const ends = [...graph.edges].sort((e, f) => (pair(e) < pair(f) ? -1 : 1));
	const place = (list: number[], fewest: boolean) => {
		const free = new Map(ends.map((e) => [e, new Map([...clear.get(e)!].filter(([t]) => list.includes(t)))]));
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
	const spots = [place(SPOTS, true), place(SPOTS, false), place(COARSE, true), place(COARSE, false)] // in order of preference on a tie
		.reduce((best, s) => (s.size > best.size || (s.size === best.size && kept(s) > kept(best)) ? s : best));
	const others = (e: MapEdge) => [...spots].flatMap(([f, t]) => (f === e ? [] : clear.get(f)!.get(t)!));
	for (let sweep = 0; sweep < ROOM_SWEEPS; sweep++) for (const e of ends) {
		const t = spots.get(e);
		if (t === undefined) continue;
		const near = others(e), onEdge = (bs: Box[]) => bs.some((b) => onOther(e, b)), here = clear.get(e)!.get(t)!, room = (bs: Box[]) => Math.min(CARD_ROOM, ...near.flatMap((o) => bs.map((b) => gap(b, o))));
		let best = t, most = room(here) + ROOM_GAIN;
		if (room(here) >= CARD_ROOM) continue;
		for (const [u, bs] of clear.get(e)!) if (room(bs) > most && !bs.some((b) => near.some((o) => overlap(b, o))) && (onEdge(here) || !onEdge(bs))) { best = u; most = room(bs); }
		spots.set(e, best);
	}
	return spots;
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
