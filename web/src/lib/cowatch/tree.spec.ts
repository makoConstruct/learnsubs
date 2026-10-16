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
});
