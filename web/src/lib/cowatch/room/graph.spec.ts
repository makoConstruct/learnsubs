import { describe, expect, it } from 'vitest';
import { doorHolders, NEIGHBOURS, repair, surplus, suspicious, type Graph } from './graph';
import type { Key } from './wire';

/** Lists each link at both ends: 'a-b c-d', and a peer with none as 'e'. */
function graph(links: string): Graph {
	const g: Graph = new Map();
	for (const link of links.split(' ')) {
		const [a, b] = link.split('-');
		if (!g.has(a)) g.set(a, []);
		if (b) { if (!g.has(b)) g.set(b, []); g.get(a)!.push(b); g.get(b)!.push(a); }
	}
	return g;
}
const never = () => false;
const these = (...pairs: string[]) => (a: Key, b: Key) => pairs.includes(`${a}-${b}`) || pairs.includes(`${b}-${a}`);
const peers = (g: Graph) => [...g.keys()];
/** Who gets an answer, as `{ me: answer }`. */
const repairs = (g: Graph, failed: (a: Key, b: Key) => boolean = never) =>
	Object.fromEntries(peers(g).flatMap((p) => { const to = repair(g, p, failed); return to ? [[p, to]] : []; }));
const drops = (g: Graph) => Object.fromEntries(peers(g).flatMap((p) => { const to = surplus(g, p); return to ? [[p, to]] : []; }));

const RING = 'a-b b-c c-d d-a', K4 = 'a-b a-c a-d b-c b-d c-d', K5 = `${K4} a-e b-e c-e d-e`;

describe('doorHolders', () => {
	it('is the 3 lowest', () => expect(doorHolders(['d', 'b', 'e', 'a', 'c'])).toEqual(['a', 'b', 'c']));
	it('is fewer if there are fewer', () => {
		expect(doorHolders(['b', 'a'])).toEqual(['a', 'b']);
		expect(doorHolders([])).toEqual([]);
	});
	it('leaves its argument alone', () => {
		const present = ['b', 'a'];
		doorHolders(present);
		expect(present).toEqual(['b', 'a']);
	});
});

describe('repair', () => {
	it('is null on a ring and on a 2-connected graph', () => {
		expect(repairs(graph(RING))).toEqual({});
		expect(repairs(graph(K4))).toEqual({});
		expect(repairs(graph('a-b b-c c-d d-a a-c'))).toEqual({});
	});
	it('is null at 1 and 2 peers: a single link is fine', () => {
		expect(repairs(graph('a'))).toEqual({});
		expect(repairs(graph('a-b'))).toEqual({});
	});
	it('on a line, only the lowest key of the smaller side answers', () => {
		expect(repairs(graph('a-b b-c'))).toEqual({ a: 'c' });
		expect(repairs(graph('b-a a-c'))).toEqual({ b: 'c' }); // the weak spot itself can hold the lowest key
		expect(repairs(graph('c-b b-a'))).toEqual({ a: 'c' });
	});
	it('both ends of a longer line never dial each other at once', () => {
		// The ends hold the lowest keys, and each is the smaller side of a different weak spot.
		expect(repairs(graph('a-c c-d d-b'))).toEqual({ a: 'b' });
	});
	it('the smaller side dials, even if the larger holds the lowest key', () => {
		expect(repairs(graph('a-b b-c c-a a-d'))).toEqual({ d: 'b' });
	});
	it('takes the lowest key of the other side of a peer with three sides, not the weak spot', () => {
		expect(repairs(graph('a-d d-b d-c'))).toEqual({ a: 'b' });
	});
	it('skips failed pairs and picks the next lowest', () => {
		const g = graph('a-b b-c c-a a-d');
		expect(repairs(g, these('d-b'))).toEqual({ d: 'c' });
		expect(repairs(g, (a, b) => a === 'b' && b === 'd')).toEqual({ d: 'c' }); // either way round
	});
	it('passes to the next on the smaller side when the lowest has failed with all across', () => {
		const g = graph('p-m q-m p-q m-r m-s r-s m-t r-t');
		expect(repairs(g, these('p-r', 'p-s', 'p-t'))).toEqual({ q: 'r' });
	});
	it('tries the other sides of a peer with three sides when the smallest has failed with all', () => {
		expect(repairs(graph('a-d d-b d-c'), these('a-b', 'a-c'))).toEqual({ b: 'c' });
	});
	it('is null when every pair across has failed', () => {
		expect(repairs(graph('a-b b-c'), these('a-c'))).toEqual({});
		expect(repairs(graph('a-b b-c c-a a-d'), these('d-b', 'd-c'))).toEqual({});
	});
	it('moves on to a weak spot that can still be mended', () => {
		expect(repairs(graph('a-b b-c c-d d-e'), these('a-c', 'a-d', 'a-e'))).toEqual({ b: 'd' });
	});
	it("leaves a split to the door list: it can't signal across it", () => {
		expect(repairs(graph('a-b c-d'))).toEqual({});
		expect(repairs(graph('a e-f f-g'))).toEqual({ e: 'g' });
	});
	it('counts a link either end lists', () => {
		const g: Graph = new Map([['a', ['b']], ['b', ['c']], ['c', []]]);
		expect(repairs(g)).toEqual({ a: 'c' });
		expect(repairs(new Map([['a', ['b', 'c']], ['b', ['c']], ['c', []]]))).toEqual({});
	});
	it('ignores a peer listed with no status of its own', () => {
		const g: Graph = new Map([['a', ['b', 'ghost']], ['b', ['a', 'ghost']]]);
		expect(repairs(g)).toEqual({});
		expect(repair(g, 'ghost', never)).toBe(null);
		// Were `ghost` counted, this ring would have no weak spot.
		expect(repairs(new Map([['a', ['b', 'ghost']], ['b', ['c']], ['c', ['ghost']]]))).toEqual({ a: 'c' });
	});
	it('two views can dial each other: expected, and it costs a link', () => {
		expect(repair(graph('a-c c-b'), 'a', never)).toBe('b'); // a hasn't heard of e yet
		expect(repair(graph('a-c c-b a-e e-c'), 'b', never)).toBe('a'); // b has
	});
	it('is null for a peer not in the graph', () => expect(repair(graph('a-b b-c'), 'z', never)).toBe(null));
});

describe('surplus', () => {
	it('is null at 3 neighbours', () => {
		expect(NEIGHBOURS).toBe(3);
		expect(drops(graph(K4))).toEqual({});
	});
	it('one peer drops one link, and the higher-keyed end chooses between equals', () => {
		expect(drops(graph(K5))).toEqual({ e: 'd' });
	});
	it('the end with more neighbours chooses, so a low key can still shed its joiners', () => {
		expect(drops(graph('a-b a-c a-d a-e b-c c-d d-e e-b'))).toEqual({ a: 'e' });
	});
	it("doesn't take a link whose loss leaves a cut vertex or bridge", () => {
		expect(drops(graph('h-a h-b h-c h-d i-a i-b i-c i-d'))).toEqual({}); // each of a..d has only 2
		expect(drops(graph('a-b a-c a-d a-e'))).toEqual({});
	});
	it('trims far from a weak spot nobody can mend', () => {
		const g = graph(`${K5} a-z`), hopeless = (a: Key, b: Key) => a === 'z' || b === 'z';
		expect(repairs(g, hopeless)).toEqual({});
		expect(drops(g)).toEqual({ a: 'e' });
		unlink(g, 'a', 'e');
		expect(drops(g)).toEqual({ d: 'c' });
		unlink(g, 'd', 'c');
		expect(drops(g)).toEqual({ b: 'a' });
		unlink(g, 'b', 'a');
		expect(drops(g)).toEqual({}); // nobody has more than 3 now, and z never lost its link
		expect(plain(g).get('z')).toEqual(new Set(['a']));
	});
	it("doesn't undo a mend that leaves the weak spot's cut vertex a cut vertex", () => {
		// m has three sides: z, a's and e's. z can't reach anyone, so repair joins the other two, and m is still a cut vertex.
		const g = graph('a-b a-c a-d m-b m-c m-d e-f e-g e-h m-f m-g m-h m-z'), hopeless = (a: Key, b: Key) => a === 'z' || b === 'z';
		expect(repairs(g, hopeless)).toEqual({ a: 'e' });
		link(g, 'a', 'e');
		expect(repairs(g, hopeless)).toEqual({});
		expect(plain(g).get('a')!.size).toBeGreaterThan(NEIGHBOURS); // a and e could drop it, if it weren't a mend
		expect(drops(g)).toEqual({});
	});
	it('picks a removable link past those that are not', () => {
		// Two K4s joined by h-i and c-f: i and h rank first, but h-i is one of the two links holding it together.
		expect(drops(graph('a-b a-c a-h b-c b-h c-h d-e d-f d-i e-f e-i f-i h-i c-f'))).toEqual({ i: 'f' });
	});
	it('counts a link either end lists, and ignores a peer with no status', () => {
		const g: Graph = new Map([['a', ['b', 'c', 'd', 'e', 'ghost']], ['b', ['c', 'e']], ['c', ['d']], ['d', ['e']], ['e', []]]);
		expect(drops(g)).toEqual({ a: 'e' });
		expect(surplus(g, 'ghost')).toBe(null);
		expect(surplus(graph('a-b'), 'z')).toBe(null);
	});
});

describe('suspicious', () => {
	it('is at least 2, and at least a quarter of those known', () => {
		expect(suspicious(1, 2)).toBe(false);
		expect(suspicious(2, 8)).toBe(true);
		expect(suspicious(2, 9)).toBe(false);
		expect(suspicious(2, 20)).toBe(false);
		expect(suspicious(5, 20)).toBe(true);
		expect(suspicious(0, 0)).toBe(false);
	});
});

// What follows checks the answers with slow, plain definitions that share nothing with graph.ts.
type Plain = Map<Key, Set<Key>>;
function plain(g: Graph): Plain {
	const out: Plain = new Map(peers(g).map((p) => [p, new Set<Key>()]));
	for (const [a, ns] of g) for (const b of ns) if (a !== b && out.has(b)) { out.get(a)!.add(b); out.get(b)!.add(a); }
	return out;
}
function groups(p: Plain, without?: Key, cut?: [Key, Key]) {
	const seen = new Set<Key>(), out: Key[][] = [];
	for (const start of p.keys()) {
		if (start === without || seen.has(start)) continue;
		const group = [start];
		seen.add(start);
		for (const v of group) for (const w of p.get(v)!) {
			if (w === without || seen.has(w) || (cut && ((v === cut[0] && w === cut[1]) || (v === cut[1] && w === cut[0])))) continue;
			seen.add(w);
			group.push(w);
		}
		out.push(group);
	}
	return out;
}
/** The pairs each weak spot could be mended by: empty lists are weak spots no pair can mend. */
function weakSpots(p: Plain) {
	const before = groups(p).length, spots: { name: string; across: [Key, Key][] }[] = [];
	const crossing = (split: Key[][]) => split.flatMap((s, i) => split.slice(i + 1).flatMap((t) => s.flatMap((a) => t.map((b) => [a, b] as [Key, Key]))));
	for (const v of p.keys()) {
		const split = groups(p, v);
		if (split.length > before - (p.get(v)!.size ? 0 : 1)) {
			const mine = groups(p).find((g) => g.includes(v))!;
			spots.push({ name: `peer ${v}`, across: crossing(split.filter((s) => s.some((k) => mine.includes(k)))) });
		}
	}
	for (const [a, ns] of p) for (const b of ns) {
		if (a > b || groups(p, undefined, [a, b]).length === before) continue;
		const mine = groups(p).find((g) => g.includes(a))!;
		if (mine.length < 3) continue; // two peers on their own have no third to dial
		spots.push({ name: `link ${a}-${b}`, across: crossing(groups(p, undefined, [a, b]).filter((s) => s.some((k) => mine.includes(k)))).filter(([x, y]) => !p.get(x)!.has(y)) });
	}
	return spots;
}
/** How many pieces losing each peer leaves, and which links can't be lost: the same shape, the same weak spots and sides. */
const shape = (p: Plain) => ({
	sides: Object.fromEntries([...p.keys()].sort().map((v) => [v, groups(p, v).length])),
	spots: weakSpots(p).map((s) => s.name).sort()
});
/** Small and repeatable: the same graphs on every run. */
function random(seed: number) {
	let s = seed >>> 0;
	return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}
function randomGraph(rand: () => number, most: number) {
	const n = 1 + Math.floor(rand() * most), keys = Array.from({ length: n }, (_, i) => `k${i}`), density = rand();
	keys.sort(() => rand() - 0.5); // key order has nothing to do with the order peers appear
	const g: Graph = new Map(keys.map((k) => [k, []]));
	keys.forEach((a, i) => keys.slice(i + 1).forEach((b) => {
		if (rand() >= density) return;
		const r = rand(); // a status can list a neighbour that doesn't list it back
		if (r < 0.7) g.get(a)!.push(b);
		if (r >= 0.3) g.get(b)!.push(a);
	}));
	if (rand() < 0.2) g.get(keys[0])!.push('ghost');
	return g;
}
const pair = (a: Key, b: Key) => (a < b ? `${a}-${b}` : `${b}-${a}`);
const link = (g: Graph, a: Key, b: Key) => g.get(a)!.push(b);
const unlink = (g: Graph, a: Key, b: Key) => {
	g.set(a, g.get(a)!.filter((k) => k !== b));
	g.set(b, g.get(b)!.filter((k) => k !== a));
};

describe('every peer acting on the same graph', () => {
	const GRAPHS = 400;
	it('mends a random graph, or stops with every pair across failed, and at most one peer dials at a time', () => {
		let dials = 0, stuck = 0;
		for (let seed = 1; seed <= GRAPHS; seed++) {
			const rand = random(seed), g = randomGraph(rand, 8), keys = peers(g), hopeless = rand() < 0.5 ? 0.3 : 0;
			const bad = new Set(keys.flatMap((a) => keys.filter((b) => a < b && rand() < hopeless).map((b) => pair(a, b))));
			const known = new Set<string>(), failed = (a: Key, b: Key) => known.has(pair(a, b));
			let rounds = 0;
			for (;;) {
				const dialling = Object.entries(repairs(g, failed));
				// One component, one dial, whatever the view: both sides of a weak spot can't dial at once.
				for (const group of groups(plain(g))) expect(dialling.filter(([me]) => group.includes(me)).length, `seed ${seed}`).toBeLessThanOrEqual(1);
				if (!dialling.length) break;
				expect(++rounds, `seed ${seed} doesn't settle`).toBeLessThanOrEqual((keys.length * keys.length) / 2);
				for (const [me, to] of dialling) {
					dials++;
					expect(plain(g).get(me)!.has(to), `seed ${seed}: dials a neighbour`).toBe(false);
					expect(failed(me, to), `seed ${seed}: dials a failed pair`).toBe(false);
					if (bad.has(pair(me, to))) known.add(pair(me, to));
					else link(g, me, to);
				}
			}
			const spots = weakSpots(plain(g));
			for (const spot of spots) for (const [a, b] of spot.across) expect(failed(a, b), `seed ${seed}: ${spot.name} has ${a}-${b} left to try`).toBe(true);
			if (!hopeless) expect(spots, `seed ${seed}`).toEqual([]);
			if (spots.length) stuck++;
		}
		expect(dials).toBeGreaterThan(GRAPHS / 4); // it was tested on something
		expect(stuck).toBeGreaterThan(0);
	});

	it('repair and surplus never undo each other, and every drop leaves the graph as whole', () => {
		let added = 0, dropped = 0;
		for (let seed = 1; seed <= GRAPHS; seed++) {
			const rand = random(seed + 1000), g = randomGraph(rand, 9), keys = peers(g);
			const bad = new Set(keys.flatMap((a) => keys.filter((b) => a < b && rand() < 0.1).map((b) => pair(a, b))));
			const failed = (a: Key, b: Key) => bad.has(pair(a, b)) && seed % 2 === 0;
			const addedHere = new Set<string>(), droppedHere = new Set<string>();
			for (let rounds = 0; ; rounds++) {
				expect(rounds, `seed ${seed} doesn't settle`).toBeLessThanOrEqual(keys.length ** 2);
				const dialling = Object.entries(repairs(g, failed)), dropping = Object.entries(drops(g));
				for (const group of groups(plain(g))) expect(dropping.filter(([me]) => group.includes(me)).length, `seed ${seed}`).toBeLessThanOrEqual(1);
				if (!dialling.length && !dropping.length) break;
				for (const [me, to] of dialling) {
					link(g, me, to);
					added++;
					expect(droppedHere.has(pair(me, to)), `seed ${seed}: dialled what was dropped`).toBe(false);
					// A link repair just added is one surplus can't drop: the weak spot it mended would be back.
					for (const [a, b] of Object.entries(drops(g))) expect(pair(a, b), `seed ${seed}`).not.toBe(pair(me, to));
					expect(addedHere.has(pair(me, to)), `seed ${seed}: dialled twice`).toBe(false);
					addedHere.add(pair(me, to));
				}
				for (const [me, to] of dropping) {
					const before = shape(plain(g));
					unlink(g, me, to);
					dropped++;
					expect(plain(g).get(me)!.size, `seed ${seed}`).toBeGreaterThanOrEqual(NEIGHBOURS);
					expect(shape(plain(g)), `seed ${seed}: ${me} dropped ${to}`).toEqual(before);
					droppedHere.add(pair(me, to));
				}
			}
		}
		expect(added).toBeGreaterThan(GRAPHS / 4);
		expect(dropped).toBeGreaterThan(GRAPHS / 4);
	});

	it('the two ends of a link never both choose it, on graphs with something to drop', () => {
		let chosen = 0;
		for (let seed = 1; seed <= GRAPHS; seed++) {
			const g = randomGraph(random(seed + 2000), 9), answers = Object.entries(drops(g));
			for (const group of groups(plain(g))) expect(answers.filter(([me]) => group.includes(me)).length, `seed ${seed}`).toBeLessThanOrEqual(1);
			for (const [me, to] of answers) {
				chosen++;
				expect(surplus(g, to), `seed ${seed}`).not.toBe(me);
				const m = plain(g).get(me)!.size, t = plain(g).get(to)!.size;
				expect(m > NEIGHBOURS, `seed ${seed}`).toBe(true);
				expect(m > t || (m === t && me > to), `seed ${seed}`).toBe(true);
			}
		}
		expect(chosen).toBeGreaterThan(10);
	});
});
