/** How a peer whose uplink is saturated shares it among the neighbours that want start blocks of it (design note §1,
 * Kumar–Ross): what each should get, and a deficit round robin over frames that gives them that. Pure, no
 * connections: the swarm feeds it what its neighbours say and asks it before each frame. */

/** A neighbour wanting start blocks: what it can forward, B/s (`min`: only a lower bound), and what it says it receives
 * in all, B/s (null if it hasn't said lately). */
export type Want = { id: string; capacity: number; min?: boolean; rx: number | null };

/** What each of `wants` should get of an upload `U`, B/s. With uᵢ what each can forward,
 *   rᵢ = min(uᵢ/(N−1), U·uᵢ/Σu) + (U − Σⱼ min(uⱼ/(N−1), U·uⱼ/Σu)) / N
 * network-bound (U ≥ Σu/(N−1)), each its stripe uᵢ/(N−1) to pass on to the N−1 others, and the rest evenly;
 * source-bound, U split by capacity, every bit sent once. A capacity known only as a lower bound is taken as at least
 * the largest known (optimism: one not yet asked much hasn't shown what it can). One receiving under U/N in all gets at
 * least U/N, the others sharing what is left in their ratio: never less than an even share (I1). */
export function targets(U: number, wants: readonly Want[]): Map<string, number> {
	const n = wants.length, largest = Math.max(0, ...wants.map((w) => w.capacity));
	let u = wants.map((w) => (w.min ? Math.max(w.capacity, largest) : w.capacity));
	if (!(u.reduce((a, b) => a + b, 0) > 0)) u = wants.map(() => 1); // nothing known: evenly
	const sum = u.reduce((a, b) => a + b, 0);
	const base = u.map((x) => (n === 1 ? U : Math.min(x / (n - 1), (U * x) / sum)));
	const left = Math.max(0, U - base.reduce((a, b) => a + b, 0));
	const r = base.map((x) => x + left / n), even = U / n;
	const floored = wants.map((w) => w.rx !== null && w.rx < even);
	if (floored.some(Boolean)) {
		let fixed = 0, rest = 0;
		r.forEach((x, k) => { if (floored[k]) fixed += (r[k] = Math.max(x, even)); else rest += x; });
		const scale = rest > 0 ? Math.max(0, U - fixed) / rest : 0;
		r.forEach((x, k) => { if (!floored[k]) r[k] = x * scale; });
	}
	return new Map(wants.map((w, k) => [w.id, r[k]]));
}

// A round no contender's lanes have finished in this long ends anyway: one may be slow to drain. As long as a round is
// at the upload (the swarm's quanta are 250 ms of each target), so one held behind a slow contender still gets about
// its target, not half of it.
const ROUND_MS = 250;

/** Deficit round robin among the neighbours contending for a tier of this uplink. Each round, every contender's deficit
 * grows by its quantum (∝ its target); a frame goes while its neighbour's deficit covers it; one that has had its
 * share waits while another still has its own to send. Work-conserving: a round begins as soon as no contender has a
 * frame's worth left, and one that stops contending starts afresh. A quantum under a frame carries over. */
export class Drr {
	private deficit = new Map<string, number>();
	private began = -Infinity;
	/** Rounds begun: a lane held for another's share may go now. */
	rounds = 0;

	/** Whether neighbour `id` may send `bytes` now, the contenders' quanta `quanta` (bytes a round); charged if so. */
	take(id: string, bytes: number, quanta: ReadonlyMap<string, number>, now: number): boolean {
		if (!quanta.has(id)) return true;
		for (const j of this.deficit.keys()) if (!quanta.has(j)) this.deficit.delete(j);
		const d = (j: string) => this.deficit.get(j) ?? 0;
		const add = (k: number) => {
			for (const [j, q] of quanta) this.deficit.set(j, Math.min(d(j) + k * q, k * q + 2 * Math.max(q, bytes)));
			this.began = now;
			this.rounds++;
		};
		if (d(id) < bytes && now - this.began >= ROUND_MS) add(1);
		if (d(id) < bytes) {
			if ([...quanta.keys()].some((j) => j !== id && d(j) >= bytes)) return false;
			// As many rounds as it takes the first of them to have a frame's worth (quanta under a frame carry over).
			add(Math.min(...[...quanta].map(([j, q]) => Math.ceil((bytes - d(j)) / Math.max(1, q)))));
			if (d(id) < bytes) return false;
		}
		this.deficit.set(id, d(id) - bytes);
		return true;
	}
}
