/** The viewer's languages, as BCP 47 primary subtags ('en', 'ja', …), set on /you and kept in this browser.
 * - native: what translations and glosses are written in. Until they choose, the first of the browser's preferred
 *   languages (Accept-Language / navigator.languages) that glosses can be written in.
 * - learning: the language they're learning, or null for none in particular (the default). */
import { latinScript } from './picked.svelte.ts';
import { convert, secondScript } from './scripts';
import { isTranslationLanguage, normalizeLanguage } from './languages';

const NATIVE = 'native-language', LEARNING = 'learning-language';

/** The browser's preferred languages, most preferred first, as primary subtags without repeats. */
export const browserLanguages = (): string[] => {
	const tags = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
	return [...new Set(tags.filter(Boolean).map(normalizeLanguage))];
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

/** A language's name in itself and in English, e.g. 'Deutsch' and 'German'. */
export function languageNames(code: string): { own: string; english: string } {
	// Where the browser lacks a language's own locale data, DisplayNames falls back to the browser's locale: use English.
	const names = (locale: string) => { try { const d = new Intl.DisplayNames([locale], { type: 'language' }); return normalizeLanguage(d.resolvedOptions().locale) === locale ? d.of(code) : undefined; } catch { return undefined; } };
	const english = names('en') ?? code, stored = names(code) ?? english;
	// A language with a second script names itself in the one the viewer reads (picked.svelte.ts latinScript).
	const second = latinScript() ? secondScript(code) : undefined, own = second ? convert(second.by, stored).text : stored;
	return { own: own.charAt(0).toLocaleUpperCase(code) + own.slice(1), english };
}
