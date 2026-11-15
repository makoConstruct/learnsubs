/** Languages, as lowercase BCP 47 primary subtags ('en', 'ja', 'fil', …). Shared by the site and Convex.
 * learnsubs/langs/languages.json is the one list, which the pipeline reads too. Spoken languages are the ones the
 * pipeline can transcribe and align (learnsubs/langs/). Translation languages are the ones a viewer can read
 * glosses in. */
import registry from '../../../learnsubs/langs/languages.json' with { type: 'json' };

/** A reading aid of a spoken language, as its record has it: `id` names its label in the catalogue (site.reading.<id>),
 * `draw` is how the aid over a word is drawn, `by` who writes it ('llm': a model, which costs per source character). */
interface Aid { id: string; draw?: string; by: string }
/** What the site reads of a language's `spoken` record (the pipeline reads the rest: learnsubs/langs/__init__.py). */
interface Spoken { iso3: string; transcriber?: string; aids?: { above?: Aid; below?: Aid } }
export interface LanguageInfo { name: string; aliases: string[]; names?: string[]; script: string; rtl?: boolean; segmenter?: string; font?: string; spoken?: Spoken }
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
/** The lang attribute for text in `code` written in `script`: 'zh-Hant' for traditional Chinese, so the browser falls
 * back to traditional glyphs too, and the plain code where the script is the language's own or not known. */
export const langTag = (code: string, script?: string | null) =>
	code && script && script !== info(code)?.script ? `${code}-${script}` : code;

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
/** Whether `language` is one a work was made in: `originals`, the languages of its native titles, regional forms aside. */
export const isOriginalLanguage = (language: string, originals: readonly string[]) =>
	originals.some((original) => normalizeLanguage(original) === normalizeLanguage(language));
/** A translation language must be one the pipeline can name in its prompts. */
export const isTranslationLanguage = (code: string) => !!info(code);

const displayNames = (locale: string) => { try { return new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' }); } catch { return undefined; } };
/** The language the site is shown in (i18n/index.svelte.ts sets it): language names and lists are written in it.
 * English where nothing sets it, as in Convex. */
let displayLocale = 'en', unknown = 'Unknown language';
/** `unknownLanguage`: what 'und' (subtitles in a language nobody said) is called in it. */
export const setDisplayLocale = (locale: string, unknownLanguage = 'Unknown language') => { displayLocale = locale; unknown = unknownLanguage; };
export const displayLocaleNow = () => displayLocale;
/** A language's name in the site's language ('Japanese', 'Japanisch'), or its code when the runtime can't name it. */
export function languageName(code: string): string {
	if (code === 'und') return unknown;
	try { return displayNames(displayLocale)?.of(code) ?? displayNames('en')?.of(code) ?? code; } catch { return code; }
}

/** Languages' names in alphabetical order as a list in the site's language: 'French, Japanese and Russian' (or 'or'). */
export function languageList(codes: readonly string[], type: 'conjunction' | 'disjunction' = 'conjunction') {
	const names = codes.map(languageName).sort((a, b) => a.localeCompare(b, displayLocale));
	try { return new Intl.ListFormat(displayLocale, { type }).format(names); } catch { return names.join(', '); }
}

/** Without diacritics: 'Māori' and 'Français' are often typed 'Maori' and 'Francais'. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');

const NAMES = new Map<string, string[]>();
/** What a track may call language `code`, lower-case: its English and own names ('japanese', '日本語') and languages.json's
 * `names` ('nihongo'). Not its codes (`info(code).aliases`). */
export function languageNames(code: string): string[] {
	let names = NAMES.get(code);
	if (!names) {
		names = [displayNames('en')?.of(code), displayNames(code)?.of(code), ...(info(code)?.names ?? [])].filter((n): n is string => !!n).map((n) => n.toLowerCase());
		NAMES.set(code, names);
	}
	return names;
}

/** The language a track's free-text name gives, e.g. 'Japanese', '日本語', 'Français (SDH)', 'Maori', 'Farsi' or just
 * 'jpn', or undefined. Names are languageNames. */
export function languageFromName(name: string): string | undefined {
	const text = name.normalize('NFKC').toLowerCase().trim(), folded = fold(text);
	const words = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	// A bare code counts only as the whole name: 'it', 'is', 'may' and 'per' are also words.
	if (words.length === 1 && (info(words[0]) || ALIAS.has(words[0]))) return normalizeLanguage(words[0]);
	for (const code of LANGUAGES) {
		for (const n of languageNames(code)) {
			// Names in scripts without spaces ('日本語') are matched anywhere in the text.
			const unspaced = !/\p{Script=Latin}|\p{Script=Cyrillic}|\p{Script=Greek}/u.test(n);
			if (unspaced ? text.includes(n) : new RegExp(`(^|[^\\p{L}])${fold(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'u').test(folded)) return code;
		}
	}
	return undefined;
}
