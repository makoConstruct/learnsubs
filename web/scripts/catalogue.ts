/** Checks for the generated catalogues (translate-catalogue.ts): a translated message must parse and take the same
 * arguments as its English; a language needs translating where it lacks a message or the English changed since. */
import { format, placeholders } from '../src/lib/i18n/format';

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
