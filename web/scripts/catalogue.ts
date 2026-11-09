/** Checks for the translated catalogues (check-catalogue.ts): a translated message must parse, take the same arguments
 * as its English and be written in its language's script. */
import { format, placeholders } from '../src/lib/i18n/format';
import registry from '../../learnsubs/langs/languages.json' with { type: 'json' };

type Catalogue = Record<string, string>;

/** The catalogues brought up to date in the same change as their English (DESIGN.md, "Languages"). The others are
 * brought up to date a whole catalogue at a time, in batches: until then a new message shows in English and a reworded
 * one keeps its older translation. */
export const EVERY_CHANGE: readonly string[] = ['ar', 'de', 'es', 'fa', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'ru',
	'th', 'tr', 'uk', 'vi', 'zh'];

/** Why `translated` can't stand in for `english`, or null. */
export function checkTranslation(english: string, translated: unknown): string | null {
	if (typeof translated !== 'string' || !translated.trim()) return 'empty';
	try { format(translated, {}, 'en'); } catch (e) { return (e as Error).message; }
	const want = placeholders(english), got = placeholders(translated);
	const missing = [...want].filter((p) => !got.has(p)), extra = [...got].filter((p) => !want.has(p));
	return missing.length || extra.length ? `arguments: missing ${missing.join(', ') || '-'}, unknown ${extra.join(', ') || '-'}` : null;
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
	// Arguments and message syntax ("n, plural,", option keys before their "{") aren't text.
	const plain = text.replace(/\w+\s*,\s*(?:plural|select)\s*,/g, '').replace(/=?\w+\s*\{/g, '{').replace(/\{\s*\w+\s*(?:,\s*number\s*)?\}/g, '');
	const stray = plain.match(new RegExp(`[^\\P{L}${allowed}]`, 'gu'));
	if (stray) return stray.join('');
	// A message with none of its own letters but Latin words beyond names and short codes: written in Latin where the
	// language has its own script (a Serbian catalogue in Latin letters).
	const own = SCRIPTS[script]?.length ? plain.match(new RegExp(SCRIPTS[script].map((x) => `\\p{Script=${x}}`).join('|'), 'u')) : true;
	const words = own ? [] : (plain.match(/\p{Script=Latin}+/gu) ?? []).filter((w) => w.length > 3 && !NAMES.has(w.toLowerCase()));
	return words.length ? words.join('') : null;
}

/** A catalogue against English. `from`: the English each of its messages was written from (messages/sources).
 * problems: what must be fixed now. behind: messages a batch language hasn't yet (English shows) or has from older
 * English (its older translation shows, which must still take the arguments of the English now). same: messages left
 * identical to English, which may be untranslated. */
export function review(code: string, english: Catalogue, messages: Catalogue, from: Catalogue) {
	const batched = !EVERY_CHANGE.includes(code);
	const problems: string[] = [], behind: string[] = [];
	for (const key of Object.keys(english)) {
		if (!(key in messages)) { (batched ? behind : problems).push(batched ? key : `${key}: missing`); continue; }
		const stray = wrongScript(code, messages[key]);
		const why = checkTranslation(english[key], messages[key]) ?? (stray ? `letters from another script: ${stray}` : null);
		if (why) problems.push(`${key}: ${why}`);
		else if (from[key] !== english[key]) (batched ? behind : problems).push(batched ? key : `${key}: translated from older English`);
	}
	return { problems, behind, same: Object.keys(english).filter((key) => messages[key] === english[key]) };
}

/** Latin words a message in another script may contain on their own: product, format and technical names. */
const NAMES = new Set(['learnsub', 'learnsubs', 'archive', 'wikidata', 'webrtc', 'turn', 'mediasource', 'brave', 'chromium',
	'vobsub', 'json', 'timings', 'space', 'furigana', 'romaji', 'pinyin']);
