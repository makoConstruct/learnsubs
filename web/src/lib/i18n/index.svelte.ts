/** The site's words in the viewer's language: t(key, params) looks a message up in the loaded catalogue
 * (messages/<code>.json, written in format.ts's ICU subset) and falls back to English, then to the key itself.
 * English is written by hand in messages/en/<area>.json, one file per part of the site (keys start with the area);
 * the other languages are translated from it by hand (scripts/check-catalogue.ts checks them). The locale follows the viewer's own
 * language (native-language.svelte.ts), loaded by the layout. */
import { convert, secondScript } from '../scripts';
import { format, type Params } from './format';
import { setDisplayLocale, textDir } from '../languages';

type Catalogue = Record<string, string>;
type Loaders = Record<string, () => Promise<unknown>>;
export const ENGLISH: Catalogue = Object.assign({}, ...Object.values(import.meta.glob('./messages/en/*.json', { eager: true, import: 'default' })));
const CATALOGUES: Loaders = import.meta.glob('./messages/*.json', { import: 'default' });

/** `second`: whether a language with a second script (languages.json `second`; Serbian, kept in Cyrillic) is shown in
 * it. `locale` stays the catalogue's code either way. */
export const i18n: { locale: string; messages: Catalogue; second: boolean } = $state({ locale: 'en', messages: ENGLISH, second: false });

// Catalogues loaded so far, by language: the site's, and any shown beside it (messagesIn).
const loaded: Record<string, Catalogue> = $state({ en: ENGLISH });

/** `code`'s catalogue, loading it if need be; undefined for a language that has none. */
export async function loadCatalogue(code: string, catalogues: Loaders = CATALOGUES): Promise<Catalogue | undefined> {
	if (loaded[code]) return loaded[code];
	const load = catalogues[`./messages/${code}.json`];
	if (!load) return undefined;
	return (loaded[code] = (await load()) as Catalogue);
}

// Catalogues converted to their language's second script so far (scripts.ts): each message, whole. Message syntax and
// arguments are ASCII, which a converter leaves as it is.
const converted: Record<string, Catalogue> = {};
function inSecondScript(code: string, by: string, messages: Catalogue): Catalogue {
	return (converted[code] ??= Object.fromEntries(Object.entries(messages).map(([key, message]) => [key, convert(by, message).text])));
}

/** Switch to `code`'s catalogue, or English when there is none. `second`: the viewer reads Latin (picked.svelte.ts
 * latinScript), so a language with a second script is shown in it, and named to the browser with it ('sr-Latn') for
 * the page's language, language names and lists. */
export async function loadLocale(code: string, second = false, catalogues: Loaders = CATALOGUES) {
	if (code === i18n.locale && second === i18n.second && (code !== 'en' || i18n.messages === ENGLISH)) return;
	const messages = await loadCatalogue(code, catalogues);
	const script = messages && second ? secondScript(code) : undefined;
	i18n.locale = messages ? code : 'en';
	i18n.second = second;
	i18n.messages = !messages ? ENGLISH : script ? inSecondScript(code, script.by, messages) : messages;
	const tag = script ? `${i18n.locale}-${script.script}` : i18n.locale;
	setDisplayLocale(tag, t('language.unknown'));
	if (typeof document !== 'undefined') {
		document.documentElement.lang = tag;
		document.documentElement.dir = textDir(i18n.locale);
	}
}

export function t(key: string, params?: Params): string {
	const own = i18n.messages[key], english = ENGLISH[key];
	// A translated message that can't be read (a stray brace) shows its English: one bad message must not take down
	// every page in that language. The tests hold the catalogues to the format (scripts/catalogue.spec.ts).
	if (own !== undefined) try { return format(own, params, i18n.locale); } catch (e) { if (english === undefined || own === english) throw e; }
	return english === undefined ? key : format(english, params, 'en');
}

/** A message split around the argument `slot`, for markup in the middle of a sentence ("from {link}"): the text before
 * and after it, never as HTML. */
export function tAround(key: string, slot: string, params?: Params): [string, string] {
	const text = t(key, { ...params, [slot]: '\u0000' });
	const at = text.indexOf('\u0000');
	return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
}

/** A message split around several argument `slots`, in the order the translation puts them: its text, never as HTML,
 * and the name of each slot where it falls. */
export function tSlots(key: string, slots: readonly string[], params?: Params): ({ text: string } | { slot: string })[] {
	const marks = Object.fromEntries(slots.map((slot, i) => [slot, `\u0000${i}\u0001`]));
	return t(key, { ...params, ...marks }).split(/\u0000(\d+)\u0001/).map((part, i) => i % 2 ? { slot: slots[+part] } : { text: part })
		.filter((part) => !('text' in part) || part.text);
}

/** The message `key` in each of `codes` whose catalogue is loaded and has it, then in English, each text once: for a
 * choice that should make sense to someone who doesn't read the site's language yet (the language they're choosing,
 * the site's, English). Load the catalogues first (loadCatalogue); until then a language is left out. */
export function messagesIn(codes: readonly string[], key: string, params?: Params): { lang: string; text: string }[] {
	const out: { lang: string; text: string }[] = [];
	for (const code of [...codes, 'en']) {
		// The site's own language as the site shows it: in its second script, when the viewer reads that.
		const message = (code === i18n.locale ? i18n.messages : loaded[code])?.[key];
		if (message === undefined) continue;
		let text: string;
		try { text = format(message, params, code); } catch (e) { if (code === 'en') throw e; continue; } // as t(): English stands in
		if (!out.some((m) => m.lang === code || m.text === text)) out.push({ lang: code, text });
	}
	return out;
}
