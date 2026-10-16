import { MAX_KIDS } from '../../../convex/cowatchRules';
import { Pieces } from './pieces';

/** The film and the learnsub travel peer to peer, down a tree rooted at whoever put the film on (its source): each peer gets them from one
 * parent and passes them on to at most MAX_KIDS children. Both are cut into 1 MiB pieces; a peer asks its parent for
 * a piece, the parent answers from what it has or asks its own parent first.
 *
 * Every peer fetches the whole film as fast as its parent sends it, from where its video is reading on (then wrapping
 * round to the start), keeping WINDOW pieces asked for at once so the link never idles. A piece the video is waiting
 * for is asked for as urgent, and a parent sends urgent pieces before the rest.
 *
 * Only direct connections are used (STUN, no TURN relay): a peer that can't hole-punch to anyone is left out. */

export const PIECE = 1 << 20;
const FRAME = 64 << 10; // data channel message, safely under every browser's limit
const HEADER = 12; // resource, piece, offset: u32 each
const WINDOW = 12; // pieces a peer has asked its parent for and not yet got
const AHEAD_IN_MEMORY = 96; // without disk to keep pieces on, how far ahead of its video a peer fetches
const ICE: RTCConfiguration = { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] };
const DIAL_MS = 15_000;

/** Resource 0 is the meta JSON (the learnsub and the film's details), resource 1 the video file. */
export const META = 0, VIDEO = 1;
export type Welcome = { t: 'welcome'; sizes: [number, number]; video: { type: string; name: string } };
type Msg = { t: 'attach' } | { t: 'full' } | Welcome | { t: 'req'; r: number; i: number; u?: boolean };
type Bytes = Uint8Array<ArrayBuffer>;
type Ask = { r: number; i: number; urgent: boolean };
export type Signal = { k: 'offer' | 'answer'; film: string; link: string; sdp: string };

export class Link {
	dc: RTCDataChannel | null = null;
	closed = false;
	onjson: (m: Msg) => void = () => {};
	onbinary: (b: ArrayBuffer) => void = () => {};
	onclose: () => void = () => {};
	/** On a child's link: the pieces it asked for and hasn't been sent, the one being sent, and those sent. */
	asks: Ask[] = [];
	sending: string | null = null;
	sent = new Set<string>();
	private opened: Promise<void>;
	private open!: () => void;

	constructor(readonly remote: string, readonly id: string, readonly pc: RTCPeerConnection) {
		this.opened = new Promise((res) => (this.open = res));
		let lost: ReturnType<typeof setTimeout>;
		pc.onconnectionstatechange = () => {
			clearTimeout(lost);
			if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.close();
			if (pc.connectionState === 'disconnected') lost = setTimeout(() => this.close(), 6000);
		};
	}
	channel(dc: RTCDataChannel) {
		this.dc = dc;
		dc.binaryType = 'arraybuffer';
		dc.bufferedAmountLowThreshold = 256 << 10;
		dc.onopen = () => this.open();
		if (dc.readyState === 'open') this.open();
		dc.onclose = () => this.close();
		dc.onmessage = (e) => (typeof e.data === 'string' ? this.onjson(JSON.parse(e.data)) : this.onbinary(e.data));
	}
	ready(ms: number) {
		return Promise.race([this.opened, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))]);
	}
	send(m: Msg) {
		if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(m));
	}
	/** Send a piece as binary frames, waiting while the channel's buffer is full. */
	async sendPiece(r: number, i: number, data: Bytes) {
		for (let off = 0; off < data.length; off += FRAME) {
			const dc = this.dc;
			if (this.closed || !dc || dc.readyState !== 'open') return;
			if (dc.bufferedAmount > 2 << 20) await new Promise((res) => dc.addEventListener('bufferedamountlow', res, { once: true }));
			if (dc.readyState !== 'open') return;
			const part = data.subarray(off, off + FRAME);
			const f = new Uint8Array(HEADER + part.length);
			const dv = new DataView(f.buffer);
			dv.setUint32(0, r); dv.setUint32(4, i); dv.setUint32(8, off);
			f.set(part, HEADER);
			dc.send(f);
		}
	}
	close() {
		if (this.closed) return;
		this.closed = true;
		try { this.dc?.close(); this.pc.close(); } catch { /* already gone */ }
		this.onclose();
	}
}

async function gathered(pc: RTCPeerConnection) {
	// Not trickling: one offer and one answer through Convex, each with every candidate found in 3 s.
	await new Promise<void>((res) => {
		if (pc.iceGatheringState === 'complete') return res();
		pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && res());
		setTimeout(res, 3000);
	});
	return pc.localDescription!.sdp;
}

const rid = () => Math.random().toString(36).slice(2, 10);

type Pending = { buf: Bytes; got: number; resolve: (b: Bytes) => void; reject: (e: Error) => void };

export class Swarm {
	parent: Link | null = null;
	readonly kids = new Set<Link>();
	welcome: Welcome | null;
	onchange: () => void = () => {};
	onparentlost: () => void = () => {};
	/** A piece of the film arrived. */
	onpiece: () => void = () => {};
	private dialing = new Map<string, Link>(); // link id -> link we offered
	private answering = new Map<string, Link>();
	private store: Pieces;
	private loaded = false; // the pieces already on disk are known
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
		private source: { meta: Uint8Array<ArrayBuffer>; file: File } | null
	) {
		this.store = new Pieces(source ? null : film);
		this.store.ready.then(() => { this.loaded = true; this.pump(); this.onpiece(); });
		this.welcome = source && {
			t: 'welcome',
			sizes: [source.meta.length, source.file.size],
			video: { type: source.file.type || 'video/mp4', name: source.file.name }
		};
	}

	/** Connect to the first of these peers that answers and has room for a child. */
	async attach(candidates: string[]): Promise<Link | null> {
		const tries = candidates.map((c) => this.dial(c));
		try {
			const link = await Promise.any(tries);
			for (const t of tries) t.then((l) => l !== link && l.close(), () => {});
			this.adopt(link);
			return link;
		} catch {
			return null;
		}
	}

	private async dial(remote: string): Promise<Link> {
		const pc = new RTCPeerConnection(ICE);
		const link = new Link(remote, rid(), pc);
		this.dialing.set(link.id, link);
		try {
			link.channel(pc.createDataChannel('film', { ordered: true }));
			await pc.setLocalDescription(await pc.createOffer());
			await this.signal(remote, { k: 'offer', film: this.film, link: link.id, sdp: await gathered(pc) });
			await link.ready(DIAL_MS);
			const reply = await new Promise<Msg>((res, rej) => {
				link.onjson = res;
				link.onclose = () => rej(new Error('closed'));
				link.send({ t: 'attach' });
				setTimeout(() => rej(new Error('no reply')), 8000);
			});
			if (reply.t !== 'welcome') throw new Error('full');
			if (!this.welcome) this.welcome = reply;
			return link;
		} catch (e) {
			link.close();
			throw e;
		} finally {
			this.dialing.delete(link.id);
		}
	}

	private adopt(link: Link) {
		this.parent = link;
		link.onjson = () => {};
		link.onbinary = (b) => this.frame(b);
		link.onclose = () => {
			if (this.parent !== link) return;
			this.parent = null;
			for (const [k, p] of this.pending) { p.reject(new Error('parent left')); this.pending.delete(k); }
			this.onchange();
			if (!this.closed) this.onparentlost();
		};
		for (const w of this.waiters.splice(0)) w();
		this.onchange();
		this.pump();
		this.onpiece(); // it may have the film already
	}

	/** An offer or answer from another peer, through Convex. */
	async onSignal(from: string, s: Signal) {
		if (s.k === 'answer') {
			const link = this.dialing.get(s.link);
			if (link && !link.closed) await link.pc.setRemoteDescription({ type: 'answer', sdp: s.sdp }).catch(() => link.close());
			return;
		}
		if (this.answering.has(s.link) || this.closed) return;
		const pc = new RTCPeerConnection(ICE);
		const link = new Link(from, s.link, pc);
		this.answering.set(s.link, link);
		pc.ondatachannel = (e) => link.channel(e.channel);
		const drop = setTimeout(() => !this.kids.has(link) && link.close(), DIAL_MS + 10_000);
		link.onclose = () => { clearTimeout(drop); this.answering.delete(s.link); if (this.kids.delete(link)) this.onchange(); };
		link.onjson = (m) => this.fromKid(link, m);
		try {
			await pc.setRemoteDescription({ type: 'offer', sdp: s.sdp });
			await pc.setLocalDescription(await pc.createAnswer());
			await this.signal(from, { k: 'answer', film: this.film, link: s.link, sdp: await gathered(pc) });
		} catch {
			link.close();
		}
	}

	private fromKid(link: Link, m: Msg) {
		if (m.t === 'attach') {
			// Only a peer with the film (or on its way to it) can pass it on.
			if (this.kids.size >= MAX_KIDS || !this.welcome) return link.send({ t: 'full' }), void setTimeout(() => link.close(), 1000);
			this.kids.add(link);
			link.send(this.welcome);
			this.onchange();
		} else if (m.t === 'req' && this.kids.has(link)) {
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
			} catch {
				// this peer left the session
			} finally {
				link.sending = null;
			}
		}
	}

	private frame(b: ArrayBuffer) {
		const dv = new DataView(b);
		const key = `${dv.getUint32(0)}:${dv.getUint32(4)}`;
		const p = this.pending.get(key);
		if (!p) return;
		const part = new Uint8Array(b, HEADER);
		p.buf.set(part, dv.getUint32(8));
		p.got += part.length;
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
					this.pending.set(`${r}:${i}`, { buf: new Uint8Array(len), got: 0, resolve, reject });
					parent.send({ t: 'req', r, i, u: this.urgent.has(`${r}:${i}`) || undefined });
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
		this.store.close();
		this.parent?.close();
		for (const l of [...this.kids, ...this.answering.values(), ...this.dialing.values()]) l.close();
		for (const w of this.waiters.splice(0)) w();
	}
}
