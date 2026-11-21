// The room mesh's records: signed by their authors, packed for room links. Pure: Convex imports it to sign a grant.

/** The raw 32-byte public key, as base64url. */
export type Key = string;
export type Body =
	| { kind: 'chat'; film?: string; t?: number; text: string } // film: filmRef(id)
	| { kind: 'status'; lag: number; joining: boolean; unreachable: boolean; relay: boolean; leaving: boolean; wait?: number | null; film?: string; neighbours: Key[] }
	| { kind: 'look'; name: string; hue: number; angle: number; sat: number; shift: number; info: string } // angle: degrees, to a tenth
	| { kind: 'film'; id: string; title: string; size: number; type: string; fp: string; duration: number; source: Key; paused: boolean; pos: number; rate: number }
	| { kind: 'playback'; paused: boolean; pos: number; rate: number; seek: boolean; speed?: true; start: number } // speed: a change of speed alone
	| { kind: 'grant'; subject: Key | null; on: boolean } // subject null: `everyone`
	| { kind: 'signal'; to: Key; signal: string }; // JSON of a Signal (webrtc.ts)
export type Rec = { author: Key; seq: number; at: number; body: Body; sig: Uint8Array };
export type Sync = { kind: 'sync'; chat: [Key, number][] };

const KEY_BYTES = 32, SIG_BYTES = 64;
const KINDS = ['chat', 'status', 'look', 'film', 'playback', 'grant', 'signal'] as const; // type byte: index + 1
const SYNC = KINDS.length + 1;
const FULL = 0x80; // on the type byte: the author's full key follows, and takes the next index
// In characters, as Convex cut them (cowatch.ts, cowatchRules.ts). Pack refuses more; unpack drops it.
export const TEXT = 500;
const NAME = 40, INFO = 500, TITLE = 200, FILM_ID = 64, FILM_TYPE = 140, FP = 200, SIGNAL = 64_000;
const NEIGHBOURS = 64, DEGREES = 360, SHIFT = 20;

const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const bytesKey = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** Each key has one spelling: `atob` alone also takes spare bits, `=`, whitespace and the standard alphabet. */
function keyBytes(k: Key) {
	const b = Uint8Array.from(atob(k.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
	if (b.length !== KEY_BYTES || bytesKey(b) !== k) throw new RangeError('not a key');
	return b;
}

/** A key, spelled the one way it can be. */
export function isKey(k: string) {
	try { keyBytes(k); return true; }
	catch { return false; }
}

class Writer {
	private out: number[] = [];
	byte(v: number) { this.out.push(v); }
	raw(b: Uint8Array) { for (const x of b) this.out.push(x); }
	/** 7 bits a byte, least significant first, as `pack` (protocol.ts). */
	uint(v: number, most = Number.MAX_SAFE_INTEGER) {
		if (!Number.isSafeInteger(v) || v < 0 || v > most) throw new RangeError(`not a count: ${v}`);
		for (; v >= 0x80; v = Math.floor(v / 0x80)) this.out.push((v % 0x80) | 0x80);
		this.out.push(v);
	}
	f64(v: number) {
		if (!Number.isFinite(v)) throw new RangeError(`not finite: ${v}`);
		const b = new Uint8Array(8);
		new DataView(b.buffer).setFloat64(0, v);
		this.raw(b);
	}
	/** Exact: seconds as whole ms, as a varint (even; odd is negative). What that can't hold is 1, then an f64. */
	num(v: number) { this.scaled(v, 0, 1000); }
	/** Exact: a timestamp as whole ms after `at`, likewise. */
	time(v: number, at: number) { this.scaled(v, at, 1); }
	private scaled(v: number, base: number, per: number) {
		const m = Math.round((v - base) * per);
		if (base + m / per === v && Number.isSafeInteger(m * 2)) this.uint(m < 0 ? 1 - m * 2 : m * 2);
		else { this.byte(1); this.f64(v); }
	}
	str(s: string, most: number) {
		if (s.length > most) throw new RangeError('too long');
		const b = encoder.encode(s);
		this.uint(b.length);
		this.raw(b);
	}
	bytes(): Uint8Array<ArrayBuffer> { return new Uint8Array(this.out); }
}

class Reader {
	k = 0;
	constructor(readonly b: Uint8Array) {}
	byte() {
		if (this.k >= this.b.length) throw new RangeError('truncated');
		return this.b[this.k++];
	}
	raw(n: number) {
		if (this.k + n > this.b.length) throw new RangeError('truncated');
		return this.b.subarray(this.k, this.k += n);
	}
	uint(most = Number.MAX_SAFE_INTEGER) {
		let v = 0;
		for (let s = 1; ; s *= 0x80) {
			const x = this.byte();
			v += (x & 0x7f) * s;
			if (x < 0x80) {
				if (v > most) throw new RangeError('too large');
				return v;
			}
			if (s >= 2 ** 49) throw new RangeError('past 8 bytes');
		}
	}
	f64() {
		const v = new DataView(this.raw(8).slice().buffer).getFloat64(0);
		if (!Number.isFinite(v)) throw new RangeError('not finite');
		return v;
	}
	num() { return this.scaled(0, 1000); }
	time(at: number) { return this.scaled(at, 1); }
	private scaled(base: number, per: number) {
		const x = this.uint();
		return x === 1 ? this.f64() : base + (x % 2 ? (1 - x) / 2 : x / 2) / per;
	}
	str(most: number) {
		const s = decoder.decode(this.raw(this.uint(3 * most)));
		if (s.length > most) throw new RangeError('too long');
		return s;
	}
	flags(known: number) {
		const f = this.byte();
		if (f & ~known) throw new RangeError('unknown flags');
		return f;
	}
}

/** A number of tenths as a count of them; another number isn't one. */
const tenths = (v: number) => (Math.abs(v * 10 - Math.round(v * 10)) < 1e-6 ? Math.round(v * 10) : NaN);
const bits = (...on: unknown[]) => on.reduce<number>((f, x, i) => (x ? f | (1 << i) : f), 0);

/** `key` writes a key: for a link, as its index; for a signature, in full. */
function writeBody(w: Writer, body: Body, at: number, key: (k: Key) => void) {
	switch (body.kind) {
		case 'chat':
			w.byte(bits(body.film !== undefined, body.t !== undefined));
			if (body.film !== undefined) w.str(body.film, FILM_ID);
			if (body.t !== undefined) w.num(body.t);
			w.str(body.text, TEXT);
			break;
		case 'status':
			w.byte(bits(body.joining, body.unreachable, body.relay, body.leaving, typeof body.wait === 'number', body.wait === null, body.film !== undefined));
			w.num(body.lag);
			if (typeof body.wait === 'number') w.time(body.wait, at);
			if (body.film !== undefined) w.str(body.film, FILM_ID);
			w.uint(body.neighbours.length, NEIGHBOURS);
			body.neighbours.forEach(key);
			break;
		case 'look':
			w.str(body.name, NAME);
			w.uint(body.hue, DEGREES - 1);
			w.uint(tenths(body.angle), DEGREES * 10 - 1);
			w.uint(body.sat, 100);
			w.uint(body.shift + SHIFT, 2 * SHIFT);
			w.str(body.info, INFO);
			break;
		case 'film':
			w.byte(bits(body.paused));
			w.str(body.id, FILM_ID);
			w.str(body.title, TITLE);
			w.uint(body.size);
			w.str(body.type, FILM_TYPE);
			w.str(body.fp, FP);
			w.num(body.duration);
			key(body.source);
			w.num(body.pos);
			w.num(body.rate);
			break;
		case 'playback':
			w.byte(bits(body.paused, body.seek, body.speed));
			w.num(body.pos);
			w.num(body.rate);
			w.time(body.start, at);
			break;
		case 'grant':
			w.byte(bits(body.on, body.subject === null));
			if (body.subject !== null) key(body.subject);
			break;
		case 'signal':
			key(body.to);
			w.str(body.signal, SIGNAL);
			break;
	}
}

function readBody(r: Reader, kind: Body['kind'], at: number, key: () => Key): Body {
	switch (kind) {
		case 'chat': {
			const f = r.flags(3);
			const film = f & 1 ? r.str(FILM_ID) : undefined, t = f & 2 ? r.num() : undefined;
			return { kind, ...(film !== undefined && { film }), ...(t !== undefined && { t }), text: r.str(TEXT) };
		}
		case 'status': {
			const f = r.flags(127);
			if (f & 16 && f & 32) throw new RangeError('wait twice');
			const lag = r.num(), wait = f & 16 ? r.time(at) : f & 32 ? null : undefined, film = f & 64 ? r.str(FILM_ID) : undefined;
			const neighbours: Key[] = [];
			for (let n = r.uint(NEIGHBOURS); n > 0; n--) neighbours.push(key());
			return { kind, lag, joining: !!(f & 1), unreachable: !!(f & 2), relay: !!(f & 4), leaving: !!(f & 8), ...(wait !== undefined && { wait }), ...(film !== undefined && { film }), neighbours };
		}
		case 'look':
			return { kind, name: r.str(NAME), hue: r.uint(DEGREES - 1), angle: r.uint(DEGREES * 10 - 1) / 10, sat: r.uint(100), shift: r.uint(2 * SHIFT) - SHIFT, info: r.str(INFO) };
		case 'film': {
			const f = r.flags(1);
			const id = r.str(FILM_ID), title = r.str(TITLE), size = r.uint(), type = r.str(FILM_TYPE), fp = r.str(FP);
			const duration = r.num(), source = key(), pos = r.num(), rate = r.num();
			return { kind, id, title, size, type, fp, duration, source, paused: !!(f & 1), pos, rate };
		}
		case 'playback': {
			const f = r.flags(7);
			const pos = r.num(), rate = r.num();
			return { kind, paused: !!(f & 1), pos, rate, seek: !!(f & 2), ...(f & 4 && { speed: true as const }), start: r.time(at) };
		}
		case 'grant': {
			const f = r.flags(3);
			return { kind, subject: f & 2 ? null : key(), on: !!(f & 1) };
		}
		case 'signal':
			return { kind, to: key(), signal: r.str(SIGNAL) };
	}
}

const typeOf = (body: Body) => KINDS.indexOf(body.kind) + 1;

/** Type, full author, seq, at, the body with keys in full, and the room's hash, which isn't sent. */
function signedBytes(room: Uint8Array, r: Omit<Rec, 'sig'>) {
	const w = new Writer();
	w.byte(typeOf(r.body));
	w.raw(keyBytes(r.author));
	w.uint(r.seq);
	w.f64(r.at);
	writeBody(w, r.body, r.at, (k) => w.raw(keyBytes(k)));
	w.raw(room);
	return w.bytes();
}

/** The film a chat message or status refers to, short enough to send on each. */
export const filmRef = (id: string) => id.slice(0, 8);

export async function roomHash(token: string) {
	return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`learnsubs cowatch room\0${token}`)));
}

export async function newKeys() {
	const pair = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair;
	return { pair, key: bytesKey(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))) };
}

/** Rejects a record `pack` would refuse. */
export async function sign(room: Uint8Array, signer: CryptoKey, r: Omit<Rec, 'sig'>): Promise<Rec> {
	return { ...r, sig: new Uint8Array(await crypto.subtle.sign('Ed25519', signer, signedBytes(room, r))) };
}

export async function verify(room: Uint8Array, r: Rec) {
	try {
		const key = await crypto.subtle.importKey('raw', keyBytes(r.author), 'Ed25519', false, ['verify']);
		return await crypto.subtle.verify('Ed25519', key, new Uint8Array(r.sig), signedBytes(room, r));
	}
	catch { return false; }
}

/** One per link and direction pair: each key crosses once, then is an index. A link is ordered and reliable, so both ends'
 * tables stay alike: a record that fails takes no index, at either end. In a body or sync a key is 0 and the full key, or
 * its index + 1. */
export class Packer {
	private sent = new Map<Key, number>();
	private got: Key[] = [];

	/** Entries in the larger of its two key tables. */
	get size() { return Math.max(this.sent.size, this.got.length); }

	/** Throws on a record over a limit, as this end's own mistake; anything that came through `unpack` passes. */
	pack(m: Rec | Sync): Uint8Array<ArrayBuffer> {
		const w = new Writer(), before = this.sent.size;
		const key = (k: Key) => {
			const i = this.sent.get(k);
			if (i !== undefined) return w.uint(i + 1);
			w.byte(0);
			w.raw(keyBytes(k));
			this.sent.set(k, this.sent.size);
		};
		try {
			if ('body' in m) {
				const i = this.sent.get(m.author);
				w.byte(typeOf(m.body) | (i === undefined ? FULL : 0));
				if (i === undefined) {
					w.raw(keyBytes(m.author));
					this.sent.set(m.author, this.sent.size);
				}
				else w.uint(i);
				w.uint(m.seq);
				w.f64(m.at);
				writeBody(w, m.body, m.at, key);
				if (m.sig.length !== SIG_BYTES) throw new RangeError('not a signature');
				w.raw(m.sig);
			}
			else {
				w.byte(SYNC);
				w.uint(m.chat.length);
				for (const [k, seq] of m.chat) { key(k); w.uint(seq); }
			}
		}
		catch (e) {
			for (const [k, i] of this.sent) if (i >= before) this.sent.delete(k);
			throw e;
		}
		return w.bytes();
	}

	/** Null if the bytes aren't a record or a sync. It doesn't check the signature: `verify` does. */
	unpack(b: ArrayBuffer): Rec | Sync | null {
		const before = this.got.length;
		try {
			const r = new Reader(new Uint8Array(b)), first = r.byte(), full = (first & FULL) !== 0, type = first & ~FULL;
			const read = (n: number) => {
				if (n >= this.got.length) throw new RangeError('past the table');
				return this.got[n];
			};
			const fullKey = () => {
				const k = bytesKey(r.raw(KEY_BYTES));
				this.got.push(k);
				return k;
			};
			const key = () => {
				const n = r.uint();
				return n ? read(n - 1) : fullKey();
			};
			if (type === SYNC && !full) {
				const chat: [Key, number][] = [];
				for (let n = r.uint(); n > 0; n--) chat.push([key(), r.uint()]);
				if (r.k !== r.b.length) throw new RangeError('trailing bytes');
				return { kind: 'sync', chat };
			}
			if (type < 1 || type > KINDS.length) throw new RangeError('unknown type');
			const author = full ? fullKey() : read(r.uint()), seq = r.uint(), at = r.f64();
			const body = readBody(r, KINDS[type - 1], at, key);
			if (r.b.length - r.k !== SIG_BYTES) throw new RangeError('not a signature');
			return { author, seq, at, body, sig: r.raw(SIG_BYTES).slice() };
		}
		catch {
			this.got.length = before;
			return null;
		}
	}
}
