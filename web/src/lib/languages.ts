/** Languages, as lowercase BCP 47 primary subtags ('en', 'ja', 'fil', …). Shared by the site and Convex.
 * Spoken languages are the ones the pipeline can transcribe and align (learnsubs/langs/). Translation languages are
 * the ones a viewer can read glosses in; learnsubs/langs/names.py names the same set for the pipeline's prompts. */

export const SPOKEN = ['zh', 'ru', 'ar', 'en', 'hi', 'ur', 'fa', 'es', 'ko', 'tr', 'he', 'uk', 'id', 'pt', 'ja', 'fr', 'de', 'sw'] as const;
export type SpokenLanguage = (typeof SPOKEN)[number];
export const isSpoken = (code: string | null | undefined): code is SpokenLanguage => SPOKEN.includes(code as SpokenLanguage);

/** A spoken language's reading aids, from its pipeline module (learnsub "read" pairs, Word.kana and Word.romaji):
 * `above` is the first of the pair, drawn as ruby over the word or `inline` in its place (stress or vowel marks
 * added); `line` is the second, a line of the words romanized under the src line. Stored as readings.furigana and
 * readings.romaji (picked.svelte.ts). */
export interface ReadingAids { above?: { label: string; mode: 'ruby' | 'inline' }; line?: { label: string } }
const stress = { label: 'Stress marks', mode: 'inline' } as const, vowels = { label: 'Vowel marks', mode: 'inline' } as const;
export const READING_AIDS: Record<string, ReadingAids> = {
	ja: { above: { label: 'Furigana', mode: 'ruby' }, line: { label: 'Romaji' } },
	zh: { above: { label: 'Pinyin', mode: 'ruby' } },
	ko: { line: { label: 'Romanization' } },
	hi: { line: { label: 'Romanization' } },
	ru: { above: stress }, uk: { above: stress },
	ar: { above: vowels, line: { label: 'Transliteration' } },
	fa: { above: vowels, line: { label: 'Transliteration' } },
	he: { above: vowels, line: { label: 'Transliteration' } },
	ur: { line: { label: 'Roman Urdu' } }
};
export const readingAids = (lang: string | null | undefined): ReadingAids | undefined => (lang ? READING_AIDS[lang] : undefined);
/** Theme fields for the reading aids the viewer has switched on, as far as `lang` has them. */
export function readingTheme(lang: string | null | undefined, on: { furigana: boolean; romaji: boolean } | null) {
	const aids = on ? readingAids(lang) : undefined;
	return { show_furigana: !!aids?.above && on!.furigana, show_romaji: !!aids?.line && on!.romaji, reading_inline: aids?.above?.mode === 'inline' };
}

/** Languages written right to left, spoken or translation. */
const RTL = new Set(['ar', 'fa', 'he', 'ps', 'ur']);
export const isRtl = (lang: string | null | undefined) => !!lang && RTL.has(lang);
export const textDir = (lang: string | null | undefined) => (isRtl(lang) ? 'rtl' : 'ltr');

/** ISO 639-1 code (or 639-3 where there is none) → ISO 639-2 codes (terminology and bibliographic). */
const ISO3: Record<string, string[]> = {
	af: ['afr'], am: ['amh'], ar: ['ara'], az: ['aze'], be: ['bel'], bg: ['bul'], bn: ['ben'], bs: ['bos'], ca: ['cat'],
	cs: ['ces', 'cze'], cy: ['cym', 'wel'], da: ['dan'], de: ['deu', 'ger'], el: ['ell', 'gre'], en: ['eng'], eo: ['epo'],
	es: ['spa'], et: ['est'], eu: ['eus', 'baq'], fa: ['fas', 'per'], fi: ['fin'], fil: ['fil', 'tgl', 'tl'], fr: ['fra', 'fre'],
	ga: ['gle'], gl: ['glg'], gu: ['guj'], he: ['heb', 'iw'], hi: ['hin'], hr: ['hrv'], hu: ['hun'], hy: ['hye', 'arm'],
	id: ['ind', 'in'], is: ['isl', 'ice'], it: ['ita'], ja: ['jpn'], ka: ['kat', 'geo'], kk: ['kaz'], km: ['khm'], kn: ['kan'],
	ko: ['kor'], ky: ['kir'], lo: ['lao'], lt: ['lit'], lv: ['lav'], mk: ['mkd', 'mac'], ml: ['mal'], mn: ['mon'], mr: ['mar'],
	ms: ['msa', 'may'], my: ['mya', 'bur'], nb: ['nob', 'no', 'nor'], ne: ['nep'], nl: ['nld', 'dut'], pa: ['pan'], pl: ['pol'],
	ps: ['pus'], pt: ['por'], ro: ['ron', 'rum'], ru: ['rus'], si: ['sin'], sk: ['slk', 'slo'], sl: ['slv'], sq: ['sqi', 'alb'],
	sr: ['srp'], sv: ['swe'], sw: ['swa'], ta: ['tam'], te: ['tel'], th: ['tha'], tr: ['tur'], uk: ['ukr'], ur: ['urd'],
	uz: ['uzb'], vi: ['vie'], yue: ['yue'], zh: ['zho', 'chi', 'cmn'], zu: ['zul']
};
/** Languages a viewer can choose as their own, and have glosses written in. */
export const LANGUAGES = Object.keys(ISO3);
const ALIAS = new Map(Object.entries(ISO3).flatMap(([code, others]) => others.map((o) => [o, code])));

/** A language tag of any common form ('jpn', 'ja-JP', 'pt_BR', 'iw') as its primary subtag ('ja', 'pt', 'he'). */
export function normalizeLanguage(tag: string): string {
	const primary = tag.trim().toLowerCase().replace(/_/g, '-').split('-')[0];
	return ALIAS.get(primary) ?? primary;
}
/** A translation language must be one the pipeline can name in its prompts. */
export const isTranslationLanguage = (code: string) => Object.hasOwn(ISO3, code);

const displayNames = (locale: string) => { try { return new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' }); } catch { return undefined; } };
/** A language's English name ('Japanese'), or its code when the runtime can't name it. */
export function languageName(code: string): string {
	if (code === 'und') return 'Unknown language';
	try { return displayNames('en')?.of(code) ?? code; } catch { return code; }
}

/** Languages' English names in alphabetical order as a list: 'French, Japanese and Russian' (or 'or'). */
export function languageList(codes: readonly string[], type: 'conjunction' | 'disjunction' = 'conjunction') {
	const names = codes.map(languageName).sort((a, b) => a.localeCompare(b));
	try { return new Intl.ListFormat('en', { type }).format(names); } catch { return names.join(', '); }
}

/** The language a track's free-text name gives, e.g. 'Japanese', '日本語', 'Français (SDH)' or just 'jpn', or undefined. */
export function languageFromName(name: string): string | undefined {
	const text = name.normalize('NFKC').toLowerCase().trim();
	const words = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	// A bare code counts only as the whole name: 'it', 'is', 'may' and 'per' are also words.
	if (words.length === 1 && (Object.hasOwn(ISO3, words[0]) || ALIAS.has(words[0]))) return normalizeLanguage(words[0]);
	const english = displayNames('en'), own = (code: string) => displayNames(code);
	for (const code of LANGUAGES) {
		for (const n of [english?.of(code), own(code)?.of(code)].map((n) => n?.toLowerCase())) {
			if (!n) continue;
			// Names in scripts without spaces ('日本語') are matched anywhere in the text.
			const unspaced = !/\p{Script=Latin}|\p{Script=Cyrillic}|\p{Script=Greek}/u.test(n);
			if (unspaced ? text.includes(n) : new RegExp(`(^|[^\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'u').test(text)) return code;
		}
	}
	return undefined;
}
