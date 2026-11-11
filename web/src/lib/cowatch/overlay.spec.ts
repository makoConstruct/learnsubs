import { describe, expect, it } from 'vitest';
import { leastUseful, limitCapacity, natClass, neighbourLimit, Overlay, type PeerInfo } from './overlay';

const cand = (type: string, addr: string, port: number, rel = '') => `candidate:1 1 udp 1677729535 ${addr} ${port} typ ${type}${rel} generation 0`;
const srflx = (addr: string, port: number, rport: number) => cand('srflx', addr, port, ` raddr 192.168.1.2 rport ${rport}`);

const info = (id: string, neighbours: string[], over: Partial<PeerInfo> = {}): PeerInfo => ({
	id, neighbours, share: 0, nat: 'cone', capacity: 1e6, spare: false, saturated: false, want: false, hops: 0, at: 1, ...over,
});
const mine = { nat: 'cone' as const, share: 0.5, lag: 0 };

describe('natClass', () => {
	it('is symmetric when one private port maps to different public ports', () => {
		expect(natClass([srflx('203.0.113.5', 50000, 54321), srflx('203.0.113.5', 50001, 54321)])).toBe('symmetric');
	});
	it('is cone for a lone srflx', () => expect(natClass([srflx('203.0.113.5', 50000, 54321)])).toBe('cone'));
	it('is open when the host address is the srflx address', () => {
		expect(natClass([cand('host', '203.0.113.5', 50000), cand('srflx', '203.0.113.5', 50000, ' raddr 203.0.113.5 rport 50000')])).toBe('open');
	});
	it('is unknown with a host only', () => expect(natClass([cand('host', '192.168.1.2', 50000)])).toBe('unknown'));
});

describe('leastUseful', () => {
	const now = 100_000;
	const c = (id: string, o: Partial<Parameters<typeof leastUseful>[0][number]> = {}) =>
		({ id, idle: true, lacksNothing: true, onlyPath: false, whole: true, gave: 0, sent: 0, adopted: 0, ...o });
	it('lets go the one that gave least of those idle, with nothing this peer lacks, complete or silent', () => {
		expect(leastUseful([c('a', { gave: 5 }), c('b', { gave: 2 })], now)).toBe('b');
		expect(leastUseful([c('a', { whole: false }), c('b', { whole: false, sent: 1 })], now)).toBe('a');
	});
	it('never one it is sending to, one with pieces it lacks, an only path, or one adopted in the last 10 s', () => {
		expect(leastUseful([c('a', { idle: false }), c('b', { lacksNothing: false }), c('c', { onlyPath: true }), c('d', { adopted: now - 9000 })], now)).toBeUndefined();
		expect(leastUseful([c('d', { adopted: now - 10_000 })], now)).toBe('d');
	});
	it('none rather than one mid-transfer', () => {
		expect(leastUseful([c('a', { whole: false, gave: 9 }), c('b', { whole: false, sent: 3 })], now)).toBeUndefined();
	});
});

describe('limitCapacity', () => {
	it('counts capacity as unknown until the peer has been saturated 5 s in all', () => {
		expect(limitCapacity(100_000, 4999)).toBe(0);
		expect(neighbourLimit(limitCapacity(100_000, 4999), 'cone')).toBe(8); // not 4 for an upload nobody has used yet
		expect(limitCapacity(100_000, 5000)).toBe(100_000);
		expect(neighbourLimit(limitCapacity(100_000, 5000), 'cone')).toBe(4);
		expect(neighbourLimit(limitCapacity(9e6, 0), 'symmetric')).toBe(4);
	});
});

describe('neighbourLimit', () => {
	it('grows with capacity and openness', () => {
		expect(neighbourLimit(0, 'unknown')).toBe(8);
		expect(neighbourLimit(3e6, 'open')).toBe(16);
		expect(neighbourLimit(3e6, 'cone')).toBe(8);
		expect(neighbourLimit(1e5, 'open')).toBe(4);
		expect(neighbourLimit(5e6, 'symmetric')).toBe(4);
	});
	it('switches at exactly 250 kB/s and 2.5 MB/s', () => {
		expect(neighbourLimit(249_999, 'cone')).toBe(4);
		expect(neighbourLimit(250_000, 'cone')).toBe(8);
		expect(neighbourLimit(2_499_999, 'open')).toBe(8);
		expect(neighbourLimit(2_500_000, 'open')).toBe(16);
		expect(neighbourLimit(0, 'cone')).toBe(8);
		expect(neighbourLimit(0, 'symmetric')).toBe(4);
	});
});

describe('Overlay gossip', () => {
	it('keeps the newer entry per id and counts a hop', () => {
		const o = new Overlay('me');
		o.merge([info('a', [], { at: 5, share: 0.2 })], []);
		o.merge([info('a', [], { at: 3, share: 0.9 })], []);
		expect(o.get('a')?.share).toBe(0.2);
		o.merge([info('a', [], { at: 7, share: 0.7 })], []);
		expect(o.get('a')).toMatchObject({ share: 0.7, hops: 1 });
	});
	it('digests only changes unless full', () => {
		const o = new Overlay('me');
		o.merge([info('a', [])], []);
		expect(o.digest(false).peers.map((p) => p.id)).toEqual(['a']);
		expect(o.digest(false).peers).toEqual([]);
		expect(o.digest(true).peers.map((p) => p.id)).toEqual(['a']);
	});
	it('keeps changes pending after a full digest, until a periodic one', () => {
		const o = new Overlay('me', () => 100);
		o.merge([info('a', [])], []);
		o.digest(false);
		o.merge([info('a', [], { at: 2 })], [['a', 'b', 1]]);
		expect(o.digest(true).peers).toHaveLength(1);
		const d = o.digest(false);
		expect(d.peers.map((p) => p.id)).toEqual(['a']);
		expect(d.failed).toHaveLength(1);
		expect(o.digest(false)).toEqual({ peers: [], failed: [] });
	});
	it('takes in gossiped failed pairs, in either order, and re-emits them', () => {
		const o = new Overlay('me', () => 100);
		o.merge([], [['x', 'y', 50]]);
		expect(o.failed('x', 'y')).toBe(true);
		expect(o.failed('y', 'x')).toBe(true);
		expect(o.digest(false).failed).toEqual([['x', 'y', 50]]);
	});
	it('drops failed pairs after two minutes', () => {
		let t = 0;
		const o = new Overlay('me', () => t);
		o.fail('x', 'y');
		t = 119_000;
		expect(o.failed('x', 'y')).toBe(true);
		t = 120_000;
		expect(o.failed('x', 'y')).toBe(false);
		expect(o.digest(true).failed).toEqual([]);
	});
	it('drops a pair’s mark when either peer is heard of again after 15 s with no entry of it: it was out of reach', () => {
		let t = 1000;
		const o = new Overlay('me', () => t);
		o.merge([info('a', [], { at: 1000 })], []);
		t = 5000;
		o.fail('me', 'a');
		o.fail('me', 'b');
		t = 16_000;
		o.merge([info('a', [], { at: 15_999 })], []); // a second short of 15 s: a slow exchange, not an outage
		expect(o.failed('me', 'a')).toBe(true);
		t = 31_000;
		o.merge([info('a', [], { at: 30_999 })], []);
		expect(o.failed('me', 'a')).toBe(false);
		expect(o.failed('me', 'b')).toBe(true); // b wasn't away
		expect(o.digest(true).failed.map(([x, y]) => [x, y])).toEqual([['me', 'b']]);
	});
	it('doesn’t take a mark from before a peer’s return from a neighbour that still has it, but one made since', () => {
		let t = 1000;
		const o = new Overlay('me', () => t);
		o.merge([info('a', [], { at: 1000 })], []);
		t = 60_000;
		o.merge([info('a', [], { at: 60_000 })], [['x', 'a', 40_000], ['a', 'me', 59_000]]); // a new neighbour's whole digest
		expect(o.failed('x', 'a')).toBe(false);
		expect(o.failed('me', 'a')).toBe(false);
		t = 70_000;
		o.merge([], [['a', 'me', 65_000]]);
		expect(o.failed('me', 'a')).toBe(true);
	});
	it('counts a peer it had forgotten as back when its entry comes again', () => {
		let t = 1000;
		const o = new Overlay('me', () => t);
		o.merge([info('a', [], { at: 1000 })], []);
		o.fail('me', 'a');
		o.forget('a');
		t = 70_000;
		o.merge([info('a', [], { at: 70_000 })], []);
		expect(o.failed('me', 'a')).toBe(false);
	});
	it('does not pass on entries four hops out', () => {
		const o = new Overlay('me');
		o.merge([info('far', [], { hops: 3 })], []);
		expect(o.get('far')?.hops).toBe(4);
		expect(o.digest(true).peers).toEqual([]);
	});
	it('puts my own entry in the digest at hop 0', () => {
		const o = new Overlay('me', () => 42);
		o.self({ neighbours: ['a'], share: 1, nat: 'open', capacity: 1, spare: true, saturated: false, want: false });
		expect(o.digest(false).peers).toMatchObject([{ id: 'me', hops: 0, at: 42 }]);
	});
	it('forgets', () => {
		const o = new Overlay('me');
		o.merge([info('a', [])], []);
		o.forget('a');
		expect(o.get('a')).toBeUndefined();
	});
});

describe('route', () => {
	const o = new Overlay('me');
	o.merge([info('a', ['me', 'b']), info('b', ['a', 'c']), info('c', ['b']), info('z', [])], []);
	it('takes the first hop of the shortest path', () => expect(o.route('c', new Set(['a']))).toBe('a'));
	it('never returns from', () => expect(o.route('c', new Set(['a']), 'a')).toBeNull());
	it('returns a neighbour itself', () => expect(o.route('a', new Set(['a']))).toBe('a'));
	it('is null with no path', () => expect(o.route('z', new Set(['a']))).toBeNull());
	it('picks the neighbour with the shorter path', () => {
		const p = new Overlay('me');
		p.merge([info('a', ['b']), info('b', ['a', 'c']), info('c', ['b', 'd']), info('d', ['c', 'e']), info('e', ['d'])], []);
		expect(p.route('e', new Set(['a', 'd']))).toBe('d');
	});
});

describe('candidates', () => {
	it('excludes self, neighbours, symmetric pairs and recently failed pairs', () => {
		let t = 0;
		const o = new Overlay('me', () => t);
		o.merge([info('sym', [], { nat: 'symmetric' }), info('bad', []), info('n', []), info('ok', [])], []);
		const roster = ['me', 'sym', 'bad', 'n', 'ok'].map((id) => ({ id, lag: 0 }));
		o.fail('me', 'bad');
		t = 60_000;
		expect(o.candidates(roster, new Set(['n']), { ...mine, nat: 'symmetric' })).toEqual(['ok']);
		expect(o.candidates(roster, new Set(['n']), mine)).toEqual(['ok', 'sym']);
		t = 2 * 60_000;
		expect(o.candidates(roster, new Set(['n']), mine)).toContain('bad');
	});
	it('with a relay brought, ranks symmetric pairs last instead of excluding them', () => {
		const o = new Overlay('me', () => 0);
		o.merge([info('sym', [], { nat: 'symmetric', want: true }), info('ok', [])], []);
		const roster = ['me', 'sym', 'ok'].map((id) => ({ id, lag: 0 }));
		expect(o.candidates(roster, new Set(), { ...mine, nat: 'symmetric', relay: true })).toEqual(['ok', 'sym']);
		expect(o.candidates(roster, new Set(), { ...mine, relay: true })).toEqual(['sym', 'ok']); // not a symmetric pair
	});
	it('ranks want, then spare high capacity, then the rest', () => {
		const o = new Overlay('me');
		o.merge([
			info('plain', [], { capacity: 9e6 }),
			info('spare', [], { spare: true, capacity: 5e6, nat: 'open' }),
			info('want', [], { want: true, capacity: 1 }),
		], []);
		const roster = ['plain', 'spare', 'want'].map((id) => ({ id, lag: 0 }));
		expect(o.candidates(roster, new Set(), mine)).toEqual(['want', 'spare', 'plain']);
	});
	it('breaks ties by share, then nearest lag', () => {
		const o = new Overlay('me');
		o.merge([info('far', []), info('near', []), info('ahead', [], { share: 0.9 })], []);
		const roster = [{ id: 'far', lag: 30 }, { id: 'near', lag: 2 }, { id: 'ahead', lag: 30 }];
		expect(o.candidates(roster, new Set(), mine)).toEqual(['ahead', 'near', 'far']);
	});
});

describe('onlyPath', () => {
	it('is true for the one neighbour linking me to a cluster', () => {
		const o = new Overlay('me');
		o.merge([info('a', ['c']), info('b', []), info('c', ['a', 'd']), info('d', ['c'])], []);
		expect(o.onlyPath('a', new Set(['a', 'b']))).toBe(true);
		expect(o.onlyPath('b', new Set(['a', 'b']))).toBe(true);
	});
	it('is false when two neighbours both reach it', () => {
		const o = new Overlay('me');
		o.merge([info('a', ['c']), info('b', ['c', 'a']), info('c', ['a', 'b'])], []);
		expect(o.onlyPath('a', new Set(['a', 'b']))).toBe(false);
	});
});

describe('Overlay: departed peers', () => {
	const routed = () => {
		let t = 1000;
		const o = new Overlay('a', () => t);
		// The source's last entry still lists a and b; b's lists a only now.
		o.merge([info('src', ['a', 'b'], { at: 5 }), info('b', ['a'], { at: 6 }), info('c', ['b'], { at: 6 })], []);
		return { o, tick: (ms: number) => (t += ms) };
	};
	it('a forgotten peer is routed to and through by nobody, and an older copy of its entry doesn’t bring it back', () => {
		const { o } = routed();
		expect(o.route('src', new Set(['b']))).toBe('b');
		o.forget('src');
		expect(o.route('src', new Set(['b']))).toBeNull();
		o.merge([info('src', ['a', 'b'], { at: 5 })], []);
		expect(o.get('src')).toBeUndefined();
		o.merge([info('src', ['b'], { at: 9 })], []); // it came back
		expect(o.route('src', new Set(['b']))).toBe('b');
	});
	it('keep: forgets the peers not in the room, never a neighbour', () => {
		const { o } = routed();
		o.keep(new Set(['a', 'b', 'c']), new Set(['b']));
		expect(o.get('src')).toBeUndefined();
		expect(o.route('src', new Set(['b']))).toBeNull();
		expect(o.onlyPath('b', new Set(['b']))).toBe(true); // c, through b
		o.keep(new Set(['a']), new Set(['b']));
		expect(o.get('b')).toBeDefined();
		expect(o.get('c')).toBeUndefined();
	});
	it('takes no entry, however new, of a peer not in the room, until it is back', () => {
		const { o } = routed();
		o.keep(new Set(['a', 'b', 'c']), new Set(['b']));
		o.merge([info('src', ['a', 'b'], { at: 50 })], []); // its last entry, passed on by another peer after it left
		expect(o.get('src')).toBeUndefined();
		o.keep(new Set(['a', 'b', 'c', 'src']), new Set(['b']));
		o.merge([info('src', ['b'], { at: 60 })], []);
		expect(o.route('src', new Set(['b']))).toBe('b');
	});
	it('expire: forgets entries not heard of for a while, never its own or a neighbour’s', () => {
		const { o, tick } = routed();
		o.self({ neighbours: ['b'], share: 0, nat: 'cone', capacity: 0, spare: false, saturated: false, want: false });
		tick(30_000);
		o.merge([info('c', ['b'], { at: 7 })], []);
		tick(30_000);
		o.expire(60_000, new Set(['b']));
		expect(o.known().map((p) => p.id).sort()).toEqual(['a', 'b', 'c']);
	});
});
