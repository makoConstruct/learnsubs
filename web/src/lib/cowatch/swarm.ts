import { filmType, MAX_FILM, MAX_KIDS, MAX_META, MEDIA_TYPE } from '../../../convex/cowatchRules';
import { Pieces } from './pieces';
import { ConnectionError, DEFAULT_ICE, failure, HEADER, Link, within, type Diagnostic, type Failure, type Signal } from './transport';
export type { Signal } from './transport';

/** The film and the learnsub travel peer to peer, down trees rooted at the original file or a complete cached seed: each peer gets them from one
 * parent and passes them on to at most MAX_KIDS children. Both are cut into 1 MiB pieces; a peer asks its parent for
 * a piece, the parent answers from what it has or asks its own parent first.
 *
 * Every peer fetches the whole film as fast as its parent sends it, from where its video is reading on (then wrapping
 * round to the start), keeping WINDOW pieces asked for at once so the link never idles. A piece the video is waiting
 * for is asked for as urgent, and a parent sends urgent pieces before the rest.
 *
 * Either endpoint may create the WebRTC offer, independently of which supplies the film. STUN is the default;
 * a deployment can supply authenticated TURN credentials when neither negotiation direction connects. */

export const PIECE = 1 << 20;
const WINDOW = 12; // pieces a peer has asked its parent for and not yet got
const AHEAD_IN_MEMORY = 96; // without disk to keep pieces on, how far ahead of its video a peer fetches
const DIAL_MS = 30_000;

/** Resource 0 is the meta JSON (the learnsub and the film's details), resource 1 the video file. */
export const META = 0, VIDEO = 1;
export type Welcome = { t: 'welcome'; sizes: [number, number]; video: { type: string; name: string } };
type Msg = { t: 'attach' } | { t: 'full' } | Welcome | { t: 'req'; r: number; i: number; u?: boolean };
type Bytes = Uint8Array<ArrayBuffer>;
type Ask = { r: number; i: number; urgent: boolean };

/** A peer's message, checked: a welcome's sizes are capped (MAX_META, MAX_FILM) and its type is a media type. */
export function message(value: unknown): Msg {
	if (value && typeof value === 'object' && 't' in value) {
		if (value.t === 'attach' || value.t === 'full') return { t: value.t };
		if (value.t === 'req' && 'r' in value && 'i' in value && (value.r === META || value.r === VIDEO) &&
			Number.isInteger(value.i) && Number(value.i) >= 0) return { t: 'req', r: value.r, i: Number(value.i), u: 'u' in value && value.u === true };
		if (value.t === 'welcome' && 'sizes' in value && Array.isArray(value.sizes) && value.sizes.length === 2 &&
			value.sizes.every((s: unknown) => Number.isSafeInteger(s) && Number(s) > 0) && value.sizes[META] <= MAX_META && value.sizes[VIDEO] <= MAX_FILM &&
			'video' in value && value.video && typeof value.video === 'object' &&
			'type' in value.video && typeof value.video.type === 'string' && MEDIA_TYPE.test(value.video.type) &&
			'name' in value.video && typeof value.video.name === 'string' && value.video.name.length <= 300)
			return { t: 'welcome', sizes: [value.sizes[0], value.sizes[1]], video: { type: value.video.type, name: value.video.name } };
	}
	throw failure('welcome', 'The peer sent an invalid application message.');
}

/** A film's details as the room has them (convex/cowatch.ts putOn), which a peer's welcome must match. */
export type Expected = { size: number; type: string };
export const matches = (w: Welcome, e: Expected | null) => !e || (w.sizes[VIDEO] === e.size && w.video.type === filmType(e.type));
/** What the source tells peers the file is called: only its extension, which a player may go by. */
const streamName = (name: string) => `film${/\.[a-z0-9]{1,8}$/i.exec(name)?.[0].toLowerCase() ?? ''}`;

const rid = () => Math.random().toString(36).slice(2, 10);

type Pending = { buf: Bytes; got: number; progress: () => void; resolve: (b: Bytes) => void; reject: (e: Error) => void };

export class Swarm {
	parent: Link | null = null;
	readonly kids = new Set<Link>();
	welcome: Welcome | null;
	onchange: () => void = () => {};
	onparentlost: (problem?: Failure) => void = () => {};
	ondiagnostic: (d: Diagnostic) => void = () => {};
	readonly diagnostics = new Map<string, Diagnostic>();
	lastFailure: Failure | null = null;
	/** A piece of the film arrived. */
	onpiece: () => void = () => {};
	private links = new Map<string, Link>();
	private reversed = new Set<string>(); // Download attempts asking the supplier to create the offer.
	private retired = new Set<string>(); // Ignore late descriptions/candidates from cancelled attempts.
	private preferred = new Map<string, boolean>(); // The negotiation direction that actually worked for this pair.
	private earlyIce = new Map<string, { from: string; candidates: (RTCIceCandidateInit | null)[]; timer: ReturnType<typeof setTimeout> }>();
	private store: Pieces;
	private loaded = false; // the pieces already on disk are known
	private described = false;
	readonly ready: Promise<void>;
	private inflight = new Map<string, Promise<Bytes>>();
	private urgent = new Set<string>(); // keys of pieces this peer's video, or a child's, is waiting for
	private pending = new Map<string, Pending>();
	private at = 0; // the piece of the film this peer's video last read
	private waiters: (() => void)[] = [];
	private closed = false;

	/** One swarm per film put on. `source`: the file, on the peer that put it on. */
	constructor(
		readonly film: string,
		private signal: (to: string, s: Signal) => Promise<unknown>,
		private source: { meta: Uint8Array<ArrayBuffer>; file: File } | null,
		private ice: () => Promise<RTCConfiguration> = async () => DEFAULT_ICE,
		/** On a peer without the file: what the room says the film is. */
		private expected: Expected | null = null
	) {
		this.store = new Pieces(source ? null : film);
		this.store.onchange = () => { if (!this.closed) this.onpiece(); };
		this.welcome = source && {
			t: 'welcome',
			sizes: [source.meta.length, source.file.size],
			video: { type: filmType(source.file.type), name: streamName(source.file.name) }
		};
		this.ready = this.restore();
	}

	private async restore(): Promise<void> {
		await this.store.ready;
		if (this.closed) return;
		if (!this.source) {
			const info = await this.store.info();
			if (info) {
				try {
					const welcome = message(info);
					if (welcome.t === 'welcome' && matches(welcome, this.expected)) {
						this.welcome = welcome;
						await this.store.validate(welcome.sizes, PIECE);
						this.described = true;
					}
				} catch { /* A malformed old descriptor is not an available seed; obtain a fresh welcome. */ }
			}
		}
		if (this.closed) return;
		this.loaded = true;
		this.pump();
		this.onpiece();
	}

	get readyState(): boolean { return this.loaded; }
	get persistent(): boolean { return this.store.persistent; }
	complete(): boolean {
		if (this.source) return true;
		if (!this.loaded || !this.described || !this.store.persistent || !this.welcome) return false;
		for (const r of [META, VIDEO]) for (let i = 0; i < this.count(r); i++) if (!this.store.retained(`${r}:${i}`)) return false;
		return true;
	}

	private async connect(remote: string, id: string, role: Diagnostic['role']): Promise<Link> {
		let config: RTCConfiguration;
		try { config = await within(this.ice(), 10_000, () => failure('setup', 'Loading ICE server configuration timed out.')); }
		catch (e) { throw e instanceof ConnectionError ? e : failure('setup', 'Could not load the ICE server configuration.', e); }
		if (this.closed) throw failure('setup', 'This film’s connections were closed.');
		let pc: RTCPeerConnection;
		try { pc = new RTCPeerConnection(config); } catch (e) { throw failure('setup', 'The browser could not start WebRTC.', e); }
		let reported = false;
		const link = new Link(remote, id, pc, role, (s) => this.signal(remote, { ...s, film: this.film, link: id } as Signal), (d) => {
			this.diagnostics.set(d.link, d);
			while (this.diagnostics.size > 12) this.diagnostics.delete(this.diagnostics.keys().next().value!);
			this.ondiagnostic(d);
			if (d.failure?.stage === 'transfer' && !reported) {
				reported = true;
				void this.signal(remote, { k: 'error', film: this.film, link: id, stage: 'transfer' }).catch(() => {});
			}
		});
		this.links.set(id, link);
		link.onclose = () => {
			this.links.delete(id);
			this.reversed.delete(id);
			this.retire(id);
		};
		return link;
	}

	private retire(id: string): void {
		this.retired.add(id);
		while (this.retired.size > 256) this.retired.delete(this.retired.values().next().value!);
		const early = this.earlyIce.get(id);
		if (early) clearTimeout(early.timer);
		this.earlyIce.delete(id);
	}

	/** Connect to the first of these peers that answers and has room for a child. */
	async attach(candidates: string[]): Promise<Link | null> {
		await this.ready;
		this.lastFailure = null;
		for (let at = 0; at < candidates.length && !this.closed; at += 3) {
			const group = { done: false, links: new Set<Link>() };
			const tries = candidates.slice(at, at + 3).map(async (c) => {
				const reverse = this.preferred.get(c) ?? false;
				try { const link = await this.dial(c, reverse, group); this.preferred.set(c, reverse); return link; }
				catch (e) {
					if (group.done || this.closed || (e instanceof ConnectionError && e.failure.stage === 'welcome')) throw e;
					const link = await this.dial(c, !reverse, group);
					this.preferred.set(c, !reverse);
					return link;
				}
			});
			try {
				const link = await Promise.any(tries);
				group.done = true;
				for (const pending of group.links) if (pending !== link) pending.close();
				for (const t of tries) t.then((l) => l !== link && l.close(), () => {});
				if (this.closed) return link.close(), null;
				this.adopt(link);
				return link;
			} catch (e) {
				group.done = true;
				const errors: unknown[] = e instanceof AggregateError ? e.errors : [e];
				this.lastFailure = errors.find((e): e is ConnectionError => e instanceof ConnectionError)?.failure ?? failure('setup', 'No peer could be reached.').failure;
			}
		}
		return null;
	}

	private async dial(remote: string, reverse: boolean, group: { done: boolean; links: Set<Link> }): Promise<Link> {
		const link = await this.connect(remote, rid(), reverse ? 'answerer' : 'offerer'), pc = link.pc;
		link.transfer = 'download';
		try {
			if (group.done) throw failure('setup', 'Another peer was selected.');
			group.links.add(link);
			if (reverse) {
				this.reversed.add(link.id);
				pc.ondatachannel = (e) => link.channel(e.channel);
				link.setStage('signalling');
				await within(this.signal(remote, { k: 'reverse', film: this.film, link: link.id }), 10_000,
					() => failure('signalling', 'Requesting a reverse connection timed out.'));
			} else {
				link.channel(pc.createDataChannel('film', { ordered: true }));
				await link.describe('offer');
			}
			await link.ready(DIAL_MS);
			link.setStage('welcome');
			const reply = await link.wait<Msg>(8000, 'welcome', 'The data channel opened, but the peer did not send a welcome.', (res) => {
				link.onjson = (m) => res(message(m));
				link.send({ t: 'attach' });
				return () => { link.onjson = () => {}; };
			});
			if (reply.t !== 'welcome') throw failure('welcome', 'The peer has no room for another viewer, or its film is not ready.');
			if (!matches(reply, this.expected)) throw failure('welcome', 'The peer’s film doesn’t match the one put on in this session.');
			if (this.welcome && JSON.stringify(this.welcome) !== JSON.stringify(reply)) throw failure('welcome', 'The peer’s film descriptor does not match the cached film.');
			this.welcome = reply;
			await this.store.validate(reply.sizes, PIECE);
			await this.store.describe(reply);
			this.described = this.store.persistent;
			if (link.closed) throw failure('welcome', 'The peer left before attachment finished.');
			return link;
		} catch (e) {
			const error = e instanceof ConnectionError ? e : failure(link.stage, 'The connection attempt failed.', e);
			link.fail(error);
			void this.signal(remote, { k: 'cancel', film: this.film, link: link.id }).catch(() => {});
			throw error;
		} finally {
			group.links.delete(link);
		}
	}

	private adopt(link: Link) {
		this.parent = link;
		link.onjson = () => {};
		link.onbinary = (b) => this.frame(b);
		link.setStage('transfer');
		const cleanup = link.onclose;
		link.onclose = () => {
			cleanup();
			if (this.parent !== link) return;
			this.parent = null;
			for (const [k, p] of this.pending) { p.reject(new Error('parent left')); this.pending.delete(k); }
			this.onchange();
			if (!this.closed) this.onparentlost(link.problem);
		};
		for (const w of this.waiters.splice(0)) w();
		this.onchange();
		this.pump();
		this.onpiece(); // it may have the film already
	}

	/** An offer or answer from another peer, through Convex. */
	async onSignal(from: string, s: Signal) {
		if (this.closed || s.film !== this.film || this.retired.has(s.link)) return;
		const existing = this.links.get(s.link);
		if (existing && existing.remote !== from) return;
		if (s.k === 'cancel') { existing?.close(); this.retire(s.link); return; }
		if (s.k === 'error') { existing?.fail(failure(s.stage, `The remote peer failed during ${s.stage}.`)); return; }
		if (s.k === 'ice') {
			if (existing) {
				try { await existing.candidate(s.candidate); } catch (e) { existing.fail(e instanceof ConnectionError ? e : failure('ice', 'Could not apply an ICE candidate.', e)); }
			} else {
				// Candidate notifications can overtake their offer. Bound and expire orphaned links.
				let early = this.earlyIce.get(s.link);
				if (!early && this.earlyIce.size < 32) {
					early = { from, candidates: [], timer: setTimeout(() => this.earlyIce.delete(s.link), DIAL_MS) };
					this.earlyIce.set(s.link, early);
				}
				if (early?.from === from && early.candidates.length < 128) early.candidates.push(s.candidate);
			}
			return;
		}
		if (s.k === 'answer') {
			const link = existing;
			if (link && link.role === 'offerer' && !link.closed && !link.pc.remoteDescription) {
				try { await link.description('answer', s.sdp); } catch (e) { link.fail(e instanceof ConnectionError ? e : failure('answer', 'Could not apply the answer.', e)); }
			}
			return;
		}
		if (existing) {
			if (s.k === 'offer' && this.reversed.has(s.link) && !existing.pc.remoteDescription) {
				try { await existing.description('offer', s.sdp); await existing.describe('answer'); }
				catch (e) { existing.fail(e instanceof ConnectionError ? e : failure('answer', 'Could not answer the reverse offer.', e)); }
			}
			return;
		}
		const link = await this.connect(from, s.link, s.k === 'reverse' ? 'offerer' : 'answerer'), pc = link.pc;
		if (this.retired.has(s.link)) return link.close();
		link.transfer = 'upload';
		if (s.k === 'offer') pc.ondatachannel = (e) => link.channel(e.channel);
		const drop = setTimeout(() => !this.kids.has(link) && link.fail(failure(link.stage, 'The incoming connection did not finish.')), DIAL_MS + 10_000);
		const cleanup = link.onclose;
		link.onclose = () => { clearTimeout(drop); cleanup(); if (this.kids.delete(link)) this.onchange(); };
		link.onjson = (m) => this.fromKid(link, message(m));
		try {
			const early = this.earlyIce.get(s.link);
			if (early) { clearTimeout(early.timer); this.earlyIce.delete(s.link); }
			if (early?.from === from) for (const c of early.candidates) await link.candidate(c);
			if (s.k === 'reverse') {
				link.channel(pc.createDataChannel('film', { ordered: true }));
				await link.describe('offer');
			} else {
				await link.description('offer', s.sdp);
				await link.describe('answer');
			}
		} catch (e) {
			const error = e instanceof ConnectionError ? e : failure(link.stage, 'Could not answer the connection offer.', e);
			link.fail(error);
			await this.signal(from, { k: 'error', film: this.film, link: s.link, stage: error.failure.stage }).catch(() => {});
		}
	}

	private fromKid(link: Link, m: Msg) {
		if (m.t === 'attach') {
			// Only a peer with the film (or on its way to it) can pass it on.
			if (this.kids.size >= MAX_KIDS || !this.welcome || (!this.source && !this.parent && !this.complete()))
				return link.send({ t: 'full' }), void link.close();
			this.kids.add(link);
			link.send(this.welcome);
			this.onchange();
		} else if (m.t === 'req' && this.kids.has(link)) {
			if (m.i >= this.count(m.r)) throw failure('transfer', 'The peer requested a piece past the end of the film.');
			const key = `${m.r}:${m.i}`;
			if (link.sending === key || link.sent.has(key)) return; // an urgent ask for a piece already on its way
			const ask = link.asks.find((a) => a.r === m.r && a.i === m.i);
			if (ask) ask.urgent ||= !!m.u;
			else link.asks.push({ r: m.r, i: m.i, urgent: !!m.u });
			if (m.u && !this.source) this.piece(m.r, m.i, true).catch(() => {}); // hurry it here too
			this.serve(link);
		}
	}

	/** Send a child the pieces it asked for: urgent ones first, then those this peer has, then in the order asked. */
	private async serve(link: Link) {
		if (link.sending) return;
		while (!link.closed && link.asks.length) {
			const ready = (a: Ask) => !!this.source || this.store.has(`${a.r}:${a.i}`);
			let k = link.asks.findIndex((a) => a.urgent);
			if (k < 0) k = link.asks.findIndex(ready);
			const [a] = link.asks.splice(Math.max(k, 0), 1);
			const key = `${a.r}:${a.i}`;
			link.sending = key;
			try {
				await link.sendPiece(a.r, a.i, await this.piece(a.r, a.i, a.urgent));
				link.sent.add(key);
			} catch (e) {
				link.fail(e instanceof ConnectionError ? e : failure('transfer', 'Could not read or send a film piece.', e));
			} finally {
				link.sending = null;
			}
		}
	}

	private frame(b: ArrayBuffer) {
		if (b.byteLength < HEADER) throw failure('transfer', 'The peer sent a truncated film frame.');
		const dv = new DataView(b);
		const key = `${dv.getUint32(0)}:${dv.getUint32(4)}`;
		const p = this.pending.get(key);
		if (!p) return;
		const part = new Uint8Array(b, HEADER);
		const off = dv.getUint32(8);
		if (off !== p.got || off + part.length > p.buf.length) throw failure('transfer', 'The peer sent an invalid film frame offset.');
		p.buf.set(part, off);
		p.got += part.length;
		p.progress();
		if (p.got >= p.buf.length) { this.pending.delete(key); p.resolve(p.buf); }
	}

	/** Pieces of a resource; the last is short. */
	count(r: number) {
		return this.welcome ? Math.ceil(this.welcome.sizes[r] / PIECE) : 0;
	}

	/** Piece `i` of resource `r`: from the source's file, what this peer has, or the parent (waiting for one if need be).
	 * `urgent`: something is waiting for it, so the parent sends it before the others asked for. */
	piece(r: number, i: number, urgent = false): Promise<Bytes> {
		const s = this.source;
		if (s) return r === META ? Promise.resolve(s.meta.slice(i * PIECE, (i + 1) * PIECE)) : s.file.slice(i * PIECE, (i + 1) * PIECE).arrayBuffer().then((b) => new Uint8Array(b));
		const key = `${r}:${i}`;
		let p = this.inflight.get(key);
		if (p) {
			if (urgent && !this.urgent.has(key)) {
				this.urgent.add(key);
				if (this.pending.has(key)) this.parent?.send({ t: 'req', r, i, u: true });
			}
			return p;
		}
		if (this.store.has(key)) return this.store.get(key).catch(() => this.piece(r, i, urgent));
		if (urgent) this.urgent.add(key);
		p = this.fetch(r, i).then((data) => {
			this.store.put(key, data);
			if (r === VIDEO) this.onpiece();
			return data;
		}).finally(() => {
			this.inflight.delete(key);
			this.urgent.delete(key);
			this.pump();
		});
		this.inflight.set(key, p);
		return p;
	}

	/** Keep WINDOW pieces of the film on their way: the first this peer lacks from where its video reads on, wrapping
	 * round to the start. */
	private pump() {
		if (this.source || this.closed || !this.parent || !this.welcome || !this.loaded) return;
		const n = this.count(VIDEO);
		const reach = this.store.persistent ? n : Math.min(n, AHEAD_IN_MEMORY);
		for (let k = 0; k < reach && this.inflight.size < WINDOW; k++) {
			const i = (this.at + k) % n, key = `${VIDEO}:${i}`;
			if (!this.store.has(key) && !this.inflight.has(key)) this.piece(VIDEO, i).catch(() => {});
		}
	}

	/** How much of the film this peer has, from 0 to 1. */
	progress() {
		if (this.source) return 1;
		const n = this.count(VIDEO);
		let have = 0;
		for (let i = 0; i < n; i++) if (this.store.has(`${VIDEO}:${i}`)) have++;
		return n ? have / n : 0;
	}

	private async fetch(r: number, i: number): Promise<Bytes> {
		for (;;) {
			if (this.closed) throw new Error('left the session');
			const parent = this.parent;
			if (!parent) { await new Promise<void>((res) => this.waiters.push(res)); continue; }
			const size = this.welcome!.sizes[r];
			const len = Math.min(PIECE, size - i * PIECE);
			if (len <= 0) throw new Error('past the end');
			try {
				return await new Promise((resolve, reject) => {
					let timer: ReturnType<typeof setTimeout>;
					const progress = () => { clearTimeout(timer); timer = setTimeout(() => parent.fail(failure('transfer', 'The peer stopped delivering a requested film piece.')), 45_000); };
					progress();
					this.pending.set(`${r}:${i}`, { buf: new Uint8Array(len), got: 0, progress,
						resolve: (b) => { clearTimeout(timer); resolve(b); }, reject: (e) => { clearTimeout(timer); reject(e); } });
					try { parent.send({ t: 'req', r, i, u: this.urgent.has(`${r}:${i}`) || undefined }); }
					catch (e) { parent.fail(e instanceof ConnectionError ? e : failure('transfer', 'Could not request a film piece.', e)); }
				});
			} catch {
				// the parent left: wait for the next one
			}
		}
	}

	/** Bytes from `start` up to `end` (inclusive) or the end of their piece. */
	async read(r: number, start: number, end: number) {
		const i = Math.floor(start / PIECE);
		if (r === VIDEO && i !== this.at) { this.at = i; this.pump(); }
		const data = await this.piece(r, i, true);
		return data.slice(start - i * PIECE, Math.min(end + 1, (i + 1) * PIECE) - i * PIECE);
	}

	/** Children lose their source when this peer can't reach anyone: let them find another. */
	dropKids() {
		for (const k of this.kids) k.close();
	}

	close() {
		this.closed = true;
		for (const early of this.earlyIce.values()) clearTimeout(early.timer);
		this.earlyIce.clear();
		this.store.close();
		this.parent?.close();
		for (const l of [...this.links.values()]) l.close();
		for (const w of this.waiters.splice(0)) w();
	}
}
