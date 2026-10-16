import { MAX_KIDS } from '../../../convex/cowatchRules';

export type TreePeer = { _id: string; film?: string; parent?: string; unreachable: boolean };

/** Each peer's distance from `source` (who put film `film` on) through parent links, or null if it isn't connected. */
export function depths(peers: TreePeer[], film: string, source: string) {
	const byId = new Map(peers.map((p) => [p._id, p]));
	const depth = new Map<string, number | null>();
	for (const p of peers) {
		let d = 0, q: TreePeer | undefined = p;
		while (q && q._id !== source && q.film === film && d <= peers.length) { q = q.parent ? byId.get(q.parent) : undefined; d++; }
		depth.set(p._id, q?._id === source && q.film === film ? d : null);
	}
	return depth;
}

/** Peers `me` could get the film from, best first: connected to its source, with room for another child. Fewest
 * children plus fewest hops wins, which spreads the sending over everyone while keeping the tree shallow. */
export function parentsFor(me: string, peers: TreePeer[], film: string, source: string, n = 3) {
	const depth = depths(peers, film, source);
	const kids = (id: string) => peers.filter((p) => p.parent === id && p.film === film).length;
	return peers
		.filter((p) => p._id !== me && depth.get(p._id) != null && !p.unreachable && kids(p._id) < MAX_KIDS)
		.map((p) => ({ id: p._id, score: kids(p._id) + depth.get(p._id)!, depth: depth.get(p._id)! }))
		.sort((a, b) => a.score - b.score || a.depth - b.depth)
		.slice(0, n)
		.map((c) => c.id);
}
