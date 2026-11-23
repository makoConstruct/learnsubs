/** The viewer's languages, as BCP 47 primary subtags ('en', 'ja', …), set on /you and kept in this browser.
 * - native: what translations and glosses are written in. Until they choose, the first of the browser's preferred
 *   languages (Accept-Language / navigator.languages) that glosses can be written in.
 * - learning: the language they're learning, or null for none in particular (the default). */
import { chosenChineseScript, latinScript } from './picked.svelte.ts';
import { convert, secondScript } from './scripts';
import { isTranslationLanguage, normalizeLanguage, readerScriptOf, regionOfTag, scriptOfTag } from './languages';
import type { HanScript } from './learnsub/v3';

const NATIVE = 'native-language', LEARNING = 'learning-language';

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

export function setNativeLanguage(code: string) {
	nativeLanguage.code = code;
	nativeLanguage.chosen = true;
	write(NATIVE, code);
}

/** Forget the choice and follow the browser again. */
export function resetNativeLanguage() {
	nativeLanguage.code = fromBrowser();
	nativeLanguage.chosen = false;
	write(NATIVE, null);
}

export function setLearningLanguage(code: string | null) {
	learningLanguage.code = code;
	write(LEARNING, code);
}

/** The script the viewer reads Chinese in: the one they chose (picked.svelte.ts chosenChineseScript), else the one their
 * language and their browser's tag for it give (languages.ts readerScriptOf: for a Taiwan, Hong Kong or Macau Chinese
 * reader traditional, for other Chinese readers simplified, for Cantonese traditional unless the tag says Hans), and
 * null for a viewer who reads neither and hasn't chosen. Its reactive inputs are $state (the choice and nativeLanguage),
 * so what reads it follows either; the browser's tags are read as they are, as fromBrowser reads them. */
export const readerScript = (): HanScript | null =>
	chosenChineseScript() ?? readerScriptOf(nativeLanguage.code, browserTag(nativeLanguage.code));
/** The region whose words the viewer reads their language in ('TW'), from their browser's tag for it (languages.ts
 * regionOfTag), else undefined: a gloss in that region's words is shown them first (learnsub/versions.ts
 * defaultTranslation). Reactive as readerScript is, through nativeLanguage. */
export const readerRegion = (): string | undefined => {
	const tag = browserTag(nativeLanguage.code);
	return tag && regionOfTag(tag);
};
/** The scripts the player reads in, of those a text may be stored in two of: 'Latn' when the viewer reads Latin
 * (picked.svelte.ts latinScript), then readerScript when there is one. */
export const scriptsRead = (): string[] => {
	const han = readerScript();
	return [...(latinScript() ? ['Latn'] : []), ...(han ? [han] : [])];
};

/** A language's name in itself and in English, e.g. 'Deutsch' and 'German'. */
export function languageNames(code: string): { own: string; english: string } {
	// Where the browser lacks a language's own locale data, DisplayNames falls back to the browser's locale: use English.
	const names = (locale: string) => { try { const d = new Intl.DisplayNames([locale], { type: 'language' }); return normalizeLanguage(d.resolvedOptions().locale) === locale ? d.of(code) : undefined; } catch { return undefined; } };
	const english = names('en') ?? code, stored = names(code) ?? english;
	// A language with a second script names itself in the one the viewer reads (picked.svelte.ts latinScript).
	const second = latinScript() ? secondScript(code) : undefined, own = second ? convert(second.by, stored).text : stored;
	return { own: own.charAt(0).toLocaleUpperCase(code) + own.slice(1), english };
}
