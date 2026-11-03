import { t } from '../i18n/index.svelte';
import type { Film, PeerRow } from './session.svelte';
import { cardSelf, type Host, type Network, type SignalFn, type Source } from './network';
import { Swarm } from './swarm';
import { bringerKey } from './bringers';
import { filmRef } from './room/wire';
import { ConnectionError, failure, type Ice } from './webrtc';

// After the last neighbour goes, the mesh is joined again (signalled as `SignalFn` does) after BACKOFF_MS, doubling to BACKOFF_MAX_MS.
const BACKOFF_MS = 2000, BACKOFF_MAX_MS = 10_000, SHARES_MS = 5000;

function shuffle<T>(xs: T[]): T[] {
	const out = [...xs], r = crypto.getRandomValues(new Uint32Array(out.length));
	for (let i = out.length - 1; i > 0; i--) { const j = r[i] % (i + 1); [out[i], out[j]] = [out[j], out[i]]; }
	return out;
}

/** A session's film (network.ts): this peer joins the film's mesh with the session's signals (its first neighbour;
 * swarm.ts finds the rest), says in its status only which film it watches and whether it is unreachable, and hears
 * through the mesh how much of the film each peer has. Peers' statuses name a film by its `filmRef`. */
export class MeshNetwork implements Network {
	/** How much of the film each peer has, as far as this one has heard through the mesh (Swarm.shares). */
	shares = $state<Map<string, number>>(new Map());
	aheads = $state<Map<string, number>>(new Map()); // ... and of what it has left to play (Swarm.aheads)
	private closed = false;
	private bootstrapping = false;
	private tried = new Set<string>(); // peers dialled to join the mesh since it last worked
	private backoff = BACKOFF_MS;
	private again: ReturnType<typeof setTimeout> | undefined; // the next bootstrap, after the mesh was lost
	private marked = false; // what this peer's status last said of its being unreachable
	private sharesTimer: ReturnType<typeof setTimeout> | undefined;
	private sharesTick: ReturnType<typeof setInterval>;

	/** This peer's network for `film`: its source's (with `source`), or a viewer's. */
	static open(host: Host, film: Film, signal: SignalFn, source: Source | null, ice: Ice): MeshNetwork {
		return new MeshNetwork(host, source ? new Swarm(film.id, host.me!, signal, source, ice) : new Swarm(film.id, host.me!, signal, null, ice, { size: film.size, type: film.type }));
	}
	constructor(private host: Host, readonly swarm: Swarm) {
		swarm.self = cardSelf(host);
		swarm.onpiece = () => {
			if (this.closed || !swarm.readyState) return;
			if (!host.isSource && swarm.complete()) this.connected();
			this.sharesTimer ??= setTimeout(() => { this.sharesTimer = undefined; this.share(); }, 1000);
		};
		swarm.onchange = () => {
			if (this.closed || !swarm.neighbours.size) return;
			this.backoff = BACKOFF_MS;
			clearTimeout(this.again);
			this.again = undefined;
			if (!host.isSource) this.connected();
		};
		swarm.onisolated = () => {
			if (this.closed || host.isSource || swarm.complete()) return;
			if (host.link !== 'unreachable') host.link = 'connecting';
			this.later();
		};
		this.sharesTick = setInterval(() => this.share(), SHARES_MS);
		this.announce(); // the source too
	}

	/** Nobody here has the whole film: its source isn't, and no peer has a share of 1 as far as this one has heard. */
	get sourceAway(): boolean {
		const f = this.host.film;
		return !!f && !this.host.room!.peers.some((p) => p.film === filmRef(f.id) && (p._id === f.source || this.shares.get(p._id) === 1));
	}
	progress(p: PeerRow): number | undefined {
		return this.shares.get(p._id);
	}
	seed(p: PeerRow): boolean { return this.shares.get(p._id) === 1; }
	ahead(p: PeerRow): number | undefined { return this.aheads.get(p._id); }

	update(): void {
		const r = this.host.room!, swarm = this.swarm, me = this.host.me, ref = filmRef(swarm.film);
		swarm.roster(r.peers.filter((p) => p.film === ref || p._id === me).map((p) => ({ id: p._id, lag: p.lag })), r.film?.id === swarm.film ? r.film.source : null,
			bringerKey(r.peers) !== '');
		void this.attach();
	}

	async retry(): Promise<void> {
		this.tried.clear();
		clearTimeout(this.again);
		this.again = undefined;
		this.mark(false);
		await this.attach();
	}

	close(): void {
		this.closed = true;
		clearTimeout(this.sharesTimer);
		clearInterval(this.sharesTick);
		clearTimeout(this.again);
		this.swarm.close();
	}

	private share(): void {
		if (this.closed) return;
		const same = (a: Map<string, number>, b: Map<string, number>) => a.size === b.size && [...a].every(([id, s]) => b.get(id) === s);
		const next = this.swarm.shares(), aheads = this.swarm.aheads();
		if (!same(next, this.shares)) this.shares = next;
		if (!same(aheads, this.aheads)) this.aheads = aheads;
	}

	/** This peer's status names this film, reachable until it finds otherwise. */
	private announce(): void {
		if (this.closed) return;
		this.marked = false;
		this.host.describe({ film: this.swarm.film, unreachable: false });
	}

	/** Whether this peer is unreachable, in its status, once per change. */
	private mark(unreachable: boolean): void {
		if (this.closed || this.marked === unreachable) return;
		this.marked = unreachable;
		this.host.describe({ unreachable });
	}

	/** In the mesh, or with the whole film and no need of it. */
	private connected(): void {
		if (this.closed) return;
		this.mark(false);
		this.host.connected();
	}

	/** Join the film's mesh, with no neighbour yet or none left: dial the peers watching it, the source
	 * first, the others in a random order. A complete peer needs nobody; the others dial it. While unreachable, only
	 * peers not yet tried are, until `retry` or the next try after the mesh was lost (`again`). With no room links, who's
	 * here isn't known: the film's source, as the room has it, is dialled. */
	private async attach(again = false) {
		const swarm = this.swarm, host = this.host;
		// A peer that left, or is on another film, is tried afresh when it's back.
		const ref = filmRef(swarm.film), source = host.film?.id === swarm.film ? host.film.source : null;
		const here = (id: string) => (host.alone && id === source) || !!host.room?.peers.some((p) => p._id === id && p.film === ref);
		for (const id of this.tried) if (!here(id)) this.tried.delete(id);
		if (this.closed || host.isSource || this.bootstrapping || swarm.neighbours.size || (this.again && !again)) return;
		this.bootstrapping = true;
		try {
			await swarm.ready;
			if (this.closed || swarm.neighbours.size) return;
			if (swarm.complete()) return this.connected();
			const r = host.room, f = host.film;
			if (!r || f?.id !== swarm.film) return;
			const untried = (id: string) => again || host.link !== 'unreachable' || !this.tried.has(id);
			const others = r.peers.filter((p) => p._id !== host.me && p.film === ref && !p.unreachable && untried(p._id)).map((p) => p._id);
			if (host.alone && f.source && !r.peers.some((p) => p._id === f.source) && untried(f.source)) others.push(f.source);
			if (!others.length) {
				if (again) this.later(); // nobody to ask yet: the backoff goes on
				return;
			}
			for (const id of others) this.tried.add(id);
			if (host.link !== 'unreachable') host.link = 'connecting';
			const joined = await swarm.join([...others.filter((id) => id === f.source), ...shuffle(others.filter((id) => id !== f.source))]);
			if (this.closed) return;
			if (joined || swarm.neighbours.size || swarm.complete()) {
				this.tried.clear();
				return this.connected();
			}
			host.link = 'unreachable';
			host.connectionFailure = swarm.lastFailure;
			if (again) this.later();
			this.mark(true);
		} catch (e) {
			if (this.closed) return;
			if (swarm.complete()) return this.connected();
			host.connectionFailure = e instanceof ConnectionError ? e.failure : failure('transfer', t('cowatch.failure.loadFilm'), e).failure;
			host.link = 'unreachable';
		} finally {
			this.bootstrapping = false;
		}
	}

	/** The next bootstrap after the mesh was lost, after BACKOFF_MS doubling to BACKOFF_MAX_MS while none works. */
	private later() {
		clearTimeout(this.again);
		const wait = this.backoff;
		this.backoff = Math.min(BACKOFF_MAX_MS, wait * 2);
		this.again = setTimeout(() => { this.again = undefined; void this.attach(true); }, wait);
	}
}
