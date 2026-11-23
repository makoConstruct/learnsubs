/** What language a subtitle track or file is in, when nothing tags it: its name, then its text; and, for one tagged or
 * named Chinese or Cantonese, which of the two its text is. */
import { isChinese, isTranslationLanguage, languageFromName, normalizeLanguage } from '../languages';
import type { HanScript } from '../learnsub/v3';
import { hanScript } from '../render/han-script';
import { assText, parseTimed } from './parse';

/** A subtitle file's dialogue lines, as plain text: SRT and WebVTT cues, or an ASS script's Dialogue lines. */
export function dialogueTexts(text: string): string[] {
	if (/^\[Events\]/m.test(text)) {
		return text.split(/\r?\n/).filter((line) => line.startsWith('Dialogue:'))
			.map((line) => assText(line.split(',').slice(9).join(','))).filter(Boolean);
	}
	return parseTimed(text).map((cue) => cue.text).filter(Boolean);
}

// Scripts that belong to one language among those a translation can be in, or narrow it to a few.
const SCRIPTS: [RegExp, string | string[]][] = [
	[/\p{Script=Hangul}/u, 'ko'], [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, 'ja'], [/\p{Script=Thai}/u, 'th'],
	[/\p{Script=Lao}/u, 'lo'], [/\p{Script=Khmer}/u, 'km'], [/\p{Script=Myanmar}/u, 'my'], [/\p{Script=Georgian}/u, 'ka'],
	[/\p{Script=Armenian}/u, 'hy'], [/\p{Script=Hebrew}/u, 'he'], [/\p{Script=Greek}/u, 'el'], [/\p{Script=Sinhala}/u, 'si'],
	[/\p{Script=Gujarati}/u, 'gu'], [/\p{Script=Gurmukhi}/u, 'pa'], [/\p{Script=Bengali}/u, 'bn'], [/\p{Script=Tamil}/u, 'ta'],
	[/\p{Script=Telugu}/u, 'te'], [/\p{Script=Kannada}/u, 'kn'], [/\p{Script=Malayalam}/u, 'ml'], [/\p{Script=Ethiopic}/u, 'am'],
	[/\p{Script=Han}/u, ['zh', 'yue']], [/\p{Script=Devanagari}/u, ['hi', 'mr', 'ne']], [/\p{Script=Arabic}/u, ['ar', 'fa', 'ur', 'ps']],
	[/\p{Script=Cyrillic}/u, ['ru', 'uk', 'be', 'bg', 'mk', 'sr', 'kk', 'ky', 'mn']], [/\p{Script=Latin}/u, []]
];
// Letters only one of a script's languages uses (or that rule some out), and its commonest words: enough to tell them
// apart in a few hundred lines. A language with neither isn't told from its neighbours, and nothing is said. Cantonese's
// 係 ("to be") is not the one in written Chinese's 關係 ("relation"; 关係 half converted).
const LETTERS: Record<string, RegExp> = {
	uk: /[ієїґ]/, be: /[ўі]/, kk: /[әғқңөұүһ]/, mk: /[ќѓѕ]/, sr: /[ђћ]/, ru: /[ыэё]/, ky: /[ңөү]/, mn: /[өү]/,
	fa: /[پچژگ]/, ur: /[ہےٹڈڑں]/, ps: /[ښږڅځټډړ]/, yue: /[嘅冇咗唔喺嘢佢哋啲]|(?<![關关])係/
};
const WORDS: Record<string, string> = {
	en: 'the you and is to it that of what in this not i a was have me are we', fr: 'je de pas le la est vous que et les un tu ce une il on',
	de: 'ich und nicht die das ist du der es sie ein zu was wir mit', es: 'que de no la el es y lo en un a me se por qué',
	pt: 'que não de o é a e um você eu se do para isso da', it: 'che non di è il la e un mi ti per sono cosa lo',
	nl: 'ik je het de niet een is dat van wat en we zijn op', sv: 'jag det är inte du och att en på vi har som med',
	da: 'jeg det er ikke du og at en på vi har med som til', nb: 'jeg det er ikke du og at en på vi har med som til ikkje',
	fi: 'on ja en se ei että minä sinä mitä hän tämä me ole', pl: 'nie się to że jest w na i co tak mnie ja jak',
	cs: 'to je se že na a jsem co jak ale v tak mě ty', sk: 'to je sa že na a som čo ako ale v tak ma ty',
	ro: 'nu și că eu e să în ce o a mai pe este', hu: 'a az nem és hogy van egy is meg mi ez de',
	tr: 've bir bu ne de için ben sen o da mı var değil', id: 'yang tidak aku kau ini itu dan di apa kita saya ke',
	ms: 'yang tidak aku kau ini itu dan di apa kita saya ke tak', vi: 'không tôi là có anh em này và được một những đi',
	ca: 'que no de la el és i en un em per amb és què', hr: 'je ne da se i to u što sam ti mi ali',
	sl: 'je ne da se in to v kaj sem ti mi ampak', ru: 'и не что я в это ты на он мы с как', uk: 'і не що я в це ти на він ми з як',
	bg: 'и не да е на това ти се какво аз ще', hi: 'है के में की नहीं और हूँ को से तुम', mr: 'आहे नाही आणि मी तू हे ते काय',
	ne: 'छ हो र म तिमी यो के छैन गर्न', ar: 'في من لا أن هذا ما على هل', fa: 'است را این من که به از نه', ur: 'ہے کے میں کی نہیں اور کیا یہ'
};
const wordSets = Object.fromEntries(Object.entries(WORDS).map(([code, words]) => [code, new Set(words.split(' '))]));

/** The language most of these lines are in, among those a translation can be in, or null when they don't say clearly. */
export function languageFromText(lines: readonly string[]): string | null {
	const text = lines.slice(0, 400).join('\n');
	const letters = [...text].filter((c) => /\p{L}/u.test(c));
	if (letters.length < 40) return null;
	// The script most letters are in. Kana among Han says Japanese however few, as does Hangul.
	const counts = SCRIPTS.map(([pattern, codes]) => ({ codes, n: letters.filter((c) => pattern.test(c)).length }));
	if (counts[1].n >= letters.length * 0.05) return 'ja';
	const main = counts.reduce((a, b) => (b.n > a.n ? b : a));
	if (main.n < letters.length * 0.6) return null;
	if (typeof main.codes === 'string') return main.codes;
	const candidates = main.codes.length ? main.codes : Object.keys(WORDS).filter((code) => !/[^\p{Script=Latin}\s]/u.test(WORDS[code]));
	// The commonest words, and how many of the letters only some of these languages use.
	const words = text.toLowerCase().split(/[^\p{L}\p{M}']+/u).filter(Boolean);
	const said = (code: string) => (wordSets[code] ? words.filter((w) => wordSets[code].has(w)).length / Math.max(1, words.length) : 0);
	const telling = (code: string) => (LETTERS[code] ? new Set(text.match(new RegExp(LETTERS[code].source, 'gu'))).size : 0);
	const [best, next] = candidates.map((code) => ({ code, s: said(code) + 0.03 * telling(code) })).sort((a, b) => b.s - a.s);
	// Han without Cantonese's own characters is read as Chinese; otherwise an unclear lead says nothing.
	if (!best || best.s < 0.06 || (next && best.s < next.s * 1.3)) return main.codes[0] === 'zh' ? 'zh' : null;
	return isTranslationLanguage(best.code) ? best.code : null;
}

/** What a subtitle file's dialogue is in, each left out where its text doesn't say: its language (languageFromText) and
 * its Chinese script (hanScript). A track's textLanguage and textScript (track-choice.ts TrackChoice). */
export function textTraits(text: string): { textLanguage?: string; textScript?: HanScript } {
	const lines = dialogueTexts(text), textLanguage = languageFromText(lines), textScript = hanScript(lines);
	return { ...(textLanguage ? { textLanguage } : {}), ...(textScript ? { textScript } : {}) };
}
/** Subtitle tracks with what their dialogue was read as (textTraits), where `texts` holds a track's text by its number;
 * a track whose text isn't there is left as it is. How the Get page and the debugger (scripts/choose-tracks.ts) give
 * track-choice.ts the tracks a file's texts were read from, so both choose alike. */
export function withTextTraits<T extends { number: number }>(tracks: readonly T[], texts: ReadonlyMap<number, string>): T[] {
	return tracks.map((t) => { const text = texts.get(t.number); return text === undefined ? t : { ...t, ...textTraits(text) }; });
}

/** A subtitle file's or track's language: its tag, its name (a file's, `film.fr.srt` or `Film French.srt`), its text,
 * else `fallback`. Only a language a translation can be in counts. Where the tag, the track's name or the file's name
 * says Chinese or Cantonese and the text is one of them, the text's: Hong Kong releases tag written Cantonese and written
 * Chinese alike. */
export function subtitleLanguage(source: { tag?: string; name?: string; fileName?: string }, lines: readonly string[] | undefined, fallback: string): string {
	const usable = (code: string | null | undefined) => (code && isTranslationLanguage(code) ? code : undefined);
	const tag = source.tag ? normalizeLanguage(source.tag) : undefined;
	const fromFile = () => {
		if (!source.fileName) return undefined;
		const parts = source.fileName.replace(/\.[^.]+$/, '').split(/[.\s_[\]()]+/).filter(Boolean);
		// A code is trusted only at the end, where players put it (film.fr.srt, film.pt-BR.srt, film_ENG.srt).
		for (const part of parts.slice(-2).reverse()) if (/^[a-z]{2,3}(-[a-z0-9]{2,4})?$/i.test(part) && usable(normalizeLanguage(part))) return normalizeLanguage(part);
		return usable(languageFromName(parts.slice(-2).join(' ')));
	};
	const fromText = () => usable(lines && languageFromText(lines));
	const labelled = usable(tag) ?? usable(source.name && languageFromName(source.name)) ?? fromFile();
	if (!labelled) return fromText() ?? fallback;
	const read = isChinese(labelled) ? fromText() : undefined;
	return read && isChinese(read) ? read : labelled;
}
