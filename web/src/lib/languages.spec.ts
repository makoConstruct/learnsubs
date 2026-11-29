import { readdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import registry from '../../../learnsubs/langs/languages.json' with { type: 'json' };
import table from './spoken-names.json' with { type: 'json' };
import site from './i18n/messages/en/site.json' with { type: 'json' };
import { LANGUAGES, READING_AIDS, SPOKEN, catalogueOf, isChinese, isRegion, isRtl, hasLlmAids, fitsAsTranslation, isTranslationLanguage, langTag, languageFromName, languageName, languageNames, normalizeLanguage, parseTranslationTag, readerScriptOf,
	regionOfTag, sameTranslation, scriptFont, scriptLabel, scriptOfTag, setDisplayLocale, spokenList, spokenName, timedByAligner, transcriberOf, translationKey, translationTag } from './languages';

const english: Record<string, string> = site;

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

	it('takes subtitles as a translation only in a language a translation can be in, and not the spoken one', () => {
		expect([fitsAsTranslation('en', 'en'), fitsAsTranslation('eng', 'en')]).toEqual([false, false]); // an English film's own English track
		expect(fitsAsTranslation('yue', 'yue')).toBe(false); // a Cantonese film's track read as written Cantonese
		expect(fitsAsTranslation('zh', 'yue')).toBe(true);   // its written-Chinese track
		expect(fitsAsTranslation('yue', 'zh')).toBe(true);   // written Cantonese beside Mandarin speech
		expect(fitsAsTranslation('xx', 'ja')).toBe(false);   // no language a translation can be in
		expect(fitsAsTranslation('de', 'ja')).toBe(true);
		// A regional tag: the spoken language as a region's is the same language, and a translation is named by its bare
		// code (the Get page sends one: subtitleLanguage normalises, and its list holds LANGUAGES), so a regional one isn't.
		expect([fitsAsTranslation('pt-BR', 'pt'), fitsAsTranslation('pt', 'pt-BR')]).toEqual([false, false]);
		expect([fitsAsTranslation('zh', 'zh-TW'), fitsAsTranslation('zh-TW', 'zh'), fitsAsTranslation('zh-TW', 'yue')]).toEqual([false, false, false]);
		expect(fitsAsTranslation('yue', 'zh-TW')).toBe(true);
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

	it('counts only the aids an LLM writes, and names Scribe and Qwen where a record does', () => {
		// Japanese, Chinese, Cantonese and Korean have aids too: their tokenizer or the aligner writes them, at no cost
		expect(SPOKEN.filter(hasLlmAids).sort()).toEqual(['ar', 'fa', 'he', 'hi', 'ru', 'uk', 'ur']);
		expect(SPOKEN.filter((code) => transcriberOf(code) !== 'microsoft/mai-transcribe-2').sort()).toEqual(['fa', 'mi', 'yue']);
		expect(hasLlmAids('xx')).toBe(false);
		expect(transcriberOf('xx')).toBe('microsoft/mai-transcribe-2');
	});

	it('says whose times a transcript keeps: the aligner\'s for Cantonese, the transcriber\'s for the rest', () => {
		expect(transcriberOf('yue')).toBe('qwen/qwen3-asr-1.7b');
		expect(timedByAligner('yue')).toBe(true);
		for (const code of ['zh', 'ja', 'xx']) expect(timedByAligner(code), code).toBe(false);
		expect(SPOKEN.filter(timedByAligner)).toEqual(['yue']);
	});
});

describe('a spoken language\'s record', () => {
	it('is the one place its facts are written: no list mirrors the records', () => {
		expect('transcribers' in registry).toBe(false);
		expect('llmAids' in registry).toBe(false);
		const withRecord = Object.entries(registry.languages).filter(([, l]) => 'spoken' in l).map(([code]) => code);
		expect([...SPOKEN].sort()).toEqual(withRecord.sort());
	});

	it('has a label in the catalogue for each of its reading aids, drawn in a way the player knows', () => {
		// Readings.svelte asks for site.reading.<id>, a key built from the record: nothing else would notice one missing
		const aids = Object.entries(registry.languages as Record<string, { spoken?: { aids?: Record<string, { id: string; draw?: string }> } }>)
			.flatMap(([code, l]) => Object.entries(l.spoken?.aids ?? {}).map(([where, aid]) => ({ code, where, ...aid })));
		expect(aids.length).toBeGreaterThan(10);
		for (const aid of aids) {
			expect(english[`site.reading.${aid.id}`], `${aid.code} ${aid.where}`).toBeTruthy();
			if (aid.where === 'above') expect(['ruby', 'inline'], `${aid.code} above`).toContain(aid.draw);
			else expect(aid.draw, `${aid.code} below`).toBeUndefined();
		}
	});

	it('gives its reading aids and how each is drawn', () => {
		const stress = { id: 'stress', draw: 'inline' }, vowels = { id: 'vowels', draw: 'inline' };
		expect(READING_AIDS).toEqual({
			ja: { above: { id: 'furigana', draw: 'ruby' }, below: { id: 'romaji' } },
			zh: { above: { id: 'pinyin', draw: 'ruby' } },
			yue: { above: { id: 'jyutping', draw: 'ruby' } },
			ko: { below: { id: 'romanization' } },
			hi: { below: { id: 'romanization' } },
			ru: { above: stress }, uk: { above: stress },
			ar: { above: vowels, below: { id: 'transliteration' } },
			fa: { above: vowels, below: { id: 'transliteration' } },
			he: { above: vowels, below: { id: 'transliteration' } },
			ur: { below: { id: 'romanUrdu' } }
		});
	});
});

describe('fonts and tags for a Chinese script', () => {
	it('draws traditional Chinese in the traditional CJK variant', () => {
		expect(scriptFont('Noto Sans CJK JP', 'zh', 'Hant')).toBe('Noto Sans CJK TC');
		expect(scriptFont('Noto Sans CJK JP', 'zh')).toBe('Noto Sans CJK SC');
		expect(scriptFont('Noto Sans CJK JP', 'zh', 'Hans')).toBe('Noto Sans CJK SC');
		expect(scriptFont('Arial', 'zh', 'Hant')).toBe('Arial');
	});
	it('tags Chinese with the script drawn, and other languages\' scripts only where not their own', () => {
		expect(langTag('zh', 'Hant')).toBe('zh-Hant');
		expect(langTag('zh', 'Hans')).toBe('zh-Hans');
		expect(langTag('yue', 'Hant')).toBe('yue-Hant');
		expect(langTag('yue', 'Hans')).toBe('yue-Hans');
		expect(langTag('zh', null)).toBe('zh');
		expect(langTag('sr', 'Latn')).toBe('sr-Latn');
		expect(langTag('sr', 'Cyrl')).toBe('sr');
		expect(langTag('ja', undefined)).toBe('ja');
		expect(langTag('', 'Hant')).toBe('');
		expect(scriptFont('Noto Sans CJK JP', 'yue')).toBe('Noto Sans CJK TC');
		expect(scriptFont('Noto Sans CJK JP', 'yue', 'Hans')).toBe('Noto Sans CJK SC');
	});
});

describe('the site\'s catalogue for a reader', () => {
	it('is the one the registry gives the language for the reader\'s script, else the language\'s own', () => {
		expect(catalogueOf('zh', 'Hant')).toBe('zh-Hant');
		expect([catalogueOf('zh', 'Hans'), catalogueOf('zh'), catalogueOf('yue', 'Hant'), catalogueOf('de', 'Hant')]).toEqual(['zh', 'zh', 'yue', 'de']);
	});
});

describe('the Chinese script of a tag', () => {
	it('is its script subtag, else its region', () => {
		expect(['zh-Hans', 'zh-CN', 'zh_SG', 'cmn-Hans', 'zh-Hans-HK', 'yue-Hans'].map((t) => scriptOfTag(t))).toEqual(Array(6).fill('Hans'));
		expect(['zh-Hant', 'zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant-TW', 'zh-Hant-CN', 'yue-HK'].map((t) => scriptOfTag(t))).toEqual(Array(7).fill('Hant'));
		expect(['zh', 'yue', 'en-US', 'zh-yue', ''].map((t) => scriptOfTag(t))).toEqual(Array(5).fill(undefined));
	});
	it('gives a reader of Chinese their script until they choose one, and nobody else one', () => {
		expect(['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-HK'].map((t) => readerScriptOf('zh', t))).toEqual(Array(5).fill('Hant'));
		expect(['zh-CN', 'zh-SG', 'zh', undefined].map((t) => readerScriptOf('zh', t))).toEqual(Array(4).fill('Hans'));
		expect(['yue-HK', 'yue', 'yue-CN', undefined].map((t) => readerScriptOf('yue', t))).toEqual(Array(4).fill('Hant'));
		expect(readerScriptOf('yue', 'yue-Hans')).toBe('Hans');
		expect(readerScriptOf('en', 'en-US')).toBeNull();
		expect(readerScriptOf('ja', 'zh-TW')).toBeNull();
	});
	it('names a script in the site\'s language, first letter up', () => {
		expect(scriptLabel('Hant', 'en')).toBe('Traditional');
		expect(scriptLabel('Hans', 'en')).toBe('Simplified');
		// Other locales' names are ICU's, which can change within a Node release (CI installs the latest Node 26): the
		// rule is held, not the strings of one release ('繁體', 'Traditionnel', 'Tradicionalno kinesko pismo' in ICU 78).
		for (const locale of ['zh', 'zh-Hant', 'fr', 'de', 'ja', 'sr-Latn']) {
			const [first, ...rest] = new Intl.DisplayNames([locale], { type: 'script', fallback: 'none' }).of('Hant') ?? '';
			expect(scriptLabel('Hant', locale), locale).not.toBe('');
			expect(scriptLabel('Hant', locale), locale).toBe(first.toLocaleUpperCase(locale) + rest.join(''));
		}
	});
	it('isChinese is the languages written in either Han script', () => {
		expect(['zh', 'yue'].map(isChinese)).toEqual([true, true]);
		expect(['ja', 'sr', '', undefined, null].map(isChinese)).toEqual([false, false, false, false, false]);
	});
});

describe('a translation\'s region', () => {
	it('is read from a tag whose region is one of its language\'s', () => {
		expect(['zh-TW', 'zh-Hant-TW', 'zh_tw'].map(regionOfTag)).toEqual(['TW', 'TW', 'TW']);
		expect(['zh', 'zh-HK', 'zh-Hant', 'en-TW', 'yue-TW'].map(regionOfTag)).toEqual(Array(5).fill(undefined));
	});
	it('is read only before an extension or private use', () => {
		expect(['zh-x-tw', 'zh-u-nu-latn'].map(regionOfTag)).toEqual([undefined, undefined]);
		expect(['zh-TW', 'zh-Hant-TW', 'zh_tw', 'zh-TW-u-nu-latn'].map(regionOfTag)).toEqual(['TW', 'TW', 'TW', 'TW']);
	});
	it('names a region of a language, and reads its tag', () => {
		expect(isRegion('zh', 'TW')).toBe(true);
		for (const [l, r] of [['zh', 'HK'], ['de', 'TW'], ['yue', 'TW'], ['zh', 'tw'], ['zh', '']]) expect(isRegion(l, r)).toBe(false);
		expect(translationTag('zh', 'TW')).toBe('zh-TW');
		expect(translationTag('zh')).toBe('zh');
		expect(parseTranslationTag('zh-TW')).toEqual({ language: 'zh', region: 'TW' });
		expect(parseTranslationTag('de')).toEqual({ language: 'de' });
		for (const tag of ['zh-tw', 'zh-HK', 'de-TW', 'zh-Hant', 'zh-Hant-TW', 'xx', '', 'zh-']) expect(parseTranslationTag(tag)).toBeNull();
		expect(sameTranslation({ kind: 'gloss', language: 'zh' }, { kind: 'gloss', language: 'zh', region: null })).toBe(true);
		expect(sameTranslation({ kind: 'gloss', language: 'zh' }, { kind: 'gloss', language: 'zh', region: 'TW' })).toBe(false);
		expect(sameTranslation({ kind: 'gloss', language: 'zh', region: undefined }, { kind: 'gloss', language: 'zh' })).toBe(true);
		expect(sameTranslation({ kind: 'gloss', language: 'zh', region: 'TW' }, { kind: 'gloss', language: 'zh', region: 'TW' })).toBe(true);
		expect(sameTranslation({ kind: 'gloss', language: 'zh' }, { kind: 'subtitles', language: 'zh' })).toBe(false);
		expect(sameTranslation({ kind: 'gloss', language: 'zh' }, { kind: 'gloss', language: 'yue' })).toBe(false);
		expect(translationKey({ kind: 'subtitles', language: 'de' })).toBe('subtitles de');
		expect(translationKey({ kind: 'gloss', language: 'zh', region: 'TW' })).toBe('gloss zh-TW');
		expect(languageName('zh', 'TW')).not.toBe(languageName('zh'));
		expect(languageName('zh', 'TW')).toBe('Chinese (Taiwan)');
	});
});

describe('what a track may call Cantonese', () => {
	it('is "Cantonese" in both scripts, formal and everyday, and its English name', () => {
		// 粤语 and 粵語 "Cantonese" (simplified, traditional); 廣東話 and 广东话 "Guangdong speech"
		for (const name of ['粤语', '粵語', '廣東話', '广东话', 'cantonese']) expect(languageNames('yue'), name).toContain(name);
	});
	it('reads those names as Cantonese before Chinese, and Mandarin as Chinese still', () => {
		expect(languageFromName('广东话')).toBe('yue');
		expect(languageFromName('中文(粤语)')).toBe('yue'); // "Chinese (Cantonese)": yue's names are tried before zh's
		expect(languageFromName('国语')).toBe('zh'); // "Mandarin"
	});
});

describe('a spoken language\'s name (spoken-names.json)', () => {
	const names: Record<string, { long: string; short: string }> = table.names.zh;
	/** The site's catalogues: the files of i18n/messages (en is a directory of files, not one). */
	const catalogueCodes = readdirSync(new URL('./i18n/messages/', import.meta.url), { withFileTypes: true })
		.filter((f) => f.isFile() && f.name.endsWith('.json')).map((f) => f.name.slice(0, -'.json'.length));
	afterEach(() => setDisplayLocale('en'));

	it('names Mandarin as a spoken language in the site\'s language', () => {
		expect(spokenName('zh')).toBe('Chinese (Mandarin)');
		expect(spokenName('zh', 'short')).toBe('Mandarin');
		// Chinesisch "Chinese"; 中文（普通话）"Chinese (Putonghua)" simplified, then traditional; mandarinski kineski
		// "Mandarin Chinese" in Latin, then Cyrillic; 'xx', a tag the table has no entry for, falls back to English.
		for (const [tag, long, short] of [['de', 'Chinesisch (Mandarin)', 'Mandarin'], ['zh-Hans', '中文（普通话）', '普通话'],
			['zh-Hant', '中文（普通話）', '普通話'], ['zh-Hant-HK', '中文（普通話）', '普通話'], ['yue-Hant', '中文 (普通話)', '普通話'], ['sr-Latn', 'mandarinski kineski', 'mandarinski kineski'],
			['sr', 'мандарински кинески', 'мандарински кинески'], ['xx', 'Chinese (Mandarin)', 'Mandarin']] as const) {
			setDisplayLocale(tag);
			expect(spokenName('zh'), tag).toBe(long);
			expect(spokenName('zh', 'short'), tag).toBe(short);
		}
	});
	it('names Norwegian as speech by the language, not by its written standard', () => {
		expect(languageName('nb')).toBe('Norwegian Bokmål');
		expect([spokenName('nb'), spokenName('nb', 'short')]).toEqual(['Norwegian', 'Norwegian']);
		// Norwegisch; norska; norsk in Norwegian itself
		for (const [tag, name] of [['de', 'Norwegisch'], ['sv', 'norska'], ['nb', 'norsk'], ['xx', 'Norwegian']] as const) {
			setDisplayLocale(tag);
			expect(spokenName('nb'), tag).toBe(name);
		}
	});
	it('names every other spoken language as languageName does', () => {
		for (const code of SPOKEN.filter((c) => !Object.hasOwn(table.names, c))) expect(spokenName(code)).toBe(languageName(code));
		expect(spokenName('is')).toBe('Icelandic'); // the table's, as Intl's is
	});
	it('has both forms for every catalogue, and no comma in a name', () => {
		expect(catalogueCodes.length).toBeGreaterThan(70);
		for (const spoken of Object.keys(table.names) as (keyof typeof table.names)[]) for (const code of [...catalogueCodes, 'en', 'sr-Latn']) {
			const entry = (table.names[spoken] as typeof names)[code];
			expect(entry?.long, `${spoken} in ${code}`).toBeTruthy(); expect(entry?.short, `${spoken} in ${code}`).toBeTruthy();
			expect(/[,،，]/.test(entry.long + entry.short), `${spoken} in ${code}`).toBe(false);
		}
	});
	it('lists spoken languages by their short names', () => {
		expect(spokenList(['zh', 'yue', 'ja'], 'disjunction')).toBe('Cantonese, Japanese, or Mandarin');
	});
});
