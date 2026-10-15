import { describe, expect, it } from 'vitest';
import { currentCue, mediaRange, backwardTime } from './playback';

const cues = [{ start: 2, end: 4 }, { start: 5, end: 8 }, { start: 6, end: 7 }];

describe('subtitle playback', () => {
	it('selects the latest active subtitle, including overlaps and exact starts', () => {
		expect(currentCue(cues, 2)).toEqual({ start: 2, end: 4 });
		expect(currentCue(cues, 6.5)).toEqual({ start: 6, end: 7 });
		expect(currentCue(cues, 7)).toEqual({ start: 5, end: 8 });
		expect(currentCue(cues, 4)).toBeNull();
		expect(currentCue([], 2)).toBeNull();
	});

	it('converts subtitle time to media time and clips to the playable video', () => {
		expect(mediaRange({ start: 2, end: 4 }, 1.5, 10)).toEqual({ start: 0.5, end: 2.5 });
		expect(mediaRange({ start: -2, end: 4 }, 0, 3)).toEqual({ start: 0, end: 3 });
		expect(mediaRange({ start: 2, end: 4 }, -2, 10)).toEqual({ start: 4, end: 6 });
		expect(mediaRange({ start: 2, end: 4 }, 5, 10)).toBeNull();
		expect(mediaRange({ start: 2, end: 4 }, 0, 0)).toBeNull();
		expect(mediaRange({ start: 2, end: 2 }, 0, 10)).toBeNull();
	});

	it('goes to the current or recently ended subtitle, otherwise back four seconds', () => {
		expect(backwardTime(cues, 3, 0, 20)).toBe(2);
		expect(backwardTime(cues, 4.5, 0, 20)).toBe(2);
		expect(backwardTime(cues, 9.1, 0, 20)).toBe(5);
		expect(backwardTime(cues, 9.2, 0, 20)).toBeCloseTo(5.2);
		expect(backwardTime(cues, 2, 1, 20)).toBe(1);
		expect(backwardTime(cues, 1, 0, 20)).toBe(0);
	});
});
