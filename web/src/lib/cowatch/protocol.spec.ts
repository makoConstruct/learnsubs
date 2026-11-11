import { describe, expect, it } from 'vitest';
import { MAX_FILM, MAX_META } from '../../../convex/cowatchRules';
import { bitmap, matches, message, pack, PACKED, pexes, unbitmap, unpack, type Hello, type Msg } from './protocol';
import { ConnectionError } from './webrtc';
import type { PeerInfo } from './overlay';
import type { Card } from './cards';

const hello: Hello = {
	t: 'hello', id: 'peer-a', film: 'film-1', sizes: [10, 2 ** 20], video: { type: 'video/mp4' },
	nat: 'cone', capacity: 500_000, spare: true, source: false, lanes: 8, have: ['AQ==', 'Ag==']
};
const info: PeerInfo = { id: 'peer-b', neighbours: ['peer-c'], share: 0.5, ahead: 0.5, nat: 'open', capacity: 1e6, spare: false, saturated: true, want: false, hops: 1, at: 1234 };
const signal = { film: 'film-1', link: 'link-1', k: 'offer' as const, sdp: 'v=0' };
const card: Card = { id: 'peer-c', at: 1234, nat: 'cone', mapping: 'stable', ip: 'v4', buffer: 12, links: [{ peer: 'peer-a', relayed: false, rtt: 40, down: 1e6, up: 2e5, lanes: 2 }] };

const valid: Msg[] = [
	hello,
	{ t: 'full' },
	{ t: 'ping' },
	{ t: 'pong' },
	{ t: 'have', pieces: [[0, 1], [1, 2]] },
	{ t: 'fetching', pieces: [[0, 3]] },
	{ t: 'req', r: 1, i: 4, b: 3, p: 3 },
	{ t: 'req', r: 1, i: 4, b: 3, p: 2, s: true },
	{ t: 'drop', r: 0, i: 4, b: 0 },
	{ t: 'up', r: 1, i: 4, b: 2, p: 3 },
	{ t: 'none', r: 1, i: 4, b: 2 },
	{ t: 'lane', lane: 'l1', s: { k: 'reverse' } },
	{ t: 'allow', lanes: 3 },
	{ t: 'pex', peers: [info], failed: [['a', 'b', 1000]] },
	{ t: 'signal', s: signal },
	{ t: 'room', data: 'c2lnbmVk' },
	{ ...hello, min: true },
	{ t: 'pex', peers: [{ ...info, min: true }], failed: [] },
	{ t: 'rate', capacity: 160_000, min: true, rx: 90_000 },
	{ t: 'rate', capacity: 0 },
	{ ...hello, cards: true },
	{ t: 'cards', cards: [card] }
];
const bad = (value: unknown) => expect(() => message(value)).toThrow(ConnectionError);
const ids = 'x'.repeat(129);

describe('message', () => {
	it.each(valid)('round-trips %j', (m) => { expect(message(JSON.parse(JSON.stringify(m)))).toEqual(m); });

	it('rejects what is not a message', () => { bad(null); bad('hello'); bad({}); bad({ t: 'nope' }); });

	it('takes a hello\'s video as its type alone: a file name that comes with it isn\'t kept', () => {
		expect((message({ ...hello, video: { type: 'video/mp4', name: 'a.mp4' } }) as Hello).video).toEqual({ type: 'video/mp4' });
	});

	it('bounds hello', () => {
		bad({ ...hello, sizes: [MAX_META + 1, 10] });
		bad({ ...hello, sizes: [10, MAX_FILM + 1] });
		bad({ ...hello, sizes: [0, 10] });
		bad({ ...hello, id: ids });
		bad({ ...hello, film: ids });
		bad({ ...hello, video: { type: 'text/html' } });
		bad({ ...hello, video: {} });
		bad({ ...hello, nat: 'weird' });
		bad({ ...hello, capacity: -1 });
		bad({ ...hello, spare: 1 });
		bad({ ...hello, source: 1 });
		bad({ ...hello, source: undefined });
		for (const lanes of [0, 9, 2.5, '4', undefined]) bad({ ...hello, lanes });
		for (const lanes of [0, 9, 2.5, '4', undefined]) bad({ t: 'allow', lanes });
		bad({ ...hello, have: ['AQ=='] });
		bad({ ...hello, have: ['AQ==', 5] });
	});

	it('bounds what a peer says of its upload and what it receives', () => {
		for (const v of [-1, Infinity, '5', undefined]) bad({ t: 'rate', capacity: v });
		for (const v of [-1, Infinity, '5']) bad({ t: 'rate', capacity: 1, rx: v });
		bad({ t: 'rate', capacity: 1, min: 1 });
		bad({ ...hello, min: 'yes' });
		expect(message({ ...hello, min: false })).toEqual(hello); // only a lower bound is flagged
	});

	it('bounds have and fetching', () => {
		for (const t of ['have', 'fetching']) {
			expect(message({ t, pieces: Array.from({ length: 4096 }, (_, i) => [0, i]) })).toBeTruthy();
			bad({ t, pieces: Array.from({ length: 4097 }, (_, i) => [0, i]) });
			bad({ t, pieces: [[2, 0]] });
			bad({ t, pieces: [[0, -1]] });
			bad({ t, pieces: [[0, 1.5]] });
			bad({ t, pieces: [[0]] });
		}
	});

	it('bounds blocks', () => {
		expect(message({ t: 'blocks', blocks: [[1, 3, 2], [0, 0, 0]] })).toEqual({ t: 'blocks', blocks: [[1, 3, 2], [0, 0, 0]] });
		bad({ t: 'blocks', blocks: [[1, 3, 4]] }); // past a piece's last block
		bad({ t: 'blocks', blocks: [[2, 3, 0]] });
		bad({ t: 'blocks', blocks: [[1, -1, 0]] });
		bad({ t: 'blocks', blocks: Array.from({ length: 4097 }, () => [1, 0, 0]) });
	});
	it('bounds req, drop and up', () => {
		bad({ t: 'req', r: 1, i: 0, b: 0, p: 4 });
		bad({ t: 'req', r: 1, i: 0, b: 0 });
		bad({ t: 'req', r: 2, i: 0, b: 0, p: 0 });
		bad({ t: 'req', r: 1, i: 0, b: 4, p: 0 });
		bad({ t: 'drop', r: 1, i: -1, b: 0 });
		bad({ t: 'up', r: 1, i: 0, b: 0, p: 4 });
		bad({ t: 'up', r: 1, i: 0, b: 0 });
		bad({ t: 'up', r: 1, i: 0, b: 4, p: 3 });
		bad({ t: 'none', r: 1, i: 0, b: 4 });
		bad({ t: 'none', r: 3, i: 0, b: 0 });
		expect(message({ t: 'req', r: 1, i: 0, b: 0, p: 0 })).toBeTruthy();
	});
	it('keeps a req’s start and back flags only when true', () => {
		expect(message({ t: 'req', r: 1, i: 0, b: 0, p: 2, s: true, e: true })).toEqual({ t: 'req', r: 1, i: 0, b: 0, p: 2, s: true, e: true });
		expect(message({ t: 'req', r: 1, i: 0, b: 0, p: 2, s: 1, e: 'yes' })).toEqual({ t: 'req', r: 1, i: 0, b: 0, p: 2 });
		expect(message({ t: 'up', r: 1, i: 0, b: 0, p: 2, s: true, e: true })).toEqual({ t: 'up', r: 1, i: 0, b: 0, p: 2 });
	});

	it('bounds lane', () => {
		bad({ t: 'lane', lane: ids, s: { k: 'cancel' } });
		bad({ t: 'lane', lane: 'l', s: { k: 'bogus' } });
	});

	it('bounds pex', () => {
		const peers = (n: number) => Array.from({ length: n }, () => info);
		expect(message({ t: 'pex', peers: peers(64), failed: [] })).toBeTruthy();
		bad({ t: 'pex', peers: peers(65), failed: [] });
		bad({ t: 'pex', peers: [{ ...info, neighbours: Array.from({ length: 33 }, (_, i) => `n${i}`) }], failed: [] });
		expect(message({ t: 'pex', peers: [{ ...info, neighbours: Array.from({ length: 32 }, (_, i) => `n${i}`) }], failed: [] })).toBeTruthy();
		bad({ t: 'pex', peers: [{ ...info, id: ids }], failed: [] });
		bad({ t: 'pex', peers: [{ ...info, nat: 'x' }], failed: [] });
		bad({ t: 'pex', peers: [{ ...info, share: 'a' }], failed: [] });
		bad({ t: 'pex', peers: [{ ...info, saturated: 0 }], failed: [] });
		bad({ t: 'pex', peers: [{ ...info, hops: -1 }], failed: [] });
		bad({ t: 'pex', peers: [], failed: [['a', ids, 1]] });
		bad({ t: 'pex', peers: [], failed: [['a', 'b']] });
		bad({ t: 'pex', peers: [], failed: Array.from({ length: 4097 }, () => ['a', 'b', 1]) });
	});

	it('carries a hello’s cards flag only when true, and takes only valid cards, never failing on a bad one', () => {
		expect('cards' in message(hello)).toBe(false);
		expect('cards' in message({ ...hello, cards: false })).toBe(false);
		expect(message({ t: 'cards', cards: 'x' })).toEqual({ t: 'cards', cards: [] });
		expect(message({ t: 'cards', cards: Array.from({ length: 17 }, () => card) })).toEqual({ t: 'cards', cards: [] });
		expect(message({ t: 'cards', cards: [{ ...card, at: -1 }, card, { ...card, nat: 'new' }] })).toEqual({ t: 'cards', cards: [card] });
	});

	it('bounds a signal carried one hop, and has no relay: a film\'s signals go by the session, not hop by hop over its links', () => {
		expect(message({ t: 'signal', s: signal })).toEqual({ t: 'signal', s: signal });
		bad({ t: 'signal', s: { ...signal, link: ids } });
		bad({ t: 'signal', s: { k: 'offer', sdp: 'v' } });
		bad({ t: 'relay', to: 'x', from: 'y', ttl: 1, s: signal });
	});

	it('bounds a room signal carried over a film link: a string of at most 64,000 characters', () => {
		expect(message({ t: 'room', data: 'x'.repeat(64_000) })).toBeTruthy();
		bad({ t: 'room', data: 'x'.repeat(64_001) });
		bad({ t: 'room', data: 7 });
		bad({ t: 'room' });
	});
});

describe('bitmap', () => {
	it('round-trips', () => {
		const bytes = unbitmap(bitmap(13, (i) => i % 3 === 0), 13);
		expect(Array.from({ length: 13 }, (_, i) => (bytes[i >> 3] >> (i & 7) & 1) === 1)).toEqual(Array.from({ length: 13 }, (_, i) => i % 3 === 0));
		expect(bytes.length).toBe(2);
	});
	it('is LSB first', () => { expect(Array.from(unbitmap(bitmap(9, (i) => i === 0 || i === 8), 9))).toEqual([1, 1]); });
	it('refuses the wrong length', () => { expect(() => unbitmap(bitmap(9, () => true), 17)).toThrow(ConnectionError); });
});

describe('matches', () => {
	it('accepts anything when nothing is expected', () => { expect(matches(hello, null)).toBe(true); });
	it('checks size and type', () => {
		expect(matches(hello, { size: 2 ** 20, type: 'video/mp4' })).toBe(true);
		expect(matches(hello, { size: 5, type: 'video/mp4' })).toBe(false);
		expect(matches(hello, { size: 2 ** 20, type: 'video/webm' })).toBe(false);
	});
});

describe('pexes', () => {
	it('splits a digest into pex messages within what receivers take: 64 peers each, 32 neighbours an entry', () => {
		const many = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);
		const peers = many(100, 'p').map((id) => ({ ...info, id, neighbours: many(40, 'n') }));
		const failed = many(5000, 'f').map((a) => [a, 'b', 1] as [string, string, number]);
		const ms = pexes({ peers, failed });
		expect(ms.length).toBeGreaterThan(1);
		for (const m of ms) expect(message(JSON.parse(JSON.stringify(m)))).toEqual(m);
		expect(ms.flatMap((m) => (m.t === 'pex' ? m.peers.map((e) => e.id) : []))).toEqual(peers.map((e) => e.id));
		expect(ms.flatMap((m) => (m.t === 'pex' ? m.failed : [])).length).toBe(5000);
		expect(ms.every((m) => m.t === 'pex' && m.peers.every((e) => e.neighbours.length === 32))).toBe(true);
		expect(pexes({ peers: [info], failed: [] })).toEqual([{ t: 'pex', peers: [info], failed: [] }]);
	});
});

describe('pack', () => {
	const many = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);
	const back = (m: Msg) => message(unpack(pack(m as Extract<Msg, { t: 'pex' }>).buffer));
	it('gives back the pex it packed, its shares to 1/65535 below, never up to a whole film', () => {
		const peers: PeerInfo[] = [
			{ ...info, share: 1, capacity: 2_500_000.4, at: 1_761_800_000_123 },
			{ ...info, id: 'peer-c', neighbours: ['peer-b', 'peer-d', 'é'], share: 0.999999, nat: 'symmetric', min: true, spare: true, saturated: false, want: true, hops: 3, at: 1_761_799_940_000 },
			{ ...info, id: 'peer-d', neighbours: [], share: 0, nat: 'unknown', capacity: 0, hops: 0, at: 1_761_800_004_999 }
		];
		const failed: [string, string, number][] = [['peer-b', 'x', 1_761_800_001_000], ['y', 'peer-c', 1_761_799_940_000]];
		const m = back({ t: 'pex', peers, failed });
		expect(m).toEqual({ t: 'pex', peers: peers.map((p) => ({ ...p, share: expect.any(Number), ahead: expect.any(Number), capacity: Math.round(p.capacity) })), failed });
		const shares = m.t === 'pex' ? m.peers.map((p) => p.share) : [];
		expect(shares[0]).toBe(1);
		expect(shares[1]).toBeLessThan(1);
		expect(shares[1]).toBeGreaterThan(1 - 2 / 0xffff);
		expect(shares[2]).toBe(0);
		expect(back({ t: 'pex', peers: [{ ...info, ahead: undefined }], failed: [] })).toMatchObject({ peers: [{ ahead: 0 }] }); // none sent: 0
		expect(back({ t: 'pex', peers: [], failed: [] })).toEqual({ t: 'pex', peers: [], failed: [] });
	});
	it('keeps the largest pex pexes makes within what message takes', () => {
		const peers = many(100, 'p').map((id, i) => ({ ...info, id, neighbours: many(40, 'n'), at: 1_761_800_000_000 + i }));
		const failed = many(5000, 'f').map((a) => [a, 'b', 1_761_800_000_000] as [string, string, number]);
		for (const m of pexes({ peers, failed })) expect(back(m)).toEqual(m.t === 'pex' && { ...m, peers: m.peers.map((p) => ({ ...p, share: 32767 / 0xffff, ahead: 32767 / 0xffff })) });
	});
	it('fits the largest numbers and ids it may be given', () => {
		const big = Number.MAX_SAFE_INTEGER, wide = 'ü'.repeat(128);
		const peers = [{ ...info, id: wide, neighbours: many(32, '€'), hops: big, capacity: big, at: big }, { ...info, at: 0 }];
		const m: Msg = { t: 'pex', peers, failed: [[wide, 'b', big], ['b', wide, 0]] };
		expect(back(m)).toEqual({ ...m, peers: peers.map((p) => ({ ...p, share: 32767 / 0xffff, ahead: 32767 / 0xffff })) });
	});
	it('is told from a frame by its first byte', () => {
		expect(pack({ peers: [info], failed: [] })[0]).toBe(PACKED);
		expect(PACKED).not.toBe(0); // a frame's: the high byte of its resource
	});
	it('fails on bytes that are not a packed pex', () => {
		const ok = pack({ peers: [info], failed: [['a', 'b', 1000]] });
		const unpacked = (b: Uint8Array) => expect(() => unpack(b.slice().buffer)).toThrow(ConnectionError);
		unpacked(ok.subarray(0, ok.length - 1));
		unpacked(Uint8Array.from([...ok, 0]));
		unpacked(Uint8Array.from([0, ...ok.subarray(1)]));
		unpacked(ok.subarray(0, 5));
		const head = [...ok.subarray(0, 9)];
		unpacked(Uint8Array.from([...head, 1, 1, 0x61, 1, 1])); // its one entry names id 1, of 1
		unpacked(Uint8Array.from([...head, ...Array(9).fill(0x80), 0])); // a varint past a safe integer
		unpacked(Uint8Array.from([...head, 1, 200, 0x61])); // an id longer than what is left
		expect(() => message(unpack(Uint8Array.from([...head, 1, 1, 0x61, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).buffer))).not.toThrow();
	});
});
