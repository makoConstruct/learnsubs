/** The site's words in the viewer's language: t(key, params) looks a message up in the loaded catalogue
 * (messages/<code>.json, written in format.ts's ICU subset) and falls back to English, then to the key itself.
 * English is written by hand in messages/en/<area>.json, one file per part of the site (keys start with the area);
 * the other languages are translated from it by hand (scripts/check-catalogue.ts checks them). The locale follows the viewer's own
 * language (native-language.svelte.ts), and the catalogue that language and the script they read it in (languages.ts
 * catalogueOf: Chinese has one in each), loaded by the layout. */
import { convert, secondScript } from '../scripts';
import { format, type Params } from './format';
import { catalogueOf, displayLocales, info, langTag, setDisplayLocale, textDir } from '../languages';

type Catalogue = Record<string, string>;
type Loaders = Record<string, () => Promise<unknown>>;
export const ENGLISH: Catalogue = Object.assign({}, ...Object.values(import.meta.glob('./messages/en/*.json', { eager: true, import: 'default' })));
const CATALOGUES: Loaders = import.meta.glob('./messages/*.json', { import: 'default' });

/** `locale`: the site's language, its code ('zh'), whichever catalogue and script it is shown in. `second`: whether a
 * language with a second script (languages.json `second`; Serbian, kept in Cyrillic) is shown in it. `catalogue`: the
 * code of the catalogue loaded ('zh-Hant', 'zh', 'en'). `tag`: what the browser is told the page is in, which Intl
 * writes it in too (languages.ts displayLocales): for a language that may be in either Han script, with the loaded
 * catalogue's script ('zh-Hans', 'zh-Hant', 'yue-Hant'), with a second script read ('sr-Latn'), else the code. */
export const i18n: { locale: string; messages: Catalogue; second: boolean; catalogue: string; tag: string } =
	$state({ locale: 'en', messages: ENGLISH, second: false, catalogue: 'en', tag: 'en' });

// Catalogues loaded so far, by catalogue code: the site's, and any shown beside it (messagesIn).
const loaded: Record<string, Catalogue> = $state({ en: ENGLISH });

/** The catalogue `code` ('de', 'zh-Hant'), loading it if need be; undefined where there is none. Throws where it fails
 * to load. */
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

/** The catalogue `codes` names first that loads, with its code. */
async function firstCatalogue(codes: readonly string[], catalogues: Loaders): Promise<[string, Catalogue] | undefined> {
	for (const code of codes) {
		const messages = await loadCatalogue(code, catalogues).catch(() => undefined);
		if (messages) return [code, messages];
	}
	return undefined;
}

// Calls of loadLocale so far: the last one wins, whatever order their catalogues arrive in.
let calls = 0;

/** Switch to `code`'s catalogue for a reader of `read.script` (catalogueOf: 'zh-Hant' for a traditional Chinese reader),
 * else where that has none or it fails to load, the language's own, else English. `read.second`: the viewer reads
 * Latin (picked.svelte.ts latinScript), so a language with a second script is shown in it. The page's language, language
 * names and lists are named to the browser with the tag (i18n.tag). A call made while another is still loading
 * supersedes it, even one that finds the site already as it asks: the earlier one then changes nothing. */
export async function loadLocale(code: string, read: { second?: boolean; script?: string | null } = {}, catalogues: Loaders = CATALOGUES) {
	const call = ++calls;
	const second = !!read.second, wanted = catalogueOf(code, read.script);
	if (code === i18n.locale && second === i18n.second && wanted === i18n.catalogue && (code !== 'en' || i18n.messages === ENGLISH)) return;
	const found = await firstCatalogue([...new Set([wanted, code])], catalogues);
	if (call !== calls) return;
	const [locale, catalogue, messages] = found ? [code, ...found] : ['en', 'en', ENGLISH];
	const secondRead = found && second ? secondScript(locale) : undefined;
	i18n.locale = locale;
	i18n.second = second;
	i18n.catalogue = catalogue;
	i18n.messages = secondRead ? inSecondScript(catalogue, secondRead.by, messages) : messages;
	// The script the catalogue is written in: the one its language's record gives it, else the language's own.
	const written = Object.entries(info(locale)?.catalogues ?? {}).find(([, c]) => c === catalogue)?.[0] ?? info(locale)?.script;
	i18n.tag = secondRead ? `${locale}-${secondRead.script}` : info(locale)?.scripts ? langTag(locale, written) : locale;
	setDisplayLocale(i18n.tag, t('language.unknown'));
	if (typeof document !== 'undefined') {
		document.documentElement.lang = i18n.tag;
		document.documentElement.dir = textDir(locale);
	}
}

export function t(key: string, params?: Params): string {
	const own = i18n.messages[key], english = ENGLISH[key];
	// A translated message that can't be read (a stray brace) shows its English: one bad message must not take down
	// every page in that language. The tests hold the catalogues to the format (scripts/catalogue.spec.ts).
	if (own !== undefined) try { return format(own, params, displayLocales()); } catch (e) { if (english === undefined || own === english) throw e; }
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
		// The site's own language as the site shows it: in its catalogue for the viewer's script, or its second script
		// when the viewer reads that, and tagged so.
		const own = code === i18n.locale;
		const message = (own ? i18n.messages : loaded[code])?.[key];
		if (message === undefined) continue;
		let text: string;
		try { text = format(message, params, own ? displayLocales() : code); } catch (e) { if (code === 'en') throw e; continue; } // as t(): English stands in
		const lang = own ? i18n.tag : code;
		if (!out.some((m) => m.lang === lang || m.text === text)) out.push({ lang, text });
	}
	return out;
}
