import { MAX_KIDS } from '../../../../convex/cowatchRules';

export type TreePeer = { _id: string; film?: string; parent?: string; unreachable: boolean; seed?: boolean; persistent?: boolean };

/** Distance from an available copy: the current film's original source or an independent complete seed. */
export function depths(peers: readonly TreePeer[], film: string, source: string) {
	const byId = new Map(peers.map((p) => [p._id, p]));
	const depth = new Map<string, number | null>();
	for (const p of peers) {
		const visited = new Set<string>();
		let d = 0, q: TreePeer | undefined = p;
		let result: number | null = null;
		while (q && q.film === film && !q.unreachable && !visited.has(q._id)) {
			if (q._id === source || q.seed) { result = d; break; }
			visited.add(q._id);
			q = q.parent ? byId.get(q.parent) : undefined;
			d++;
		}
		depth.set(p._id, result);
	}
	return depth;
}

/** Follow actual parent edges even past seeds: a root shortcut must not conceal a new or existing cycle. */
export function wouldCycle(me: string, parent: string, peers: readonly TreePeer[]) {
	const byId = new Map(peers.map((p) => [p._id, p]));
	const visited = new Set<string>();
	let id: string | undefined = parent;
	while (id) {
		if (id === me || visited.has(id)) return true;
		visited.add(id);
		id = byId.get(id)?.parent;
	}
	return false;
}

/** Available parents with spare fanout. Children plus hops keeps the tree shallow; equally placed complete
 * copies prefer durable caches. Connection success, not source identity or signaling role, decides reachability. */
export function parentsFor(me: string, peers: readonly TreePeer[], film: string, source: string, n = 3) {
	const depth = depths(peers, film, source);
	const kids = (id: string) => peers.filter((p) => p.parent === id && p.film === film).length;
	return peers
		.filter((p) => p._id !== me && depth.get(p._id) != null && !wouldCycle(me, p._id, peers) && kids(p._id) < MAX_KIDS)
		.map((p) => ({
			id: p._id, score: kids(p._id) + depth.get(p._id)!, depth: depth.get(p._id)!,
			stability: p.seed ? (p.persistent ? 2 : 1) : 0
		}))
		.sort((a, b) => a.score - b.score || a.depth - b.depth || b.stability - a.stability)
		.slice(0, n)
		.map((c) => c.id);
}
