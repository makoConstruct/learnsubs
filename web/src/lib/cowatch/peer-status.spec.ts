import { describe, expect, it } from 'vitest';
import { peerStatus } from './peer-status';
import type { Film, PeerRow } from './session.svelte';

const film = { id: 'current', source: 'source' } as Pick<Film, 'id' | 'source'>;
const peer = { _id: 'viewer', film: 'current', unreachable: false, joining: false, lag: 0, have: 0.63 } as PeerRow;

describe('roster film availability', () => {
	it('labels cache progress independently of playback sync', () => {
		expect(peerStatus(peer, film)).toBe('in step · cached 63%');
		expect(peerStatus({ ...peer, lag: 2.5 }, film)).toBe('2.5 s behind · cached 63%');
	});
	it('shows full seed only from the explicit availability flag, not rounded or complete video progress', () => {
		expect(peerStatus({ ...peer, have: 0.9999 }, film)).toBe('in step · cached 99%');
		expect(peerStatus({ ...peer, have: 1, seed: false }, film)).toBe('in step · cached 100%');
		expect(peerStatus({ ...peer, have: 1, seed: true }, film)).toBe('in step · full seed');
	});
	it('keeps the seed indication while playback is still joining or behind', () => {
		expect(peerStatus({ ...peer, joining: true, seed: true }, film)).toBe('joining… · full seed');
		expect(peerStatus({ ...peer, lag: 2.5, seed: true }, film)).toBe('2.5 s behind · full seed');
	});
	it('does not advertise a previous film or a failed connection as a usable seed', () => {
		expect(peerStatus({ ...peer, film: 'old', seed: true }, film)).toBe('in step');
		expect(peerStatus({ ...peer, unreachable: true, seed: true }, film)).toBe('connection failed');
		expect(peerStatus(peer, null)).toBe('');
	});
	it('preserves the original file holder and unknown-progress labels', () => {
		expect(peerStatus({ ...peer, _id: film.source }, film)).toBe('has the film');
		expect(peerStatus({ ...peer, have: undefined }, film)).toBe('in step');
	});
});
