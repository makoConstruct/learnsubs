import { afterEach, describe, expect, it, vi } from 'vitest';
import { languageNames } from './native-language.svelte.ts';
import { setLatinScript } from './picked.svelte.ts';

describe('a language\'s own name', () => {
	it('is in its second script when the viewer reads Latin, and in its stored one when not', () => {
		setLatinScript(true);
		expect(languageNames('sr')).toEqual({ own: 'Srpski', english: 'Serbian' });
		expect(languageNames('ru').own).toBe('Русский'); // a language with one script is as it was
		setLatinScript(false);
		expect(languageNames('sr').own).toBe('Српски');
		setLatinScript(true);
	});
});

/** The two modules afresh, for a browser that prefers `languages` and keeps `kept`. */
async function viewer(languages: string[], kept: Record<string, string> = {}) {
	vi.resetModules();
	vi.stubGlobal('navigator', { languages, language: languages[0] });
	vi.stubGlobal('localStorage', { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => { kept[k] = v; }, removeItem: (k: string) => { delete kept[k]; } });
	return { ...(await import('./native-language.svelte.ts')), ...(await import('./picked.svelte.ts')) };
}
afterEach(() => vi.unstubAllGlobals());

describe('the script a viewer reads Chinese in', () => {
	it.each([
		[['zh-TW', 'zh', 'en-US'], 'zh', 'Hant'], [['zh-Hant-HK', 'en-HK'], 'zh', 'Hant'], [['zh-MO', 'zh', 'pt'], 'zh', 'Hant'],
		[['zh-CN'], 'zh', 'Hans'], [['zh-SG'], 'zh', 'Hans'], [['zh'], 'zh', 'Hans'],
		[['yue-HK', 'zh-HK'], 'yue', 'Hant'], [['yue-Hans'], 'yue', 'Hans'], [['en-US'], 'en', null],
	])('follows a browser that prefers %j until they choose', async (languages, native, script) => {
		const v = await viewer(languages);
		expect(v.nativeLanguage.code).toBe(native);
		expect(v.readerScript()).toBe(script);
	});
	it('follows the browser\'s tag for the language the viewer chose', async () => {
		expect((await viewer(['en-US', 'zh-TW'], { 'native-language': 'zh' })).readerScript()).toBe('Hant');
		expect((await viewer(['en-US'], { 'native-language': 'zh' })).readerScript()).toBe('Hans');
	});
	it('is the viewer\'s choice once they make one, whoever they are', async () => {
		expect((await viewer(['zh-CN'], { chineseScript: 'Hant' })).readerScript()).toBe('Hant');
		expect((await viewer(['en-US'], { chineseScript: 'Hant' })).readerScript()).toBe('Hant');
		const v = await viewer(['zh-TW']);
		v.setChineseScript('Hans');
		expect(v.readerScript()).toBe('Hans');
	});
	it('joins the Latin choice in what the player reads in', async () => {
		expect((await viewer(['zh-TW'])).scriptsRead()).toEqual(['Latn', 'Hant']);
		expect((await viewer(['en-US'])).scriptsRead()).toEqual(['Latn']);
		expect((await viewer(['en-US'], { latinScript: 'false' })).scriptsRead()).toEqual([]);
	});
});
