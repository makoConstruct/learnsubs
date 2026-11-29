/** Languages, as lowercase BCP 47 primary subtags ('en', 'ja', 'fil', …). Shared by the site and Convex.
 * learnsubs/langs/languages.json is the one list, which the pipeline reads too. Spoken languages are the ones the
 * pipeline can transcribe and align (learnsubs/langs/). Translation languages are the ones a viewer can read
 * glosses in. */
import registry from '../../../learnsubs/langs/languages.json' with { type: 'json' };
import spokenNamesTable from './spoken-names.json' with { type: 'json' };
import type { HanScript } from './learnsub/v3';

/** A reading aid of a spoken language, as its record has it: `id` names its label in the catalogue (site.reading.<id>),
 * `draw` is how the aid over a word is drawn, `by` who writes it ('llm': a model, which costs per source character). */
interface Aid { id: string; draw?: string; by: string }
/** What the site reads of a language's `spoken` record (the pipeline reads the rest: learnsubs/langs/__init__.py).
 * `times`: 'aligner' where the aligner times a transcript's lines, not its transcriber (Cantonese). */
interface Spoken { iso3: string; transcriber?: string; times?: string; aids?: { above?: Aid; below?: Aid } }
/** `script` is the language's default script, assumed where a text records none; `scripts`, where given, the scripts its
 * text may be recorded in (`zh` and `yue`: simplified and traditional Chinese); `catalogues`, where given, the site's
 * catalogue for a reader of the language in a script, where it is not the language's own (catalogueOf). `regions`,
 * where given, the places whose own words a gloss may be asked for in, beside the one without a region (`zh`: Taiwan,
 * `TW`): the script that gloss is written in, and what its prompt asks for (the pipeline reads `ask`). */
export interface LanguageInfo { name: string; aliases: string[]; names?: string[]; script: string; scripts?: string[]; catalogues?: Record<string, string>; regions?: Record<string, { script: string; ask: string }>;
	rtl?: boolean; segmenter?: string; font?: string; spoken?: Spoken }
const INFO: Record<string, LanguageInfo> = registry.languages;
export const info = (code: string): LanguageInfo | undefined => (Object.hasOwn(INFO, code) ? INFO[code] : undefined);

export const SPOKEN: readonly string[] = registry.spoken;
export type SpokenLanguage = string;
export const isSpoken = (code: string | null | undefined): code is SpokenLanguage => !!code && SPOKEN.includes(code);

/** A spoken language's reading aids, from its record (learnsub "read" pairs, Word.above and Word.below):
 * `above` is the first of the pair, drawn as `ruby` over the word or `inline` in its place (stress or vowel marks
 * added); `below` is the second, a line of the words romanized under the src line. The viewer's switches for them are
 * readings.above and readings.below (picked.svelte.ts). */
export interface ReadingAids { above?: { id: string; draw: 'ruby' | 'inline' }; below?: { id: string } }
// `id` names the aid's label in the catalogue (site.reading.<id>): Convex imports this file and has no i18n, so Readings.svelte calls t().
export const READING_AIDS: Record<string, ReadingAids> = Object.fromEntries(Object.entries(INFO).flatMap(([code, l]) => {
	const { above, below } = l.spoken?.aids ?? {};
	if (!above && !below) return [];
	const draw = above?.draw;
	if (above && draw !== 'ruby' && draw !== 'inline') throw new Error(`languages.json: ${code}'s above aid is drawn "${draw}"`);
	return [[code, { ...(above && { above: { id: above.id, draw: draw as 'ruby' | 'inline' } }), ...(below && { below: { id: below.id } }) }]];
}));
export const readingAids = (lang: string | null | undefined): ReadingAids | undefined => (lang ? READING_AIDS[lang] : undefined);
/** Theme fields for the reading aids the viewer has switched on, as far as `lang` has them. */
export function readingTheme(lang: string | null | undefined, on: { above: boolean; below: boolean } | null) {
	const aids = on ? readingAids(lang) : undefined;
	return { show_above: !!aids?.above && on!.above, show_below: !!aids?.below && on!.below, reading_inline: aids?.above?.draw === 'inline' };
}

/** The model that transcribes a spoken language: its record's, or the one the rest use. */
export const transcriberOf = (lang: string) => info(lang)?.spoken?.transcriber ?? 'microsoft/mai-transcribe-2';
/** Whether the aligner times the language's transcript, not its transcriber (its record's `times`: Cantonese), as it does
 * supplied subtitles: such a job pays for alignment too. */
export const timedByAligner = (lang: string) => info(lang)?.spoken?.times === 'aligner';
/** Whether the pipeline calls an LLM for the language's reading aids (readings), which costs per source character. */
export const hasLlmAids = (lang: string) => Object.values(info(lang)?.spoken?.aids ?? {}).some((aid) => aid.by === 'llm');

/** Between translated words on screen: none for languages written without spaces (their segmenter splits words). */
export const trJoiner = (code: string | null | undefined) => {
	const segmenter = code ? info(code)?.segmenter : undefined;
	return segmenter && segmenter !== 'spaces' ? '' : ' ';
};

const FONTS: Record<string, string> = registry.fonts;
/** The font to draw `code` in: the theme's, or where that is a Noto Sans CJK family (which has only Latin, Greek,
 * Cyrillic and CJK), the language's own or its script's Noto family. CJK variants matter too: Chinese and Korean in the
 * Japanese variant would get Japanese glyph shapes (the metrics are the same). learnsubs/langs `font` does the same.
 * `script` is the text's own script where it differs from the language's (traditional Chinese: render/han-script.ts). */
export function scriptFont(font: string, code: string | null | undefined, script?: string | null) {
	const l = code ? info(code) : undefined;
	if (!l || !/^Noto Sans CJK (JP|SC|TC|KR)$/.test(font)) return font;
	return l.font ?? FONTS[script ?? l.script] ?? font;
}
/** The lang attribute for text in `code` written in `script`. Chinese is always tagged with the script drawn
 * ('zh-Hans', 'zh-Hant', 'yue-Hant', 'yue-Hans'), its language's default script too, so app.css's :lang rules and the
 * browser's own fallback pick that script's glyph shapes from the tag alone (e9 section 3: a bare 'zh' is drawn in
 * simplified shapes, and Chromium draws 'yue' in traditional ones). Another language is tagged with a script only where
 * it is not its own ('sr-Latn'); the plain code where the script is not known. */
export const langTag = (code: string, script?: string | null) =>
	code && script && (isChinese(code) || script !== info(code)?.script) ? `${code}-${script}` : code;

/** The code of the site's catalogue (i18n/messages/<code>.json) for a reader of `code` who reads `script`: the one its
 * record's `catalogues` gives for that script ('zh-Hant'), else the language's own. Cantonese has one, whatever the
 * script its reader chose. */
export function catalogueOf(code: string, script?: string | null): string {
	const catalogues = info(code)?.catalogues;
	return (script && catalogues && Object.hasOwn(catalogues, script) && catalogues[script]) || code;
}

/** Whether `code`'s text may be in either Han script, simplified or traditional (its record has `scripts`: Chinese and
 * Cantonese). */
export const isChinese = (code: string | null | undefined) => !!code && !!info(code)?.scripts;

/** A tag's subtags after its primary one, lower-case, `_` read as `-` ('zh_Hant-TW' → ['hant', 'tw']). */
const subtagsOf = (tag: string) => tag.trim().toLowerCase().split(/[-_]/).slice(1);
/** A tag's primary subtag as written, lower-case, before any alias is followed ('chi' for 'chi', 'cmn' for 'cmn-Hans',
 * 'zh' for 'zh_TW'). */
export const primarySubtag = (tag: string) => tag.trim().toLowerCase().split(/[-_]/)[0];
/** The Han script a tag names: its script subtag ('zh-Hans', 'zh-Hant-CN'), else its region ('zh-CN' and 'zh-SG'
 * simplified; 'zh-TW', 'zh-HK' and 'zh-MO' traditional). Undefined when it names neither ('zh', 'en-US', 'zh-yue'). It
 * says nothing of the language: a viewer's script is readerScriptOf, a subtitle track's render/track-choice.ts
 * trackScript. */
export function scriptOfTag(tag: string): HanScript | undefined {
	const subtags = subtagsOf(tag);
	for (const [script, codes] of [['Hans', ['hans']], ['Hant', ['hant']], ['Hans', ['cn', 'sg']], ['Hant', ['tw', 'hk', 'mo']]] as const)
		if (subtags.some((s) => (codes as readonly string[]).includes(s))) return script;
	return undefined;
}
/** The script a reader of `code` reads Chinese in, from their browser's `tag` for it, until they choose one
 * (picked.svelte.ts chosenChineseScript): for Chinese, the tag's script (scriptOfTag; traditional for Taiwan, Hong Kong,
 * Macau or Hant), else simplified; for Cantonese, traditional (its record's `script`, which a model always writes it
 * in) unless the tag's script subtag says simplified ('yue-Hans'): a region alone ('yue-CN') does not.
 * Null for a reader of any other language: every Chinese text is shown to them as written. */
export function readerScriptOf(code: string, tag?: string): HanScript | null {
	if (code === 'zh') return (tag && scriptOfTag(tag)) || 'Hans';
	if (code === 'yue') return tag && subtagsOf(tag).includes('hans') ? 'Hans' : 'Hant';
	return null;
}

/** Languages written right to left, spoken or translation. */
export const isRtl = (lang: string | null | undefined) => !!lang && !!info(lang)?.rtl;
export const textDir = (lang: string | null | undefined) => (isRtl(lang) ? 'rtl' : 'ltr');

/** Languages a viewer can choose as their own, and have glosses written in. */
export const LANGUAGES = Object.keys(INFO);
/** Other codes for a language (ISO 639-2 terminology and bibliographic, old codes like 'iw') → its primary subtag. */
const ALIAS = new Map(Object.entries(INFO).flatMap(([code, l]) => l.aliases.map((o) => [o, code])));

/** A language tag of any common form ('jpn', 'ja-JP', 'pt_BR', 'iw') as its primary subtag ('ja', 'pt', 'he'), and the
 * extended 'zh-yue' as Cantonese. */
export function normalizeLanguage(tag: string): string {
	const lower = tag.trim().toLowerCase().replace(/_/g, '-');
	if (/^zh-yue(-|$)/.test(lower)) return 'yue';
	const primary = lower.split('-')[0];
	return ALIAS.get(primary) ?? primary;
}
/** Codes that name no language: undetermined, multiple languages, no linguistic content, uncoded. */
export const NO_LANGUAGE_CODES: readonly string[] = ['und', 'mul', 'zxx', 'mis'];
/** A language a work is stated to be in (WorkMetadata.originalLanguages), as normalizeLanguage reads it, except that
 * Mandarin (`cmn`) stays `cmn`, apart from the macrolanguage Chinese (`zh`), which says nothing of the variety. */
export const statedLanguage = (tag: string) => primarySubtag(tag) === 'cmn' ? 'cmn' : normalizeLanguage(tag);
/** Whether `language` is one a work was made in: `originals`, the languages of its native titles, regional forms aside,
 * Chinese and Cantonese counting together, since a Hong Kong film's Chinese title is tagged Chinese (`zh`, `zh-hant`). */
export const isOriginalLanguage = (language: string, originals: readonly string[]) => {
	const code = normalizeLanguage(language);
	return originals.some((original) => normalizeLanguage(original) === code || isChinese(code) && isChinese(normalizeLanguage(original)));
};
/** A translation language must be one the pipeline can name in its prompts. */
export const isTranslationLanguage = (code: string) => !!info(code);
/** Whether supplied subtitles in `trLanguage` can be a job's translation of speech in `spoken`: a language a translation
 * can be in, and not the spoken one (subtitles in the spoken language aren't a translation). Convex's jobs.create
 * refuses a job without it, and the Get page checks it before Make charges or creates anything. */
export const fitsAsTranslation = (trLanguage: string, spoken: string) =>
	isTranslationLanguage(trLanguage) && normalizeLanguage(trLanguage) !== normalizeLanguage(spoken);

/** Whether `region` (upper-case, 'TW') is one whose words a gloss in `language` may be asked for in: its record's
 * `regions`. */
export const isRegion = (language: string, region: string) => !!region && Object.hasOwn(info(language)?.regions ?? {}, region);
/** The region a tag names, upper-case, when it is one of the tag's language's (isRegion): 'TW' for 'zh-TW',
 * 'zh-Hant-TW' or 'zh_tw'; undefined for 'zh', 'zh-HK', 'zh-Hant', 'en-TW' or 'yue-TW'. Only before the first
 * one-character subtag, which starts an extension or private use ('zh-x-tw' names none). The words a gloss is asked in,
 * where scriptOfTag is the script it is drawn in ('zh-HK' says traditional, but no region of Chinese). */
export function regionOfTag(tag: string): string | undefined {
	const subtags = subtagsOf(tag), singleton = subtags.findIndex((s) => s.length === 1);
	const region = (singleton < 0 ? subtags : subtags.slice(0, singleton)).find((s) => /^([a-z]{2}|\d{3})$/.test(s))?.toUpperCase();
	return region && isRegion(normalizeLanguage(tag), region) ? region : undefined;
}
/** A translation's language as one tag, at the edges that name it so (a URL, an option's value, Intl): 'zh-TW' for
 * Chinese in Taiwan's words, else the bare code. Inside, the code and region stay apart. */
export const translationTag = (language: string, region?: string | null) => (region ? `${language}-${region}` : language);
/** A translationTag read back: exactly a translation language's code, or one with a region of it after a '-' ('zh-TW').
 * Null for anything else: no case folding, aliases or script subtags. */
export function parseTranslationTag(tag: string): { language: string; region?: string } | null {
	const dash = tag.indexOf('-');
	if (dash < 0) return isTranslationLanguage(tag) ? { language: tag } : null;
	const language = tag.slice(0, dash), region = tag.slice(dash + 1);
	return isTranslationLanguage(language) && isRegion(language, region) ? { language, region } : null;
}
/** A translation's identity: its kind, language and region. A row or event from before regions has none, which is the
 * same as `null` or `undefined` (the translation without a region). */
interface TranslationId { kind: string; language: string; region?: string | null }
/** Whether two translations are of the same kind and language, in the same region's words or both in none's. */
export const sameTranslation = (a: TranslationId, b: TranslationId) => a.kind === b.kind && a.language === b.language && (a.region ?? null) === (b.region ?? null);
/** A key for a translation's identity (sameTranslation): 'gloss zh-TW'. */
export const translationKey = (t: TranslationId) => `${t.kind} ${translationTag(t.language, t.region)}`;

const displayNames = (locales: string | readonly string[]) => { try { return new Intl.DisplayNames(locales, { type: 'language', fallback: 'none' }); } catch { return undefined; } };
/** The language the site is shown in, as the tag the browser is told (i18n/index.svelte.ts sets it: 'de', 'sr-Latn',
 * 'zh-Hant'): language names and lists are written in it. English where nothing sets it, as in Convex. */
let displayLocale = 'en', unknown = 'Unknown language';
/** `unknownLanguage`: what 'und' (subtitles in a language nobody said) is called in it. */
export const setDisplayLocale = (locale: string, unknownLanguage = 'Unknown language') => { displayLocale = locale; unknown = unknownLanguage; };
export const displayLocaleNow = () => displayLocale;
/** The locales Intl writes the site's language in (or the language of `tag`), best first: its tag, then for Cantonese
 * Hong Kong's traditional Chinese, which a runtime without Cantonese data falls back to rather than to its own default. */
export const displayLocales = (tag = displayLocale): string[] => (tag.split('-')[0] === 'yue' ? [tag, 'zh-Hant-HK'] : [tag]);
/** A language's name in the site's language ('Japanese', 'Japanisch'), or its code when the runtime can't name it. With
 * a translation's `region`, Intl's name for its translationTag ('Chinese (Taiwan)'). */
export function languageName(code: string, region?: string | null): string {
	if (code === 'und') return unknown;
	const tag = translationTag(code, region);
	try { return displayNames(displayLocales())?.of(tag) ?? displayNames('en')?.of(tag) ?? tag; } catch { return tag; }
}
/** A script's name in `locales` (the site's language), as a label: Intl's name for it ('Hant': 'Traditional', '繁體',
 * 'tradicionalno kinesko pismo'), its first letter upper-cased the locale's way ('Traditionnel'), so the switch it
 * labels needs no message of its own in 77 catalogues; English's where the locale has none, the code where neither does. */
export function scriptLabel(script: string, locales: string | readonly string[] = displayLocales()): string {
	const named = (l: string | readonly string[]) => { try { return new Intl.DisplayNames(l, { type: 'script', fallback: 'none' }).of(script); } catch { return undefined; } };
	const name = named(locales) ?? named('en');
	if (!name) return script;
	const [first, ...rest] = name;
	try { return first.toLocaleUpperCase(locales) + rest.join(''); } catch { return first.toUpperCase() + rest.join(''); }
}

/** Names in alphabetical order as a list in the site's language: 'French, Japanese and Russian' (or 'or'). */
function nameList(names: string[], type: 'conjunction' | 'disjunction') {
	names.sort((a, b) => a.localeCompare(b, displayLocales()));
	try { return new Intl.ListFormat(displayLocales(), { type }).format(names); } catch { return names.join(', '); }
}
/** Languages' names (languageName) in alphabetical order as a list in the site's language: 'French, Japanese and
 * Russian' (or 'or'). */
export const languageList = (codes: readonly string[], type: 'conjunction' | 'disjunction' = 'conjunction') =>
	nameList(codes.map((code) => languageName(code)), type);

/** A spoken language's name as one: 'long' where it stands alone as a choice or a label ("Chinese (Mandarin)", which
 * sorts beside "Chinese"), 'short' inside a sentence or a joined list ("Mandarin"). */
export type NameForm = 'long' | 'short';
/** spoken-names.json: for a spoken language Intl names wrongly as one (Mandarin, which it calls only "Chinese";
 * Norwegian, which it names by its written standard, "Norwegian Bokmål") or has no name for in itself in some browsers
 * (Icelandic in Chromium), its names in each language the site is shown in, keyed by catalogue code, plus 'en' and
 * 'sr-Latn'. */
const SPOKEN_NAMES: Record<string, Record<string, Record<NameForm, string>>> = spokenNamesTable.names;
/** The table's name of spoken `code` in the language of `tag` ('zh-Hant', 'yue-Hant', 'sr-Latn'): `tag`'s entry, else
 * that of `tag` without its last subtag, repeatedly ('zh-Hans' → 'zh', 'yue-Hant' → 'yue'). Undefined where the table
 * has no entry for any of them: no English fallback, which spokenName adds. */
export function spokenNameIn(code: string, tag: string, form: NameForm): string | undefined {
	const names = Object.hasOwn(SPOKEN_NAMES, code) ? SPOKEN_NAMES[code] : undefined;
	if (!names) return undefined;
	for (let subtags = tag.split('-'); subtags.length; subtags = subtags.slice(0, -1)) {
		const key = subtags.join('-');
		if (Object.hasOwn(names, key)) return names[key][form];
	}
	return undefined;
}
/** A spoken language's name in the site's language, as the language a film's speech is in (design part 6): the table's
 * (spokenNameIn, for the site's tag, else English's) for a language Intl names wrongly as one ('Chinese (Mandarin)',
 * short 'Mandarin'), languageName for any other. languageName stays for a language text is written in. */
export const spokenName = (code: string, form: NameForm = 'long'): string =>
	spokenNameIn(code, displayLocale, form) ?? spokenNameIn(code, 'en', form) ?? languageName(code);
/** Spoken languages' short names (spokenName) in alphabetical order as a list in the site's language, as languageList:
 * 'Cantonese, Japanese, or Mandarin'. */
export const spokenList = (codes: readonly string[], type: 'conjunction' | 'disjunction' = 'conjunction') =>
	nameList(codes.map((code) => spokenName(code, 'short')), type);

/** Without diacritics: 'Māori' and 'Français' are often typed 'Maori' and 'Francais'. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');

const NAMES = new Map<string, string[]>();
/** Language `code`'s names as Intl gives them, lower-case: in English and in itself ('japanese', '日本語'), without
 * languages.json's `names`, which also hold a variety's or region's words ('latino', 'brazilian'). */
export const intlLanguageNames = (code: string): string[] =>
	[displayNames('en')?.of(code), displayNames(code)?.of(code)].filter((n): n is string => !!n).map((n) => n.toLowerCase());
/** What a track may call language `code`, lower-case: its English and own names ('japanese', '日本語': intlLanguageNames)
 * and languages.json's `names` ('nihongo'). Not its codes (`info(code).aliases`). */
export function languageNames(code: string): string[] {
	let names = NAMES.get(code);
	if (!names) {
		names = [...intlLanguageNames(code), ...(info(code)?.names ?? []).map((n) => n.toLowerCase())];
		NAMES.set(code, names);
	}
	return names;
}

/** A track's free-text name as names are looked for in it: NFKC, lower-case, trimmed, and that without diacritics. */
const asLabel = (name: string) => { const text = name.normalize('NFKC').toLowerCase().trim(); return { text, folded: fold(text) }; };
/** Whether `label` (asLabel) holds the lower-case name `n`: a name in a script without spaces ('日本語') anywhere in it,
 * any other as a whole word, diacritics aside. */
function holds(label: { text: string; folded: string }, n: string): boolean {
	if (!/\p{Script=Latin}|\p{Script=Cyrillic}|\p{Script=Greek}/u.test(n)) return label.text.includes(n);
	return new RegExp(`(^|[^\\p{L}])${fold(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'u').test(label.folded);
}
/** Whether a track's free-text name holds one of `names` (lower-case, as languageNames gives them), matched as
 * languageFromName matches a language's names. */
export const holdsName = (name: string, names: readonly string[]) => { const label = asLabel(name); return names.some((n) => holds(label, n)); };

/** The language a track's free-text name gives, e.g. 'Japanese', '日本語', 'Français (SDH)', 'Maori', 'Farsi' or just
 * 'jpn', or undefined. Names are languageNames. */
export function languageFromName(name: string): string | undefined {
	const label = asLabel(name);
	const words = label.text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	// A bare code counts only as the whole name: 'it', 'is', 'may' and 'per' are also words.
	if (words.length === 1 && (info(words[0]) || ALIAS.has(words[0]))) return normalizeLanguage(words[0]);
	return LANGUAGES.find((code) => languageNames(code).some((n) => holds(label, n)));
}
