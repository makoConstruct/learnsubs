import { describe, expect, it } from 'vitest';
import { PACKED } from '../protocol';
import { filmRef, newKeys, Packer, roomHash, sign, verify, type Body, type Rec, type Sync } from './wire';

const AT = 1_790_000_000_000;
const room = await roomHash('the-token'), keys = await newKeys(), other = await newKeys(), third = await newKeys();
const signed = (body: Body, seq = 1, at = AT, as = keys) => sign(room, as.pair.privateKey, { author: as.key, seq, at, body });
const chat = (text: string): Body => ({ kind: 'chat', text });
const bodies: Body[] = [
	{ kind: 'chat', text: 'hello' },
	{ kind: 'chat', film: filmRef('0123456789abcdef'), t: 61.5, text: 'héllo 🎬' },
	{ kind: 'chat', t: 0, text: '' },
	{ kind: 'status', lag: 0.25, joining: true, unreachable: false, relay: true, leaving: false, neighbours: [other.key, third.key] },
	{ kind: 'status', lag: -1.5, joining: false, unreachable: true, relay: false, leaving: true, wait: null, film: 'abcdefgh', neighbours: [] },
	{ kind: 'status', lag: 1 / 3, joining: false, unreachable: false, relay: false, leaving: false, wait: AT + 90_000, neighbours: [keys.key, other.key, other.key] },
	{ kind: 'look', name: 'Quiet Heron', hue: 359, angle: 123.4, sat: 60, shift: -20, info: 'Films and tea.\nhttps://example.org/me' },
	{ kind: 'film', id: 'film-id', title: 'A Film', size: 256 * 2 ** 30, type: 'video/mp4', fp: 'fingerprint', duration: 5400.25, source: other.key, paused: true, pos: 12.5, rate: 1 },
	{ kind: 'film', id: 'film-id', title: '', size: 1, type: 'audio/ogg', fp: '', duration: 1 / 3, source: keys.key, paused: false, pos: 0, rate: 1.25 },
	{ kind: 'playback', paused: false, pos: 3600.125, rate: 1, seek: true, start: AT + 250 },
	{ kind: 'playback', paused: true, pos: Math.PI, rate: 0.75, seek: false, start: AT - 7_200_000 },
	{ kind: 'playback', paused: true, pos: 0, rate: 1, seek: false, start: AT + 0.1 },
	{ kind: 'playback', paused: false, pos: 42, rate: 1.5, seek: false, speed: true, start: AT },
	{ kind: 'grant', subject: other.key, on: true },
	{ kind: 'grant', subject: null, on: false },
	{ kind: 'signal', to: third.key, signal: '{"t":"offer","sdp":"v=0"}' }
];
const buffer = (b: ArrayLike<number>) => new Uint8Array(b).buffer;
/** The same bytes, with `remove` bytes at `at` replaced by `add`. */
const splice = (b: Uint8Array, at: number, remove: number, ...add: number[]) => buffer([...b.subarray(0, at), ...add, ...b.subarray(at + remove)]);
const PAST_KEY = 33; // type, then a full key: where seq is in a first record
const PAST_AT = PAST_KEY + 1 + 8; // and the body, when seq takes one byte

describe('Packer', () => {
	it('says how big the larger of its key tables is', async () => {
		const a = new Packer(), b = new Packer();
		expect(a.size).toBe(0);
		b.unpack(a.pack(await signed({ kind: 'grant', subject: other.key, on: true })).buffer);
		expect(a.size).toBe(2);
		expect(b.size).toBe(2);
		expect(a.pack(await signed(chat('hello'), 2)).length).toBeGreaterThan(0);
		expect(a.size).toBe(2);
	});
	it('every kind round-trips through a Packer pair', async () => {
		const a = new Packer(), b = new Packer();
		for (const body of bodies) {
			const r = await signed(body);
			expect(b.unpack(a.pack(r).buffer)).toEqual(r);
		}
		for (const s of [{ kind: 'sync', chat: [] }, { kind: 'sync', chat: [[keys.key, 12], [third.key, 2 ** 40]] }] satisfies Sync[])
			expect(b.unpack(a.pack(s).buffer)).toEqual(s);
	});

	it('each direction of a pair keeps its own keys', async () => {
		const a = new Packer(), b = new Packer();
		const ra = await signed(chat('from a')), rb = await signed(chat('from b'), 1, AT, other), again = await signed(chat('again'), 2);
		expect(b.unpack(a.pack(ra).buffer)).toEqual(ra);
		expect(a.unpack(b.pack(rb).buffer)).toEqual(rb);
		expect(a.unpack(b.pack(ra).buffer)).toEqual(ra);
		expect(b.unpack(a.pack(again).buffer)).toEqual(again);
	});

	it('what signed goes on verifying after crossing a link', async () => {
		const a = new Packer(), b = new Packer(), c = new Packer();
		for (const body of bodies) {
			const crossed = b.unpack(a.pack(await signed(body)).buffer) as Rec;
			expect(await verify(room, crossed)).toBe(true);
			expect(await verify(room, c.unpack(b.pack(crossed).buffer) as Rec)).toBe(true);
		}
	});

	it('the second record of an author is 31 bytes shorter than the first', async () => {
		const a = new Packer(), r = await signed(chat('hello'));
		const first = a.pack(r).length;
		expect(first - a.pack(r).length).toBe(31);
	});

	it('a key already sent is an index, wherever it appears', async () => {
		const a = new Packer(), b = new Packer();
		const first = await signed({ kind: 'grant', subject: other.key, on: true }), second = await signed({ kind: 'grant', subject: other.key, on: false }, 2);
		const big = a.pack(first), small = a.pack(second);
		expect(big.length - small.length).toBe(31 + 32); // the author, 32 bytes to 1; the subject, its mark and 32 bytes to 1
		expect(b.unpack(big.buffer)).toEqual(first);
		expect(b.unpack(small.buffer)).toEqual(second);
		const sync: Sync = { kind: 'sync', chat: [[keys.key, 1], [other.key, 2]] };
		expect(a.pack(sync).length).toBe(1 + 1 + 2 * 2);
		expect(b.unpack(a.pack(sync).buffer)).toEqual(sync);
	});

	it('a chat record of 40 ASCII characters is under 130 bytes', async () => {
		const a = new Packer(), body: Body = { kind: 'chat', film: filmRef('0123456789abcdef'), t: 61.5, text: 'x'.repeat(40) };
		a.pack(await signed(body, 1));
		expect(a.pack(await signed(body, 2)).length).toBeLessThan(130);
	});

	it('the first byte is never 0 or PACKED (0x70)', async () => {
		const a = new Packer();
		const packed = [new Packer().pack({ kind: 'sync', chat: [] })];
		for (const body of bodies) for (const seq of [1, 2]) packed.push(a.pack(await signed(body, seq)), new Packer().pack(await signed(body, seq)));
		for (const [first] of packed) {
			expect(first).not.toBe(0);
			expect(first).not.toBe(PACKED);
		}
	});

	it('pack refuses what unpack would drop, and no key is spent on it', async () => {
		const a = new Packer(), b = new Packer();
		const refused: Body[] = [
			chat('x'.repeat(501)),
			{ kind: 'look', name: 'x'.repeat(41), hue: 0, angle: 0, sat: 0, shift: 0, info: '' },
			{ kind: 'look', name: 'x', hue: 360, angle: 0, sat: 0, shift: 0, info: '' },
			{ kind: 'look', name: 'x', hue: 0, angle: 360, sat: 0, shift: 0, info: '' },
			{ kind: 'look', name: 'x', hue: 0, angle: 0.05, sat: 0, shift: 0, info: '' },
			{ kind: 'look', name: 'x', hue: 0, angle: 0, sat: 101, shift: 0, info: '' },
			{ kind: 'look', name: 'x', hue: 0, angle: 0, sat: 0, shift: 21, info: '' },
			{ kind: 'look', name: 'x', hue: 0.5, angle: 0, sat: 0, shift: 0, info: '' },
			{ kind: 'look', name: 'x', hue: 0, angle: 0, sat: 0, shift: 0, info: 'x'.repeat(501) },
			{ kind: 'playback', paused: false, pos: NaN, rate: 1, seek: false, start: AT },
			{ kind: 'playback', paused: false, pos: 0, rate: Infinity, seek: false, start: AT },
			{ kind: 'film', id: 'x', title: 'x', size: -1, type: 'video/mp4', fp: 'x', duration: 1, source: other.key, paused: false, pos: 0, rate: 1 },
			{ kind: 'status', lag: 0, joining: false, unreachable: false, relay: false, leaving: false, neighbours: Array(65).fill(other.key) },
			{ kind: 'grant', subject: 'not a key', on: true },
			{ kind: 'signal', to: third.key, signal: 'x'.repeat(64_001) }
		];
		for (const body of refused) {
			await expect(signed(body)).rejects.toThrow();
			expect(() => a.pack({ author: keys.key, seq: 1, at: AT, body, sig: new Uint8Array(64) })).toThrow();
		}
		const r = await signed(chat('still in step'));
		expect(b.unpack(a.pack(r).buffer)).toEqual(r);
	});

	it('text starting with a byte order mark, or at the longest, crosses unchanged', async () => {
		const a = new Packer(), b = new Packer();
		for (const text of ['﻿mark', 'x'.repeat(500), 'é'.repeat(500), '🎬'.repeat(250), '語'.repeat(500)]) {
			const r = await signed(chat(text));
			const got = b.unpack(a.pack(r).buffer) as Rec;
			expect(got).toEqual(r);
			expect(await verify(room, got)).toBe(true);
		}
	});

	it('uneven numbers cross exactly, and whole milliseconds take few bytes', async () => {
		const a = new Packer(), b = new Packer();
		for (const v of [0, 1, -1, 0.001, -0.001, 0.1, 1 / 3, 1e-9, 1e15, -1e15, Number.MAX_VALUE, Number.MIN_VALUE]) {
			const r = await signed({ kind: 'status', lag: v, joining: false, unreachable: false, relay: false, leaving: false, wait: AT + v, neighbours: [] });
			const got = b.unpack(a.pack(r).buffer) as Rec;
			expect(await verify(room, got)).toBe(true);
			expect((got.body as { lag: number }).lag).toBe(v);
		}
		const whole = await signed({ kind: 'playback', paused: false, pos: 3600.125, rate: 1, seek: false, start: AT + 250 }, 2);
		a.pack(whole);
		expect(a.pack(whole).length).toBeLessThanOrEqual(1 + 1 + 1 + 8 + 1 + 4 + 2 + 2 + 64);
	});
});

describe('sign and verify', () => {
	it('verify accepts what was signed', async () => {
		for (const body of bodies) expect(await verify(room, await signed(body))).toBe(true);
	});

	it('verify rejects a changed byte of body, seq, at or author, and a record signed for another room', async () => {
		const r = await signed({ kind: 'chat', film: 'abcdefgh', t: 1, text: 'hello' }, 5);
		expect(await verify(room, { ...r, body: { kind: 'chat', film: 'abcdefgh', t: 1, text: 'hellp' } })).toBe(false);
		expect(await verify(room, { ...r, body: { kind: 'chat', film: 'abcdefgi', t: 1, text: 'hello' } })).toBe(false);
		expect(await verify(room, { ...r, body: { kind: 'chat', film: 'abcdefgh', t: 2, text: 'hello' } })).toBe(false);
		expect(await verify(room, { ...r, body: { kind: 'chat', film: 'abcdefgh', text: 'hello' } })).toBe(false);
		expect(await verify(room, { ...r, seq: 6 })).toBe(false);
		expect(await verify(room, { ...r, at: AT + 1 })).toBe(false);
		expect(await verify(room, { ...r, author: other.key })).toBe(false);
		expect(await verify(await roomHash('another-token'), r)).toBe(false);
		const sig = r.sig.slice();
		sig[0] ^= 1;
		expect(await verify(room, { ...r, sig })).toBe(false);
	});

	it('verify rejects one kind of body passed off as another, and a key used by someone else', async () => {
		const r = await signed({ kind: 'grant', subject: other.key, on: true });
		expect(await verify(room, { ...r, body: { kind: 'grant', subject: third.key, on: true } })).toBe(false);
		expect(await verify(room, { ...r, body: { kind: 'grant', subject: other.key, on: false } })).toBe(false);
		expect(await verify(room, { ...r, body: { kind: 'grant', subject: null, on: true } })).toBe(false);
		const forged = await sign(room, other.pair.privateKey, { author: keys.key, seq: 1, at: AT, body: chat('me') });
		expect(await verify(room, forged)).toBe(false);
	});

	it('verify says no, without throwing, to what could not have been signed', async () => {
		const r = await signed(chat('hello'));
		expect(await verify(room, { ...r, author: 'short' })).toBe(false);
		expect(await verify(room, { ...r, author: '!!!' })).toBe(false);
		expect(await verify(room, { ...r, sig: new Uint8Array(63) })).toBe(false);
		expect(await verify(room, { ...r, at: NaN })).toBe(false);
		expect(await verify(room, { ...r, seq: -1 })).toBe(false);
		expect(await verify(room, { ...r, body: chat('x'.repeat(501)) })).toBe(false);
	});

	it('flipping the lowest or the top bit of any byte of a packed record never gives a record that verifies', async () => {
		const bytes = new Packer().pack(await signed({ kind: 'chat', film: 'abcdefgh', t: 1, text: 'hi' }, 300));
		for (let i = 0; i < bytes.length; i++) for (const bit of [1, 0x80]) {
			const changed = bytes.slice();
			changed[i] ^= bit;
			const got = new Packer().unpack(changed.buffer);
			if (got && 'author' in got) expect(await verify(room, got), `byte ${i}`).toBe(false);
		}
	});

	it('a key has one spelling: spare bits, padding, whitespace or the standard alphabet are not it', async () => {
		const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
		const spellings = async () => {
			for (;;) { // one with a character the standard alphabet spells differently
				const { key } = await newKeys(), last = ALPHABET.indexOf(key[42]);
				if (/[-_]/.test(key))
					return [key.slice(0, 42) + ALPHABET[last + 1], `${key}=`, ` ${key}`, `${key} `, key.replace(/-/g, '+').replace(/_/g, '/')];
			}
		};
		const nobody = new Uint8Array(64);
		for (const k of await spellings()) {
			const asAuthor = { author: k, seq: 1, at: AT, body: chat('hello') }, grant: Body = { kind: 'grant', subject: k, on: true };
			await expect(sign(room, keys.pair.privateKey, asAuthor)).rejects.toThrow();
			await expect(signed(grant)).rejects.toThrow();
			expect(() => new Packer().pack({ ...asAuthor, sig: nobody })).toThrow();
			expect(() => new Packer().pack({ author: keys.key, seq: 1, at: AT, body: grant, sig: nobody })).toThrow();
			expect(await verify(room, { ...asAuthor, sig: nobody })).toBe(false);
			const good = await signed({ kind: 'grant', subject: other.key, on: true });
			expect(await verify(room, { ...good, body: grant })).toBe(false);
		}
		const a = keys.key, r = await signed(chat('hello')); // the same signature, under another spelling of its author
		for (const k of [a.slice(0, 42) + ALPHABET[ALPHABET.indexOf(a[42]) + 1], `${a}=`, ` ${a}`, `${a} `])
			expect(await verify(room, { ...r, author: k })).toBe(false);
	});

	it('a key is the raw public key, as base64url, and roomHash is SHA-256 of the label and the token', async () => {
		expect(keys.key).toMatch(/^[\w-]{43}$/);
		const raw = new Uint8Array(await crypto.subtle.exportKey('raw', keys.pair.publicKey));
		expect(Buffer.from(raw).toString('base64url')).toBe(keys.key);
		expect(keys.pair.privateKey.extractable).toBe(false);
		const want = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('learnsubs cowatch room\0the-token')));
		expect(room).toEqual(want);
		expect(filmRef('0123456789abcdef')).toBe('01234567');
	});
});

describe('unpack returns null, never throws', () => {
	const chatBytes = async (text = 'hello') => new Packer().pack(await signed(chat(text)));

	it('on empty', () => {
		expect(new Packer().unpack(new ArrayBuffer(0))).toBeNull();
	});

	it('truncated at every length', async () => {
		const packs = [new Packer().pack({ kind: 'sync', chat: [[keys.key, 300]] })];
		for (const body of bodies) packs.push(new Packer().pack(await signed(body)));
		for (const bytes of packs) for (let n = 0; n < bytes.length; n++)
			expect(new Packer().unpack(bytes.slice(0, n).buffer), `${n} of ${bytes.length}, type ${bytes[0]}`).toBeNull();
	});

	it('an unknown type', async () => {
		const bytes = await chatBytes();
		for (const type of [0, 9, PACKED, 0x7f, 0x80, 0x89, 0xff]) expect(new Packer().unpack(splice(bytes, 0, 1, type))).toBeNull();
		expect(new Packer().unpack(buffer([8 | 0x80, 0]))).toBeNull(); // a sync has no author to give in full
	});

	it('an index past the table', async () => {
		const a = new Packer(), b = new Packer(), r = await signed(chat('hello'));
		b.unpack(a.pack(r).buffer);
		const second = a.pack(await signed(chat('hello'), 2));
		expect(new Packer().unpack(second.buffer)).toBeNull();
		expect(b.unpack(splice(second, 1, 1, 1))).toBeNull();
		expect(b.unpack(buffer([8, 1, 2, 5]))).toBeNull(); // a sync of one entry, whose key is index + 1: index 1 of a table of 1
		const grant = a.pack(await signed({ kind: 'grant', subject: other.key, on: true }, 3)); // author, index; subject, new
		expect(b.unpack(splice(grant, 1 + 1 + 2 + 8 + 1, 33, 7))).toBeNull();
	});

	it('text over 500 characters', async () => {
		const bytes = await chatBytes('x'.repeat(500)); // flags, then a length of 500: 0xf4 0x03, then the text
		const at = PAST_AT + 1;
		expect([bytes[at], bytes[at + 1]]).toEqual([0xf4, 0x03]);
		expect(new Packer().unpack(bytes.buffer)).not.toBeNull();
		expect(new Packer().unpack(splice(bytes, at, 2, 0xf5, 0x03, 0x78))).toBeNull();
		// 501 characters in 1,002 bytes: under the most 500 could take in UTF-8, so the characters are counted too
		const wide = new TextEncoder().encode('é'.repeat(501)), n = wide.length;
		expect(new Packer().unpack(splice(bytes, at, 2 + 500, n % 128 | 128, n >> 7, ...wide))).toBeNull();
	});

	it('other fields over their limits', async () => {
		const look = new Packer().pack(await signed({ kind: 'look', name: 'x'.repeat(40), hue: 1, angle: 45, sat: 0, shift: 0, info: '' }));
		const at = PAST_AT; // name: length, characters; hue; angle in tenths (two bytes); shade strength; shift, plus 20
		expect(look[at]).toBe(40);
		expect([...look.slice(at + 42, at + 46)]).toEqual([0xc2, 0x03, 0, 20]);
		expect(new Packer().unpack(splice(look, at, 1, 41, 0x78))).toBeNull();
		expect(new Packer().unpack(splice(look, at + 41, 1, 0xe8, 0x02))).toBeNull(); // hue 360
		expect(new Packer().unpack(splice(look, at + 42, 2, 0x90, 0x1c))).toBeNull(); // angle 360
		expect(new Packer().unpack(splice(look, at + 44, 1, 101))).toBeNull(); // strength 101
		expect(new Packer().unpack(splice(look, at + 45, 1, 41))).toBeNull(); // shift 21
		const status = new Packer().pack(await signed({ kind: 'status', lag: 0, joining: false, unreachable: false, relay: false, leaving: false, neighbours: [] }));
		expect(status[at + 2]).toBe(0); // flags, lag, then how many neighbours
		expect(new Packer().unpack(splice(status, at + 2, 1, 65))).toBeNull();
	});

	it('a key of the wrong length', async () => {
		// One byte more and the key's last byte reads as seq. With its top bit set, seq takes one more byte and the rest lines
		// up: the format can't tell, but the signature can.
		const lastByte = async (high: boolean) => {
			for (;;) {
				const as = await newKeys();
				if (Buffer.from(as.key, 'base64url')[31] >= 0x80 === high) return new Packer().pack(await signed(chat('hello'), 1, AT, as));
			}
		};
		const low = await lastByte(false);
		expect(new Packer().unpack(splice(low, 1, 1))).toBeNull();
		expect(new Packer().unpack(splice(low, 1, 0, 7))).toBeNull();
		const lined = new Packer().unpack(splice(await lastByte(true), 1, 0, 7)) as Rec;
		expect(await verify(room, lined)).toBe(false);
		const grant = new Packer().pack(await signed({ kind: 'grant', subject: other.key, on: true }));
		expect(new Packer().unpack(splice(grant, PAST_AT + 2, 1))).toBeNull();
		expect(new Packer().unpack(splice(grant, PAST_AT + 2, 0, 7))).toBeNull();
	});

	it('a varint past 8 bytes', async () => {
		const bytes = await chatBytes();
		expect(bytes[PAST_KEY]).toBe(1); // seq
		expect(new Packer().unpack(splice(bytes, PAST_KEY, 1, ...Array(8).fill(0x80), 1))).toBeNull();
		expect(new Packer().unpack(splice(bytes, PAST_KEY, 1, ...Array(7).fill(0xff), 0x7f))).toBeNull(); // 8 bytes, but past a safe integer
		expect(new Packer().unpack(splice(bytes, PAST_KEY, 1, ...Array(7).fill(0x80), 1))).not.toBeNull(); // 8 bytes, and safe
	});

	it('trailing bytes', async () => {
		const bytes = await chatBytes();
		expect(new Packer().unpack(buffer([...bytes, 0]))).toBeNull();
		expect(new Packer().unpack(buffer([8, 0, 0]))).toBeNull();
	});

	it('flags nothing sets, a number that is not finite, or text that is not UTF-8', async () => {
		const bytes = await chatBytes();
		expect(new Packer().unpack(splice(bytes, PAST_AT, 1, 0x80))).toBeNull();
		const nan = new Uint8Array(8);
		new DataView(nan.buffer).setFloat64(0, NaN);
		expect(new Packer().unpack(splice(bytes, PAST_KEY + 1, 8, ...nan))).toBeNull();
		const inf = new Uint8Array(8);
		new DataView(inf.buffer).setFloat64(0, Infinity);
		expect(new Packer().unpack(splice(bytes, PAST_KEY + 1, 8, ...inf))).toBeNull();
		expect(new Packer().unpack(splice(bytes, PAST_AT + 2, 2, 0xc3, 0x28))).toBeNull();
	});

	it('but not on a sequence number written longer than it need be: it is the same record', async () => {
		const r = await signed(chat('hello')), bytes = new Packer().pack(r);
		expect(bytes[PAST_KEY]).toBe(1);
		const got = new Packer().unpack(splice(bytes, PAST_KEY, 1, 0x81, 0x00)) as Rec;
		expect(got).toEqual(r);
		expect(await verify(room, got)).toBe(true);
	});

	it('and a bad record leaves the keys as they were', async () => {
		const a = new Packer(), b = new Packer();
		const r1 = await signed(chat('one')), r2 = await signed(chat('two'), 1, AT, other);
		const bad = new Packer().pack(await signed(chat('bad'), 1, AT, third));
		expect(b.unpack(splice(bad, bad.length - 1, 1))).toBeNull();
		expect(b.unpack(a.pack(r1).buffer)).toEqual(r1);
		expect(b.unpack(a.pack(r2).buffer)).toEqual(r2);
		const r3 = await signed(chat('three'), 2);
		expect(b.unpack(a.pack(r3).buffer)).toEqual(r3);
	});
});
