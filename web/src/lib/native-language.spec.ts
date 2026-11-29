import { afterEach, describe, expect, it, vi } from 'vitest';
import { ownFirst } from './language-order';
import { languageNames, spokenNames } from './native-language.svelte.ts';
import { setLatinScript } from './picked.svelte.ts';

describe('a language\'s own name', () => {
	it('is in its second script when the viewer reads Latin, and in its stored one when not', () => {
		setLatinScript(true);
		expect(languageNames('sr')).toEqual({ own: 'Srpski', english: 'Serbian', ownKnown: true });
		expect(languageNames('ru').own).toBe('Русский'); // a language with one script is as it was
		setLatinScript(false);
		expect(languageNames('sr').own).toBe('Српски');
		setLatinScript(true);
	});
	it('is named for a tag\'s script where one is given, and as before where not', () => {
		const zh = languageNames('zh'), hans = languageNames('zh-Hans'), hant = languageNames('zh-Hant');
		expect(hans).toEqual({ own: '简体中文', english: 'Simplified Chinese', ownKnown: true });
		expect(hant).toEqual({ own: '繁體中文', english: 'Traditional Chinese', ownKnown: true });
		for (const name of ['own', 'english'] as const) expect(new Set([zh[name], hans[name], hant[name]]).size).toBe(3);
		expect(languageNames('de')).toEqual({ own: 'Deutsch', english: 'German', ownKnown: true });
	});
	it('comes in the fallback displayLocales gives a language the runtime has no data for, not in English', () => {
		// A runtime without Cantonese, as Chromium is: a locale list's 'yue' entries are passed over, as there.
		const Real = Intl.DisplayNames;
		vi.stubGlobal('Intl', { ...Intl, DisplayNames: class extends Real {
			constructor(locales: string | string[], options: Intl.DisplayNamesOptions) { super([locales].flat().filter((l) => !l.startsWith('yue')), options); }
		} });
		// Engines name it differently (Node 粵語, Chromium 廣東話): Hong Kong's name, whatever it is, in Han characters.
		const hongKong = new Real(['zh-Hant-HK'], { type: 'language' }).of('yue');
		expect(hongKong).toMatch(/^\p{Script=Han}+$/u);
		expect(languageNames('yue')).toEqual({ own: hongKong, english: 'Cantonese', ownKnown: true });
		expect(languageNames('de').own).toBe('Deutsch');
	});
	it('is English\'s, and said to be, where the runtime has no data for the language at all', () => {
		// A runtime without Albanian, as a browser may be: its own name falls back to English, which a label shouldn't
		// show as if it were Albanian's own ("阿尔巴尼亚语 · Albanian" "Albanian · Albanian" on a Chinese page).
		const Real = Intl.DisplayNames;
		vi.stubGlobal('Intl', { ...Intl, DisplayNames: class extends Real {
			constructor(locales: string | string[], options: Intl.DisplayNamesOptions) { super([locales].flat().filter((l) => !l.startsWith('sq')), options); }
		} });
		expect(languageNames('sq')).toEqual({ own: 'Albanian', english: 'Albanian', ownKnown: false });
		// English's own name is English's, known, though it is the same as its English one.
		expect(languageNames('en')).toEqual({ own: 'English', english: 'English', ownKnown: true });
	});
});

describe('a spoken language\'s own name', () => {
	it('is the table\'s for Mandarin, and languageNames\' for the rest', () => {
		// 普通话 "Putonghua", Mandarin's name in simplified Chinese; the site is in English.
		expect(spokenNames('zh')).toEqual({ own: '普通话', english: 'Mandarin', site: 'Mandarin', ownKnown: true, ownLang: 'zh-Hans' });
		expect(spokenNames('ja')).toEqual({ ...languageNames('ja'), site: 'Japanese', ownLang: 'ja' });
	});
	it('is the table\'s for Norwegian and Icelandic, with a capital as the others have', () => {
		// Norsk "Norwegian", not norsk bokmål; Íslenska "Icelandic", which Chromium's Intl gave as "Icelandic"
		expect(spokenNames('nb')).toEqual({ own: 'Norsk', english: 'Norwegian', site: 'Norwegian', ownKnown: true, ownLang: 'nb' });
		expect(spokenNames('is')).toEqual({ own: 'Íslenska', english: 'Icelandic', site: 'Icelandic', ownKnown: true, ownLang: 'is' });
	});
	it('is known where the table gives it, and else where the runtime does', () => {
		const Real = Intl.DisplayNames;
		vi.stubGlobal('Intl', { ...Intl, DisplayNames: class extends Real {
			constructor(locales: string | string[], options: Intl.DisplayNamesOptions) { super([locales].flat().filter((l) => !/^(zh|ja)/.test(l)), options); }
		} });
		expect(spokenNames('zh')).toMatchObject({ own: '普通话', ownKnown: true });
		expect(spokenNames('ja')).toMatchObject({ own: 'Japanese', ownKnown: false });
	});
});

/** The two modules afresh, for a browser that prefers `languages` and keeps `kept`. */
async function viewer(languages: string[], kept: Record<string, string> = {}) {
	vi.resetModules();
	vi.stubGlobal('navigator', { languages, language: languages[0] });
	vi.stubGlobal('localStorage', { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => { kept[k] = v; }, removeItem: (k: string) => { delete kept[k]; } });
	const { LANGUAGES, displayLocales, setDisplayLocale } = await import('./languages');
	return { ...(await import('./native-language.svelte.ts')), ...(await import('./picked.svelte.ts')), LANGUAGES, displayLocales, setDisplayLocale };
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
	it('follows the first of the browser\'s tags for the language that says its script', async () => {
		const both = await viewer(['zh', 'zh-TW']);
		expect(both.browserTag('zh')).toBe('zh-TW');
		expect(both.readerScript()).toBe('Hant');
		expect((await viewer(['zh-CN', 'zh-TW'])).readerScript()).toBe('Hans');   // the first that names a script wins
		const bare = await viewer(['en-US', 'zh'], { 'native-language': 'zh' });
		expect(bare.browserTag('zh')).toBe('zh');
		expect(bare.readerScript()).toBe('Hans');
	});
	it('is the viewer\'s choice once they make one, whoever they are', async () => {
		expect((await viewer(['zh-CN'], { chineseScript: 'Hant' })).readerScript()).toBe('Hant');
		expect((await viewer(['en-US'], { chineseScript: 'Hant' })).readerScript()).toBe('Hant');
		const v = await viewer(['zh-TW']);
		v.setChineseScript('Hans');
		expect(v.readerScript()).toBe('Hans');
	});
	it('is forgotten with the language when the viewer follows the browser again', async () => {
		const kept: Record<string, string> = { 'native-language': 'zh', chineseScript: 'Hant' };
		const v = await viewer(['zh-CN'], kept);
		expect(v.readerScript()).toBe('Hant');
		v.resetNativeLanguage();
		expect(v.chosenChineseScript()).toBeUndefined();
		expect(v.readerScript()).toBe('Hans');
		expect(kept).toEqual({});
	});
	it.each([
		['Chinese', 'zh', undefined], ['Cantonese', 'yue', undefined], ['Chinese from the browser', null, undefined], ['German', 'de', 'Hant'],
	] as const)('is forgotten when a viewer whose language is %s follows the browser again only if that language is written in either script', async (_, native, left) => {
		const kept: Record<string, string> = { ...(native && { 'native-language': native }), chineseScript: 'Hant' };
		const v = await viewer(['zh-CN'], kept);
		expect(v.nativeChosen()).toBe(true);   // /you offers to follow the browser
		v.resetNativeLanguage();
		expect(kept).toEqual(left ? { chineseScript: left } : {});
		expect(v.chosenChineseScript()).toBe(left);
		// The German viewer now reads Chinese, their browser's, in the script they kept: offered to follow it again.
		expect(v.nativeChosen()).toBe(!!left);
	});
	it('is offered on /you as two Chinese and Taiwan\'s, Cantonese once, and chosen with the language', async () => {
		const kept: Record<string, string> = {};
		const v = await viewer(['zh-TW'], kept), options = v.nativeOptions(), values = options.map((o) => o.value);
		// Together, the one the browser's tag reads first (zh-TW: traditional, in Taiwan's words), then the other in its
		// script, then simplified.
		expect(values.filter((value) => value.startsWith('zh'))).toEqual(['zh-Hant-TW', 'zh-Hant', 'zh-Hans']);
		expect(values.indexOf('zh-Hans')).toBe(values.indexOf('zh-Hant-TW') + 2);
		expect(values.filter((value) => value === 'yue')).toHaveLength(1);
		expect(options).toHaveLength(v.LANGUAGES.length + 2);
		expect(options.find((o) => o.value === 'zh-Hant')).toMatchObject({ code: 'zh', script: 'Hant', site: 'Traditional Chinese', english: 'Traditional Chinese' });
		expect(v.nativeOption()).toBe('zh-Hant-TW');   // from the browser's tag, before anything is kept
		expect(kept).toEqual({});
		v.chooseNative(options.find((o) => o.value === 'zh-Hans')!);
		expect(v.nativeOption()).toBe('zh-Hans');
		expect(kept).toEqual({ 'native-language': 'zh', chineseScript: 'Hans', 'native-region': 'none' });
		v.chooseNative(options.find((o) => o.value === 'yue')!);   // a language without catalogues leaves the script alone
		expect(v.nativeOption()).toBe('yue');
		expect(kept).toEqual({ 'native-language': 'yue', chineseScript: 'Hans', 'native-region': 'none' });
	});
	it('is offered on /you with the two Chinese in the order of a browser that names no script', async () => {
		const values = (await viewer(['en-US'])).nativeOptions().map((o) => o.value);
		expect(values.indexOf('zh-Hant')).toBe(values.indexOf('zh-Hans') + 1);
	});
	it.each(['en', 'de', 'zh-Hans', 'ja'])('is offered on /you by name in the site\'s language, %s, a language\'s scripts together', async (locale) => {
		const v = await viewer(['en-US']);
		v.setDisplayLocale(locale);
		const options = v.nativeOptions(), at = (value: string) => options.findIndex((o) => o.value === value);
		// Each option is named in the site's language first, and the list runs in that language's order, Chinese's three
		// options standing as one where Chinese's name would be.
		const names = options.filter((o) => !o.script).map((o) => o.site);
		expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, v.displayLocales())));
		expect(at('zh-Hant')).toBe(at('zh-Hans') + 1);
		expect(at('zh-Hant-TW')).toBe(at('zh-Hant') + 1);
		const before = options[at('zh-Hans') - 1], after = options[at('zh-Hant-TW') + 1], chinese = new Intl.DisplayNames(locale, { type: 'language' }).of('zh')!;
		expect(before.site.localeCompare(chinese, v.displayLocales())).toBeLessThanOrEqual(0);
		expect(after.site.localeCompare(chinese, v.displayLocales())).toBeGreaterThanOrEqual(0);
		expect(options.find((o) => o.value === 'de')!.site).toBe(new Intl.DisplayNames(locale, { type: 'language' }).of('de'));
	});
	it('is offered on /you in the site\'s order, not English\'s', async () => {
		const v = await viewer(['en-US']), order = () => v.nativeOptions().map((o) => o.value);
		expect(order().indexOf('en')).toBeLessThan(order().indexOf('de'));   // English, German
		v.setDisplayLocale('de');
		expect(order().indexOf('de')).toBeLessThan(order().indexOf('en'));   // Deutsch, Englisch
	});
	it.each([
		[['zh-TW', 'en-US'], ['zh-Hant-TW', 'zh-Hant', 'zh-Hans', 'en']], [['de', 'zh'], ['de', 'zh-Hans', 'zh-Hant', 'zh-Hant-TW']], [['en-GB', 'en-US'], ['en']],
	])('is offered on /you with a browser\'s languages first, in its order: %j', async (languages, first) => {
		const v = await viewer(languages), options = v.nativeOptions(), split = ownFirst(options, v.browserLanguages(), (o) => o.code);
		expect(split.first.map((o) => o.value)).toEqual(first);
		expect(split.rest).toHaveLength(options.length - first.length);
		expect(split.rest.some((o) => first.includes(o.value))).toBe(false);
	});
	it('puts the viewer\'s own language, then the browser\'s others, first in a list of translation languages', async () => {
		expect((await viewer(['en-US', 'zh-TW', 'fr'], { 'native-language': 'de' })).ownLanguages()).toEqual(['de', 'en', 'zh', 'fr']);
		const v = await viewer(['xx', 'ja-JP']);   // a language glosses can't be written in is still the browser's
		expect(v.ownLanguages()).toEqual(['ja', 'xx']);
		v.setNativeLanguage('ko');
		expect(v.ownLanguages()[0]).toBe('ko');
	});
	it.each([
		[['zh-TW'], {}, '普通話'], [['yue-HK'], {}, '普通話'], [['en-US'], { chineseScript: 'Hant' }, '普通話'],
		[['zh-CN'], {}, '普通话'], [['en-US'], {}, '普通话'], [['zh-TW'], { chineseScript: 'Hans' }, '普通话'],
	] as const)('names Mandarin in it for a browser that prefers %j and keeps %j', async (languages, kept, own) => {
		// 普通話 and 普通话 "Putonghua": the table's name for Mandarin in the catalogue of the script the viewer reads Chinese in.
		const v = await viewer([...languages], { ...kept });
		expect(v.spokenNames('zh').own).toBe(own);
		expect(v.spokenNames('ja').own).toBe('日本語');
	});
	it.each([
		[['zh-TW'], {}, 'zh-Hant'], [['en-US'], { chineseScript: 'Hant' }, 'zh-Hant'], [['zh-CN'], {}, 'zh-Hans'], [['en-US'], {}, 'zh-Hans'],
	] as const)('tags Mandarin\'s own name with the script it is written in for a browser that prefers %j and keeps %j', async (languages, kept, tag) => {
		// The home strip's lang attribute: a bare 'zh' would draw 普通話 "Putonghua" with simplified glyph shapes.
		const v = await viewer([...languages], { ...kept });
		expect(v.spokenNames('zh').ownLang).toBe(tag);
		expect(v.spokenNames('yue').ownLang).toBe('yue-Hant'); // Intl's own name for Cantonese is traditional
		expect(v.spokenNames('ja').ownLang).toBe('ja');
	});
	it('joins the Latin choice in what the player reads in', async () => {
		expect((await viewer(['zh-TW'])).scriptsRead()).toEqual(['Latn', 'Hant']);
		expect((await viewer(['en-US'])).scriptsRead()).toEqual(['Latn']);
		expect((await viewer(['en-US'], { latinScript: 'false' })).scriptsRead()).toEqual([]);
	});
});

describe('the script a film\'s spoken Chinese line is drawn in', () => {
	it.each([[['zh-TW'], 'Hant'], [['zh-CN'], 'Hans'], [['yue-HK'], 'Hant'], [['yue-Hans'], 'Hans'], [['en-US'], null]] as const)(
		'is the reader\'s script for a browser that prefers %j until the viewer chooses one', async (languages, script) => {
			const v = await viewer([...languages]);
			expect(v.spokenLineScript()).toBe(script);
			expect(v.spokenLineScript()).toBe(v.readerScript());
		});
	it('is the script a browser kept from before there were two, chosen for everything Chinese', async () => {
		expect((await viewer(['en-US'], { chineseScript: 'Hant' })).spokenLineScript()).toBe('Hant');
		expect((await viewer(['zh-CN'], { chineseScript: 'Hant' })).spokenLineScript()).toBe('Hant');
		expect((await viewer(['zh-TW'], { chineseScript: 'Hans' })).spokenScriptsRead()).toEqual(['Latn', 'Hans']);
	});
	it('is the viewer\'s choice once they make one, and leaves the reader\'s script alone', async () => {
		const v = await viewer(['zh-CN']);
		v.setSpokenChineseScript('Hant');
		expect(v.spokenLineScript()).toBe('Hant');
		expect(v.readerScript()).toBe('Hans');
		expect(v.scriptsRead()).toEqual(['Latn', 'Hans']);
		expect(v.spokenScriptsRead()).toEqual(['Latn', 'Hant']);
		const kept = await viewer(['en-US'], { chineseScript: 'Hans', spokenChineseScript: 'Hant' });
		expect([kept.readerScript(), kept.spokenLineScript()]).toEqual(['Hans', 'Hant']);
	});
	it('is read with the Latin choice, and is none for a viewer who reads no Chinese and chose none', async () => {
		expect((await viewer(['en-US'])).spokenScriptsRead()).toEqual(['Latn']);
		expect((await viewer(['en-US'], { latinScript: 'false' })).spokenScriptsRead()).toEqual([]);
		expect((await viewer(['en-US'], { latinScript: 'false', spokenChineseScript: 'Hant' })).spokenScriptsRead()).toEqual(['Hant']);
	});
	it('is kept when the viewer follows the browser again', async () => {
		const kept: Record<string, string> = { 'native-language': 'zh', chineseScript: 'Hans', spokenChineseScript: 'Hant' };
		const v = await viewer(['zh-CN'], kept);
		v.resetNativeLanguage();
		expect(kept).toEqual({ spokenChineseScript: 'Hant' });
		expect(v.chosenSpokenChineseScript()).toBe('Hant');
		expect(v.readerScript()).toBe('Hans');
		expect(v.spokenLineScript()).toBe('Hant');
	});
});

describe('the region a viewer reads their language\'s words in', () => {
	it.each([
		[['zh-TW'], 'TW'], [['zh', 'zh-TW'], 'TW'],
		[['zh-HK'], undefined], [['zh-CN'], undefined], [['en-US', 'zh-TW'], undefined], // the last reads English
	])('is the region of a browser that prefers %j', async (languages, region) => {
		expect((await viewer(languages)).readerRegion()).toBe(region);
	});
	it('is read from the one tag browserTag picks, by decision: a later tag\'s region is not looked for', async () => {
		const v = await viewer(['zh-Hant', 'zh-TW']);
		expect(v.browserTag('zh')).toBe('zh-Hant');
		expect(v.readerRegion()).toBeUndefined();
	});
	// The three states kept under native-region (a region, none, nothing), with the script each browser reads by, for a
	// viewer whose language is Chinese from the browser: the region counts only where they read its script.
	it.each([
		['zh-TW', undefined, undefined, 'TW', 'zh-Hant-TW'],
		['zh-TW', 'none', undefined, undefined, 'zh-Hant'],
		['zh-TW', undefined, 'Hans', undefined, 'zh-Hans'],
		['zh-CN', undefined, undefined, undefined, 'zh-Hans'],
		['zh-CN', 'TW', undefined, undefined, 'zh-Hans'],   // reads simplified
		['zh-CN', 'TW', 'Hant', 'TW', 'zh-Hant-TW'],
		['zh-HK', undefined, undefined, undefined, 'zh-Hant'],
		['zh-TW', 'XX', undefined, 'TW', 'zh-Hant-TW'],   // junk reads as nothing kept
	] as const)('is, for a %s browser keeping region %s and script %s, %s, the profile showing %s', async (browser, region, script, read, option) => {
		const v = await viewer([browser], { ...(region && { 'native-region': region }), ...(script && { chineseScript: script }) });
		expect(v.nativeLanguage.code).toBe('zh');
		expect(v.readerRegion()).toBe(read);
		expect(v.nativeOption()).toBe(option);
	});
	it('reads junk as nothing kept', async () => {
		expect((await viewer(['zh-TW'], { 'native-region': 'XX' })).chosenRegion()).toBeUndefined();
		expect((await viewer(['zh-TW'], { 'native-region': 'tw' })).chosenRegion()).toBeUndefined();
		expect((await viewer(['zh-TW'], { 'native-region': '' })).chosenRegion()).toBeUndefined();
		expect((await viewer(['zh-TW'], { 'native-region': 'none' })).chosenRegion()).toBeNull();
		expect((await viewer(['zh-TW'], { 'native-region': 'TW' })).chosenRegion()).toBe('TW');
	});
	it('is none for a viewer whose language has no regions, whatever is kept', async () => {
		expect((await viewer(['en-US'], { 'native-region': 'TW' })).readerRegion()).toBeUndefined();
		expect((await viewer(['zh-TW'], { 'native-language': 'en', 'native-region': 'TW' })).readerRegion()).toBeUndefined();
	});
	it('follows the reader\'s script: dropped while it is simplified, back when traditional, kept or from the browser', async () => {
		const browser = await viewer(['zh-TW']);
		browser.setChineseScript('Hans');   // the player's switch on a film in another language
		expect([browser.readerRegion(), browser.nativeOption()]).toEqual([undefined, 'zh-Hans']);
		browser.setChineseScript('Hant');
		expect([browser.readerRegion(), browser.nativeOption()]).toEqual(['TW', 'zh-Hant-TW']);
		const kept: Record<string, string> = { 'native-language': 'zh', chineseScript: 'Hant', 'native-region': 'TW' };
		const chosen = await viewer(['zh-CN'], kept);
		expect(chosen.readerRegion()).toBe('TW');
		chosen.setChineseScript('Hans');
		expect(chosen.readerRegion()).toBeUndefined();
		chosen.setChineseScript('Hant');
		expect(chosen.readerRegion()).toBe('TW');
		expect(kept['native-region']).toBe('TW');
	});
	it('is offered on /you as a third Chinese, after the two scripts, named by Intl', async () => {
		const v = await viewer(['en-US']), options = v.nativeOptions(), values = options.map((o) => o.value);
		expect(values.filter((value) => value.startsWith('zh'))).toEqual(['zh-Hans', 'zh-Hant', 'zh-Hant-TW']);
		expect(values.indexOf('zh-Hant-TW')).toBe(values.indexOf('zh-Hans') + 2);
		expect(options).toHaveLength(v.LANGUAGES.length + 2);
		// Intl's names for the tag, in Node as in Chromium: 中文（繁體，台灣） "Chinese (Traditional, Taiwan)".
		expect(options.find((o) => o.value === 'zh-Hant-TW')).toEqual({ value: 'zh-Hant-TW', code: 'zh', script: 'Hant', region: 'TW',
			site: 'Chinese (Traditional, Taiwan)', own: '中文（繁體，台灣）', english: 'Chinese (Traditional, Taiwan)', ownKnown: true });
		expect(options.find((o) => o.value === 'zh-Hant')!.region).toBeUndefined();
	});
	it.each([
		[['zh-TW'], ['zh-Hant-TW', 'zh-Hant', 'zh-Hans']], [['zh-HK'], ['zh-Hant', 'zh-Hant-TW', 'zh-Hans']],
		[['zh-CN'], ['zh-Hans', 'zh-Hant', 'zh-Hant-TW']], [['en-US'], ['zh-Hans', 'zh-Hant', 'zh-Hant-TW']],
	])('is offered on /you to a browser that prefers %j with the one its tag reads first, then the others in its script, then the rest', async (languages, chinese) => {
		const v = await viewer(languages), values = v.nativeOptions().map((o) => o.value), at = values.indexOf(chinese[0]);
		expect(values.slice(at, at + 3)).toEqual(chinese);
	});
	it('is chosen on /you with its script, and none with a script alone; another language leaves it', async () => {
		const kept: Record<string, string> = {};
		const v = await viewer(['zh-CN'], kept), option = (value: string) => v.nativeOptions().find((o) => o.value === value)!;
		v.chooseNative(option('zh-Hant-TW'));
		expect(kept).toEqual({ 'native-language': 'zh', chineseScript: 'Hant', 'native-region': 'TW' });
		expect([v.chosenRegion(), v.readerRegion(), v.nativeOption()]).toEqual(['TW', 'TW', 'zh-Hant-TW']);
		v.chooseNative(option('de'));
		expect(kept).toEqual({ 'native-language': 'de', chineseScript: 'Hant', 'native-region': 'TW' });
		expect(v.readerRegion()).toBeUndefined();
		v.setNativeLanguage('zh');   // back to Chinese: the kept region is in force again
		expect(v.readerRegion()).toBe('TW');
		v.chooseNative(option('zh-Hant'));
		expect(kept).toEqual({ 'native-language': 'zh', chineseScript: 'Hant', 'native-region': 'none' });
		expect([v.chosenRegion(), v.readerRegion(), v.nativeOption()]).toEqual([null, undefined, 'zh-Hant']);
		v.chooseNative(option('zh-Hans'));
		expect(kept['native-region']).toBe('none');
	});
	it('chosen as none keeps a Taiwan browser\'s Chinese without it', async () => {
		const kept: Record<string, string> = {};
		const v = await viewer(['zh-TW'], kept);
		v.chooseNative(v.nativeOptions().find((o) => o.value === 'zh-Hant')!);
		expect(kept).toEqual({ 'native-language': 'zh', chineseScript: 'Hant', 'native-region': 'none' });
		expect([v.readerRegion(), v.nativeOption()]).toEqual([undefined, 'zh-Hant']);
	});
	it('is a choice /you offers to forget, and is forgotten with Chinese when the viewer follows the browser again', async () => {
		for (const region of ['TW', 'none']) {
			const kept: Record<string, string> = { 'native-region': region };
			const v = await viewer(['zh-TW'], kept);
			expect(v.nativeChosen()).toBe(true);
			v.resetNativeLanguage();
			expect(kept).toEqual({});
			expect(v.chosenRegion()).toBeUndefined();
			expect(v.nativeChosen()).toBe(false);
			expect(v.readerRegion()).toBe('TW');   // the browser's again
		}
		expect((await viewer(['en-US'], { 'native-region': 'TW' })).nativeChosen()).toBe(false);   // not for a language without regions
	});
	it('is kept when a viewer whose language has no regions follows the browser again', async () => {
		const kept: Record<string, string> = { 'native-language': 'en', 'native-region': 'none' };
		const v = await viewer(['zh-TW'], kept);
		v.resetNativeLanguage();
		expect(kept).toEqual({ 'native-region': 'none' });
		expect(v.readerRegion()).toBeUndefined();
		expect(v.nativeChosen()).toBe(true);   // Chinese, the browser's, without Taiwan's words: offered to follow it again
	});
});
