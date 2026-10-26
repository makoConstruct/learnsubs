import { describe, expect, it } from 'vitest';
import { follow, JOIN_BUFFER, joinTarget, lag, position, type Playback } from '../../../convex/cowatchRules';

const playing: Playback = { paused: false, pos: 100, at: 1_000_000, rate: 1 };
const paused: Playback = { ...playing, paused: true };

describe('cowatch playback rules', () => {
	it('moves the position only while playing, from the scheduled start', () => {
		expect(position(playing, 1_002_000)).toBe(102);
		expect(position({ ...playing, rate: 1.5 }, 1_002_000)).toBe(103);
		expect(position(playing, 999_000)).toBe(100);
		expect(position(paused, 1_002_000)).toBe(100);
	});
	it('lets a peer behind a pause play on up to it, and stops one at or past it where it is', () => {
		expect(follow(paused, 1_002_000, 95)).toEqual({ play: true, stopAt: 100 });
		expect(follow(paused, 1_002_000, 100)).toEqual({ play: false });
		expect(follow(paused, 1_002_000, 103)).toEqual({ play: false });
	});
	it('plays behind the room, but waits when ahead of it or before a scheduled start', () => {
		expect(follow(playing, 1_002_000, 90).play).toBe(true); // lagging: plays on
		expect(follow(playing, 1_002_000, 102).play).toBe(true);
		expect(follow(playing, 1_002_000, 105).play).toBe(false); // paused ahead earlier: waits
		expect(follow(playing, 1_005_000, 105).play).toBe(true);
		expect(follow(playing, 999_800, 100).play).toBe(false); // the start is 200 ms away
	});
	it('aims a joining peer ahead of the room, or at the pause point', () => {
		expect(joinTarget(playing, 1_002_000, 2, 600)).toBe(104);
		expect(joinTarget(paused, 1_002_000, 2, 600)).toBe(100);
		expect(joinTarget(playing, 1_002_000, 2, 103)).toBe(103 - JOIN_BUFFER); // near the end: leave room to buffer
		expect(joinTarget(playing, 1_002_000, 2, 10)).toBe(0); // a film shorter than the buffer: from the start
	});
	it('measures how far behind a peer is', () => {
		expect(lag(playing, 1_002_000, 99.5)).toBe(2.5);
		expect(lag(playing, 1_002_000, 103)).toBe(0);
		expect(lag(playing, 1_060_000, 120, 120)).toBe(0); // the film ended: the room's clock ran past it
	});
});
