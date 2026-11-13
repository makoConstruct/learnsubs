import { describe, expect, it } from 'vitest';
import { filmAt, follow, JUMP_SECONDS, place, STARTING_JUMP_SECONDS, stereo, UNSTRETCHED_DEAD_SECONDS, type Anchor } from './stretch-follow';

describe('follow', () => {
	it('starts the sound where the picture is', () => {
		expect(follow(null, 10, 3, 0.75)).toEqual({ at: 10, film: 3, rate: 0.75 });
	});

	it('leaves sound that is on the picture at the film\'s rate', () => {
		const anchor: Anchor = { at: 10, film: 3, rate: 0.75 };
		expect(follow(anchor, 11, 3.75, 0.75)).toEqual({ at: 11, film: 3.75, rate: 0.75 });
		expect(follow(anchor, 11, 3.752, 0.75).rate).toBe(0.75); // within what the clocks jitter by
	});

	it('stretches a little less when the sound is behind, a little more when ahead, without moving it', () => {
		const anchor: Anchor = { at: 10, film: 3, rate: 0.5 };
		const behind = follow(anchor, 11, 3.52, 0.5), ahead = follow(anchor, 11, 3.48, 0.5);
		expect(behind.film).toBe(3.5); // continues from what is sounding
		expect(behind.rate).toBeGreaterThan(0.5);
		expect(behind.rate).toBeLessThanOrEqual(0.5 * 1.06);
		expect(ahead.rate).toBeLessThan(0.5);
		expect(ahead.rate).toBeGreaterThanOrEqual(0.5 * 0.94);
	});

	it('closes a small error within a couple of seconds', () => {
		let anchor: Anchor = { at: 0, film: 0.03, rate: 0.75 }; // 30 ms of film ahead of the picture
		for (let at = 0.1; at < 2; at += 0.1) anchor = follow(anchor, at, at * 0.75, 0.75);
		expect(Math.abs(filmAt(anchor, 2) - 2 * 0.75)).toBeLessThan(0.004);
	});

	it('moves the sound to the picture when it is far off: a tenth of a second as heard', () => {
		const anchor: Anchor = { at: 10, film: 3, rate: 0.5 };
		const within = JUMP_SECONDS * 0.5 - 0.005, beyond = JUMP_SECONDS * 0.5 + 0.005;
		expect(follow(anchor, 11, 3.5 + within, 0.5).film).toBe(3.5);
		expect(follow(anchor, 11, 3.5 + beyond, 0.5)).toEqual({ at: 11, film: 3.5 + beyond, rate: 0.5 });
		expect(follow(anchor, 11, 3.5 - beyond, 0.5)).toEqual({ at: 11, film: 3.5 - beyond, rate: 0.5 });
	});

	it('moves it for much less while the sound is starting', () => {
		const anchor: Anchor = { at: 10, film: 3, rate: 0.75 };
		expect(follow(anchor, 10.1, 3.075 + 0.02, 0.75, STARTING_JUMP_SECONDS)).toEqual({ at: 10.1, film: 3.095, rate: 0.75 });
		expect(follow(anchor, 10.1, 3.075 + 0.02, 0.75).film).toBeCloseTo(3.075);
	});

	it('at 1x leaves the audio unstretched until it is well off the picture, then takes the error out to the end', () => {
		const anchor: Anchor = { at: 10, film: 3, rate: 1 };
		const within = UNSTRETCHED_DEAD_SECONDS - 0.005, beyond = UNSTRETCHED_DEAD_SECONDS + 0.005;
		expect(follow(anchor, 11, 4 + within, 1).rate).toBe(1);
		expect(follow(anchor, 11, 4 - within, 1).rate).toBe(1);
		let correcting = follow(anchor, 11, 4 + beyond, 1);
		expect(correcting.rate).toBeGreaterThan(1);
		// Once correcting, an error inside that band is still an error.
		correcting = follow(correcting, 11.1, filmAt(correcting, 11.1) + 0.01, 1);
		expect(correcting.rate).toBeGreaterThan(1);
		expect(follow(correcting, 11.2, filmAt(correcting, 11.2) + 0.001, 1).rate).toBe(1);
	});

	it('takes a new rate from where the sound is', () => {
		const next = follow({ at: 10, film: 3, rate: 0.75 }, 11, 3.75, 0.5);
		expect(next).toEqual({ at: 11, film: 3.75, rate: 0.5 });
	});
});

describe('place', () => {
	it('adds a sample that continues the timeline as it is, whatever its timestamp\'s rounding', () => {
		expect(place(48000, 48000)).toEqual({ pad: 0, skip: 0 });
		expect(place(48000, 48002)).toEqual({ pad: 0, skip: 0 });
		expect(place(48000, 47998)).toEqual({ pad: 0, skip: 0 });
	});
	it('fills a gap in the track with silence', () => {
		expect(place(48000, 52800)).toEqual({ pad: 4800, skip: 0 });
	});
	it('leaves out what a sample has from before the timeline, or over what is there', () => {
		expect(place(0, -300)).toEqual({ pad: 0, skip: 300 });
		expect(place(48000, 47000)).toEqual({ pad: 0, skip: 1000 });
	});
});

describe('stereo', () => {
	const plane = (...values: number[]) => new Float32Array(values);
	it('keeps mono as one channel and stereo as it is, from the frame asked for', () => {
		expect(stereo([plane(1, 2, 3)], 1)).toEqual([plane(2, 3)]);
		expect(stereo([plane(1, 2, 3), plane(4, 5, 6)], 2)).toEqual([plane(3), plane(6)]);
	});
	it('copies: the planes it was given can be reused', () => {
		const left = plane(1, 2);
		const [out] = stereo([left, plane(3, 4)]);
		left[0] = 9;
		expect(out[0]).toBe(1);
	});
	it('mixes 5.1 down with the centre and the surrounds on both sides, without the LFE', () => {
		const [left, right] = stereo([plane(0.1), plane(0.2), plane(0.4), plane(0.9), plane(0.3), plane(0.5)]);
		expect(left[0]).toBeCloseTo(0.1 + Math.SQRT1_2 * (0.4 + 0.3));
		expect(right[0]).toBeCloseTo(0.2 + Math.SQRT1_2 * (0.4 + 0.5));
	});
	it('mixes quad down by halves', () => {
		const [left, right] = stereo([plane(0, 0.2), plane(0, 0.4), plane(0, 0.6), plane(0, 0.8)], 1);
		expect(left[0]).toBeCloseTo(0.4);
		expect(right[0]).toBeCloseTo(0.6);
	});
	it('takes the first two channels of a layout it does not know', () => {
		expect(stereo([plane(1), plane(2), plane(3)])).toEqual([plane(1), plane(2)]);
	});
});
