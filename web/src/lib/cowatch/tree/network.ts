import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../i18n/index.svelte';
import type { Film, PeerRow, Room } from '../session.svelte';
import { cardSelf, type Host, type Network, type SignalFn, type Source } from '../network';
import { ConnectionError, failure, type Ice } from '../webrtc';
import { Swarm } from './swarm';
import { parentsFor } from './tree';

type PeerId = Id<'cowatchPeers'>;

/** In a tree room: nobody here with the original file or a complete cached seed, reachable. */
export function sourceAway(room: Room, f: Film | null): boolean {
	return !!f && !room.peers.some((p) => p.film === f.id && !p.unreachable && (p._id === f.source || p.seed));
}

/** A tree session's film (network.ts): this peer finds a parent among the room's peers (tree.ts), tells the room which
 * one (setParent), and how much of the film it has (have), so others can choose it as theirs. */
export class TreeNetwork implements Network {
	private closed = false;
	private attaching: object | null = null;
	private restoring = false;
	private rejected = new Set<string>(); // parents the room refused
	private attempted = new Set<string>(); // ... and dialled, while unreachable
	private availability: ReturnType<typeof setTimeout> | undefined;

	/** This peer's network for `film`: its source's (with `source`), or a viewer's. */
	static open(host: Host, film: Film, signal: SignalFn, source: Source | null, ice: Ice): TreeNetwork {
		return new TreeNetwork(host, new Swarm(film.id, signal, source, ice, source ? null : { size: film.size, type: film.type }), !!source);
	}
	constructor(private host: Host, readonly swarm: Swarm, source: boolean) {
		swarm.self = cardSelf(host);
		swarm.onpiece = () => {
			if (this.closed || !swarm.readyState) return;
			if (!host.isSource && swarm.complete()) host.connected();
			void this.attach();
			this.availability ??= setTimeout(() => {
				this.availability = undefined;
				void this.advertise();
			}, 1000);
		};
		if (source) return;
		swarm.onparentlost = (problem) => {
			if (this.closed) return;
			if (swarm.complete()) {
				void this.independent();
				return;
			}
			if (problem?.stage === 'transfer') {
				host.connectionFailure = problem;
				host.link = 'unreachable';
				void host.client.mutation(api.cowatch.setUnreachable, { ...host.auth(), unreachable: true }).catch(() => {});
				return;
			}
			host.link = 'connecting';
			host.client.mutation(api.cowatch.setParent, { ...host.auth(), film: swarm.film }).catch(() => {});
			void this.attach();
		};
	}

	get sourceAway(): boolean { return sourceAway(this.host.room!, this.host.film); }
	/** What the room has of it (have), and whether it is a seed others can attach to. */
	progress(p: PeerRow): number | undefined {
		return p.seed ? 1 : p.have;
	}
	seed(p: PeerRow): boolean { return !!p.seed; }
	ahead(p: PeerRow): number | undefined { return p.seed ? 1 : p.ahead; }
	parent(p: PeerRow): string | undefined { return p.parent; }

	update(): void {
		const swarm = this.swarm, mine = this.host.mine;
		if (swarm.readyState && (mine?.film !== swarm.film || (!swarm.complete() && mine?.parent !== swarm.parent?.remote))) void this.restorePresence();
		void this.attach();
	}
	beat(): void {
		if (this.swarm.readyState) void this.advertise();
	}

	async retry(): Promise<void> {
		this.rejected.clear();
		this.attempted.clear();
		this.swarm.parent?.close();
		await this.host.client.mutation(api.cowatch.setUnreachable, { ...this.host.auth(), unreachable: false });
		await this.attach();
	}

	close(): void {
		this.closed = true;
		clearTimeout(this.availability);
		this.swarm.close();
	}

	private async advertise(): Promise<void> {
		const swarm = this.swarm, host = this.host;
		if (this.closed) return;
		// In whole percent, as it's shown: anything finer would send the room to everyone every second of a download.
		const have = Math.floor(swarm.progress() * 100) / 100, ahead = Math.floor(swarm.ahead() * 100) / 100, seed = swarm.complete(), persistent = swarm.persistent;
		const mine = host.mine;
		if (mine?.film === swarm.film && mine.have === have && mine.ahead === ahead && !!mine.seed === seed && !!mine.persistent === persistent && (!seed || !mine.unreachable)) return;
		try {
			// A recovered complete cache can join the film without attaching to anybody.
			if (seed && !swarm.parent && host.mine?.film !== swarm.film)
				await host.client.mutation(api.cowatch.setParent, { ...host.auth(), film: swarm.film });
			if (this.closed) return;
			await host.client.mutation(api.cowatch.have, { ...host.auth(), film: swarm.film, have, ahead, seed, persistent });
		} catch (e) {
			if (!this.closed) host.connectionFailure = failure('signalling', t('cowatch.failure.publishFilm'), e).failure;
		}
	}

	/** Rebuild presence after an in-place rejoin; the browser may still own live channels and a full cache. */
	private async restorePresence(): Promise<void> {
		const swarm = this.swarm, host = this.host;
		if (this.closed || this.restoring || (!swarm.complete() && !swarm.parent)) return;
		this.restoring = true;
		try {
			await host.client.mutation(api.cowatch.setParent, { ...host.auth(), film: swarm.film,
				parent: swarm.complete() ? undefined : swarm.parent?.remote as PeerId | undefined });
			if (!this.closed) await this.advertise();
		} catch (e) {
			if (!this.closed) host.connectionFailure = failure('signalling', t('cowatch.failure.restoreFilm'), e).failure;
		} finally { this.restoring = false; }
	}

	private async independent(): Promise<void> {
		if (this.closed || !this.swarm.complete()) return;
		this.host.connected();
		await this.restorePresence();
	}

	/** Find a peer to get the film from (tree.ts). With nobody to ask (the source is away), wait for the next room update. */
	private async attach() {
		const host = this.host, r = host.room, swarm = this.swarm, f = host.film;
		if (this.closed || !r || !f || !swarm.readyState || swarm.complete() || host.isSource || this.attaching || swarm.parent) return;
		for (const id of this.attempted) if (!r.peers.some((p) => p._id === id)) this.attempted.delete(id);
		const candidates = parentsFor(host.me!, r.peers, f.id, f.source, r.peers.length)
			.filter((id) => !this.rejected.has(id) && (host.link !== 'unreachable' || !this.attempted.has(id)));
		if (!candidates.length) return;
		for (const id of candidates) this.attempted.add(id);
		const attempt = this.attaching = {};
		host.link = 'connecting';
		try {
			const link = await swarm.attach(candidates);
			if (this.closed) return link?.close();
			if (swarm.complete()) { link?.close(); await this.independent(); return; }
			if (link) {
				try {
					await host.client.mutation(api.cowatch.setParent, { ...host.auth(), film: f.id, parent: link.remote as PeerId });
				} catch (e) {
					if (this.closed) return link.close();
					if (swarm.complete()) { link.close(); await this.independent(); return; }
					this.rejected.add(link.remote);
					host.connectionFailure = failure('signalling', t('cowatch.failure.parentRejected'), e).failure;
					link.close();
					this.attaching = null;
					if (candidates.some((id) => !this.rejected.has(id))) void this.attach();
					else host.link = 'unreachable';
					return;
				}
				if (this.closed) return link.close();
				// Metadata can wait for a replacement parent; it must not hold the attachment guard.
				this.attaching = null;
				host.connected();
			} else {
				host.link = 'unreachable';
				host.connectionFailure = swarm.lastFailure;
				swarm.dropKids();
				await host.client.mutation(api.cowatch.setUnreachable, { ...host.auth(), unreachable: true });
			}
		} catch (e) {
			if (this.closed) return;
			if (swarm.complete()) { await this.independent(); return; }
			host.connectionFailure = e instanceof ConnectionError ? e.failure : failure('transfer', t('cowatch.failure.loadFilm'), e).failure;
			host.link = 'unreachable';
		} finally {
			if (this.attaching === attempt) this.attaching = null;
		}
	}
}
