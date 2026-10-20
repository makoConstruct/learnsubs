import { describe, expect, it } from 'vitest';
import { parseLearnsub } from './learnsub';

const unit = { id: 0, start: 1, end: 2, src_words: [], en_words: [], influence: null };

describe('learnsub audio selection metadata', () => {
	it.each([-4.95, 0, 0.124])('preserves a playback offset of %s seconds without retiming words', subtitleOffsetSeconds => {
		expect(parseLearnsub({ units: [unit], audioTrack: 7, subtitleOffsetSeconds })).toMatchObject({ units: [unit], audioTrack: 7, subtitleOffsetSeconds });
	});
	it.each([NaN, Infinity, '1'])('ignores an invalid playback offset (%s)', subtitleOffsetSeconds => {
		expect(parseLearnsub({ units: [unit], subtitleOffsetSeconds })).not.toHaveProperty('subtitleOffsetSeconds');
	});
	it.each([0, 7])('preserves original audio track %i when parsing a learnsub', (audioTrack) => {
		expect(parseLearnsub({ units: [unit], audioTrack })).toMatchObject({ units: [unit], audioTrack });
	});

	it('keeps older learnsubs without audio metadata usable, including ja_words', () => {
		const word = { surface: '音', core: '音' };
		const { src_words, ...legacy } = unit;
		expect(parseLearnsub({ units: [{ ...legacy, ja_words: [word] }] })).toMatchObject({
			units: [{ ...unit, src_words: [word] }]
		});
	});
});

describe('current player translations', () => {
	it('normalizes legacy cached units into English', () => {
		expect(parseLearnsub({ units: [unit] })).toMatchObject({ version: 3, translations: [{ kind: 'subtitles', language: 'en', units: [unit] }] });
	});
	it('reads v2 translations from older players as English', () => {
		const gloss = { ...unit, id: 1 };
		expect(parseLearnsub({ version: 2, units: [gloss], translations: { english: [unit], gloss: [gloss] } })).toMatchObject({
			version: 3, units: [unit], translations: [{ kind: 'subtitles', language: 'en', units: [unit] }, { kind: 'gloss', language: 'en', units: [gloss] }]
		});
	});
	it('keeps v3 translations in their languages', () => {
		expect(parseLearnsub({ version: 3, units: [unit], translations: [{ kind: 'gloss', language: 'de', units: [unit] }] })).toMatchObject({
			translations: [{ kind: 'gloss', language: 'de', units: [unit] }]
		});
	});
	it('defaults to gloss when no English is present', () => {
		expect(parseLearnsub({ version: 2, translations: { gloss: [unit] } }).units).toEqual([unit]);
	});
	it('rejects unknown versions and invalid current metadata', () => {
		expect(() => parseLearnsub({ version: 4, units: [unit] })).toThrow(/update/i);
		expect(() => parseLearnsub({ version: 3, translations: [{ kind: 'english', language: 'en', units: [unit] }] })).toThrow(/translation/i);
		expect(() => parseLearnsub({ version: 2, units: [unit] })).toThrow(/translation/i);
	});
});
