/** The site's words in the viewer's language: t(key, params) looks a message up in the loaded catalogue
 * (messages/<code>.json, written in format.ts's ICU subset) and falls back to English, then to the key itself.
 * English is written by hand in messages/en/<area>.json, one file per part of the site (keys start with the area);
 * the other languages are translated from it by hand (scripts/check-catalogue.ts checks them). The locale follows the viewer's own
 * language (native-language.svelte.ts), loaded by the layout. */
import { format, type Params } from './format';
import { setDisplayLocale, textDir } from '../languages';

type Catalogue = Record<string, string>;
type Loaders = Record<string, () => Promise<unknown>>;
export const ENGLISH: Catalogue = Object.assign({}, ...Object.values(import.meta.glob('./messages/en/*.json', { eager: true, import: 'default' })));
const CATALOGUES: Loaders = import.meta.glob('./messages/*.json', { import: 'default' });

export const i18n: { locale: string; messages: Catalogue } = $state({ locale: 'en', messages: ENGLISH });

// Catalogues loaded so far, by language: the site's, and any shown beside it (messagesIn).
const loaded: Record<string, Catalogue> = $state({ en: ENGLISH });

/** `code`'s catalogue, loading it if need be; undefined for a language that has none. */
export async function loadCatalogue(code: string, catalogues: Loaders = CATALOGUES): Promise<Catalogue | undefined> {
	if (loaded[code]) return loaded[code];
	const load = catalogues[`./messages/${code}.json`];
	if (!load) return undefined;
	return (loaded[code] = (await load()) as Catalogue);
}

/** Switch to `code`'s catalogue, or English when there is none. */
export async function loadLocale(code: string, catalogues: Loaders = CATALOGUES) {
	if (code === i18n.locale && (code !== 'en' || i18n.messages === ENGLISH)) return;
	const messages = await loadCatalogue(code, catalogues);
	i18n.locale = messages ? code : 'en';
	i18n.messages = messages ?? ENGLISH;
	setDisplayLocale(i18n.locale, t('language.unknown'));
	if (typeof document !== 'undefined') {
		document.documentElement.lang = i18n.locale;
		document.documentElement.dir = textDir(i18n.locale);
	}
}

export function t(key: string, params?: Params): string {
	const own = i18n.messages[key];
	if (own !== undefined) return format(own, params, i18n.locale);
	const english = ENGLISH[key];
	return english === undefined ? key : format(english, params, 'en');
}

/** A message split around the argument `slot`, for markup in the middle of a sentence ("from {link}"): the text before
 * and after it, never as HTML. */
export function tAround(key: string, slot: string, params?: Params): [string, string] {
	const text = t(key, { ...params, [slot]: '\u0000' });
	const at = text.indexOf('\u0000');
	return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
}

/** The message `key` in each of `codes` whose catalogue is loaded and has it, then in English, each text once: for a
 * choice that should make sense to someone who doesn't read the site's language yet (the language they're choosing,
 * the site's, English). Load the catalogues first (loadCatalogue); until then a language is left out. */
export function messagesIn(codes: readonly string[], key: string, params?: Params): { lang: string; text: string }[] {
	const out: { lang: string; text: string }[] = [];
	for (const code of [...codes, 'en']) {
		const message = loaded[code]?.[key];
		if (message === undefined) continue;
		const text = format(message, params, code);
		if (!out.some((m) => m.lang === code || m.text === text)) out.push({ lang: code, text });
	}
	return out;
}
