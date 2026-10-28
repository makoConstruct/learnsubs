import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardMessages, cardOf, Cards, otherLinks, parseCards, sig2, type Card, type CardLink } from './cards';
import type { Telemetry } from './telemetry';

const card = (id: string, at: number, links: Partial<CardLink>[] = []): Card =>
	({ id, at, links: links.map((l) => ({ peer: 'x', relayed: false, down: 0, up: 0, lanes: 1, ...l })) });
const all = () => true;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('Cards', () => {
	it('takes a newer card for a peer and ignores an older one', () => {
		const s = new Cards();
		s.merge([card('c', 2)], 'b', 'me', all);
		s.merge([card('c', 1)], 'd', 'me', all);
		expect(s.list('me').map((c) => c.at)).toEqual([2]);
	});
	it('drops a card claiming to be this peer, and one for a peer not in the room', () => {
		const s = new Cards();
		s.own(card('me', 1));
		s.merge([card('me', 9), card('gone', 1)], 'b', 'me', (id) => id !== 'gone');
		expect(s.list('me')).toEqual([]);
		expect(s.all('z').find((c) => c.id === 'me')?.at).toBe(1);
	});
	it('gives each version once per link, never back to the link it came from', () => {
		const s = new Cards();
		s.own(card('me', 1));
		s.merge([card('c', 1)], 'b', 'me', all);
		expect(s.changed('b').map((c) => c.id)).toEqual(['me']);
		expect(s.changed('d').map((c) => c.id).sort()).toEqual(['c', 'me']);
		expect(s.changed('d')).toEqual([]);
		s.merge([card('c', 2)], 'b', 'me', all);
		expect(s.changed('d').map((c) => c.at)).toEqual([2]);
	});
	it('counts a version a link sent as sent to it, taken or not: it isn’t sent back the same one', () => {
		const s = new Cards();
		s.merge([card('c', 2)], 'b', 'me', all);
		s.merge([card('c', 2)], 'd', 'me', all);
		expect(s.changed('d')).toEqual([]);
		s.merge([card('c', 1)], 'e', 'me', all); // e has an older one: it gets the newer
		expect(s.changed('e').map((c) => c.at)).toEqual([2]);
	});
	it('never sends a peer its own card', () => {
		const s = new Cards();
		s.own(card('me', 1));
		s.merge([card('c', 1), card('d', 1)], 'b', 'me', all);
		expect(s.changed('c').map((c) => c.id).sort()).toEqual(['d', 'me']);
		expect(s.all('d').map((c) => c.id).sort()).toEqual(['c', 'me']);
	});
	it('forgets a link’s memory on drop: it is sent everything again', () => {
		const s = new Cards();
		s.own(card('me', 1));
		s.changed('d');
		s.drop('d');
		expect(s.changed('d').map((c) => c.id)).toEqual(['me']);
	});
	it('expires a card 30 s after it was received, not by its author’s clock', () => {
		const s = new Cards();
		s.own(card('me', 0));
		s.merge([card('c', 1)], 'b', 'me', all); // `at` 1 ms after the epoch: no matter
		vi.advanceTimersByTime(29_000); s.expire(performance.now());
		expect(s.list('me').length).toBe(1);
		vi.advanceTimersByTime(2000); s.expire(performance.now());
		expect(s.list('me')).toEqual([]);
		expect(s.size).toBe(1); // its own stays
	});
});

describe('cards on the wire', () => {
	it('parses field by field, drops a card with 33 links from its message, and takes none of a message with 17 cards', () => {
		expect(parseCards([{ ...card('c', 1, [{ peer: 'd', rtt: 40 }]), extra: 1 }])).toEqual([card('c', 1, [{ peer: 'd', rtt: 40 }])]);
		expect(parseCards([card('c', 1, Array.from({ length: 33 }, () => ({}))), card('d', 1)])).toEqual([card('d', 1)]);
		expect(parseCards(Array.from({ length: 17 }, (_, i) => card(`c${i}`, 1)))).toEqual([]);
		expect(parseCards([{ ...card('c', 1), nat: 'weird' }, card('d', 1), { ...card('e', 1), buffer: null }])).toEqual([card('d', 1)]);
		expect(parseCards('x')).toEqual([]);
		expect(cardMessages(Array.from({ length: 17 }, (_, i) => card(`c${i}`, 1))).map((m) => m.cards.length)).toEqual([16, 1]);
	});
});

describe('cardOf', () => {
	it('builds a card from two telemetry snapshots: rates to 2 significant figures, buffer to 0.1 s, TURN where either end is a relay', () => {
		const link = (bytesIn: number, remote = 'srflx') => ({ peer: 'b', kind: 'neighbour' as const, lanes: 2, bytesIn, bytesOut: 0,
			path: { local: 'host', remote, protocol: 'udp', rttMs: 41 } });
		const before = { at: 0, links: [link(0)], nats: {}, cards: [] }, after = { at: 1000, links: [link(15_432, 'relay')], nats: {}, buffer: 12.4567, cards: [] };
		const c = cardOf('me', before as Telemetry, after as Telemetry, { nat: 'cone', mapping: 'stable', ip: 'v4' });
		expect(c).toMatchObject({ id: 'me', nat: 'cone', mapping: 'stable', ip: 'v4', buffer: 12.5,
			links: [{ peer: 'b', relayed: true, rtt: 41, down: 120_000, up: 0, lanes: 2 }] });
		expect(cardOf('me', null, after as Telemetry, {}).links[0].down).toBe(0);
	});
	it('carries a tree link’s 12 lanes through the parser, and drops a card with 13', () => {
		const link = { peer: 'b', kind: 'child' as const, lanes: 12, bytesIn: 0, bytesOut: 0 };
		const c = cardOf('me', null, { at: 0, links: [link], nats: {}, cards: [] }, {});
		expect(parseCards([c])).toEqual([c]);
		expect(parseCards([card('c', 1, [{ lanes: 13 }])])).toEqual([]);
	});
	it('leaves this peer and peers not in the room out of a card’s other links', () => {
		const c = card('c', 1, [{ peer: 'me' }, { peer: 'b' }, { peer: 'gone' }]);
		expect(otherLinks(c, 'me', (id) => id !== 'gone').map((l) => l.peer)).toEqual(['b']);
	});
	it('rounds to 2 significant figures, and 0 stays 0', () => {
		expect([sig2(0), sig2(123_456), sig2(0.0456), sig2(99.6)]).toEqual([0, 120_000, 0.046, 100]);
	});
});
