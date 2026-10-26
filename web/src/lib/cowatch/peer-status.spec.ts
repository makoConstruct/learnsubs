import { describe, expect, it } from 'vitest';
import { clock, peerStatus } from './peer-status';
import type { Film, PeerRow } from './session.svelte';

const film = { id: 'current', source: 'source' } as Pick<Film, 'id' | 'source'>;
const peer = { _id: 'viewer', film: 'current', unreachable: false, joining: false, lag: 0, have: 0.63 } as PeerRow;

describe('roster film availability', () => {
	it('labels cache progress independently of playback sync', () => {
		expect(peerStatus(peer, film, 0)).toBe('in step · cached 63%');
		expect(peerStatus({ ...peer, lag: 2.5 }, film, 0)).toBe('2.5 s behind · cached 63%');
	});
	it('shows full seed only from the explicit availability flag, not rounded or complete video progress', () => {
		expect(peerStatus({ ...peer, have: 0.9999 }, film, 0)).toBe('in step · cached 99%');
		expect(peerStatus({ ...peer, have: 1, seed: false }, film, 0)).toBe('in step · cached 100%');
		expect(peerStatus({ ...peer, have: 1, seed: true }, film, 0)).toBe('in step · full seed');
	});
	it('keeps the seed indication while playback is still joining or behind', () => {
		expect(peerStatus({ ...peer, joining: true, seed: true }, film, 0)).toBe('joining… · full seed');
		expect(peerStatus({ ...peer, lag: 2.5, seed: true }, film, 0)).toBe('2.5 s behind · full seed');
	});
	it('does not advertise a previous film or a failed connection as a usable seed', () => {
		expect(peerStatus({ ...peer, film: 'old', seed: true }, film, 0)).toBe('in step');
		expect(peerStatus({ ...peer, unreachable: true, seed: true }, film, 0)).toBe('connection failed');
		expect(peerStatus(peer, null, 0)).toBe('');
	});
	it('preserves the original file holder and unknown-progress labels', () => {
		expect(peerStatus({ ...peer, _id: film.source }, film, 0)).toBe('has the film');
		expect(peerStatus({ ...peer, have: undefined }, film, 0)).toBe('in step');
	});
	it('counts down to when a slow peer can play to the end, and says nothing once it can', () => {
		expect(peerStatus({ ...peer, readyAt: 95_000 }, film, 10_000)).toBe('in step · slow peer, fully ready in 1:25 · cached 63%');
		expect(peerStatus({ ...peer, readyAt: null }, film, 0)).toBe('in step · slow peer · cached 63%');
		expect(peerStatus({ ...peer, readyAt: 9_000 }, film, 10_000)).toBe('in step · cached 63%');
		expect(peerStatus({ ...peer, readyAt: 95_000, seed: true }, film, 0)).toBe('in step · full seed');
		expect(peerStatus({ ...peer, film: 'old', readyAt: 95_000 }, film, 0)).toBe('in step');
	});
	it('writes waits as a clock', () => {
		expect([clock(0), clock(59.2), clock(600), clock(3725)]).toEqual(['0:00', '1:00', '10:00', '1:02:05']);
	});
});
