import { filmType, MAX_FILM, MAX_META, MEDIA_TYPE } from '../../../convex/cowatchRules';
import { parseCards, type Card } from './cards';
import type { Nat, PeerInfo } from './overlay';
import type { Priority } from './picker';
import { failure, signalBody, signalObject, type Signal, type SignalBody } from './webrtc';

/** What peers say to each other over a link (film/10), each message checked on arrival. `blocks`: blocks completed
 * since the last of them, of pieces not yet whole, so each can be asked for as soon as it has come. */
export const PIECE = 1 << 20;
export const BLOCK = 1 << 18; // what a peer asks for at once: a quarter piece, so an extra critical piece comes over several lanes
const BLOCKS = PIECE / BLOCK;
/** Resource 0 is the meta JSON (the learnsub and the film's details), resource 1 the video file. */
export const META = 0, VIDEO = 1;

const MAX_ID = 128; // characters in a peer, lane or link id
export const MAX_PIECES = 4096; // entries in a have, fetching or failed list
const MAX_PEERS = 64, MAX_NEIGHBOURS = 32; // in a pex
export const MAX_LANES = 8; // peer connections between two neighbours (neighbour.ts)
const NATS: readonly string[] = ['open', 'cone', 'symmetric', 'unknown'];

/** The first message each way. `capacity`: what the sender can forward, B/s (swarm.ts forwarding); `min`: only a lower
 * bound, its upload not yet seen saturated. `source`: the sender has the file. `lanes`: how many lanes the sender takes
 * from a neighbour that dialled it (an `allow` says so again when that changes). `have`: base64 bitmaps of the pieces of
 * META and VIDEO, bit i of byte i >> 3 (LSB first). */
export type Hello = {
	t: 'hello'; id: string; film: string; sizes: [number, number]; video: { type: string };
	nat: Nat; capacity: number; min?: true; spare: boolean; source: boolean; lanes: number; have: [string, string];
	/** It paces what it sends by `got` reports, and sends them (pace.ts): absent on a peer that doesn't. */
	got?: true;
	/** It takes telemetry cards (cards.ts): absent on a peer that doesn't. */
	cards?: true;
	/** This link is to replace the relayed one between the two (swarm.ts toDirect): both ends keep it. */
	direct?: true
};
/** A film's sizes and video, as a hello carries them and the piece cache keeps them. */
export type Details = Pick<Hello, 'sizes' | 'video'>;
export type Msg =
	| Hello | { t: 'full' } | { t: 'ping' } | { t: 'pong' }
	| { t: 'have'; pieces: [number, number][] } | { t: 'fetching'; pieces: [number, number][] }
	| { t: 'blocks'; blocks: [number, number, number][] }
	| { t: 'req'; r: number; i: number; b: number; p: Priority; s?: true; e?: true } | { t: 'drop'; r: number; i: number; b: number }
	| { t: 'up'; r: number; i: number; b: number; p: Priority } | { t: 'none'; r: number; i: number; b: number }
	| { t: 'lane'; lane: string; s: SignalBody } | { t: 'allow'; lanes: number }
	| { t: 'pex'; peers: PeerInfo[]; failed: [string, string, number][] }
	/** A signal of the link that is to replace this neighbour's relayed one (swarm.ts toDirect): one hop, over that link. */
	| { t: 'signal'; s: Signal }
	/** A signed room signal, as Convex carries one (signals.ts), over a film link to the peer it is for: the room mending
	 * a split a film link crosses (room/links.ts mendOver). One hop. */
	| { t: 'room'; data: string }
	/** Every second, to every neighbour: what it can forward (as in its hello), and while it buffers to start what it has
	 * received over the last 2 s, B/s (`rx`): a sender sharing its upload gives one short of an even share at least that. */
	| { t: 'rate'; capacity: number; min?: true; rx?: number }
	/** Every REPORT_MS while frames come from it, on a long path: the bytes of frames received from it so far over all
	 * lanes (`n`), at `at` ms on the receiver's clock (pace.ts). Only to a neighbour whose hello said `got`: a peer without
	 * it takes an unknown message for a broken one. */
	| { t: 'got'; n: number; at: number }
	/** Peers' telemetry cards, passed on neighbour to neighbour (cards.ts). Only to a neighbour whose hello said `cards`. */
	| { t: 'cards'; cards: Card[] };

const invalid = () => failure('welcome', 'invalidApp');
const id = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_ID;
const count = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const flag = (v: unknown): v is boolean => typeof v === 'boolean';
const lanes = (v: unknown): v is number => Number.isInteger(v) && Number(v) >= 1 && Number(v) <= MAX_LANES;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const rate = (v: unknown): v is number => typeof v === 'number' && v >= 0 && Number.isFinite(v);
/** An optional `min` flag: only true is carried. */
const lower = (v: unknown): { min?: true } | undefined => (v === undefined || v === false ? {} : v === true ? { min: true } : undefined);

/** The sizes and video a hello or the piece cache's descriptor carries: sizes are capped (MAX_META, MAX_FILM) and the
 * type is a media type. Undefined if they aren't valid. */
export function details(v: unknown): Details | undefined {
	if (!record(v)) return;
	const { sizes, video } = v;
	if (Array.isArray(sizes) && sizes.length === 2 && sizes.every((s: unknown) => Number.isSafeInteger(s) && Number(s) > 0) &&
		sizes[META] <= MAX_META && sizes[VIDEO] <= MAX_FILM && record(video) && typeof video.type === 'string' && MEDIA_TYPE.test(video.type))
		return { sizes: [sizes[0], sizes[1]], video: { type: video.type } };
}
function pieces(v: unknown): [number, number][] | undefined {
	if (!Array.isArray(v) || v.length > MAX_PIECES) return;
	const out: [number, number][] = [];
	for (const p of v) {
		if (!Array.isArray(p) || p.length !== 2 || (p[0] !== META && p[0] !== VIDEO) || !count(p[1])) return;
		out.push([p[0], p[1]]);
	}
	return out;
}
function blocks(v: unknown): [number, number, number][] | undefined {
	if (!Array.isArray(v) || v.length > MAX_PIECES) return;
	const out: [number, number, number][] = [];
	for (const p of v) {
		if (!Array.isArray(p) || p.length !== 3 || (p[0] !== META && p[0] !== VIDEO) || !count(p[1]) || !count(p[2]) || p[2] >= BLOCKS) return;
		out.push([p[0], p[1], p[2]]);
	}
	return out;
}
function peer(v: unknown): PeerInfo | undefined {
	if (!record(v) || !id(v.id) || !Array.isArray(v.neighbours) || v.neighbours.length > MAX_NEIGHBOURS || !v.neighbours.every(id) ||
		typeof v.share !== 'number' || !(v.share >= 0 && v.share <= 1) || (v.ahead !== undefined && !(typeof v.ahead === 'number' && v.ahead >= 0 && v.ahead <= 1)) || typeof v.nat !== 'string' || !NATS.includes(v.nat) ||
		typeof v.capacity !== 'number' || !(v.capacity >= 0 && Number.isFinite(v.capacity)) ||
		!flag(v.spare) || !flag(v.saturated) || !flag(v.want) || !count(v.hops) || !count(v.at)) return;
	const min = lower(v.min);
	if (!min) return;
	return { id: v.id, neighbours: v.neighbours, share: v.share, ...(v.ahead !== undefined && { ahead: v.ahead as number }), nat: v.nat as Nat, capacity: v.capacity, ...min, spare: v.spare,
		saturated: v.saturated, want: v.want, hops: v.hops, at: v.at };
}

const FAILED_SENT = 512; // failed pairs in one pex sent: well under SCTP's usual largest message

/** A digest as pex messages within what `message` takes: MAX_PEERS entries each, each with at most MAX_NEIGHBOURS
 * neighbours (the first), and FAILED_SENT failed pairs. */
export function pexes(d: { peers: PeerInfo[]; failed: [string, string, number][] }): Msg[] {
	const peers = d.peers.map((p) => (p.neighbours.length > MAX_NEIGHBOURS ? { ...p, neighbours: p.neighbours.slice(0, MAX_NEIGHBOURS) } : p));
	const out: Msg[] = [];
	for (let k = 0; !out.length || k * MAX_PEERS < peers.length || k * FAILED_SENT < d.failed.length; k++)
		out.push({ t: 'pex', peers: peers.slice(k * MAX_PEERS, (k + 1) * MAX_PEERS), failed: d.failed.slice(k * FAILED_SENT, (k + 1) * FAILED_SENT) });
	return out;
}

/** The first byte of a packed pex; a frame's is 0, the high byte of its resource. */
export const PACKED = 0x70;
const encoder = new TextEncoder(), decoder = new TextDecoder();

/** A pex as bytes, as it goes on the wire: each id written once, and pointed at by its index. Counts
 * and indexes are varints (7 bits a byte, least significant first); `at`, ms after the earliest in it; share and ahead,
 * in 65535ths rounded down (so only a whole film reads 1; no ahead, 0); capacity, whole B/s. PACKED, base `at` (f64), ids
 * (count; each length, UTF-8), peers (count; each id, nat | min << 2 | spare << 3 | saturated << 4 | want << 5, hops,
 * share (u16), ahead (u16), capacity,
 * at, neighbours (count; each id)), failed (count; each a, b, at). */
export function pack(m: { peers: PeerInfo[]; failed: [string, string, number][] }): Uint8Array<ArrayBuffer> {
	const ids = new Map<string, number>(), add = (s: string) => { if (!ids.has(s)) ids.set(s, ids.size); };
	let base = Number.MAX_SAFE_INTEGER, most = 33; // a varint is at most 8 bytes; a character at most 3 in UTF-8
	for (const p of m.peers) { add(p.id); for (const n of p.neighbours) add(n); base = Math.min(base, p.at); most += 53 + 8 * p.neighbours.length; }
	for (const [a, b, at] of m.failed) { add(a); add(b); base = Math.min(base, at); most += 24; }
	for (const s of ids.keys()) most += 8 + 3 * s.length;
	const out = new Uint8Array(most);
	let k = 0;
	const uint = (v: number) => { for (; v >= 0x80; v = Math.floor(v / 0x80)) out[k++] = (v % 0x80) | 0x80; out[k++] = v; };
	out[k++] = PACKED;
	new DataView(out.buffer).setFloat64(k, base);
	k += 8;
	uint(ids.size);
	for (const s of ids.keys()) {
		if (/^[\0-\x7f]*$/.test(s)) { uint(s.length); for (let i = 0; i < s.length; i++) out[k++] = s.charCodeAt(i); }
		else { const b = encoder.encode(s); uint(b.length); out.set(b, k); k += b.length; }
	}
	uint(m.peers.length);
	for (const p of m.peers) {
		uint(ids.get(p.id)!);
		out[k++] = NATS.indexOf(p.nat) | (p.min ? 4 : 0) | (p.spare ? 8 : 0) | (p.saturated ? 16 : 0) | (p.want ? 32 : 0);
		uint(p.hops);
		for (const f of [p.share, p.ahead ?? 0]) {
			const v = Math.floor(f * 0xffff);
			out[k++] = v >> 8;
			out[k++] = v & 0xff;
		}
		uint(Math.min(Math.round(p.capacity), Number.MAX_SAFE_INTEGER));
		uint(p.at - base);
		uint(p.neighbours.length);
		for (const n of p.neighbours) uint(ids.get(n)!);
	}
	uint(m.failed.length);
	for (const [a, b, at] of m.failed) { uint(ids.get(a)!); uint(ids.get(b)!); uint(at - base); }
	return out.slice(0, k);
}

/** A packed pex as the object `message` checks; a failure if the bytes aren't one. */
export function unpack(b: ArrayBuffer): unknown {
	const bytes = new Uint8Array(b);
	let k = 9;
	if (bytes.length < k || bytes[0] !== PACKED) throw invalid();
	const base = new DataView(b).getFloat64(1);
	const byte = () => { if (k >= bytes.length) throw invalid(); return bytes[k++]; };
	const uint = () => {
		let v = 0;
		for (let s = 1; ; s *= 0x80) {
			const x = byte();
			v += (x & 0x7f) * s;
			if (x < 0x80) return v;
			if (s >= 2 ** 49) throw invalid(); // past 8 bytes: more than a safe integer
		}
	};
	const ids: string[] = [];
	for (let n = uint(); n > 0; n--) {
		const len = uint();
		if (len > 3 * MAX_ID || k + len > bytes.length) throw invalid();
		const b = bytes.subarray(k, k += len);
		ids.push(b.every((c) => c < 0x80) ? String.fromCharCode(...b) : decoder.decode(b));
	}
	const ref = () => { const i = uint(); if (i >= ids.length) throw invalid(); return ids[i]; };
	const peers: PeerInfo[] = [], failed: [string, string, number][] = [];
	for (let n = uint(); n > 0; n--) {
		const p = ref(), f = byte(), hops = uint(), share = (byte() << 8 | byte()) / 0xffff, ahead = (byte() << 8 | byte()) / 0xffff, capacity = uint(), at = base + uint();
		const neighbours: string[] = [];
		for (let c = uint(); c > 0; c--) neighbours.push(ref());
		peers.push({ id: p, neighbours, share, ahead, nat: NATS[f & 3] as Nat, capacity, ...((f & 4) !== 0 && { min: true as const }), spare: !!(f & 8),
			saturated: !!(f & 16), want: !!(f & 32), hops, at });
	}
	for (let n = uint(); n > 0; n--) failed.push([ref(), ref(), base + uint()]);
	if (k !== bytes.length) throw invalid();
	return { t: 'pex', peers, failed };
}

/** A peer's message, checked field by field; anything else is a failure, but for a bad card, which is left out (cards.ts). */
export function message(value: unknown): Msg {
	if (record(value) && 't' in value) {
		const v = value;
		if (v.t === 'full' || v.t === 'ping' || v.t === 'pong') return { t: v.t };
		if (v.t === 'got' && count(v.n) && rate(v.at)) return { t: 'got', n: v.n, at: v.at };
		if (v.t === 'rate') {
			const min = lower(v.min);
			if (rate(v.capacity) && min && (v.rx === undefined || rate(v.rx))) return { t: 'rate', capacity: v.capacity, ...min, ...(v.rx !== undefined && { rx: v.rx }) };
		}
		if (v.t === 'req' || v.t === 'drop' || v.t === 'up' || v.t === 'none') {
			if ((v.r === META || v.r === VIDEO) && count(v.i) && count(v.b) && v.b < BLOCKS) {
				const base = { r: v.r, i: v.i, b: v.b };
				if (v.t === 'drop' || v.t === 'none') return { t: v.t, ...base };
				if (v.p === 0 || v.p === 1 || v.p === 2 || v.p === 3)
					return v.t === 'req' ? { t: 'req', ...base, p: v.p, ...(v.s === true && { s: true as const }), ...(v.e === true && { e: true as const }) } : { t: v.t, ...base, p: v.p };
			}
		} else if (v.t === 'lane') {
			if (id(v.lane) && 's' in v) try { return { t: 'lane', lane: v.lane, s: signalBody(v.s) }; } catch { /* invalid */ }
		} else if (v.t === 'allow') {
			if (lanes(v.lanes)) return { t: 'allow', lanes: v.lanes };
		} else if (v.t === 'hello') {
			const d = details(v), have = v.have, min = lower(v.min);
			if (d && min && id(v.id) && id(v.film) && typeof v.nat === 'string' && NATS.includes(v.nat) && typeof v.capacity === 'number' &&
				v.capacity >= 0 && Number.isFinite(v.capacity) && flag(v.spare) && flag(v.source) && lanes(v.lanes) && Array.isArray(have) && have.length === 2 &&
				typeof have[0] === 'string' && typeof have[1] === 'string' && have[0].length <= MAX_HAVE && have[1].length <= MAX_HAVE)
				return { t: 'hello', id: v.id, film: v.film, ...d, nat: v.nat as Nat, capacity: v.capacity, ...min, spare: v.spare, source: v.source, lanes: v.lanes, have: [have[0], have[1]],
					...(v.got === true && { got: true as const }), ...(v.cards === true && { cards: true as const }), ...(v.direct === true && { direct: true as const }) };
		} else if (v.t === 'have' || v.t === 'fetching') {
			const p = pieces(v.pieces);
			if (p) return { t: v.t, pieces: p };
		} else if (v.t === 'blocks') {
			const b = blocks(v.blocks);
			if (b) return { t: 'blocks', blocks: b };
		} else if (v.t === 'pex') {
			if (Array.isArray(v.peers) && v.peers.length <= MAX_PEERS && Array.isArray(v.failed) && v.failed.length <= MAX_PIECES) {
				const peers = v.peers.map(peer);
				const failed = v.failed.map((f: unknown) => Array.isArray(f) && f.length === 3 && id(f[0]) && id(f[1]) && count(f[2]) ? [f[0], f[1], f[2]] as [string, string, number] : undefined);
				if (peers.every((p) => p) && failed.every((f) => f)) return { t: 'pex', peers: peers as PeerInfo[], failed: failed as [string, string, number][] };
			}
		} else if (v.t === 'cards') {
			return { t: 'cards', cards: parseCards(v.cards) };
		} else if (v.t === 'signal') {
			try { return { t: 'signal', s: signalObject(v.s) }; }
			catch { /* invalid */ }
		} else if (v.t === 'room') {
			if (typeof v.data === 'string' && v.data.length <= 64_000) return { t: 'room', data: v.data };
		}
	}
	throw invalid();
}

// A bitmap of `count` pieces is ceil(count / 8) bytes, base64 of which is under this.
const MAX_HAVE = Math.ceil(Math.ceil(MAX_FILM / PIECE) / 8 / 3) * 4 + 4;

/** Which of `count` pieces `has` says are there, as base64: bit i of byte i >> 3, least significant first. */
export function bitmap(count: number, has: (i: number) => boolean): string {
	const bytes = new Uint8Array(Math.ceil(count / 8));
	for (let i = 0; i < count; i++) if (has(i)) bytes[i >> 3] |= 1 << (i & 7);
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}
/** The bytes of a bitmap for `count` pieces; a failure if it isn't base64 of the right length. */
export function unbitmap(b64: string, count: number): Uint8Array {
	let s: string;
	try { s = atob(b64); } catch { throw invalid(); }
	if (s.length !== Math.ceil(count / 8)) throw invalid();
	return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** A film's details as the room has them (convex/cowatch.ts putOn), which a peer's hello must match. */
export type Expected = { size: number; type: string };
export const matches = (h: Details, e: Expected | null) => !e || (h.sizes[VIDEO] === e.size && h.video.type === filmType(e.type));

export const blockKey = (r: number, i: number, b: number) => `${r}:${i}:${b}`;
