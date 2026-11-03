// Which links keep the room mesh whole, decided from the neighbours in status records. Pure: every browser with the same
// records gets the same answers, so at most one peer in a connected part of the graph acts at a time: both sides of a weak
// spot can't dial at once, and drops can't add up to a split. Views differ for a moment as records flood, so two peers can
// still dial each other, which costs a link surplus trims later.
//
// Repair only dials between blocks (the 2-connected pieces cut vertices join), which merges them. Surplus only drops a link
// whose ends stay in one block, and taking a link out of a 2-connected block leaves one block only if it leaves its ends
// together, so no block changes. It can't undo a mend, and repair never dials what surplus dropped.
//
// A weak spot is always a cut vertex: with 3 or more peers, one end of any bridge is one, and a graph with none has no
// bridge. Two peers alone have a bridge and no third to dial, which is fine. A part the graph has already split from is
// out of reach, for signals too: the door list heals that.
import { compareKeys } from './state';
import type { Key } from './wire';

export type Graph = Map<Key, Key[]>; // from status records, undirected once read
export const NEIGHBOURS = 3, DOOR_HOLDERS = 3;
type Links = Map<Key, Set<Key>>;

export const doorHolders = (present: Key[]) => [...new Set(present)].sort(compareKeys).slice(0, DOOR_HOLDERS);

/** Silence worth asking Convex about at once: at least 2, and at least a quarter of those known. */
export const suspicious = (silent: number, known: number) => silent >= 2 && silent * 4 >= known;

/** A link is there if either end lists it. A listed peer with no status of its own isn't. */
function read(g: Graph) {
	const links: Links = new Map([...g.keys()].map((k) => [k, new Set<Key>()]));
	for (const [a, listed] of g) for (const b of listed) {
		if (a === b || !links.has(b)) continue;
		links.get(a)!.add(b);
		links.get(b)!.add(a);
	}
	return links;
}

/** What `from` reaches, not passing through `without`. */
function reach(links: Links, from: Key, without?: Key) {
	const seen = new Set([from]);
	for (const v of seen) for (const w of links.get(v)!) if (w !== without) seen.add(w);
	return seen;
}

/** Tarjan's articulation points and blocks of what `root` reaches. */
function blocks(links: Links, root: Key) {
	const order = new Map<Key, number>(), cuts = new Set<Key>(), found: Set<Key>[] = [], path: Key[] = [];
	const walk = (v: Key, parent: Key | null) => {
		const mine = order.size;
		let low = mine, children = 0;
		order.set(v, mine);
		path.push(v);
		for (const w of links.get(v)!) {
			if (w === parent) continue;
			const seen = order.get(w);
			if (seen !== undefined) { low = Math.min(low, seen); continue; }
			children++;
			const below = walk(w, v);
			low = Math.min(low, below);
			if (below < mine) continue;
			if (parent !== null) cuts.add(v);
			found.push(new Set([v, ...path.splice(path.lastIndexOf(w))]));
		}
		if (parent === null && children > 1) cuts.add(v);
		return low;
	};
	walk(root, null);
	return { cuts, found };
}

/** What losing `cut` would leave apart, smallest first, then lowest key first, each in key order. */
function sides(links: Links, cut: Key) {
	const seen = new Set<Key>(), out: Key[][] = [];
	for (const n of links.get(cut)!) {
		if (seen.has(n)) continue;
		const side = [...reach(links, n, cut)].sort(compareKeys);
		side.forEach((k) => seen.add(k));
		out.push(side);
	}
	return out.sort((a, b) => a.length - b.length || compareKeys(a[0], b[0]));
}

/** A peer this one should dial so no single peer or link's loss splits the graph, or null. `failed`: pairs known not to connect. */
export function repair(g: Graph, me: Key, failed: (a: Key, b: Key) => boolean): Key | null {
	const links = read(g);
	if (!links.has(me)) return null;
	for (const cut of [...blocks(links, me).cuts].sort(compareKeys)) {
		const all = sides(links, cut);
		for (const side of all) {
			const others = all.filter((s) => s !== side).flat().sort(compareKeys);
			for (const a of side) for (const b of others) if (!failed(a, b) && !failed(b, a)) return a === me ? b : null;
		}
	}
	return null;
}

/** A neighbour this one should drop: it has more than NEIGHBOURS, and the graph is as whole without that link. */
export function surplus(g: Graph, me: Key): Key | null {
	const links = read(g);
	if (!links.has(me)) return null;
	// The end with more neighbours chooses, then the higher key: the door holders, the lowest keys, are the ones with extra.
	const busier = (a: Key, b: Key) => links.get(b)!.size - links.get(a)!.size || compareKeys(b, a);
	for (const a of [...reach(links, me)].filter((k) => links.get(k)!.size > NEIGHBOURS).sort(busier)) {
		for (const b of [...links.get(a)!].filter((k) => busier(a, k) < 0).sort(busier)) {
			links.get(a)!.delete(b);
			links.get(b)!.delete(a);
			const stays = blocks(links, a).found.some((block) => block.has(a) && block.has(b));
			links.get(a)!.add(b);
			links.get(b)!.add(a);
			if (stays) return a === me ? b : null;
		}
	}
	return null;
}
