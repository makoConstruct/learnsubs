import { describe, expect, it } from 'vitest';
import registry from '../../../learnsubs/langs/languages.json' with { type: 'json' };
import { LANGUAGES, SPOKEN, isRtl, hasLlmAids, isTranslationLanguage, langTag, normalizeLanguage, scriptFont, transcriberOf } from './languages';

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

	it('reads zh-yue as Cantonese, not Chinese', () => {
		for (const tag of ['zh-yue', 'ZH-YUE', 'zh_yue', 'zh-yue-HK']) expect(normalizeLanguage(tag)).toBe('yue');
		for (const tag of ['zh', 'zh-Hant', 'zh-yuex']) expect(normalizeLanguage(tag)).toBe('zh');
	});
});

describe('language facts for cost estimates', () => {
	it('names the transcription model', () => {
		expect(transcriberOf('fa')).toBe('elevenlabs/scribe-v2');
		expect(transcriberOf('ja')).toBe('microsoft/mai-transcribe-2');
	});

	it('says whether an LLM writes the reading aids', () => {
		expect(hasLlmAids('ru')).toBe(true);
		expect(hasLlmAids('ja')).toBe(false);
	});
});

describe('fonts and tags for a Chinese script', () => {
	it('draws traditional Chinese in the traditional CJK variant', () => {
		expect(scriptFont('Noto Sans CJK JP', 'zh', 'Hant')).toBe('Noto Sans CJK TC');
		expect(scriptFont('Noto Sans CJK JP', 'zh')).toBe('Noto Sans CJK SC');
		expect(scriptFont('Noto Sans CJK JP', 'zh', 'Hans')).toBe('Noto Sans CJK SC');
		expect(scriptFont('Arial', 'zh', 'Hant')).toBe('Arial');
	});
	it('tags a script only where it is not the language\'s own', () => {
		expect(langTag('zh', 'Hant')).toBe('zh-Hant');
		expect(langTag('zh', 'Hans')).toBe('zh');
		expect(langTag('ja', undefined)).toBe('ja');
		expect(langTag('yue', 'Hant')).toBe('yue');
		expect(langTag('', 'Hant')).toBe('');
	});
});
