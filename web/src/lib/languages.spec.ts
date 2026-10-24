import { describe, expect, it } from 'vitest';
import registry from '../../../learnsubs/langs/languages.json' with { type: 'json' };
import { LANGUAGES, SPOKEN, isRtl, isTranslationLanguage, normalizeLanguage } from './languages';

describe('the language registry (learnsubs/langs/languages.json)', () => {
	it('gives the spoken languages, in order', () => {
		expect([...SPOKEN]).toEqual(registry.spoken);
		expect(SPOKEN[0]).toBe('zh');
	});

	it('gives every language a viewer can read', () => {
		expect(LANGUAGES).toEqual(Object.keys(registry.languages));
		expect(isTranslationLanguage('fil')).toBe(true);
		expect(isTranslationLanguage('xx')).toBe(false);
	});

	it('marks right-to-left languages', () => {
		expect(LANGUAGES.filter(isRtl).sort()).toEqual(['ar', 'fa', 'he', 'ps', 'ur']);
	});

	it('maps other codes to the primary one', () => {
		expect(normalizeLanguage('iw')).toBe('he');
		expect(normalizeLanguage('pt_BR')).toBe('pt');
		expect(normalizeLanguage('chi')).toBe('zh');
	});
});
