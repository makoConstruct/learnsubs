import { describe, expect, it } from 'vitest';
import { parseLearnsub } from './learnsub';

const unit = { id: 0, start: 1, end: 2, src_words: [], en_words: [], influence: null };

describe('learnsub audio selection metadata', () => {
	it.each([-4.95, 0, 0.124])('preserves a playback offset of %s seconds without retiming words', subtitleOffsetSeconds => {
		expect(parseLearnsub({ units: [unit], audioTrack: 7, subtitleOffsetSeconds })).toEqual({ units: [unit], audioTrack: 7, subtitleOffsetSeconds });
	});
	it.each([NaN, Infinity, '1'])('ignores an invalid playback offset (%s)', subtitleOffsetSeconds => {
		expect(parseLearnsub({ units: [unit], subtitleOffsetSeconds })).not.toHaveProperty('subtitleOffsetSeconds');
	});
	it.each([0, 7])('preserves original audio track %i when parsing a learnsub', (audioTrack) => {
		expect(parseLearnsub({ units: [unit], audioTrack })).toEqual({ units: [unit], audioTrack });
	});

	it('keeps older learnsubs without audio metadata usable, including ja_words', () => {
		const word = { surface: '音', core: '音' };
		const { src_words, ...legacy } = unit;
		expect(parseLearnsub({ units: [{ ...legacy, ja_words: [word] }] })).toEqual({
			units: [{ ...unit, src_words: [word] }]
		});
	});
});
