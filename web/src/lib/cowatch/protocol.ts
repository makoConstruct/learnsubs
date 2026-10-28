import { filmType, MAX_FILM, MAX_META, MEDIA_TYPE } from '../../../convex/cowatchRules';
import { t } from '../i18n/index.svelte';
import { parseCards, type Card } from './cards';
import type { Nat, PeerInfo } from './overlay';
import type { Priority } from './picker';
import { failure, signalBody, signalObject, type Signal, type SignalBody } from './webrtc';

/** What peers say to each other over a link (film/4), each message checked on arrival. `blocks`: blocks completed
 * since the last of them, of pieces not yet whole, so each can be asked for as soon as it has come. */
export const PIECE = 1 << 20;
export const BLOCK = 1 << 18; // what a peer asks for at once: a quarter piece, so an urgent piece comes over several lanes
const BLOCKS = PIECE / BLOCK;
/** Resource 0 is the meta JSON (the learnsub and the film's details), resource 1 the video file. */
export const META = 0, VIDEO = 1;

const MAX_ID = 128; // characters in a peer, lane or link id
export const MAX_PIECES = 4096; // entries in a have, fetching or failed list
const MAX_PEERS = 64, MAX_NEIGHBOURS = 32; // in a pex
export const MAX_TTL = 4; // hops a relayed signal may go: its ttl starts here
export const MAX_LANES = 8; // peer connections between two neighbours (neighbour.ts)
const NATS: readonly string[] = ['open', 'cone', 'symmetric', 'unknown'];

/** The first message each way. `capacity`: what the sender can forward, B/s (swarm.ts forwarding); `min`: only a lower
 * bound, its upload not yet seen saturated. `source`: the sender has the file. `lanes`: how many lanes the sender takes
 * from a neighbour that dialled it (an `allow` says so again when that changes). `have`: base64 bitmaps of the pieces of
 * META and VIDEO, bit i of byte i >> 3 (LSB first). */
export type Hello = {
	t: 'hello'; id: string; film: string; sizes: [number, number]; video: { type: string; name: string };
	nat: Nat; capacity: number; min?: true; spare: boolean; source: boolean; lanes: number; have: [string, string];
	/** It paces what it sends by `got` reports, and sends them (pace.ts): absent on a peer that doesn't. */
	got?: true;
	/** It takes telemetry cards (cards.ts): absent on a peer that doesn't. */
	cards?: true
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
	| { t: 'relay'; to: string; from: string; ttl: number; s: Signal }
	/** Every second, to every neighbour: what it can forward (as in its hello), and while it buffers to start what it has
	 * received over the last 2 s, B/s (`rx`): a sender sharing its upload gives one short of an even share at least that. */
	| { t: 'rate'; capacity: number; min?: true; rx?: number }
	/** Every REPORT_MS while frames come from it, on a long path: the bytes of frames received from it so far over all
	 * lanes (`n`), at `at` ms on the receiver's clock (pace.ts). Only to a neighbour whose hello said `got`: a peer without
	 * it takes an unknown message for a broken one. */
	| { t: 'got'; n: number; at: number }
	/** Peers' telemetry cards, passed on neighbour to neighbour (cards.ts). Only to a neighbour whose hello said `cards`. */
	| { t: 'cards'; cards: Card[] };

const invalid = () => failure('welcome', t('cowatch.failure.invalidApp'));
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
		sizes[META] <= MAX_META && sizes[VIDEO] <= MAX_FILM && record(video) && typeof video.type === 'string' && MEDIA_TYPE.test(video.type) &&
		typeof video.name === 'string' && video.name.length <= 300)
		return { sizes: [sizes[0], sizes[1]], video: { type: video.type, name: video.name } };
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
		typeof v.share !== 'number' || !(v.share >= 0 && v.share <= 1) || typeof v.nat !== 'string' || !NATS.includes(v.nat) ||
		typeof v.capacity !== 'number' || !(v.capacity >= 0 && Number.isFinite(v.capacity)) ||
		!flag(v.spare) || !flag(v.saturated) || !flag(v.want) || !count(v.hops) || !count(v.at)) return;
	const min = lower(v.min);
	if (!min) return;
	return { id: v.id, neighbours: v.neighbours, share: v.share, nat: v.nat as Nat, capacity: v.capacity, ...min, spare: v.spare,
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
					...(v.got === true && { got: true as const }), ...(v.cards === true && { cards: true as const }) };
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
		} else if (v.t === 'relay') {
			if (id(v.to) && id(v.from) && Number.isInteger(v.ttl) && Number(v.ttl) >= 0 && Number(v.ttl) <= MAX_TTL) try {
				return { t: 'relay', to: v.to, from: v.from, ttl: Number(v.ttl), s: signalObject(v.s) };
			} catch { /* invalid */ }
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
