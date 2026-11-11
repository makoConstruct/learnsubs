/** What a mesh peer knows of the others: who is connected to whom, each peer's spare capacity and NAT, gossiped a few
 * hops out. Pure bookkeeping, no connections: it answers who to dial, and which neighbour a message for a peer that
 * isn't one should go through. */

export type Nat = 'open' | 'cone' | 'symmetric' | 'unknown';

export type PeerInfo = {
	id: string;
	neighbours: string[];
	share: number; // fraction of the film the peer has
	ahead?: number; // fraction of what's left of the film from its playhead that it has
	nat: Nat;
	capacity: number; // bytes per second it can forward (swarm.ts forwarding) ...
	min?: true; // ... only a lower bound: its upload not yet seen saturated
	spare: boolean; // it has room for more neighbours
	saturated: boolean;
	want: boolean; // it is short of neighbours or pieces and would like to be dialled
	hops: number; // how many gossip steps away its entry came from; 0 for me
	at: number; // when the peer wrote it
};

type Failed = [string, string, number];

const MAX_HOPS = 4; // entries this far away aren't passed on
const MAX_FORGOTTEN = 1024;
const FAIL_MS = 2 * 60_000; // a pair that couldn't connect isn't dialled again for this long
const BACK_MS = 15_000; // a peer whose entry comes this much newer than its last had been out of reach: three exchanges with none
const LOW_CAPACITY = 250_000; // below this a peer keeps few neighbours
const HIGH_CAPACITY = 2_500_000; // an open peer above this keeps many

/** Classifies NAT behaviour from the `candidate:` lines of a gathered offer or answer. */
export function natClass(candidates: string[]): Nat {
	const hosts: string[] = [];
	const srflx: { addr: string; port: string; raddr?: string; rport?: string }[] = [];
	for (const line of candidates) {
		const f = line.trim().replace(/^a=/, '').split(/\s+/);
		const type = f[f.indexOf('typ') + 1];
		if (f.indexOf('typ') < 0 || f.length < 6) continue;
		if (type === 'host') hosts.push(f[4]);
		else if (type === 'srflx') {
			const r = f.indexOf('raddr'), p = f.indexOf('rport');
			srflx.push({ addr: f[4], port: f[5], raddr: r >= 0 ? f[r + 1] : undefined, rport: p >= 0 ? f[p + 1] : undefined });
		}
	}
	for (let i = 0; i < srflx.length; i++)
		for (let j = i + 1; j < srflx.length; j++)
			if (srflx[i].raddr !== undefined && srflx[i].raddr === srflx[j].raddr && srflx[i].rport === srflx[j].rport && srflx[i].port !== srflx[j].port) return 'symmetric';
	if (srflx.some((s) => hosts.includes(s.addr))) return 'open';
	return srflx.length ? 'cone' : 'unknown';
}

const NEIGHBOUR_YOUNG_MS = 10_000; // a neighbour this new isn't let go

/** A neighbour as the choice of whom to let go sees it. `lacksNothing`: it has nothing this peer lacks. `gave`, `sent`:
 * bytes it gave this peer, and this peer it, since the last refresh. `adopted`: when it became a neighbour. */
export type Keep = { id: string; idle: boolean; lacksNothing: boolean; onlyPath: boolean; whole: boolean; gave: number; sent: number; adopted: number };
/** The neighbour to let go: idle, with nothing this peer lacks, and either complete or silent both ways since the last
 * refresh; the one that gave least first. Never one it is sending to, one adopted in the last NEIGHBOUR_YOUNG_MS, or an only
 * path. None if nobody qualifies. */
export function leastUseful(neighbours: readonly Keep[], now: number): string | undefined {
	let worst: Keep | undefined;
	for (const n of neighbours) {
		if (!n.idle || !n.lacksNothing || n.onlyPath || now - n.adopted < NEIGHBOUR_YOUNG_MS) continue;
		if (!n.whole && (n.gave || n.sent)) continue;
		if (!worst || n.gave < worst.gave) worst = n;
	}
	return worst?.id;
}

const SATURATED_MS = 5000;
/** The capacity a peer's neighbour limit goes by: what it measured, once its upload has been saturated SATURATED_MS
 * in all; until then unknown (0), as a peer nobody has asked much of hasn't shown what it can send. */
export function limitCapacity(capacity: number, saturatedMs: number): number {
	return saturatedMs >= SATURATED_MS ? capacity : 0;
}

/** How many neighbours a peer keeps: few behind a symmetric NAT or with little upload, many when open and fast. */
export function neighbourLimit(capacity: number, nat: Nat): 4 | 8 | 16 {
	if (nat === 'symmetric') return 4;
	if (capacity > 0 && capacity < LOW_CAPACITY) return 4;
	if (nat === 'open' && capacity >= HIGH_CAPACITY) return 16;
	return 8;
}

const pair = (a: string, b: string) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);

export class Overlay {
	private peers = new Map<string, PeerInfo>();
	private seen = new Map<string, number>(); // when each entry last came, on this peer's clock
	private forgotten = new Map<string, number>(); // departed peers, and their last entry's `at`: an older copy doesn't bring one back
	private room: ReadonlySet<string> | null = null; // who is in the room (keep), once known: nobody else's entry is taken
	private fails = new Map<string, Failed>();
	private returned = new Map<string, number>(); // peers that were out of reach and are back, and when this peer heard so
	private changed = new Set<string>();
	private changedFails = new Set<string>();

	constructor(private me: string, private now: () => number = () => Date.now()) {}

	/** Records my own entry; it is always fresh and 0 hops away. */
	self(info: Omit<PeerInfo, 'id' | 'hops' | 'at'>): void {
		this.peers.set(this.me, { ...info, neighbours: [...info.neighbours], id: this.me, hops: 0, at: this.now() });
		this.changed.add(this.me);
	}

	/** Takes in a neighbour's digest: the newer entry per peer wins, and is one hop further than it was told. A failed
	 * pair from before either of its peers came back (back) isn't taken. */
	merge(entries: PeerInfo[], failed: Failed[]): void {
		for (const e of entries) {
			if (e.id === this.me || (this.room && !this.room.has(e.id))) continue;
			const old = this.peers.get(e.id);
			const hops = e.hops + 1;
			if (old && (old.at > e.at || (old.at === e.at && old.hops <= hops))) continue;
			if (e.at <= (this.forgotten.get(e.id) ?? -1)) continue;
			const last = old?.at ?? this.forgotten.get(e.id);
			if (last !== undefined && e.at - last >= BACK_MS) this.back(e.id);
			this.forgotten.delete(e.id);
			this.peers.set(e.id, { ...e, neighbours: [...e.neighbours], hops });
			this.seen.set(e.id, this.now());
			this.changed.add(e.id);
		}
		for (const [a, b, at] of failed) {
			const key = pair(a, b), old = this.fails.get(key);
			if (old && old[2] >= at) continue;
			if (at <= Math.max(this.returned.get(a) ?? -Infinity, this.returned.get(b) ?? -Infinity)) continue;
			this.fails.set(key, [a, b, at]);
			this.changedFails.add(key);
		}
	}

	/** What to tell a neighbour: entries close enough to matter, and recent failed pairs; only the changes unless `full`. */
	digest(full: boolean): { peers: PeerInfo[]; failed: Failed[] } {
		const t = this.now();
		this.prune();
		const peers = [...this.peers.values()].filter((p) => p.hops < MAX_HOPS && (full || this.changed.has(p.id)));
		const failed = [...this.fails.entries()].filter(([k, f]) => t - f[2] < FAIL_MS && (full || this.changedFails.has(k))).map(([, f]) => f);
		// only the periodic broadcast (not the full copy for a new neighbour) settles what has been told
		if (!full) {
			this.changed.clear();
			this.changedFails.clear();
		}
		return { peers, failed };
	}

	/** A peer that left: no route goes to it or through it until an entry newer than its last comes. */
	forget(id: string): void {
		if (id === this.me) return;
		this.forgotten.delete(id);
		this.forgotten.set(id, this.peers.get(id)?.at ?? 0);
		while (this.forgotten.size > MAX_FORGOTTEN) this.forgotten.delete(this.forgotten.keys().next().value!);
		this.peers.delete(id);
		this.seen.delete(id);
		this.changed.delete(id);
	}
	/** Forgets the peers known of (by an entry, or in one's neighbours) that aren't in the room, but never a neighbour;
	 * until the next call, no entry of a peer outside the room (and its neighbours) is taken. */
	keep(room: ReadonlySet<string>, neighbours: ReadonlySet<string>): void {
		this.room = new Set([...room, ...neighbours]);
		const ids = new Set<string>();
		for (const p of this.peers.values()) { ids.add(p.id); for (const n of p.neighbours) ids.add(n); }
		for (const id of ids) if (!room.has(id) && !neighbours.has(id) && !this.forgotten.has(id)) this.forget(id);
	}
	/** Forgets the entries that haven't come for `ms`, but never a neighbour's. */
	expire(ms: number, neighbours: ReadonlySet<string>): void {
		const t = this.now();
		for (const [id, at] of this.seen) if (t - at >= ms && !neighbours.has(id)) this.forget(id);
	}

	get(id: string): PeerInfo | undefined {
		return this.peers.get(id);
	}

	known(): PeerInfo[] {
		return [...this.peers.values()];
	}

	/** Notes that a and b couldn't connect, so neither dials the other for a while. */
	fail(a: string, b: string): void {
		const key = pair(a, b);
		this.fails.set(key, [a, b, this.now()]);
		this.changedFails.add(key);
	}

	failed(a: string, b: string): boolean {
		this.prune();
		const f = this.fails.get(pair(a, b));
		return !!f && this.now() - f[2] < FAIL_MS;
	}

	/** Drops failed pairs old enough to be tried again. */
	private prune(): void {
		const t = this.now();
		for (const [k, f] of this.fails) if (t - f[2] >= FAIL_MS) { this.fails.delete(k); this.changedFails.delete(k); }
		for (const [id, at] of this.returned) if (t - at >= FAIL_MS) this.returned.delete(id);
	}

	/** `id` is heard of again after BACK_MS with no entry of it (its path was out, or this peer's was): the pairs with it
	 * that couldn't connect meanwhile say nothing of now, and are dropped, so they are dialled again. A mark's time is on
	 * its maker's clock, as FAIL_MS already takes it: with clocks apart, an old mark may come back from a neighbour that
	 * still has it and hold for what is left of FAIL_MS, as all did before. */
	private back(id: string): void {
		this.returned.set(id, this.now());
		for (const [k, f] of this.fails) if (f[0] === id || f[1] === id) { this.fails.delete(k); this.changedFails.delete(k); }
	}

	/** The undirected graph of known neighbour lists, without me. */
	private graph(): Map<string, Set<string>> {
		const g = new Map<string, Set<string>>();
		const edge = (a: string, b: string) => {
			if (a === this.me || b === this.me) return;
			if (!g.has(a)) g.set(a, new Set());
			if (!g.has(b)) g.set(b, new Set());
			g.get(a)!.add(b);
			g.get(b)!.add(a);
		};
		for (const p of this.peers.values()) {
			if (p.id === this.me) continue;
			if (!g.has(p.id)) g.set(p.id, new Set());
			for (const n of p.neighbours) if (!this.forgotten.has(n)) edge(p.id, n);
		}
		return g;
	}

	/** Breadth-first from some of my neighbours at once, remembering which one each peer was reached through. */
	private reach(starts: Iterable<string>, avoid?: string): Map<string, string> {
		const g = this.graph();
		const via = new Map<string, string>();
		let level: string[] = [];
		for (const s of starts) if (s !== avoid && !via.has(s)) { via.set(s, s); level.push(s); }
		while (level.length) {
			const next: string[] = [];
			for (const a of level)
				for (const b of g.get(a) ?? []) {
					if (b === avoid || via.has(b)) continue;
					via.set(b, via.get(a)!);
					next.push(b);
				}
			level = next;
		}
		return via;
	}

	/** The neighbour on the shortest known path to `to`, never `from`; null when there is none. */
	route(to: string, neighbours: ReadonlySet<string>, from?: string): string | null {
		if (to === from) return null;
		if (neighbours.has(to)) return to;
		return this.reach(neighbours, from).get(to) ?? null;
	}

	/** Who to dial, best first. Two symmetric NATs can't connect directly: such a pair is left out, or with `relay`
	 * (someone brought one) dialled last, since its link goes through the relay. */
	candidates(roster: { id: string; lag: number }[], neighbours: ReadonlySet<string>, mine: { nat: Nat; share: number; lag: number; relay?: boolean }): string[] {
		const symmetric = (id: string) => mine.nat === 'symmetric' && this.peers.get(id)?.nat === 'symmetric';
		const rank = (r: { id: string; lag: number }) => {
			const p = this.peers.get(r.id);
			return { r, relayed: symmetric(r.id) ? 1 : 0, want: p?.want ? 1 : 0, spare: p?.spare ? 1 : 0, capacity: p?.capacity ?? 0, reachable: p && (p.nat === 'open' || p.nat === 'cone') ? 1 : 0, ahead: p && p.share > mine.share ? 1 : 0, gap: Math.abs(r.lag - mine.lag) };
		};
		return roster
			.filter((r) => r.id !== this.me && !neighbours.has(r.id) && !this.failed(this.me, r.id) && (!!mine.relay || !symmetric(r.id)))
			.map(rank)
			.sort((a, b) => a.relayed - b.relayed || b.want - a.want || b.spare - a.spare || b.capacity - a.capacity || b.reachable - a.reachable || b.ahead - a.ahead || a.gap - b.gap)
			.map((x) => x.r.id);
	}

	/** True if dropping this neighbour would cut me off from it or from peers only it reaches. */
	onlyPath(neighbour: string, neighbours: ReadonlySet<string>): boolean {
		const all = this.reach(neighbours);
		const without = this.reach([...neighbours].filter((n) => n !== neighbour));
		for (const id of all.keys()) if (!without.has(id)) return true;
		return false;
	}
}
