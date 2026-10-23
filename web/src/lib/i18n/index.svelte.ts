/** The site's words in the viewer's language: `t('key', params)` looks a message up in the loaded catalogue
 * (messages/<code>.json, written in format.ts's ICU subset) and falls back to English (messages/en.json), then to the
 * key itself. The locale follows the viewer's own language (native-language.svelte.ts), loaded by the layout. */
import en from './messages/en.json' with { type: 'json' };
import { format, type Params } from './format';
import { setDisplayLocale, textDir } from '../languages';

type Catalogue = Record<string, string>;
type Loaders = Record<string, () => Promise<unknown>>;
const ENGLISH: Catalogue = en;
const CATALOGUES: Loaders = import.meta.glob(['./messages/*.json', '!./messages/en.json'], { import: 'default' });

export const i18n: { locale: string; messages: Catalogue } = $state({ locale: 'en', messages: ENGLISH });

/** Switch to `code`'s catalogue, or English when there is none. */
export async function loadLocale(code: string, catalogues: Loaders = CATALOGUES) {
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
