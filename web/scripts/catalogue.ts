/** Checks for the translated catalogues (check-catalogue.ts): a translated message must parse, take the same arguments
 * as its English and be written in its language's script. */
import { format, placeholders } from '../src/lib/i18n/format';
import registry from '../../learnsubs/langs/languages.json' with { type: 'json' };
import hanScripts from '../../learnsubs/langs/han_scripts.json' with { type: 'json' };

type Catalogue = Record<string, string>;


/** Why `translated` can't stand in for `english`, or null. */
export function checkTranslation(english: string, translated: unknown): string | null {
	if (typeof translated !== 'string' || !translated.trim()) return 'empty';
	try { format(translated, {}, 'en'); } catch (e) { return (e as Error).message; }
	const want = placeholders(english), got = placeholders(translated);
	const missing = [...want].filter((p) => !got.has(p)), extra = [...got].filter((p) => !want.has(p));
	return missing.length || extra.length ? `arguments: missing ${missing.join(', ') || '-'}, unknown ${extra.join(', ') || '-'}` : null;
}


/** Unicode scripts each registry script is written in besides Latin, which is always allowed (names, product and
 * format names): languages.json's `scripts`, which the pipeline checks a gloss against too. */
const SCRIPTS: Record<string, string[]> = Object.fromEntries(Object.entries(registry.scripts as Record<string, { unicode: string[] }>)
	.map(([code, script]) => [code, script.unicode.filter((u) => u !== 'Latin')]));

const LANGUAGES = registry.languages as Record<string, { script: string; catalogues?: Record<string, string> }>;

/** Catalogues besides a language's own, by code: the registry's `catalogues` (zh-Hant, Chinese in traditional characters). */
const CATALOGUES = new Map(Object.entries(LANGUAGES).flatMap(([language, { catalogues }]) =>
	Object.entries(catalogues ?? {}).map(([script, code]) => [code, { language, script }] as const)));

/** The language and script a catalogue file (messages/<code>.json) is written in, or undefined for one the registry
 * doesn't know. */
export function catalogueLanguage(code: string): { language: string; script: string } | undefined {
	if (Object.hasOwn(LANGUAGES, code)) return { language: code, script: LANGUAGES[code].script };
	return CATALOGUES.get(code);
}

/** For a script that is one Unicode script with another (simplified and traditional Chinese, both Han), the characters
 * only the others write: one of them in a catalogue is a mistake, unlike in a film's gloss, where names may be in either. */
const HAN_OTHERS: Record<string, Set<string>> = Object.fromEntries(Object.keys(hanScripts.only).map((script) => [script,
	new Set(Object.entries(hanScripts.only as Record<string, string>).flatMap(([other, chars]) => other === script ? [] : [...chars]))]));

/** Letters in `text` from a script its catalogue `code` isn't written in (Russian in Georgian, a Cyrillic е in Bosnian,
 * the first run of simplified characters in traditional Chinese), or null. Arguments are left out; shared letters and
 * marks (Common, Inherited) and Latin are allowed. */
export function wrongScript(code: string, text: string): string | null {
	const script = catalogueLanguage(code)?.script ?? '';
	const allowed = ['Latin', 'Common', 'Inherited', ...(SCRIPTS[script] ?? [])].map((s) => `\\p{Script=${s}}`).join('');
	// Arguments and message syntax ("n, plural,", option keys before their "{") aren't text.
	const plain = text.replace(/\w+\s*,\s*(?:plural|select)\s*,/g, '').replace(/=?\w+\s*\{/g, '{').replace(/\{\s*\w+\s*(?:,\s*number\s*)?\}/g, '');
	const stray = plain.match(new RegExp(`[^\\P{L}${allowed}]`, 'gu'));
	if (stray) return stray.join('');
	const others = HAN_OTHERS[script];
	if (others) {
		const run: string[] = [];
		for (const c of plain) if (others.has(c)) run.push(c); else if (run.length) break;
		if (run.length) return run.join('');
	}
	// A message with none of its own letters but Latin words beyond names and short codes: written in Latin where the
	// language has its own script (a Serbian catalogue in Latin letters).
	const own = SCRIPTS[script]?.length ? plain.match(new RegExp(SCRIPTS[script].map((x) => `\\p{Script=${x}}`).join('|'), 'u')) : true;
	const words = own ? [] : (plain.match(/\p{Script=Latin}+/gu) ?? []).filter((w) => w.length > 3 && !NAMES.has(w.toLowerCase()));
	return words.length ? words.join('') : null;
}

/** A catalogue against English. `from`: the English each of its messages was written from (messages/sources).
 * Catalogues are brought up to date in batches (DESIGN.md, "Languages"). problems: what must be fixed now. behind:
 * messages it hasn't yet (English shows) or has from older English (its older translation shows, which must still
 * take the arguments of the English now). same: messages left
 * identical to English, which may be untranslated. */
export function review(code: string, english: Catalogue, messages: Catalogue, from: Catalogue) {
	const problems: string[] = [], behind: string[] = [];
	const known = catalogueLanguage(code) !== undefined;
	if (!known) problems.push(`${code}: the registry (languages.json) names no such language or catalogue, so its script is not checked`);
	for (const key of Object.keys(english)) {
		if (!(key in messages)) { behind.push(key); continue; }
		const stray = known ? wrongScript(code, messages[key]) : null;
		const why = checkTranslation(english[key], messages[key]) ?? (stray ? `letters from another script: ${stray}` : null);
		if (why) problems.push(`${key}: ${why}`);
		else if (from[key] !== english[key]) behind.push(key);
	}
	return { problems, behind, same: Object.keys(english).filter((key) => messages[key] === english[key]) };
}

/** Latin words a message in another script may contain on their own: product, format and technical names. */
const NAMES = new Set(['learnsub', 'learnsubs', 'archive', 'wikidata', 'webrtc', 'turn', 'mediasource', 'brave', 'chromium',
	'vobsub', 'json', 'timings', 'space', 'furigana', 'romaji', 'pinyin', 'jyutping']);
