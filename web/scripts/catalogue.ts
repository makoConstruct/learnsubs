/** Checks for the generated catalogues (translate-catalogue.ts): a translated message must parse and take the same
 * arguments as its English; a language needs translating where it lacks a message or the English changed since. */
import { format, placeholders } from '../src/lib/i18n/format';
import registry from '../../learnsubs/langs/languages.json' with { type: 'json' };

type Catalogue = Record<string, string>;

/** Why `translated` can't stand in for `english`, or null. */
export function checkTranslation(english: string, translated: unknown): string | null {
	if (typeof translated !== 'string' || !translated.trim()) return 'empty';
	try { format(translated, {}, 'en'); } catch (e) { return (e as Error).message; }
	const want = placeholders(english), got = placeholders(translated);
	const missing = [...want].filter((p) => !got.has(p)), extra = [...got].filter((p) => !want.has(p));
	return missing.length || extra.length ? `arguments: missing ${missing.join(', ') || '-'}, unknown ${extra.join(', ') || '-'}` : null;
}

/** Keys of `english` that `translated` lacks, or whose English (as `sources` recorded it) has changed. */
export function stale(english: Catalogue, translated: Catalogue, sources: Catalogue) {
	return Object.keys(english).filter((key) => !(key in translated) || sources[key] !== english[key]);
}

/** Unicode scripts each registry script is written in (Latin is always allowed: names, product and format names). */
const SCRIPTS: Record<string, string[]> = {
	Latn: [], Cyrl: ['Cyrillic'], Arab: ['Arabic'], Hebr: ['Hebrew'], Deva: ['Devanagari'], Beng: ['Bengali'], Gujr: ['Gujarati'],
	Guru: ['Gurmukhi'], Knda: ['Kannada'], Mlym: ['Malayalam'], Taml: ['Tamil'], Telu: ['Telugu'], Sinh: ['Sinhala'], Thai: ['Thai'],
	Laoo: ['Lao'], Khmr: ['Khmer'], Mymr: ['Myanmar'], Ethi: ['Ethiopic'], Geor: ['Georgian'], Armn: ['Armenian'], Grek: ['Greek'],
	Jpan: ['Han', 'Hiragana', 'Katakana'], Hans: ['Han'], Hant: ['Han'], Kore: ['Hangul']
};

/** Letters in `text` from a script `code` isn't written in (Russian in Georgian, a Cyrillic е in Bosnian), or null.
 * Arguments are left out; shared letters and marks (Common, Inherited) and Latin are allowed. */
export function wrongScript(code: string, text: string): string | null {
	const script = (registry.languages as Record<string, { script: string }>)[code]?.script;
	const allowed = ['Latin', 'Common', 'Inherited', ...(SCRIPTS[script] ?? [])].map((s) => `\\p{Script=${s}}`).join('');
	const stray = text.replace(/\{\s*\w+\s*(?:,\s*number\s*)?\}/g, '').match(new RegExp(`[^\\P{L}${allowed}]`, 'gu'));
	return stray ? stray.join('') : null;
}
