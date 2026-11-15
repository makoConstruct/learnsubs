import { info, isOriginalLanguage, languageFromName, languageNames, normalizeLanguage } from '../languages';
/** Embedded metadata wins; names fill missing language tags and distinguish full dialogue from partial tracks. */
export type TrackChoice = Readonly<{
	number: number; language: string; name: string; isDefault: boolean; supported: boolean;
	isForced?: boolean; commentary?: boolean; description?: boolean; original?: boolean;
}>;

const words = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function trackLanguage(track: Pick<TrackChoice, 'language' | 'name'>): string {
	const tag = normalizeLanguage(track.language);
	if (tag && !['und', 'mul', 'zxx', 'mis'].includes(tag)) return tag;
	return languageFromName(track.name) ?? 'und';
}

function best(tracks: readonly TrackChoice[], score: (t: TrackChoice) => number): number | null {
	const candidates = tracks.filter((t) => t.supported);
	return candidates.reduce<TrackChoice | null>((a, b) => !a || score(b) > score(a) ? b : a, null)?.number ?? null;
}

/** A commentary or description track: never what a film's dialogue is matched by, or played by default. */
export function isSecondaryTrack(t: { name?: string; commentary?: boolean; description?: boolean }): boolean {
	return !!(t.commentary || t.description || /\b(commentary|descriptive|audio description|described audio)\b/.test(words(t.name ?? '')));
}

export function defaultAudio(tracks: readonly TrackChoice[], language: string | null): number | null {
	const preferred = language && trackLanguage({ language, name: '' });
	return best(tracks, (t) => {
		return (trackLanguage(t) === preferred ? 100 : 0) - (isSecondaryTrack(t) ? 200 : 0) + (t.isDefault ? 5 : 0) + (t.original ? 3 : 0);
	});
}

/** The language a learnsub would be made in, from the audio tracks' language tags: the first of `preferred` (a series'
 * languages, then the one the viewer is learning) that a track is in, else the first of `spoken` the tracks are in other
 * than the viewer's own (`native`; a dual-audio release's dub in their own language is not what they came to learn),
 * else their own. Null when no track is in one of `spoken`. */
export function defaultSpoken<L extends string>(audio: readonly string[], spoken: readonly L[], preferred: readonly L[], native: string): L | null {
	const tagged = audio.map((a) => spoken.find((l) => normalizeLanguage(a) === l)).filter((l): l is L => !!l);
	return preferred.find((l) => tagged.includes(l)) ?? tagged.find((l) => l !== native) ?? tagged[0] ?? null;
}

/** The fullest track in `language` (the viewer's own, for translations), or null. */
export function defaultSubtitles(tracks: readonly TrackChoice[], language: string): number | null {
	return best(tracks.filter((t) => trackLanguage(t) === language), (t) => subtitleScore(t, language));
}
/** Words that mark a track as subtitles for the deaf and hard of hearing (speaker names, sounds), in words() form. */
const SDH = /\b(?:sdh|cc|closed captions?|hearing impaired|hard of hearing)\b/;
/** How full a track in `language` is: what defaultSubtitles takes the highest of. */
function subtitleScore(t: TrackChoice, language: string): number {
	const name = words(t.name);
	const full = /\b(full|dialogue|dialog)\b/.test(name) && !/\b(no|non) dialogue\b/.test(name);
	const partial = t.isForced || (!full && (/\b(signs?|songs?|forced)\b/.test(name) || /\bs\s*[&+/]\s*s\b/i.test(t.name)));
	return (full ? 20 : 0) - (partial ? 100 : 0) + (t.isDefault ? 3 : 0) - (SDH.test(name) ? 1 : 0)
		+ (language === 'zh' && trackScript(t) === 'Hans' ? 0.5 : 0); // of equals, simplified (as defaultSpokenSubtitles)
}

/** Partial translations are never a source transcript, regardless of the language tag. */
export function isPartialSubtitle(track: Pick<TrackChoice, 'name' | 'isForced' | 'commentary' | 'description'>): boolean {
	const name = words(track.name ?? '');
	return !!(track.isForced || track.commentary || track.description ||
		/\b(signs?|songs?|forced|karaoke|lyrics?|typesetting|partial|foreign|op|ed|opening|ending|commentary|description)\b|\bs s\b|\b(?:no|non) dialogue\b/.test(name));
}

/** Whether `language` is probably a dub, where subtitles in it are most likely a translation of the original and not
 * what's said. `originals`: the work's original languages, if known. Otherwise a file with several languages could be either. */
export function likelyDub(language: string, originals: readonly string[], audio: readonly string[]): boolean {
	if (originals.length) return !isOriginalLanguage(language, originals);
	return new Set(audio.map(normalizeLanguage).filter(code => code && !['und', 'mul', 'zxx', 'mis'].includes(code))).size > 1;
}

const SIMPLIFIED = /简|簡[体體中]|(?<![a-z])(?:chs|sc|simplified|gbk?)(?![a-z])/i;
const TRADITIONAL = /繁|正體|(?<![a-z])(?:cht|tc|traditional|big5)(?![a-z])/i;
/** The Chinese script a track says it is in: from its tag's script or region subtag ('zh-Hans', 'zh-TW'), else from its
 * name ('简体中文', '繁體中文', 'CHS'). Undefined when neither says, or the name says both ('简繁双语'). */
export function trackScript(t: { language: string; name?: string }): 'Hans' | 'Hant' | undefined {
	const subtags = t.language.trim().toLowerCase().split(/[-_]/).slice(1);
	for (const [script, codes] of [['Hans', ['hans']], ['Hant', ['hant']], ['Hans', ['cn', 'sg']], ['Hant', ['tw', 'hk', 'mo']]] as const)
		if (subtags.some((s) => (codes as readonly string[]).includes(s))) return script;
	const name = (t.name ?? '').normalize('NFKC'), hans = SIMPLIFIED.test(name), hant = TRADITIONAL.test(name);
	return hans === hant ? undefined : hans ? 'Hans' : 'Hant';
}

/** Words that only say which Chinese script a track is in: 'Chinese (Simplified)' and '中文（繁體）' are plain labels. */
const SCRIPT_WORDS = new Set(['simplified', 'traditional', '简体', '簡體', '簡体', '繁體', '繁体', '正體', '简', '繁', 'hans', 'hant', 'chs', 'cht', 'sc', 'tc', 'gb', 'big5']);
function withoutScript(name: string): string {
	const w = name.split(' ');
	while (w.length > 1 && SCRIPT_WORDS.has(w[w.length - 1])) w.pop();
	while (w.length > 1 && SCRIPT_WORDS.has(w[0])) w.shift();
	return w.join(' ');
}

/** Conservative spoken-language defaults: plain language labels only, and no guessing between candidates, except that
 * of a simplified and a traditional Chinese track, the simplified one (the script the pipeline and the site write). */
export function defaultSpokenSubtitles(tracks: readonly TrackChoice[], language: string): number | null {
	return onlyOne(spokenCandidates(tracks, language), language);
}
/** The one of `candidates`, or the simplified of a simplified and a traditional Chinese pair; else null. */
function onlyOne(candidates: readonly TrackChoice[], language: string): number | null {
	if (candidates.length === 2 && language === 'zh') {
		const scripts = candidates.map(trackScript);
		if (scripts.includes('Hans') && scripts.includes('Hant')) return candidates[scripts.indexOf('Hans')].number;
	}
	return candidates.length === 1 ? candidates[0].number : null;
}

// '', 'jpn', 'Japanese' or '日本語', or the language's names together ('Japanese (日本語)', 'Japanese [ja]'), but not
// 'Japanese (Signs)', 'Japanese 2' or 'English (日本語)'; for Chinese, a script before or after the name is allowed
// ('Chinese (Simplified)', '中文（繁體）', 'Simplified Chinese').
function plainLabel(t: TrackChoice, language: string): boolean {
	return plainName(words(t.name ?? ''), language);
}
function plainName(name: string, language: string): boolean {
	if (language === 'zh') name = withoutScript(name);
	if (!name.includes(' ')) return !name || languageFromName(name) === language;
	return onlyNames(name.split(' '), language);
}
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');
/** Whether `tokens` (words() form) are nothing but `language`'s names (languageNames) and codes, each whole, in any
 * order: 'japanese 日本語', 'indonesian bahasa indonesia', 'japanese ja'. */
function onlyNames(tokens: readonly string[], language: string): boolean {
	const names = [...languageNames(language), language, ...(info(language)?.aliases ?? [])]
		.map((n) => fold(words(n)).split(' ')).filter((n) => n[0]).sort((a, b) => b.length - a.length);
	const t = tokens.map(fold);
	for (let i = 0; i < t.length;) {
		const n = names.find((n) => n.every((w, j) => t[i + j] === w));
		if (!n) return false;
		i += n.length;
	}
	return true;
}
// A plain label but for its SDH words: 'SDH', 'Japanese (SDH)', '日本語 [CC]', 'English (Hearing Impaired)'.
function sdhLabel(t: TrackChoice, language: string): boolean {
	const name = words(t.name ?? '');
	return SDH.test(name) && plainName(name.replace(new RegExp(SDH.source, 'g'), ' ').replace(/ +/g, ' ').trim(), language);
}
/** The tracks defaultSpokenSubtitles chooses between. */
function spokenCandidates(tracks: readonly TrackChoice[], language: string): TrackChoice[] {
	return tracks.filter(t => t.supported && !isPartialSubtitle(t) && trackLanguage(t) === language && plainLabel(t, language));
}
/** The SDH tracks in `language` (sdhLabel), which chooseSubtitles falls back on when no track has a plain label. */
function sdhCandidates(tracks: readonly TrackChoice[], language: string): TrackChoice[] {
	return tracks.filter(t => t.supported && !isPartialSubtitle(t) && trackLanguage(t) === language && sdhLabel(t, language));
}

export type AudioChoice = { number: number; language: string; name?: string };
/** A track a decision looked at: its score where the rule scores tracks, and why, in English for the debugger only. */
export type Considered = { number: number; score: number | null; note: string };
export type Decision<T> = { value: T; rule: string; considered: Considered[] };
export type TrackDecisions<L extends string> = {
	lang: Decision<L | null>; audioTrack: Decision<number | null>;
	trSubs: Decision<number | null>; srcSubs: Decision<number | null>; dub: boolean;
};
type ChoiceInput<L extends string> = {
	audio: readonly AudioChoice[]; text: readonly TrackChoice[];
	spoken: readonly L[]; native: string; learning: string | null;
	/** A series' languages. */
	preferred?: readonly L[];
	/** The work's original languages. */
	originals?: readonly string[];
	/** The viewer's choice: given (even as null), it stands, as rule "given". */
	lang?: L | null;
};
const UNTAGGED = ['', 'und', 'mul', 'zxx', 'mis'];

/** The Get page's defaults, in the order it takes them: the spoken language (defaultSpoken; untagged audio leaves it to
 * the one being learned), the audio track (the first in that language, else the first), then chooseSubtitles. Each
 * decision says which rule made it and what it looked at. */
export function chooseTracks<L extends string>(input: ChoiceInput<L>): TrackDecisions<L> {
	const { audio, spoken, native } = input, preferred = input.preferred ?? [];
	const learning = spoken.find((l) => l === input.learning);
	const lang: Decision<L | null> = input.lang !== undefined ? { value: input.lang, rule: 'given', considered: [] } : spokenLanguage();
	function spokenLanguage(): Decision<L | null> {
		const considered = audio.map((a) => {
			const code = normalizeLanguage(a.language);
			return { number: a.number, score: null, note: UNTAGGED.includes(code) ? 'untagged' : spoken.includes(code as L) ? `in ${code}` : `in ${code}, not a spoken language` };
		});
		const tagged = defaultSpoken(audio.map((a) => a.language), spoken, [...preferred, ...(learning ? [learning] : [])], native);
		if (tagged) {
			const rule = preferred.includes(tagged) ? 'series' : tagged === learning ? 'learning' : tagged !== native ? 'first-foreign' : 'native';
			return { value: tagged, rule, considered };
		}
		const untagged = !audio.some((a) => !UNTAGGED.includes(normalizeLanguage(a.language)));
		return untagged && learning ? { value: learning, rule: 'untagged-learning', considered } : { value: null, rule: 'none', considered };
	}
	const spokenIn = lang.value;
	const inLanguage = audio.find((a) => !!spokenIn && normalizeLanguage(a.language) === spokenIn);
	const audioTrack: Decision<number | null> = {
		value: (inLanguage ?? audio[0])?.number ?? null,
		rule: inLanguage ? 'in-language' : audio.length ? 'first' : 'none',
		considered: audio.map((a) => ({ number: a.number, score: null, note: `in ${normalizeLanguage(a.language) || 'und'}` })),
	};
	return { lang, audioTrack, ...chooseSubtitles({ ...input, lang: spokenIn }) };
}

/** The subtitles' defaults for a spoken language already chosen: the fullest translation in the viewer's own language,
 * unless that is what's spoken (defaultSubtitles); and the spoken subtitles defaultSpokenSubtitles chooses, else, when no
 * track in the language has a plain label, the one labelled SDH (rule "sdh": its speaker names and sounds are less
 * trouble than a transcription's mishearings); none when the language is likely a dub (likelyDub), which is transcribed. */
export function chooseSubtitles<L extends string>(input: ChoiceInput<L> & { lang: L | null }): Pick<TrackDecisions<L>, 'trSubs' | 'srcSubs' | 'dub'> {
	const { text, native, lang } = input;
	const trConsidered = text.map((t) => trackLanguage(t) !== native ? { number: t.number, score: null, note: `in ${trackLanguage(t)}` }
		: !t.supported ? { number: t.number, score: null, note: 'unsupported' }
		: { number: t.number, score: subtitleScore(t, native), note: `in ${native}` });
	const tr = lang === native ? null : defaultSubtitles(text, native);
	const trSubs = { value: tr, rule: lang === native ? 'native-spoken' : tr !== null ? 'fullest' : 'none', considered: trConsidered };

	const dub = !!lang && likelyDub(lang, input.originals ?? [], input.audio.map((a) => a.language));
	const candidates = lang ? spokenCandidates(text, lang) : [], sdh = lang ? sdhCandidates(text, lang) : [];
	const srcConsidered = !lang ? [] : text.map((t) => ({ number: t.number, score: null,
		note: candidates.includes(t) ? 'plain' : sdh.includes(t) ? (candidates.length ? 'SDH; a plain track comes first' : 'SDH')
			: !t.supported ? 'unsupported' : isPartialSubtitle(t) ? 'partial'
			: trackLanguage(t) !== lang ? `in ${trackLanguage(t)}` : `label not plain: ${t.name}` }));
	// SDH only when there's no plain track at all: two plain tracks are ambiguous, not a reason to take a third.
	const pool = candidates.length ? candidates : sdh;
	const src = lang && !dub ? onlyOne(pool, lang) : null;
	const rule = !lang ? 'none' : dub ? 'dub'
		: src !== null ? (pool === sdh ? 'sdh' : candidates.length === 2 ? 'simplified' : 'only-plain') : pool.length > 1 ? 'ambiguous' : 'none';
	return { trSubs, srcSubs: { value: src, rule, considered: srcConsidered }, dub };
}
