import { describe, expect, it } from 'vitest';
import type { Card, CardLink } from './cards';
import type { PeerRow } from './session.svelte';
import { ARROW_ROOM, HALO, MAP_W, MARGIN, captionBox, cardLineY, cardOf, hiddenOf, mapBox, mapZoom, pairKey, easeOut, glide, laneSpeed, lanesOf, laneWidth, mapHeight, meshLayout, nameWidth, pointOn, rateText, ringBox, rttColour, shifted, sidesOf, SPOTS, spotsOf, swarmGraph, type MapEdge, type MapGraph, type MapNode, type Placed } from './swarm-map';
import type { LinkTelemetry, Rate, Telemetry } from './telemetry';

const peer = (id: string) => ({ _id: id, name: id.toUpperCase(), hue: id.charCodeAt(0), angle: 30, sat: 0, shift: 0 }) as unknown as PeerRow;
const card = (id: string, at: number, links: Partial<CardLink>[] = [], about: Partial<Card> = {}): Card =>
	({ id, at, ...about, links: links.map((l) => ({ peer: 'x', relayed: false, down: 0, up: 0, lanes: 1, ...l })) });
const link = (p: string, path?: LinkTelemetry['path']): LinkTelemetry => ({ peer: p, lanes: 1, bytesIn: 0, bytesOut: 0, ...(path && { path }) });
const snap = (o: Partial<Telemetry> = {}): Telemetry => ({ at: 0, links: [], nats: {}, cards: [], ...o });
const room = ['a', 'b', 'c'].map(peer);
const graph = (o: { snap: Telemetry | null; rates?: Map<string, Rate>; peers?: PeerRow[] }) =>
	swarmGraph({ me: 'a', peers: o.peers ?? room, snap: o.snap, rates: o.rates ?? new Map(), reach: 'v4+v6', progress: (p) => (p._id === 'b' ? 0.5 : undefined) });

describe('swarmGraph', () => {
	it('merges this browser’s links with both ends’ cards: its own measurement wins where it is an end, else the newer card', () => {
		const g = graph({
			snap: snap({ links: [link('b', { local: 'host', remote: 'srflx', protocol: 'udp', rttMs: 20 })], cards: [
				card('b', 1, [{ peer: 'a', rtt: 99, down: 7, up: 7, relayed: false }, { peer: 'c', rtt: 40, down: 300_000, up: 2_000_000, relayed: false }]),
				card('c', 2, [{ peer: 'b', rtt: 45, down: 2_100_000, up: 290_000, relayed: true }])] }),
			rates: new Map([['b', { down: 1_000_000, up: 50_000 }]]),
		});
		expect(g.edges.length).toBe(2);
		expect(g.edges.find((e) => e.a === 'a' && e.b === 'b')).toEqual({ a: 'a', b: 'b', rtt: 20, relayed: false, ab: { rate: 50_000 }, ba: { rate: 1_000_000 } });
		expect(g.edges.find((e) => e.a === 'b' && e.b === 'c')).toEqual({ a: 'b', b: 'c', rtt: 45, relayed: true, ab: { rate: 2_100_000 }, ba: { rate: 290_000 } });
		expect(g.fastest).toBe(2_100_000);
	});
	it('leaves out lanes of rate 0 and edges to people not in the room', () => {
		const g = graph({ snap: snap({ cards: [card('b', 1, [{ peer: 'c', rtt: 40, down: 300_000, up: 0 }, { peer: 'gone', rtt: 10, down: 5, up: 5 }])] }) });
		expect(g.edges).toEqual([{ a: 'b', b: 'c', rtt: 40, relayed: false, ba: { rate: 300_000 } }]);
		expect(g.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c']);
		expect(g.fastest).toBe(300_000);
	});
	it('draws a link this browser has not measured yet as an edge without lanes', () => {
		const g = graph({ snap: snap({ links: [link('b')] }) });
		expect(g.edges).toEqual([{ a: 'a', b: 'b', relayed: false }]);
		expect(g.fastest).toBe(0);
	});
	it('takes a round trip from the newest report that has one where the winning report has none', () => {
		const g = graph({ snap: snap({ links: [link('b')], cards: [card('b', 1, [{ peer: 'a', rtt: 40 }])] }) });
		expect(g.edges).toEqual([{ a: 'a', b: 'b', rtt: 40, relayed: false }]);
		const cards = graph({ snap: snap({ cards: [card('b', 1, [{ peer: 'c', rtt: 40 }]), card('c', 3, [{ peer: 'b', rtt: 45 }]), card('a', 2, [{ peer: 'b' }])] }) });
		expect(cards.edges.find((e) => e.b === 'c')!.rtt).toBe(45);
		expect(cards.edges.find((e) => e.a === 'a')).toEqual({ a: 'a', b: 'b', relayed: false });
	});
	it('draws everyone in the room when there is no telemetry', () => {
		const g = graph({ snap: null });
		expect(g.edges).toEqual([]);
		expect(g.fastest).toBe(0);
		expect(g.nodes.map((n) => [n.id, n.me, n.known])).toEqual([['a', true, true], ['b', false, false], ['c', false, false]]);
		expect(g.nodes[0]).toEqual({ id: 'a', name: 'A', hue: 97, angle: 30, sat: 0, shift: 0, me: true, known: true, ip: 'v4+v6' });
	});
	it('fills a node from this browser first and the card second', () => {
		const g = graph({ snap: snap({ nat: 'open', buffer: 30, nats: { b: 'cone' },
			cards: [card('b', 1, [], { nat: 'symmetric', mapping: 'stable', ip: 'v4', buffer: 12 }), card('c', 1, [], { mapping: 'varies' })] }) });
		const [a, b, c] = g.nodes;
		expect(a).toEqual({ id: 'a', name: 'A', hue: 97, angle: 30, sat: 0, shift: 0, me: true, known: true, nat: 'open', ip: 'v4+v6', buffer: 30 });
		expect(b).toEqual({ id: 'b', name: 'B', hue: 98, angle: 30, sat: 0, shift: 0, me: false, known: true, nat: 'cone', ip: 'v4', buffer: 12, share: 0.5 });
		expect(c).toMatchObject({ known: true, nat: 'varies' });
		const linked = graph({ snap: snap({ links: [{ ...link('b'), ip: 'v6', buffer: 4 }], cards: [card('b', 1, [], { ip: 'v4', buffer: 12 })] }) });
		expect(linked.nodes[1]).toMatchObject({ known: true, ip: 'v6', buffer: 4 });
		expect(graph({ snap: snap({ links: [link('c')] }) }).nodes[2].known).toBe(true);
	});
});

const node = (id: string, me = false): MapNode => ({ id, name: id, hue: 0, angle: 0, sat: 0, shift: 0, me, known: true });
/** A graph of `ids` (the first is this browser) with an edge for each `a-b` pair. */
const mapOf = (ids: string[], pairs: string[] = []): MapGraph =>
	({ nodes: ids.map((id, i) => node(id, i === 0)), edges: pairs.map((p) => { const [a, b] = p.split('-').sort(); return { a, b, relayed: false }; }), fastest: 0 });
const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);
const inside = (placed: Placed, { w, h }: { w: number; h: number }) => {
	for (const { x, y } of placed.values()) {
		expect(x).toBeGreaterThanOrEqual(MARGIN.x); expect(x).toBeLessThanOrEqual(w - MARGIN.x);
		expect(y).toBeGreaterThanOrEqual(MARGIN.top); expect(y).toBeLessThanOrEqual(h - MARGIN.bottom);
	}
};

describe('mapHeight', () => {
	it('grows by 60 per 8 people past 8, up to 640', () => {
		expect(mapHeight(mapOf(ids(8)))).toBe(355);
		expect(mapHeight(mapOf(ids(9)))).toBe(415);
		expect(mapHeight(mapOf(ids(100)))).toBe(640);
	});
	it('draws back 3% a person past 8, up to 1.3, keeping its shape on the page', () => {
		expect([1, 8, 9, 12, 18, 40].map((n) => mapZoom(mapOf(ids(n))))).toEqual([1, 1, 1.03, 1.12, 1.3, 1.3].map((z) => expect.closeTo(z, 10)));
		expect(mapBox(mapOf(ids(8)))).toEqual({ w: MAP_W, h: 355 });
		const twelve = mapBox(mapOf(ids(12)));
		expect(twelve.w / twelve.h).toBeCloseTo(MAP_W / 415, 10);
	});
});

describe('meshLayout', () => {
	const six = mapOf(ids(6), ['p0-p1', 'p0-p2', 'p1-p2', 'p2-p3', 'p3-p4', 'p4-p5', 'p5-p1']);
	const finite = (placed: Placed) => { for (const { x, y } of placed.values()) { expect(Number.isFinite(x)).toBe(true); expect(Number.isFinite(y)).toBe(true); } };
	it('is deterministic, pins this browser top centre, and keeps everyone inside the margins', () => {
		const box = mapBox(six), placed = meshLayout(six, box, new Map());
		expect(meshLayout(six, box, new Map())).toEqual(placed);
		expect(placed.get('p0')).toEqual({ x: MAP_W / 2, y: MARGIN.top });
		expect(placed.size).toBe(6);
		inside(placed, box); finite(placed);
		for (const g of [mapOf(['p0']), mapOf(ids(30), ids(29).map((id) => `${id}-p29`)), mapOf(ids(100))]) {
			const p = meshLayout(g, mapBox(g), new Map());
			expect(p.size).toBe(g.nodes.length);
			inside(p, mapBox(g)); finite(p);
		}
		const stranger: MapGraph = { nodes: [node('solo')], edges: [], fastest: 0 }, alone = meshLayout(stranger, { w: MAP_W, h: 340 }, new Map()); // without this browser
		inside(alone, { w: MAP_W, h: 340 }); finite(alone);
	});
	it('settles instead of jumping when someone joins, and ignores those who left', () => {
		const box = mapBox(six), before = meshLayout(six, box, new Map());
		const seven = mapOf(ids(7), [...six.edges.map((e) => `${e.a}-${e.b}`), 'p6-p3']);
		const after = meshLayout(seven, box, new Map([...before, ['gone', { x: 1, y: 1 }]]));
		expect(after.has('gone')).toBe(false);
		for (const [id, p] of before) expect(Math.hypot(after.get(id)!.x - p.x, after.get(id)!.y - p.y)).toBeLessThanOrEqual(150);
	});
	it('spreads a small mesh across the width of its box', () => {
		const four = mapOf(ids(4), ['p0-p1', 'p0-p2', 'p0-p3', 'p1-p2', 'p2-p3']), placed = [...meshLayout(four, mapBox(four), new Map()).values()];
		expect(Math.max(...placed.map((p) => p.x)) - Math.min(...placed.map((p) => p.x))).toBeGreaterThan(MAP_W / 2); // it filled about a third
	});
	it('swaps people to uncross edges that can be uncrossed, from wherever they were', () => {
		const g = mapOf(ids(4), ['p0-p1', 'p0-p2', 'p0-p3', 'p1-p2', 'p2-p3']); // a ring p0 p1 p2 p3 with the chord p0-p2
		const tangled: Placed = new Map([['p0', { x: 500, y: 60 }], ['p1', { x: 500, y: 280 }], ['p2', { x: 200, y: 170 }], ['p3', { x: 800, y: 170 }]]);
		const at = meshLayout(g, mapBox(g), tangled), line = (a: string, b: string) => [at.get(a)!, at.get(b)!];
		const side = (p: { x: number; y: number }, q: typeof p, r: typeof p) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
		const crossing = (e: string[], f: string[]) => { const [p, q] = line(e[0], e[1]), [r, u] = line(f[0], f[1]); return side(p, q, r) * side(p, q, u) < 0 && side(r, u, p) * side(r, u, q) < 0; };
		expect(crossing(['p0', 'p1'], ['p2', 'p3'])).toBe(false);
		expect(crossing(['p0', 'p3'], ['p1', 'p2'])).toBe(false);
		expect(at.get('p0')).toEqual({ x: MAP_W / 2, y: MARGIN.top });
	});
	it('holds still from one measure to the next: no one flits, and no caption changes side', () => {
		for (const g of [mapOf(ids(4), ['p0-p1', 'p0-p2', 'p0-p3', 'p1-p2', 'p2-p3']), mapOf(ids(4), ['p0-p1', 'p0-p2', 'p0-p3', 'p1-p2', 'p1-p3', 'p2-p3']),
			mapOf(ids(8), ids(8).flatMap((a, i) => ids(8).slice(i + 1).map((b) => `${a}-${b}`)))]) {
			const box = mapBox(g);
			let at = meshLayout(g, box, new Map()), sides = sidesOf(g, at, 15, box);
			for (let i = 0; i < 10; i++) at = meshLayout(g, box, at); // the first few settle it
			sides = sidesOf(g, at, 15, box, sides);
			for (let i = 0; i < 30; i++) {
				const next = meshLayout(g, box, at), nextSides = sidesOf(g, next, 15, box, sides);
				for (const [id, p] of at) expect(Math.hypot(next.get(id)!.x - p.x, next.get(id)!.y - p.y)).toBeLessThan(5);
				expect(nextSides).toEqual(sides);
				at = next; sides = nextSides;
			}
		}
	});
	it('keeps someone with no links out towards the edges', () => {
		const g = mapOf([...ids(7), 'alone'], ['p0-p1', 'p0-p2', 'p1-p3', 'p2-p4', 'p3-p5', 'p4-p6', 'p5-p6']);
		const box = mapBox(g), placed = meshLayout(g, box, new Map()), cy = (MARGIN.top + box.h - MARGIN.bottom) / 2;
		const off = (id: string) => Math.hypot(placed.get(id)!.x - MAP_W / 2, placed.get(id)!.y - cy);
		const linked = ids(7).map(off).sort((a, b) => a - b);
		expect(off('alone')).toBeGreaterThan(linked[3]);
	});
});

describe('drawing', () => {
	it('colours an edge by its round trip, 50 and 150 ms in the middle band, grey without one', () => {
		expect([undefined, 49, 50, 150, 151].map(rttColour)).toEqual(['#8e837d', '#5fd3b5', '#e3c867', '#e3c867', '#ff7a6b']);
	});
	it('widens a lane with the log of its rate and speeds it up in proportion to the fastest, which flows on a log10 scale up to 1 Gb/s', () => {
		expect(laneWidth(0)).toBe(1.5);
		expect(laneWidth(100_000)).toBeCloseTo(2.05, 10);
		expect(laneSpeed(1, 0)).toBe(0);
		expect(laneSpeed(1e9, 1e9)).toBeCloseTo(60, 10);
		expect(laneSpeed(4e9, 4e9)).toBe(60); // past 1 Gb/s no faster
		expect(laneSpeed(5e8, 1e9)).toBeCloseTo(30, 10); // the others in proportion to the fastest
		expect(laneSpeed(1e6, 1e6)).toBeCloseTo(30, 1); // the fastest itself on a log10 scale: 1 Mb/s half way from 1 kb/s
		expect(laneSpeed(1e7, 1e7)).toBeCloseTo(40, 1);
		expect(laneSpeed(5e5, 1e6) / laneSpeed(1e6, 1e6)).toBeCloseTo(0.5, 10);
	});
	it('writes rates in the panel’s units', () => {
		expect(rateText(40_000)).toBe('40 kb/s');
		expect(rateText(2_100_000)).toBe('2.1 Mb/s');
		expect(rateText(1_000_000)).toBe('1.0 Mb/s');
	});
	it('switches to Mb/s where whole kb/s would read 1000', () => {
		expect(rateText(999_499)).toBe('999 kb/s');
		expect(rateText(999_600)).toBe('1.0 Mb/s');
	});
	const de = (n: number) => new Intl.NumberFormat('de', { maximumFractionDigits: 1 }).format(n);
	it('writes a rate’s number with the formatter it is given, as the panel does for the locale', () => {
		expect(rateText(2_400_000, de)).toBe('2,4 Mb/s');
		expect(rateText(3_000_000, de)).toBe('3 Mb/s');
		expect(rateText(40_000, de)).toBe('40 kb/s');
	});
	const at: Placed = new Map([['a', { x: 100, y: 100 }], ['b', { x: 300, y: 100 }], ['c', { x: 100, y: 300 }]]);
	const edge = (o: Partial<MapEdge> = {}): MapEdge => ({ a: 'a', b: 'b', relayed: false, ab: { rate: 40_000 }, ba: { rate: 2_100_000 }, ...o });
	it('draws a lane per direction, shortened clear of the nodes and each to its sender’s right', () => {
		const lanes = lanesOf(edge(), at, 15), ab = lanes.find((l) => l.from === 'a')!, ba = lanes.find((l) => l.from === 'b')!;
		expect(lanes.length).toBe(2);
		expect(ab).toMatchObject({ to: 'b', x1: 121, x2: 279, rate: 40_000, width: laneWidth(40_000) });
		expect(ba).toMatchObject({ to: 'a', x1: 279, x2: 121 });
		expect(Math.abs(ab.y1 - ba.y1)).toBe(8);
		expect([ab.y1, ab.y2, ba.y1, ba.y2]).toEqual([104, 104, 96, 96]);
	});
	it('puts a lone lane on the centre line', () => {
		const lanes = lanesOf(edge({ ba: undefined }), at, 15);
		expect(lanes.length).toBe(1);
		expect(lanes[0]).toMatchObject({ from: 'a', to: 'b', y1: 100, y2: 100 });
		expect(lanesOf(edge({ ab: undefined, ba: undefined }), at, 15)).toEqual([]);
	});
	it('writes a card of the round trip over the rates, upper lane first, each with an arrow headed as its lane runs', () => {
		expect(cardOf(edge({ rtt: 20 }), at, 15)!.lines).toEqual([{ text: '20 ms', rtt: true },
			{ text: '2.1 Mb/s', rtt: false, lane: { from: 'b', to: 'a', angle: 180 } }, { text: '40 kb/s', rtt: false, lane: { from: 'a', to: 'b', angle: 0 } }]);
		expect(cardOf(edge({ b: 'c' }), at, 15)!.lines.map((l) => [l.text, l.lane?.angle])).toEqual([['40 kb/s', 90], ['2.1 Mb/s', -90]]); // left lane first: a→c runs down the left
		expect(cardOf(edge({ ba: undefined }), at, 15)!.lines.map((l) => l.text)).toEqual(['40 kb/s']);
		expect(cardOf(edge({ ab: undefined, ba: undefined, rtt: 20 }), at, 15)!.lines.map((l) => l.text)).toEqual(['20 ms']);
		expect(cardOf(edge({ ab: undefined, ba: undefined }), at, 15)).toBeUndefined();
	});
	it('heads an arrow along a slanting lane, not to the nearest of four', () => {
		const slant: Placed = new Map([['a', { x: 100, y: 100 }], ['b', { x: 300, y: 200 }]]);
		const [ab] = cardOf(edge({ ba: undefined }), slant, 15)!.lines;
		expect(ab.lane!.angle).toBeCloseTo((Math.atan2(100, 200) * 180) / Math.PI, 10); // about 26.6°, down to the right
	});
	it('sizes a card to its longest line and spaces its lines evenly inside it', () => {
		const card = cardOf(edge({ rtt: 20 }), at, 15)!;
		expect(card.w).toBe(ARROW_ROOM + 8 * 10 * 0.6 + HALO + 8); // the arrow, then '2.1 Mb/s'
		expect(card.h).toBe(3 * 12 + 5);
		expect(cardLineY(card, 1) - cardLineY(card, 0)).toBe(12);
		expect(cardLineY(card, 0)).toBeGreaterThan(-card.h / 2 + 8);
		expect(cardLineY(card, 2)).toBeLessThan(card.h / 2);
	});
	it('writes a card with the formatter it is given', () => {
		expect(cardOf(edge(), at, 15, de)!.lines.map((l) => l.text)).toEqual(['2,1 Mb/s', '40 kb/s']);
	});
	it('draws nothing for an end with no place, or two ends on one spot', () => {
		expect(lanesOf(edge({ b: 'gone' }), at, 15)).toEqual([]);
		expect(lanesOf(edge(), new Map([['a', { x: 5, y: 5 }], ['b', { x: 5, y: 5 }]]), 15)).toEqual([]);
	});
	it('finds a point a fraction of the way along the edge from a to b', () => {
		expect(pointOn(edge(), at, 0.3)).toEqual({ x: 160, y: 100 });
	});
	it('draws nothing between ends too close for a lane to clear both, which would run backwards', () => {
		const apart = (d: number): Placed => new Map([['a', { x: 100, y: 100 }], ['b', { x: 100 + d, y: 100 }]]);
		expect(lanesOf(edge(), apart(41), 15)).toEqual([]);
		expect(lanesOf(edge(), apart(42), 15).length).toBe(2);
	});
});

describe('spotsOf', () => {
	const g = (nodes: string[], edges: MapEdge[]): MapGraph => ({ nodes: nodes.map((id) => ({ id, name: id.toUpperCase(), hue: 0, angle: 0, sat: 0, shift: 0, me: false, known: true })), edges, fastest: 0 });
	const box = (e: MapEdge, at: Placed, t: number) => { const p = pointOn(e, at, t)!, c = cardOf(e, at, 15)!; return { x0: p.x - c.w / 2, x1: p.x + c.w / 2, y0: p.y - c.h / 2, y1: p.y + c.h / 2 }; };
	const overlap = (p: { x0: number; x1: number; y0: number; y1: number }, q: typeof p) => p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1;
	it('moves the cards of two crossing edges off the crossing and off each other', () => {
		const at: Placed = new Map([['a', { x: 200, y: 60 }], ['b', { x: 800, y: 300 }], ['c', { x: 200, y: 300 }], ['d', { x: 800, y: 60 }]]);
		const ab: MapEdge = { a: 'a', b: 'b', rtt: 20, relayed: false, ab: { rate: 2_000_000 }, ba: { rate: 40_000 } };
		const cd: MapEdge = { a: 'c', b: 'd', rtt: 212, relayed: true, ab: { rate: 900_000 } };
		const spots = spotsOf(g(['a', 'b', 'c', 'd'], [ab, cd]), at, 15);
		expect(spots.get(ab)).not.toBe(0.5);
		expect(spots.get(cd)).not.toBe(0.5);
		expect(overlap(box(ab, at, spots.get(ab)!), box(cd, at, spots.get(cd)!))).toBe(false);
	});
	it('slides two cards that would touch apart along their edges', () => {
		const at: Placed = new Map([['a', { x: 300, y: 60 }], ['b', { x: 300, y: 300 }], ['c', { x: 400, y: 60 }], ['d', { x: 400, y: 300 }]]); // side by side, their middles only just clear
		const edge = (a: string, b: string): MapEdge => ({ a, b, rtt: 20, relayed: false, ab: { rate: 2_000_000 }, ba: { rate: 400_000 } }), ab = edge('a', 'b'), cd = edge('c', 'd');
		const spots = spotsOf(g(['a', 'b', 'c', 'd'], [ab, cd]), at, 15), p = box(ab, at, spots.get(ab)!), q = box(cd, at, spots.get(cd)!);
		expect(Math.max(p.x0 - q.x1, q.x0 - p.x1, p.y0 - q.y1, q.y0 - p.y1)).toBeGreaterThanOrEqual(18);
		expect(spotsOf(g(['a', 'b', 'c', 'd'], [ab, cd]), at, 15, undefined, spots)).toEqual(spots); // and stay there
	});
	it('keeps a lone edge’s labels in the middle', () => {
		const at: Placed = new Map([['a', { x: 200, y: 100 }], ['b', { x: 700, y: 200 }]]);
		const e: MapEdge = { a: 'a', b: 'b', rtt: 20, relayed: false, ab: { rate: 1_000_000 } };
		expect(spotsOf(g(['a', 'b'], [e]), at, 15).get(e)).toBe(0.5);
	});
	it('measures a name wide letters wider', () => {
		expect(nameWidth('Ann', 12)).toBeCloseTo(3 * 7.2 + HALO, 10);
		expect(nameWidth('李小龍', 12)).toBe(3 * 12 + HALO);
	});
	const people = (graph: MapGraph, at: Placed) => graph.nodes.flatMap((n) => [ringBox(at.get(n.id)!, 15), captionBox(n, at.get(n.id)!, 'below')]);
	/** Every placed card against every other edge's and every node's: the pairs that overlap. */
	const clashes = (graph: MapGraph, at: Placed, spots: Map<MapEdge, number>) => {
		const nodes = people(graph, at);
		const placed = [...spots].map(([e, t]) => [box(e, at, t)]);
		return placed.flatMap((bs, i) => bs.flatMap((p) => [...nodes, ...placed.slice(i + 1).flat()].filter((q) => overlap(p, q)))).length;
	};
	const lanes = (e: MapEdge): MapEdge => ({ ...e, rtt: 20, ab: { rate: 2_000_000 }, ba: { rate: 40_000 } });
	const n = 12, ring = ids(n), crowd: MapGraph = { ...mapOf(ring), edges: mapOf(ring, ring.flatMap((id, i) => [1, 2, 3, 4].map((k) => `${id}-p${(i + k) % n}`))).edges.map(lanes) };
	it('gives an edge with no clear spot none, so it is drawn without a card, and nothing placed overlaps', () => {
		const at = meshLayout(crowd, mapBox(crowd), new Map()), spots = spotsOf(crowd, at, 15);
		expect(crowd.edges.length).toBe(48); // 12 people, 8 links each
		expect(spots.size).toBe(35); // separate pills and rate labels placed 8; 32 before the map drew back for 12
		expect(clashes(crowd, at, spots)).toBe(0);
	});
	it('labels as many edges of a full mesh of four as any choice of spots could, clear of each other and the nodes', () => {
		const four = ids(4), diamond: MapGraph = { nodes: four.map((id, i): MapNode => ({ id, name: `Person${i}`, hue: 0, angle: 0, sat: 0, shift: 0, me: i === 0, known: true, nat: 'cone', ip: 'v4', share: 0.42, buffer: 30 })),
			edges: four.flatMap((a, i) => four.slice(i + 1).map((b): MapEdge => ({ a, b, rtt: 23, relayed: false, ab: { rate: 2_000_000 }, ba: { rate: 400_000 } }))), fastest: 2_000_000 };
		const at = meshLayout(diamond, mapBox(diamond), new Map()), spots = spotsOf(diamond, at, 15);
		const nodes = people(diamond, at);
		const choices = diamond.edges.map((e) => SPOTS.map((t) => [box(e, at, t)]).filter((bs) => bs.every((b) => !nodes.some((o) => overlap(b, o)))));
		const most = (i: number, taken: { x0: number; x1: number; y0: number; y1: number }[]): number => i === choices.length ? 0 : // every choice of spots, each edge's or none
			Math.max(most(i + 1, taken), ...choices[i].filter((bs) => bs.every((b) => !taken.some((o) => overlap(b, o)))).map((bs) => 1 + most(i + 1, [...taken, ...bs])));
		expect(most(0, [])).toBe(6);
		expect(spots.size).toBe(6); // every link: separate pills and rate labels fitted 5
		expect(clashes(diamond, at, spots)).toBe(0);
	});
	it('labels a full mesh of eight no fewer edges than first fit on the old spots did', () => {
		const eight = ids(8), full: MapGraph = { ...mapOf(eight), edges: mapOf(eight, eight.flatMap((a, i) => eight.slice(i + 1).map((b) => `${a}-${b}`))).edges
			.map((e) => ({ ...e, rtt: 23, ab: { rate: 2_000_000 }, ba: { rate: 400_000 } })) };
		const at = meshLayout(full, mapBox(full), new Map()), spots = spotsOf(full, at, 15);
		expect(full.edges.length).toBe(28);
		expect(spots.size).toBeGreaterThanOrEqual(5); // first fit on 0.5, 0.4, 0.6, 0.3, 0.7 in edge order placed 5
		expect(clashes(full, at, spots)).toBe(0);
	});
	it('places the same edges at the same spots for the same input, in whatever order the edges come', () => {
		const at = meshLayout(crowd, mapBox(crowd), new Map()), spots = spotsOf(crowd, at, 15);
		const byPair = (s: Map<MapEdge, number>) => new Map([...s].map(([e, t]) => [`${e.a}-${e.b}`, t]));
		expect(byPair(spotsOf(crowd, at, 15))).toEqual(byPair(spots));
		expect(byPair(spotsOf({ ...crowd, edges: crowd.edges.map((e) => ({ ...e })).reverse() }, at, 15))).toEqual(byPair(spots));
	});
	it('keeps an edge’s previous spot while it is still clear, matched by its ends', () => {
		const at: Placed = new Map([['a', { x: 200, y: 100 }], ['b', { x: 700, y: 200 }]]);
		const e: MapEdge = { a: 'a', b: 'b', rtt: 20, relayed: false, ab: { rate: 1_000_000 } };
		expect(spotsOf(g(['a', 'b'], [e]), at, 15, undefined, new Map([[{ ...e }, 0.35]])).get(e)).toBe(0.35);
		expect(spotsOf(g(['a', 'b'], [e]), at, 15, undefined, new Map([[{ ...e, b: 'c' }, 0.35]])).get(e)).toBe(0.5); // another pair's
		const near: Placed = new Map([['a', { x: 200, y: 100 }], ['b', { x: 400, y: 100 }]]); // 0.2 of the way is inside a's labels
		expect(spotsOf(g(['a', 'b'], [e]), near, 15, undefined, new Map([[e, 0.2]])).get(e)).toBe(0.5);
	});
	it('fits a card between two nodes one above the other, the upper’s caption moved aside', () => {
		const at: Placed = new Map([['a', { x: 500, y: 60 }], ['b', { x: 500, y: 170 }]]); // 110 apart
		const e: MapEdge = { a: 'a', b: 'b', rtt: 20, relayed: false, ab: { rate: 1_000_000 }, ba: { rate: 40_000 } }, graph = g(['a', 'b'], [e]);
		const sides = sidesOf(graph, at, 15, { w: MAP_W, h: 355 });
		expect(sides.get('a')).not.toBe('below');
		expect(spotsOf(graph, at, 15, undefined, undefined, sides).has(e)).toBe(true);
	});
});

describe('hiddenOf', () => {
	const g = (at: Placed, edges: MapEdge[]): MapGraph => ({ nodes: [...at.keys()].map((id) => node(id)), edges, fastest: 0 });
	const flow = (a: string, b: string, rate?: number): MapEdge => ({ a, b, relayed: false, ...(rate && { ab: { rate } }) });
	/** A light edge, its lanes 500 long, across `n` heavy upright ones 80 apart, each over 28 of it: 0.28 of it with 5. */
	const across = (n: number) => {
		const at: Placed = new Map([['l0', { x: 100, y: 300 }], ['l1', { x: 642, y: 300 }]]), edges = [flow('l0', 'l1', 10_000)];
		for (let i = 0; i < n; i++) { at.set(`t${i}`, { x: 200 + 80 * i, y: 100 }); at.set(`u${i}`, { x: 200 + 80 * i, y: 500 }); edges.push(flow(`t${i}`, `u${i}`, 2_000_000)); }
		return g(at, edges);
	};
	const placed = (graph: MapGraph) => new Map(graph.nodes.map((n) => [n.id, n.id.startsWith('l') ? { x: n.id === 'l0' ? 100 : 642, y: 300 } : { x: 200 + 80 * +n.id.slice(1), y: n.id[0] === 't' ? 100 : 500 }]));
	it('draws every edge of a mesh that doesn’t crowd', () => {
		const four = ids(4), diamond: MapGraph = { ...mapOf(four), edges: mapOf(four, four.flatMap((a, i) => four.slice(i + 1).map((b) => `${a}-${b}`))).edges.map((e) => ({ ...e, ab: { rate: 1_000_000 } })) };
		expect(hiddenOf(diamond, meshLayout(diamond, mapBox(diamond), new Map()), 15)).toEqual(new Set());
		expect(hiddenOf(across(5), placed(across(5)), 15)).toEqual(new Set());
	});
	it('leaves out the lighter of two edges lying over each other, and keeps the heavier whichever comes first', () => {
		const at: Placed = new Map([['a', { x: 100, y: 100 }], ['b', { x: 600, y: 100 }], ['c', { x: 600, y: 115 }]]);
		expect(hiddenOf(g(at, [flow('a', 'b', 50_000), flow('a', 'c', 3_000_000)]), at, 15)).toEqual(new Set([pairKey(flow('a', 'b'))]));
		expect(hiddenOf(g(at, [flow('a', 'c', 3_000_000), flow('a', 'b', 50_000)]), at, 15)).toEqual(new Set([pairKey(flow('a', 'b'))]));
		expect(hiddenOf(g(at, [flow('a', 'b'), flow('a', 'c', 1000)]), at, 15)).toEqual(new Set([pairKey(flow('a', 'b'))])); // without data, lightest of all
	});
	it('leaves out a light edge once more than 0.3 of it runs under heavier ones, and brings it back below 0.25', () => {
		const light = pairKey(flow('l0', 'l1'));
		expect(hiddenOf(across(6), placed(across(6)), 15)).toEqual(new Set([light]));
		expect(hiddenOf(across(5), placed(across(5)), 15, new Set([light]))).toEqual(new Set([light])); // 0.28: still out
		expect(hiddenOf(across(4), placed(across(4)), 15, new Set([light]))).toEqual(new Set()); // 0.22: back
	});
	it('leaves out mostly light edges of a crowded mesh, and never the heaviest', () => {
		const eight = ids(8), full: MapGraph = { ...mapOf(eight), edges: mapOf(eight, eight.flatMap((a, i) => eight.slice(i + 1).map((b) => `${a}-${b}`))).edges
			.map((e, i) => ({ ...e, ab: { rate: 10_000 * (i + 1) } })) };
		const hidden = hiddenOf(full, meshLayout(full, mapBox(full), new Map()), 15), byWeight = [...full.edges].sort((e, f) => f.ab!.rate - e.ab!.rate);
		const mean = (es: MapEdge[]) => es.reduce((s, e) => s + e.ab!.rate, 0) / es.length;
		expect(hidden.size).toBeGreaterThan(0);
		expect(hidden.has(pairKey(byWeight[0]))).toBe(false);
		expect(mean(full.edges.filter((e) => hidden.has(pairKey(e))))).toBeLessThan(mean(full.edges.filter((e) => !hidden.has(pairKey(e)))));
	});
});

describe('sidesOf', () => {
	const g = (nodes: string[], edges: MapEdge[]): MapGraph => ({ nodes: nodes.map((id) => ({ id, name: id.toUpperCase(), hue: 0, angle: 0, sat: 0, shift: 0, me: false, known: true })), edges, fastest: 0 });
	const down: MapEdge = { a: 'a', b: 'b', relayed: false };
	const at: Placed = new Map([['a', { x: 500, y: 100 }], ['b', { x: 500, y: 300 }]]);
	it('keeps a caption below its node while that is clear', () => {
		expect(sidesOf(g(['a', 'b'], []), at, 15, { w: MAP_W, h: 400 })).toEqual(new Map([['a', 'below'], ['b', 'below']]));
	});
	it('moves a caption off an edge leaving its node', () => {
		const sides = sidesOf(g(['a', 'b'], [down]), at, 15, { w: MAP_W, h: 400 });
		expect(sides.get('a')).toBe('right');
		expect(sides.get('b')).toBe('below');
	});
	it('stays inside the box', () => {
		const corner: Placed = new Map([['a', { x: 60, y: 60 }], ['b', { x: 60, y: 300 }]]);
		expect(sidesOf(g(['a', 'b'], [down]), corner, 15, { w: MAP_W, h: 400 }).get('a')).toBe('right');
		const right: Placed = new Map([['a', { x: 940, y: 60 }], ['b', { x: 940, y: 300 }]]);
		expect(sidesOf(g(['a', 'b'], [down]), right, 15, { w: MAP_W, h: 400 }).get('a')).toBe('left');
		const low: Placed = new Map([['a', { x: 500, y: 100 }], ['b', { x: 500, y: 370 }]]); // no room below
		expect(sidesOf(g(['a', 'b'], []), low, 15, { w: MAP_W, h: 400 }).get('b')).not.toBe('below');
	});
	it('keeps two neighbours’ captions apart', () => {
		const near: Placed = new Map([['a', { x: 500, y: 100 }], ['b', { x: 560, y: 100 }]]), graph = g(['a', 'b'], []), sides = sidesOf(graph, near, 15, { w: MAP_W, h: 400 });
		const [p, q] = graph.nodes.map((n) => captionBox(n, near.get(n.id)!, sides.get(n.id)!));
		expect(p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1).toBe(false);
	});
	it('keeps its previous side unless another is plainly better', () => {
		expect(sidesOf(g(['a', 'b'], []), at, 15, { w: MAP_W, h: 400 }, new Map([['a', 'left']])).get('a')).toBe('left');
		expect(sidesOf(g(['a', 'b'], [down]), at, 15, { w: MAP_W, h: 400 }, new Map([['a', 'below']])).get('a')).toBe('right'); // the edge runs through it
	});
});

describe('glide', () => {
	it('moves on a layout that shifts someone more than half a unit from where they are drawn, or adds or drops someone', () => {
		const drawn: Placed = new Map([['a', { x: 100, y: 100 }], ['b', { x: 300, y: 200 }]]);
		const nudged = (dx: number, dy: number): Placed => new Map([...drawn, ['b', { x: 300 + dx, y: 200 + dy }]]);
		expect(shifted(drawn, nudged(0.5, 0))).toBe(false);
		expect(shifted(drawn, nudged(0, -0.5))).toBe(false);
		expect(shifted(drawn, nudged(0.375, 0.375))).toBe(true);
		expect(shifted(drawn, new Map([...drawn, ['c', { x: 1, y: 1 }]]))).toBe(true);
		expect(shifted(drawn, new Map([['a', { x: 100, y: 100 }]]))).toBe(true);
		expect(shifted(drawn, new Map([['a', { x: 100, y: 100 }], ['c', { x: 300, y: 200 }]]))).toBe(true);
		expect(shifted(new Map(), new Map())).toBe(false);
	});
	it('eases out on a cubic: 0.875 of the way at half time, held at its ends', () => {
		expect([0, 0.5, 1, -1, 2].map(easeOut)).toEqual([0, 0.875, 1, 0, 1]);
	});
	const from: Placed = new Map([['a', { x: 0, y: 0 }], ['b', { x: 100, y: 200 }], ['gone', { x: 1, y: 1 }]]);
	const to: Placed = new Map([['a', { x: 100, y: 100 }], ['b', { x: 0, y: 0 }], ['new', { x: 7, y: 8 }]]);
	it('moves each node from where it was towards where it goes; a new one starts there, one that left is dropped', () => {
		expect(glide(from, to, 0)).toEqual(new Map([['a', { x: 0, y: 0 }], ['b', { x: 100, y: 200 }], ['new', { x: 7, y: 8 }]]));
		expect(glide(from, to, 0.5)).toEqual(new Map([['a', { x: 87.5, y: 87.5 }], ['b', { x: 12.5, y: 25 }], ['new', { x: 7, y: 8 }]]));
		expect(glide(from, to, 1)).toEqual(to);
		expect(glide(from, to, 3)).toEqual(to);
		expect(glide(from, to, -1)).toEqual(glide(from, to, 0));
	});
});
