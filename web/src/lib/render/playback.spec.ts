import { describe, expect, it } from 'vitest';
import { currentCue, mediaRange, backwardTime, forwardTime } from './playback';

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

	it('restarts the current frame, or goes to its predecessor within the first two seconds', () => {
		const frames = [{ start: 2, end: 5 }, { start: 7, end: 12 }];
		expect(backwardTime(frames, 8, 0, 20)).toBe(2);
		expect(backwardTime(frames, 9, 0, 20)).toBe(2);
		expect(backwardTime(frames, 9.01, 0, 20)).toBe(7);
		expect(backwardTime(frames, 7, 0, 20)).toBe(2);
		expect(backwardTime(frames, 6.5, 0, 20)).toBe(2); // gap: use the last start
		expect(backwardTime(frames, 3, 0, 20)).toBe(2); // no preceding frame
		expect(backwardTime(frames, 1, 0, 20)).toBe(0);
		expect(backwardTime(frames, 8.01, 1, 20)).toBe(6);
		expect(backwardTime(frames, 7, 1, 20)).toBe(1);
		expect(backwardTime([], 3, 0, 20)).toBe(3);
	});

	it('advances to the next distinct playable start, including gaps and timing offsets', () => {
		expect(forwardTime(cues, 0, 0, 20)).toBe(2);
		expect(forwardTime(cues, 2, 0, 20)).toBe(5);
		expect(forwardTime(cues, 4.5, 0, 20)).toBe(5);
		expect(forwardTime(cues, 5, 0, 20)).toBe(6);
		expect(forwardTime(cues, 6, 0, 20)).toBe(6); // no later marker
		expect(forwardTime(cues, 3, 1, 20)).toBe(4);
		expect(forwardTime([], 3, 0, 20)).toBe(3);
		const clipped = [{ start: -1, end: 1 }, { start: -2, end: 2 }, { start: 3, end: 7 }, { start: 10, end: 12 }];
		expect(forwardTime(clipped, 0, 0, 8)).toBe(3);
		expect(forwardTime(clipped, 3, 0, 8)).toBe(3);
		expect(backwardTime(clipped, 3.5, 0, 8)).toBe(0);
	});
});
