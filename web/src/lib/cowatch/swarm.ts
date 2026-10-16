import { MAX_KIDS } from '../../../convex/cowatchRules';

/** The film and the learnsub travel peer to peer, down a tree rooted at whoever put the film on (its source): each peer gets them from one
 * parent and passes them on to at most MAX_KIDS children. Both are cut into 1 MiB pieces; a peer asks its parent for
 * a piece, the parent answers from its cache or asks its own parent first. Peers watch the same moment, so a parent
 * usually has the piece its children ask for already.
 *
 * Only direct connections are used (STUN, no TURN relay): a peer that can't hole-punch to anyone is left out. */

export const PIECE = 1 << 20;
const FRAME = 64 << 10; // data channel message, safely under every browser's limit
const HEADER = 12; // resource, piece, offset: u32 each
const CACHE = 192; // pieces kept for children
const ICE: RTCConfiguration = { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] };
const DIAL_MS = 15_000;

/** Resource 0 is the meta JSON (the learnsub and the film's details), resource 1 the video file. */
export const META = 0, VIDEO = 1;
export type Welcome = { t: 'welcome'; sizes: [number, number]; video: { type: string; name: string } };
type Msg = { t: 'attach' } | { t: 'full' } | Welcome | { t: 'req'; r: number; i: number };
export type Signal = { k: 'offer' | 'answer'; film: string; link: string; sdp: string };

export class Link {
	dc: RTCDataChannel | null = null;
	closed = false;
	onjson: (m: Msg) => void = () => {};
	onbinary: (b: ArrayBuffer) => void = () => {};
	onclose: () => void = () => {};
	private queue: Promise<void> = Promise.resolve();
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
	/** Queue binary frames, waiting while the channel's buffer is full. */
	sendFrames(frames: Uint8Array<ArrayBuffer>[]) {
		this.queue = this.queue.then(async () => {
			for (const f of frames) {
				const dc = this.dc;
				if (this.closed || !dc || dc.readyState !== 'open') return;
				if (dc.bufferedAmount > 2 << 20) await new Promise((res) => dc.addEventListener('bufferedamountlow', res, { once: true }));
				if (dc.readyState === 'open') dc.send(f);
			}
		});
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

type Pending = { buf: Uint8Array<ArrayBuffer>; got: number; resolve: (b: Uint8Array<ArrayBuffer>) => void; reject: (e: Error) => void };

export class Swarm {
	parent: Link | null = null;
	readonly kids = new Set<Link>();
	welcome: Welcome | null;
	onchange: () => void = () => {};
	onparentlost: () => void = () => {};
	private dialing = new Map<string, Link>(); // link id -> link we offered
	private answering = new Map<string, Link>();
	private cache = new Map<string, Uint8Array<ArrayBuffer>>();
	private inflight = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
	private pending = new Map<string, Pending>();
	private waiters: (() => void)[] = [];
	private closed = false;

	/** One swarm per film put on. `source`: the file, on the peer that put it on. */
	constructor(
		readonly film: string,
		private signal: (to: string, s: Signal) => Promise<unknown>,
		private source: { meta: Uint8Array<ArrayBuffer>; file: File } | null
	) {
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
			this.piece(m.r, m.i).then((data) => {
				const frames: Uint8Array<ArrayBuffer>[] = [];
				for (let off = 0; off < data.length; off += FRAME) {
					const part = data.subarray(off, off + FRAME);
					const f = new Uint8Array(HEADER + part.length);
					const dv = new DataView(f.buffer);
					dv.setUint32(0, m.r); dv.setUint32(4, m.i); dv.setUint32(8, off);
					f.set(part, HEADER);
					frames.push(f);
				}
				link.sendFrames(frames);
			}, () => {}); // the child asks again once this peer is back in the tree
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

	/** Piece `i` of resource `r`: from the source's file, the cache, or the parent (waiting for one if need be). */
	piece(r: number, i: number): Promise<Uint8Array<ArrayBuffer>> {
		const key = `${r}:${i}`;
		const hit = this.cache.get(key);
		if (hit) { this.cache.delete(key); this.cache.set(key, hit); return Promise.resolve(hit); }
		let p = this.inflight.get(key);
		if (!p) {
			p = this.fetch(r, i).then((data) => {
				this.cache.set(key, data);
				while (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value!);
				return data;
			}).finally(() => this.inflight.delete(key));
			this.inflight.set(key, p);
		}
		return p;
	}

	private async fetch(r: number, i: number): Promise<Uint8Array<ArrayBuffer>> {
		if (this.source) {
			const s = this.source;
			return r === META ? s.meta.slice(i * PIECE, (i + 1) * PIECE) : new Uint8Array(await s.file.slice(i * PIECE, (i + 1) * PIECE).arrayBuffer());
		}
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
					parent.send({ t: 'req', r, i });
				});
			} catch {
				// the parent left: wait for the next one
			}
		}
	}

	/** Bytes from `start` up to `end` (inclusive) or the end of their piece. */
	async read(r: number, start: number, end: number) {
		const i = Math.floor(start / PIECE);
		const data = await this.piece(r, i);
		// The browser reads on from here: fetch the next pieces while it plays this one.
		for (let k = 1; k <= 3 && i + k < this.count(r); k++) this.piece(r, i + k).catch(() => {});
		return data.slice(start - i * PIECE, Math.min(end + 1, (i + 1) * PIECE) - i * PIECE);
	}

	/** Children lose their source when this peer can't reach anyone: let them find another. */
	dropKids() {
		for (const k of this.kids) k.close();
	}

	close() {
		this.closed = true;
		this.parent?.close();
		for (const l of [...this.kids, ...this.answering.values(), ...this.dialing.values()]) l.close();
		for (const w of this.waiters.splice(0)) w();
	}
}
