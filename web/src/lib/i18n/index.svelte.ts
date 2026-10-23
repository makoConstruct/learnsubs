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

/** Switch to `code`'s catalogue, or English when there is none. */
export async function loadLocale(code: string, catalogues: Loaders = CATALOGUES) {
	if (code === i18n.locale && (code !== 'en' || i18n.messages === ENGLISH)) return;
	const load = code === 'en' ? undefined : catalogues[`./messages/${code}.json`];
	const messages = load ? ((await load()) as Catalogue) : ENGLISH;
	i18n.locale = load ? code : 'en';
	i18n.messages = messages;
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
