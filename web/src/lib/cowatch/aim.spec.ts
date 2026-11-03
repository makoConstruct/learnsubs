import { describe, expect, it } from 'vitest';
import { Aim } from './aim';
import { JOIN_LEAD } from '../../../convex/cowatchRules';

const DUR = 1000;
const playing = (pos: number, at = 0) => ({ paused: false, pos, at, rate: 1 });
const paused = (pos: number) => ({ paused: true, pos, at: 0, rate: 1 });

describe('a join’s aim', () => {
	it('seeks where it aims once ready, waiting there meanwhile, and keeps the video there every step after', () => {
		const a = new Aim(), no = () => false;
		expect(a.step(paused(40), 0, DUR, false, no)).toEqual({ in: false });
		expect(a.waiting).toBe(40);
		expect(a.step(paused(40), 250, DUR, false, no).seek).toBeUndefined();
		expect(a.step(paused(40), 500, DUR, true, no).seek).toBe(40);
		expect(a.waiting).toBeNull();
		// The guest, without control, scrubs: the video is put back where it aims, and comes in there, not where it was taken.
		expect(a.step(paused(40), 750, DUR, true, no).seek).toBe(40);
		expect(a.step(paused(40), 1000, DUR, true, () => true)).toEqual({ seek: 40, in: true });
		expect(a.step(paused(90), 1250, DUR, true, no).seek).toBe(90); // the room moved: a new aim
	});

	it('the step the Cues come after the room got past where it waits, seeks where the room now is (ahead), not there, and doesn’t double the lead', () => {
		const a = new Aim(), room = playing(10), no = () => false;
		a.step(room, 0, DUR, false, no); // aims at 12 s
		expect(a.step(room, 2500, DUR, true, no).seek).toBeCloseTo(12.5 + JOIN_LEAD);
		a.step(room, 3000, DUR, true, no);
		expect(a.lead).toBe(JOIN_LEAD);
	});

	it('counts the lead from the seek made, not the wait for the Cues before it', () => {
		const a = new Aim(), room = playing(10);
		a.step(room, 0, DUR, false, () => false); // aims at 12 s; waits 1.5 s
		expect(a.step(room, 1500, DUR, true, () => false).seek).toBe(10 + JOIN_LEAD);
		a.step(room, 2000, DUR, true, () => true); // playable 0.5 s after the seek
		expect(a.lead).toBeCloseTo(0.5 * 1.5 + 0.5);
	});

	it('aims again when the room gets past it while it waits, without doubling the lead; doubles it after a seek that didn’t play in time', () => {
		const a = new Aim(), room = playing(10), no = () => false;
		a.step(room, 0, DUR, false, no); // aims at 12 s
		expect(a.step(room, 2500, DUR, false, no).in).toBe(false); // the room is at 12.5 s: past it, so it aims again at once
		expect(a.lead).toBe(JOIN_LEAD);
		expect(a.waiting).toBeCloseTo(12.5 + JOIN_LEAD);
		expect(a.step(room, 3000, DUR, true, no).seek).toBeCloseTo(14.5);
		a.step(room, 5000, DUR, true, no); // the room at 15 s, the video not playable: 2 s since the seek
		expect(a.lead).toBe(2 * JOIN_LEAD);
	});

	it('comes in to a playing room once it is where it aimed', () => {
		const a = new Aim(), room = playing(10), yes = () => true;
		expect(a.step(room, 0, DUR, true, yes)).toEqual({ seek: 12, in: false });
		expect(a.step(room, 1000, DUR, true, yes).in).toBe(false);
		expect(a.step(room, 2000, DUR, true, yes).in).toBe(true);
	});
});
