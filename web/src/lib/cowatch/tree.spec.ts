import { describe, expect, it } from 'vitest';
import { depths, parentsFor, type TreePeer } from './tree';

const peer = (id: string, parent?: string, extra: Partial<TreePeer> = {}): TreePeer => ({ _id: id, film: 'f', parent, unreachable: false, ...extra });

describe('the film tree', () => {
	it('grows balanced and shallow, never past four children', () => {
		const peers: TreePeer[] = [peer('s')];
		for (let i = 1; i <= 12; i++) {
			const me = `g${i}`;
			peers.push(peer(me, parentsFor(me, [...peers, peer(me)], 'f', 's')[0]));
		}
		const kids = (id: string) => peers.filter((p) => p.parent === id).length;
		expect(Math.max(...peers.map((p) => kids(p._id)))).toBeLessThanOrEqual(4);
		expect(Math.max(...[...depths(peers, 'f', 's').values()].map((d) => d!))).toBeLessThanOrEqual(3);
		expect(kids('s')).toBeGreaterThanOrEqual(2);
	});
	it('skips full, unreachable and disconnected peers, peers on another film, and the peer itself', () => {
		const peers = [
			peer('s'), peer('a', 's'), peer('b', 's'), peer('c', 's'), peer('d', 's'),
			peer('u', undefined, { unreachable: true }), peer('x'), peer('y', 'x'), peer('o', 's', { film: 'old' })
		];
		expect(parentsFor('a', peers, 'f', 's')).toEqual(['b', 'c', 'd']);
		expect(parentsFor('z', peers, 'f', 's', 10).sort()).toEqual(['a', 'b', 'c', 'd']);
		expect(depths(peers, 'f', 's').get('y')).toBeNull();
		expect(depths(peers, 'f', 's').get('o')).toBeNull();
	});
	it('roots a tree at a cached seed when the original source is absent', () => {
		const peers = [peer('cache', undefined, { seed: true, persistent: true }), peer('relay', 'cache'), peer('me')];
		expect([...depths(peers, 'f', 'gone')]).toEqual([['cache', 0], ['relay', 1], ['me', null]]);
		expect(parentsFor('me', peers, 'f', 'gone')).toEqual(['cache', 'relay']);
	});
	it('checks the film and availability before accepting a source or seed root', () => {
		const peers = [
			peer('s', undefined, { film: 'old' }), peer('old', undefined, { film: 'old', seed: true }),
			peer('bad', undefined, { seed: true, unreachable: true }), peer('relay', 'bad'), peer('missing', 'absent')
		];
		expect([...depths(peers, 'f', 's').values()]).toEqual([null, null, null, null, null]);
		expect(parentsFor('me', peers, 'f', 's')).toEqual([]);
	});
	it('never loops on malformed cycles or offers descendants hidden behind seed roots', () => {
		const peers = [
			peer('s'), peer('me', 's'), peer('kid', 'me', { seed: true }), peer('grandkid', 'kid', { seed: true }),
			peer('loop-a', 'loop-b'), peer('loop-b', 'loop-a'), peer('self', 'self', { seed: true })
		];
		expect(depths(peers, 'f', 's').get('loop-a')).toBeNull();
		expect(depths(peers, 'f', 's').get('loop-b')).toBeNull();
		expect(depths(peers, 'f', 's').get('kid')).toBe(0);
		expect(parentsFor('me', peers, 'f', 's', 10)).toEqual(['s']);
	});
	it('prefers durable independent copies at equal fanout and depth without making the tree deeper', () => {
		const peers = [
			peer('s'), peer('memory', undefined, { seed: true }), peer('disk', undefined, { seed: true, persistent: true })
		];
		expect(parentsFor('me', peers, 'f', 's')).toEqual(['disk', 'memory', 's']);
	});
});
