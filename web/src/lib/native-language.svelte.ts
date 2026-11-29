/** The viewer's languages, as BCP 47 primary subtags ('en', 'ja', …), set on /you and kept in this browser.
 * - native: what translations and glosses are written in. Until they choose, the first of the browser's preferred
 *   languages (Accept-Language / navigator.languages) that glosses can be written in.
 * - the region whose words they read it in ('TW'), for a language with regions (languages.json `regions`: Chinese), or
 *   none; until they choose, their browser's tag's (readerRegion).
 * - learning: the language they're learning, or null for none in particular (the default). */
import { chosenChineseScript, chosenSpokenChineseScript, latinScript, setChineseScript } from './picked.svelte.ts';
import { convert, secondScript } from './scripts';
import { LANGUAGES, catalogueOf, displayLocales, info, isChinese, isRegion, isTranslationLanguage, langTag, languageName, normalizeLanguage, readerScriptOf, regionOfTag, scriptOfTag, spokenName, spokenNameIn } from './languages';
import { HAN_SCRIPTS, type HanScript } from './learnsub/v3';

const NATIVE = 'native-language', LEARNING = 'learning-language', REGION = 'native-region', NO_REGION = 'none';

/** The browser's preferred language tags as it gives them ('zh-TW', 'en-US'), most preferred first. */
const browserTags = (): readonly string[] =>
	(typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language]).filter(Boolean);
/** The browser's preferred languages, most preferred first, as primary subtags without repeats. */
export const browserLanguages = (): string[] => [...new Set(browserTags().map(normalizeLanguage))];
/** The browser's tag for language `code` that says its script or region ('zh-TW' for 'zh'): the first of its tags for
 * the language that does (languages.ts scriptOfTag), else the first for the language. A browser sending
 * ['zh', 'zh-TW'] reads Chinese in traditional, which the bare 'zh' it prefers says nothing against. */
export const browserTag = (code: string): string | undefined => {
	const tags = browserTags().filter((tag) => normalizeLanguage(tag) === code);
	return tags.find((tag) => scriptOfTag(tag)) ?? tags[0];
};
const fromBrowser = () => browserLanguages().find(isTranslationLanguage) ?? 'en';
/** The languages a list of translation languages ("Translated into") puts first (language-order.ts): the viewer's own,
 * then the browser's others in the browser's order, which ownFirst keeps. Reactive through nativeLanguage. */
export const ownLanguages = (): string[] => [...new Set([nativeLanguage.code, ...browserLanguages()])];

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null) => {
	try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* private window */ }
};
const stored = read(NATIVE), storedLearning = read(LEARNING);
export const nativeLanguage: { code: string; chosen: boolean } = $state({
	code: stored && isTranslationLanguage(stored) ? stored : fromBrowser(),
	chosen: !!stored && isTranslationLanguage(stored)
});
export const learningLanguage: { code: string | null } = $state({ code: storedLearning || null });
/** What is kept under native-region: a region of some language (isRegion: 'TW'), or `none`; anything else is nothing. */
const keptRegion = (value: string | null): string | null | undefined =>
	value === NO_REGION ? null : value && LANGUAGES.some((code) => isRegion(code, value)) ? value : undefined;
const regionChoice: { kept: string | null | undefined } = $state({ kept: keptRegion(read(REGION)) });
/** The region whose words the viewer chose to read their language in ('TW'), null where they chose their language
 * without one (an option of a script on /you), undefined where they chose neither and the browser's tag decides
 * (readerRegion). Kept apart from the language: a viewer who picks another language and comes back has it again. */
export const chosenRegion = () => regionChoice.kept;
/** Keep a region, `null` for none, `undefined` to forget the choice and follow the browser. */
export function setRegion(code: string | null | undefined) {
	regionChoice.kept = code;
	write(REGION, code === undefined ? null : code ?? NO_REGION);
}

export function setNativeLanguage(code: string) {
	nativeLanguage.code = code;
	nativeLanguage.chosen = true;
	write(NATIVE, code);
}

/** Whether the viewer chose their language, or, for one written in either Han script (Chinese, Cantonese: languages.ts
 * isChinese), the script they read it in, or, for one with regions, a region or none (chosenRegion): what
 * resetNativeLanguage forgets. */
export const nativeChosen = () => nativeLanguage.chosen || (isChinese(nativeLanguage.code) && !!chosenChineseScript())
	|| (!!info(nativeLanguage.code)?.regions && chosenRegion() !== undefined);

/** Forget the choice and follow the browser again; for a viewer whose language is written in either Han script, forget
 * the script they chose with it, and for one whose language has regions, the region. Another viewer keeps the script
 * they read Chinese films in, and the region. The script a film's spoken Chinese line is drawn in (picked.svelte.ts
 * chosenSpokenChineseScript) is no part of their language, and stays. */
export function resetNativeLanguage() {
	const left = nativeLanguage.code;
	nativeLanguage.code = fromBrowser();
	nativeLanguage.chosen = false;
	write(NATIVE, null);
	if (isChinese(left)) setChineseScript(null);
	if (info(left)?.regions) setRegion(undefined);
}

export function setLearningLanguage(code: string | null) {
	learningLanguage.code = code;
	write(LEARNING, code);
}

/** The script the viewer reads Chinese in, the reader's (the site's catalogue, Chinese translations and the glosses
 * under spoken words; a film's spoken line follows spokenLineScript): the one they chose (picked.svelte.ts
 * chosenChineseScript), else the one their language and their browser's tag for it give (languages.ts readerScriptOf:
 * for a Taiwan, Hong Kong or Macau Chinese reader traditional, for other Chinese readers simplified, for Cantonese
 * traditional unless the tag says Hans), and null for a viewer who reads neither and hasn't chosen. Its reactive inputs are $state (the choice and nativeLanguage),
 * so what reads it follows either; the browser's tags are read as they are, as fromBrowser reads them. */
export const readerScript = (): HanScript | null =>
	chosenChineseScript() ?? readerScriptOf(nativeLanguage.code, browserTag(nativeLanguage.code));
/** The region whose words the viewer reads their language in ('TW'), else undefined: a gloss in that region's words is
 * shown them first (learnsub/versions.ts defaultTranslation). The one they chose (chosenRegion), none where they chose
 * none, else their browser's tag's for the language (languages.ts regionOfTag); in each case only a region of their
 * language (isRegion) whose script they read (readerScript), since a gloss in a region's words is written in its
 * script: a Taiwan reader who reads simplified characters reads the mainland gloss. So it is always the option /you
 * shows selected (nativeOption). It assumes a language read in a Han script: readerScript() is null for any other, so
 * a region given in languages.json to a language not written in one would never count here; and /you offers a region
 * only to a language with a catalogue per script (nativeOptions), so one given to any other could not be chosen there.
 * Reactive as readerScript is, through nativeLanguage, the choice and the script: the player's script switch changes
 * it. */
export const readerRegion = (): string | undefined => {
	const code = nativeLanguage.code, chosen = chosenRegion(), tag = browserTag(code);
	const region = chosen === undefined ? tag && regionOfTag(tag) : chosen ?? undefined;
	return region && isRegion(code, region) && info(code)!.regions![region].script === readerScript() ? region : undefined;
};
/** The script a film's spoken Chinese or Cantonese line is drawn in: the one the viewer chose for it (picked.svelte.ts
 * chosenSpokenChineseScript, the player's switch on such a film), else the reader's (readerScript), so a viewer who
 * kept only the reader's script, or chose none, draws the spoken line as they did when the two were one. Reactive as
 * readerScript is. */
export const spokenLineScript = (): HanScript | null => chosenSpokenChineseScript() ?? readerScript();

/** Latin where the viewer reads it (picked.svelte.ts latinScript), then `han` where there is one. */
const scriptsWith = (han: HanScript | null): string[] => [...(latinScript() ? ['Latn'] : []), ...(han ? [han] : [])];
/** The scripts the player reads translation words and the glosses under spoken words in, of those a text may be stored
 * in two of: 'Latn' when the viewer reads Latin, then readerScript when there is one (learnsub.ts inScript's `reader`). */
export const scriptsRead = (): string[] => scriptsWith(readerScript());
/** The scripts the player draws spoken words in (learnsub.ts inScript's `spoken`): as scriptsRead, with the spoken
 * line's Chinese script (spokenLineScript) in place of the reader's. */
export const spokenScriptsRead = (): string[] => scriptsWith(spokenLineScript());

/** A language's name in itself and in English, e.g. 'Deutsch' and 'German'; given a tag with a script, that tag's
 * ('繁體中文' and 'Traditional Chinese' for 'zh-Hant'). Where the runtime has no data for the language, its own name is
 * the English one, and `ownKnown` is false, so a label doesn't show English as the language's own ("Albanian" beside
 * 阿尔巴尼亚语 on a Chinese page); "English" is English's own name, known. */
export function languageNames(tag: string): { own: string; english: string; ownKnown: boolean } {
	// Where the runtime lacks the locale data asked for, DisplayNames falls back to its own default locale: a name is taken
	// only in the language asked for, or in the fallback displayLocales gives it (Hong Kong's traditional Chinese for
	// Cantonese, which Chromium has no data for), else English is.
	const names = (locales: string[]) => {
		try {
			const d = new Intl.DisplayNames(locales, { type: 'language', fallback: 'none' }), resolved = d.resolvedOptions().locale;
			return normalizeLanguage(resolved) === normalizeLanguage(locales[0]) || locales.slice(1).includes(resolved) ? d.of(tag) : undefined;
		} catch { return undefined; }
	};
	const english = names(['en']) ?? tag, known = names(displayLocales(tag)), stored = known ?? english;
	// A language with a second script names itself in the one the viewer reads (picked.svelte.ts latinScript).
	const second = latinScript() ? secondScript(normalizeLanguage(tag)) : undefined, own = second ? convert(second.by, stored).text : stored;
	return { own: own.charAt(0).toLocaleUpperCase(tag) + own.slice(1), english, ownKnown: known !== undefined };
}

/** A spoken language's names as the language a film's speech is in, all short: in itself, in English and in the site's
 * language ('普通话' "Putonghua", 'Mandarin' and 'Mandarin' for `zh`; languages.ts spokenName). Its own name is
 * spoken-names.json's entry for the catalogue the viewer would read the language in (catalogueOf with readerScript: a
 * reader of traditional Chinese gets 普通話, of simplified or of no Chinese 普通话), else its entry keyed by `code`; its
 * English name the entry keyed 'en'; else languageNames', and `ownKnown` as languageNames gives it (true where the
 * table gives the own name). `ownLang` is the tag the own name is written in, for its lang attribute: a Chinese
 * language's with the script it is in (languages.ts langTag: 'zh-Hant' for 普通話, which a bare 'zh' would draw with
 * simplified glyph shapes), the catalogue's where the table named it for one, else its record's; any other's code.
 * Reactive as readerScript is. */
export function spokenNames(code: string): { own: string; english: string; site: string; ownKnown: boolean; ownLang: string } {
	const names = languageNames(code), catalogue = catalogueOf(code, readerScript());
	const read = spokenNameIn(code, catalogue, 'short'), listed = read ?? spokenNameIn(code, code, 'short');
	// With a capital, as languageNames gives a language's own name: CLDR writes 'norsk' and 'íslenska' in lower case.
	const own = listed === undefined ? undefined : listed.charAt(0).toLocaleUpperCase(code) + listed.slice(1);
	const script = (read !== undefined && scriptOfTag(catalogue)) || info(code)?.script;
	return { own: own ?? names.own, english: spokenNameIn(code, 'en', 'short') ?? names.english, site: spokenName(code, 'short'),
		ownKnown: own !== undefined || names.ownKnown, ownLang: isChinese(code) ? langTag(code, script) : code };
}

/** The choices of the viewer's own language on /you: one for each language, but one for each of its scripts where it
 * has a catalogue for a script (languages.json `catalogues`: Chinese, as 'zh-Hans' and 'zh-Hant'), so that choosing
 * one chooses the script too (picked.svelte.ts setChineseScript), and after those one for each of its regions
 * (`regions`: 'zh-Hant-TW', the region's script, then the region), which chooses the region with its script. Each
 * named in the site's language (`site`: languageName of its tag, 'Traditional Chinese' for 'zh-Hant', 'Chinese
 * (Traditional, Taiwan)' for 'zh-Hant-TW') and by languageNames, in the site language's order of `site`, a language's
 * options together where the language's own site-language name would be: the one the browser's tag reads first
 * (nativeOption with nothing kept: 'zh-Hant-TW' for 'zh-TW', 'zh-Hant' for 'zh-HK', else 'zh-Hans'), then the others
 * in its script, then the rest, each in the order above (zh-TW: Taiwan's, traditional, simplified; zh-HK: traditional,
 * Taiwan's, simplified; zh-CN: simplified, traditional, Taiwan's). Regions are offered only to such a language: one
 * without a catalogue per script has one option and its regions none, so a region given to it could not be chosen
 * here (and readerRegion counts none for a language not written in a Han script). The page puts the browser's
 * languages first (language-order.ts ownFirst by `code`), which takes a language's options together. */
export function nativeOptions(): { value: string; code: string; script?: HanScript; region?: string; site: string; own: string; english: string; ownKnown: boolean }[] {
	return LANGUAGES.map((code) => ({ code, site: languageName(code) })).sort((a, b) => a.site.localeCompare(b.site, displayLocales()))
		.flatMap(({ code, site }) => {
			const l = info(code), scripts = l?.catalogues ? (l.scripts ?? []).filter((s): s is HanScript => HAN_SCRIPTS.includes(s as HanScript)) : [];
			if (!scripts.length) return [{ value: code, code, site, ...languageNames(code) }];
			const named = (value: string) => ({ value, site: languageName(value), ...languageNames(value) });
			const tag = browserTag(code), tagScript = readerScriptOf(code, tag), tagRegion = tag && regionOfTag(tag);
			const read = langTag(code, tagScript) + (tagRegion && l!.regions![tagRegion].script === tagScript ? `-${tagRegion}` : '');
			const rank = (o: { value: string; script: HanScript }) => o.value === read ? 0 : o.script === tagScript ? 1 : 2;
			return [
				...scripts.map((script) => ({ code, script, ...named(langTag(code, script)) })),
				...Object.entries(l!.regions ?? {}).filter(([, r]) => scripts.includes(r.script as HanScript))
					.map(([region, r]) => ({ code, script: r.script as HanScript, region, ...named(`${langTag(code, r.script)}-${region}`) }))
			].sort((a, b) => rank(a) - rank(b));
		});
}
/** The choice of nativeOptions the viewer's language is: for a language with a catalogue for a script, its option for
 * the region whose words they read (readerRegion) where there is one, else for the script they read (readerScript). */
export const nativeOption = () => {
	const code = nativeLanguage.code, region = readerRegion();
	return info(code)?.catalogues ? langTag(code, readerScript()) + (region ? `-${region}` : '') : code;
};
/** Choose an option of nativeOptions: its language, and its script where it has one; a region's option its region, and
 * a script's option of a language with regions none (chosenRegion null), so that a Taiwan browser's viewer who chooses
 * 繁體中文 "Traditional Chinese" reads the mainland's words in it. Another language leaves the chosen script alone (it
 * still means something to a Cantonese reader), and the region, which applies again if they come back. */
export function chooseNative(option: { code: string; script?: HanScript; region?: string }) {
	setNativeLanguage(option.code);
	if (option.script) setChineseScript(option.script);
	if (option.region) setRegion(option.region);
	else if (option.script && info(option.code)?.regions) setRegion(null);
}
