import { describe, expect, it } from 'vitest';
import { parseLearnsub } from './learnsub';

const unit = { id: 0, start: 1, end: 2, src_words: [], en_words: [], influence: null };

describe('learnsub audio selection metadata', () => {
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
