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

describe('a join while nothing arrives, and after', () => {
	const room = playing(0), no = () => false, yes = () => true;
	/** Steps every 250 ms from `from` to `to` (ms), the swarm having received `bytes(t)` by each; the last step's answer. */
	const run = (a: Aim, from: number, to: number, bytes: (t: number) => number, can: (t: number) => boolean) => {
		let out = { in: false } as ReturnType<Aim['step']>;
		for (let t = from; t <= to; t += 250) out = a.step(room, t, DUR, true, () => can(t), bytes(t));
		return out;
	};

	it('still aims further ahead each time the room gets past it, so it seeks less often', () => {
		const a = new Aim();
		run(a, 0, 20_000, () => 1000, () => false); // a dead path: not a byte more
		expect(a.lead).toBeGreaterThanOrEqual(8 * JOIN_LEAD);
	});

	it('aims close to the room again as soon as something arrives, and comes in there', () => {
		const a = new Aim();
		run(a, 0, 40_000, () => 1000, () => false); // 40 s dead: by now it aims far ahead
		expect(a.at! - 40).toBeGreaterThan(10);
		// the path is back: bytes come, and a second and a half later the video can play where it aims
		const back = 40_250, bytes = (t: number) => 1000 + (t - 40_000) * 100;
		const first = a.step(room, back, DUR, true, no, bytes(back));
		expect(first.seek! - back / 1000).toBeCloseTo(2 * JOIN_LEAD, 1); // twice the lead it had before the path went
		expect(a.lead).toBe(2 * JOIN_LEAD);
		const then = run(a, back + 250, back + 2 * JOIN_LEAD * 1000, bytes, (t) => t >= back + 1500);
		expect(then.in).toBe(true); // in 4 s after the path came back, not when the room reached the far aim
		expect(a.lead).toBeLessThanOrEqual(2 * JOIN_LEAD); // and the next join doesn't start from the outage's lead
	});

	it('leaves an aim that is already close where it is', () => {
		const a = new Aim();
		run(a, 0, 3_750, () => 1000, () => false); // one miss with nothing arriving: it now aims 4 s ahead, from 2 s
		const at = a.at!;
		expect(a.step(room, 4_000, DUR, true, no, 2000).seek).toBe(at); // bytes again, the room 2.5 s from the aim: not moved
	});

	it('times what follows from when the path came back, not from the seek it made in the dark', () => {
		const a = new Aim();
		run(a, 0, 33_000, () => 1000, () => false); // dead: the aim it is in was taken at about 30 s, 32 s ahead
		expect(a.lead).toBeGreaterThan(8 * JOIN_LEAD);
		// the path comes back as the room is nearly there: the aim stays, and the video plays a second later
		const back = Math.round((a.at! - 2) * 4) * 250, bytes = (t: number) => 1000 + (t - back + 250) * 100;
		expect(a.step(room, back, DUR, true, no, bytes(back)).seek).toBe(a.at);
		a.step(room, back + 1000, DUR, true, yes, bytes(back + 1000));
		expect(a.lead).toBeLessThanOrEqual(2 * JOIN_LEAD); // a second, with some to spare: not the half minute in the dark
	});

	it('doubles from the lead it took as the path came back, if that was too short', () => {
		const a = new Aim();
		run(a, 0, 40_000, () => 1000, () => false);
		const back = 40_250, bytes = (t: number) => 1000 + (t - 40_000) * 100;
		run(a, back, back + 2 * JOIN_LEAD * 1000 + 500, bytes, () => false); // bytes, but it can't play before the room is there
		expect(a.lead).toBeGreaterThanOrEqual(4 * JOIN_LEAD); // twice what it took, not twice the outage's
		expect(a.lead).toBeLessThan(5 * JOIN_LEAD);
	});

	it('doesn\'t take a few seconds with nothing, as when a whole room seeks at once, for a dead path', () => {
		const a = new Aim();
		run(a, 0, 7_500, () => 1000, () => false); // two aims missed with nothing arriving, seven seconds in all
		const at = a.at!, lead = a.lead;
		expect(at - 7.5).toBeGreaterThan(2 * JOIN_LEAD + 1); // it aims well ahead of the room by now
		expect(a.step(room, 7_750, DUR, true, no, 5000).seek).toBe(at); // something arrives: it stays where it aims
		expect(a.lead).toBe(lead);
	});

	it('keeps doubling on a path that is slow, not dead: what arrived says the lead was too short', () => {
		const a = new Aim();
		run(a, 0, 30_000, (t) => 1000 + t, () => false); // bytes all along, never enough to play in time
		const lead = a.lead, at = a.at!;
		expect(lead).toBeGreaterThanOrEqual(8 * JOIN_LEAD);
		expect(a.step(room, 30_250, DUR, true, no, 1000 + 30_250).seek).toBe(at); // no jump back
		expect(a.lead).toBe(lead);
	});

	it('does as before where nothing says what arrived', () => {
		const a = new Aim();
		for (let t = 0; t <= 40_000; t += 250) a.step(room, t, DUR, true, no);
		const at = a.at!;
		expect(at - 40).toBeGreaterThan(10);
		expect(a.step(room, 40_250, DUR, true, yes).seek).toBe(at);
	});
});

