import { describe, it, expect } from 'vitest';
import { parseTranslationPreference } from './translation-preference';

describe('translation preference', () => {
	it('defaults to both, the subtitles alone, and the gloss below when both are shown', () => {
		expect(parseTranslationPreference(null)).toEqual({ both: true, alone: 'subtitles', lower: 'gloss' });
		expect(parseTranslationPreference('not json')).toEqual({ both: true, alone: 'subtitles', lower: 'gloss' });
	});
	it('keeps what was chosen and drops what it doesn’t know', () => {
		expect(parseTranslationPreference('{"both":true,"alone":"gloss","lower":"subtitles"}')).toEqual({ both: true, alone: 'gloss', lower: 'subtitles' });
		expect(parseTranslationPreference('{"both":"yes","alone":"english","lower":"gloss"}')).toEqual({ both: true, alone: 'subtitles', lower: 'gloss' });
	});
});
