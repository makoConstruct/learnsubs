import { describe, expect, it } from 'vitest';
import { buffered, linkTelemetry, peerBuffer, rates, shared, type Telemetry } from './telemetry';

const link = (bytesIn: number, bytesOut: number, pair?: { local: string; remote: string; protocol: string; rttMs?: number }, ip?: string) =>
	({ bytesIn, bytesOut, path: pair, ip }) as never;
const at = (ms: number, links: Telemetry['links']): Telemetry => ({ at: ms, links, nats: {}, cards: [] });

describe('linkTelemetry', () => {
	it('takes the peer’s IP reach from the first lane, and a buffer when given', () => {
		expect(linkTelemetry('ana', [link(0, 0, undefined, 'v4+v6')], 12.5)).toEqual({ peer: 'ana', lanes: 1, bytesIn: 0, bytesOut: 0, ip: 'v4+v6', buffer: 12.5 });
	});
	it('sums bytes over every lane and takes the path from the first', () => {
		const t = linkTelemetry('ana', [link(100, 10, { local: 'srflx', remote: 'relay', protocol: 'udp', rttMs: 40 }), link(50, 5)]);
		expect(t).toEqual({ peer: 'ana', lanes: 2, bytesIn: 150, bytesOut: 15,
			path: { local: 'srflx', remote: 'relay', protocol: 'udp', rttMs: 40 } });
	});
});

describe('rates', () => {
	it('gives bits per second down and up for each peer seen in both snapshots, and their totals', () => {
		const a = at(1000, [{ peer: 'ana', lanes: 1, bytesIn: 0, bytesOut: 0 }]);
		const b = at(3000, [{ peer: 'ana', lanes: 1, bytesIn: 500_000, bytesOut: 25_000 },
			{ peer: 'bo', lanes: 1, bytesIn: 9, bytesOut: 9 }]);
		const r = rates(a, b);
		expect(r.peers.get('ana')).toEqual({ down: 2_000_000, up: 100_000 });
		expect(r.peers.has('bo')).toBe(false); // nothing to compare with yet
		expect(r.total).toEqual({ down: 2_000_000, up: 100_000 });
	});
	it('never goes negative when a lane closes and its bytes leave the sum', () => {
		const r = rates(at(0, [{ peer: 'ana', lanes: 2, bytesIn: 1000, bytesOut: 1000 }]),
			at(1000, [{ peer: 'ana', lanes: 1, bytesIn: 400, bytesOut: 1200 }]));
		expect(r.peers.get('ana')).toEqual({ down: 0, up: 1600 });
	});
	it('gives nothing without an earlier snapshot or time between them', () => {
		const b = at(1000, [{ peer: 'ana', lanes: 1, bytesIn: 1, bytesOut: 1 }]);
		expect(rates(null, b).peers.size).toBe(0);
		expect(rates(b, b).peers.size).toBe(0);
	});
});

describe('buffered', () => {
	// 10 pieces of 100 bytes over 100 s: byte b at b / 10 s.
	const film = (has: number[], from: number) => buffered({ from, duration: 100, count: 10, piece: 100, has: (i) => has.includes(i),
		byteAt: (s) => Math.floor(s * 10), timeAt: (b) => b / 10 });
	it('counts the seconds from `from` to the first missing piece after it', () => {
		expect(film([2, 3, 4, 6], 25)).toBe(25); // pieces 2–4 held: to byte 500, 50 s
		expect(film([2, 3, 4, 6], 55)).toBe(0); // piece 5 missing where it plays
	});
	it('runs to the film’s end when nothing after `from` is missing', () => {
		expect(film([8, 9], 85)).toBe(15);
	});
	it('knows nothing without a playhead position', () => {
		expect(buffered({ from: 10, duration: 100, count: 10, piece: 100, has: () => true, byteAt: () => null, timeAt: (b) => b })).toBe(undefined);
	});
});

describe('shared', () => {
	const neighbour = (peer: string, buffer?: number) => ({ peer, lanes: 1, bytesIn: 0, bytesOut: 0, ...(buffer !== undefined && { buffer }) }) as const;
	const card = (id: string, buffer?: number) => ({ id, at: 0, links: [], ...(buffer !== undefined && { buffer }) });
	const snap: Telemetry = { at: 0, buffer: 40, nats: {}, links: [neighbour('ana', 20), neighbour('bo')], cards: [card('ana', 99), card('bo', 12), card('cy', 7), card('di')] };
	const peers = (...ids: [string, number][]) => ids.map(([id, lag]) => ({ id, lag }));

	it('takes a peer’s own count, then what its link shows, then its card', () => {
		expect(peerBuffer(snap, 'me', 'me')).toBe(40);
		expect(peerBuffer(snap, 'ana', 'me')).toBe(20);
		expect(peerBuffer(snap, 'bo', 'me')).toBe(12);
	});
	it('is as far as every peer holds film, from where each plays', () => {
		expect(shared(snap, peers(['me', 0], ['ana', 0], ['bo', 0]), 'me', 100)).toEqual({ ahead: 112 });
		expect(shared(snap, peers(['me', 0], ['ana', 0], ['bo', 0], ['cy', 0]), 'me', 100)).toEqual({ ahead: 107 });
		expect(shared(snap, peers(['me', 1], ['ana', 0], ['bo', 6]), 'me', 100)).toEqual({ ahead: 107 }); // bo plays at 95
		expect(shared(snap, peers(['me', 0]), 'me', 100)).toEqual({ ahead: 140 });
	});
	it('is where the furthest back plays of those fallen behind further than they hold', () => {
		expect(shared(snap, peers(['me', 0], ['bo', 15], ['cy', 9]), 'me', 100)).toEqual({ behind: 85 });
		expect(shared(snap, peers(['me', 0], ['bo', 10], ['cy', 9]), 'me', 100)).toEqual({ behind: 91 }); // bo holds past 100
	});
	it('is unknown with no peers or while one’s isn’t known', () => {
		expect(shared(snap, [], 'me', 0)).toBeUndefined();
		expect(shared(snap, peers(['me', 0], ['di', 0]), 'me', 0)).toBeUndefined();
		expect(shared(snap, peers(['me', 0], ['nobody', 0]), 'me', 0)).toBeUndefined();
	});
});
