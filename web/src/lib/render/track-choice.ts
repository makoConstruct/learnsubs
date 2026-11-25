import { holdsName, info, intlLanguageNames, isChinese, isOriginalLanguage, isSpoken, languageFromName, languageName, languageNames, NO_LANGUAGE_CODES, normalizeLanguage, primarySubtag, scriptOfTag, spokenName, statedLanguage } from '../languages';
import type { HanScript } from '../learnsub/v3';
/** Embedded metadata wins; names fill missing language tags and distinguish full dialogue from partial tracks. */
export type TrackChoice = Readonly<{
	number: number; language: string; name: string; isDefault: boolean; supported: boolean;
	isForced?: boolean; commentary?: boolean; description?: boolean; original?: boolean;
	/** What a subtitle track's dialogue was read as (text-language.ts textTraits), set by whoever has read it (the Get
	 * page and the debugger, through withTextTraits): its language and its Chinese script. They count only where the tag
	 * or name says Chinese or Cantonese and the text was read as one of them (textDecides), and then decide between those
	 * two (trackLanguage) and the track's script for every choice made by it (scriptOf); otherwise the tag and name
	 * decide. */
	textLanguage?: string; textScript?: HanScript;
}>;

const words = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');
/** A track's language: its tag's, else its name's ('und' for neither). Where that is Chinese or Cantonese and the
 * track's text was read as one of them (textLanguage), the text's: Hong Kong releases tag written Cantonese and written
 * Chinese alike `chi` or `zh`. Any other language its text was read as changes nothing. */
export function trackLanguage(track: Pick<TrackChoice, 'language' | 'name' | 'textLanguage'>): string {
	return textDecides(track) ? track.textLanguage! : labelLanguage(track);
}
/** Whether a track's text decides what it is: its tag or name says Chinese or Cantonese, and its text was read as one. */
function textDecides(track: Pick<TrackChoice, 'language' | 'name' | 'textLanguage'>): boolean {
	return isChinese(labelLanguage(track)) && isChinese(track.textLanguage);
}
/** A track's language by its tag, else its name, with nothing of its text. */
function labelLanguage(track: Pick<TrackChoice, 'language' | 'name'>): string {
	const tag = normalizeLanguage(track.language);
	if (tag && !NO_LANGUAGE_CODES.includes(tag)) return tag;
	return languageFromName(track.name) ?? 'und';
}
/** The debugger's note on a track in `language` (trackLanguage): where its text, not its tag or name, gave it, it says so. */
const languageNote = (t: TrackChoice, language: string) => `in ${language}${language === labelLanguage(t) ? '' : ', by its text'}`;

/** The words of an audio track's title that say it is Mandarin, lower-case: the entries of `zh`'s names that name the
 * spoken variety, not a script (简中, 繁中, chs and cht name scripts). The design's audio rule ("A Cantonese film's
 * tracks") lists 国语, 國語, 普通话 and "Mandarin"; 普通話, 华语 and 華語 are added, as `zh`'s names already read them as
 * Chinese. E0's survey of the library (2026-11-23) found only 国语 "Mandarin" and 粤语 "Cantonese" on audio. */
export const MANDARIN_WORDS: readonly string[] = ['mandarin', '国语', '國語', '普通话', '普通話', '华语', '華語'];
/** The variety of Chinese a track's title names: 'yue' where it holds one of Cantonese's names (languageNames('yue'):
 * 粤语, 粵語, 廣東話, 广东话, "Cantonese") and no MANDARIN_WORDS, 'zh' for the reverse, undefined for neither or both.
 * Matched as languageFromName matches names (holdsName). */
export function namedVariety(name: string): 'yue' | 'zh' | undefined {
	const cantonese = holdsName(name, languageNames('yue')), mandarin = holdsName(name, MANDARIN_WORDS);
	return cantonese === mandarin ? undefined : cantonese ? 'yue' : 'zh';
}
/** An audio track's language: trackLanguage, except that a track it reads as `zh` is Cantonese when its title says so
 * (namedVariety), unless its tag is `cmn`, which says Mandarin. The design's audio rule: a tag of `chi` or `zh` says only
 * Chinese, and The Last Dance, the one film in E0's survey with two Chinese audio tracks, tells them apart only by
 * their titles, 粤语 "Cantonese" and 国语 "Mandarin". A `yue` or `zh-yue` tag is never overridden. */
export function audioTrackLanguage(t: { language: string; name?: string }): string {
	const language = trackLanguage({ language: t.language, name: t.name ?? '' });
	if (language !== 'zh' || primarySubtag(t.language) === 'cmn') return language;
	return namedVariety(t.name ?? '') ?? 'zh';
}
/** The language the site reports for an audio track wherever it is sent to Convex or compared with a recording's
 * (media/probe.ts probeMedia: the evidence of registerJob, registerEntry and assess, and checkAudio): its tag, read with
 * its title where the tag says only Chinese. 'yue' where the tag or the title says Cantonese, as audioTrackLanguage reads
 * them; 'cmn' where the tag is `cmn` or says only Chinese and the title says Mandarin (MANDARIN_WORDS), which
 * audioTrackLanguage reads as plain 'zh'; else the tag, normalised as always ('zh' for a Chinese track that says nothing
 * of its variety, 'und' for an untagged one whatever its title). media/compatibility.ts languagesAgree reads it. */
export function reportedAudioLanguage(t: { language: string; name?: string }): string {
	const tag = normalizeLanguage(t.language);
	if (tag !== 'zh') return tag;
	if (primarySubtag(t.language) === 'cmn') return 'cmn';
	const variety = namedVariety(t.name ?? '');
	return variety === 'yue' ? 'yue' : variety === 'zh' ? 'cmn' : 'zh';
}

/** What the Get page adds to an audio track's label (`#1 · Cantonese · 6 ch`, its language as audioName names it): its
 * title, where another of the file's tracks has the same tag (normalised), so the two can be told apart, unless the
 * title only names the language the label names (repeatsLanguage): The Last Dance's two tracks, both tagged Chinese and
 * titled 粤语 "Cantonese" and 国语 "Mandarin", are told apart by their labels' "Cantonese" and "Mandarin". Undefined for
 * a track alone in its language, untitled, or titled only with its language. */
export function audioTitle(track: { language: string; name?: string }, audio: readonly { language: string; name?: string }[]): string | undefined {
	const name = track.name?.trim(), language = normalizeLanguage(track.language);
	return name && audio.some((a) => a !== track && normalizeLanguage(a.language) === language) && !repeatsLanguage(name, audioIn(track), audioName(track), true) ? name : undefined;
}
/** A name as a track's is compared with a language's names: NFKC, lower-case, trimmed, without diacritics. */
const asName = (s: string) => fold(s.normalize('NFKC').toLowerCase().trim());
/** Whether a track's name or title only names its language over again, so the Get page's label, which names it already
 * as `shown`, leaves it out (design part 2: "#6 · English", not "#6 · English · English"): it is empty, or, whole and with
 * case and accents aside, `shown` or one of `code`'s names. For a language other than Chinese those are its English and
 * own names alone (languages.ts intlLanguageNames): the registry's also hold a variety's or region's words, which tell a
 * file's two Spanish tracks, "Latino" and "Castellano", or "Brazilian" Portuguese apart. For Chinese or Cantonese they
 * are languageNames, the registry's included (中文 "Chinese", 粤语 "Cantonese"), and on an `audio` track of Mandarin
 * MANDARIN_WORDS. A name that says more stays: "English (SDH)", "Commentary", and a script, 繁体 "Traditional" or 简中
 * "simplified Chinese" (trackScript), though the registry lists 简中 among Chinese's names, so a file's two scripts stay
 * apart. */
export function repeatsLanguage(name: string | undefined, code: string, shown: string, audio = false): boolean {
	const label = asName(name ?? '');
	if (!label) return true;
	if (trackScript({ language: '', name })) return false;
	const names = !code ? [] : isChinese(code) ? languageNames(code) : intlLanguageNames(code);
	return [...names, shown, ...(audio && code === 'zh' ? MANDARIN_WORDS : [])].some((n) => asName(n) === label);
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
		return (audioTrackLanguage(t) === preferred ? 100 : 0) - (isSecondaryTrack(t) ? 200 : 0) + (t.isDefault ? 5 : 0) + (t.original ? 3 : 0);
	});
}

/** The language a learnsub would be made in, from the audio tracks (audioIn: their tags, read with their titles where a
 * tag says only Chinese): the first of `preferred` (a series' languages), then `learning` (the one the viewer is
 * learning), that a track is in, else the first of `spoken` the tracks are in other than the viewer's own (`native`; a
 * dual-audio release's dub in their own language is not what they came to learn), else their own. Null when no track is
 * in one of `spoken`. A Chinese variety (isChinese, not Mandarin's `zh`: Cantonese today, any added later) that no
 * track is in claims a track that says only Chinese (saysOnlyChinese), as Hong Kong files tag their Cantonese audio: a
 * series' variety where the series is not also in `zh` (one that is reads the track as `zh`, as before), else the
 * learner's (design part 1). Anyone else reads such a track as `zh`. */
export function defaultSpoken<L extends string>(audio: readonly AudioChoice[], spoken: readonly L[], preferred: readonly L[], native: string, learning: L | null = null): L | null {
	const tagged = audio.map((a) => spoken.find((l) => audioIn(a) === l)).filter((l): l is L => !!l);
	const unsaid = audio.some(saysOnlyChinese), seriesInZh = preferred.some((l) => l === 'zh');
	const claims = (l: L, bySeries: boolean) => unsaid && l !== 'zh' && isChinese(l) && !(bySeries && seriesInZh);
	return preferred.find((l) => tagged.includes(l) || claims(l, true))
		?? (learning && (tagged.includes(learning) || claims(learning, false)) ? learning : undefined)
		?? tagged.find((l) => l !== native) ?? tagged[0] ?? null;
}

/** The fullest track in `language` (the viewer's own, for translations), or null; of equal Chinese tracks, the one in
 * `script`: traditional for a job's translation (chooseSubtitles), simplified for the plain player, which knows nothing
 * of the film. */
export function defaultSubtitles(tracks: readonly TrackChoice[], language: string, script: HanScript = 'Hans'): number | null {
	return best(tracks.filter((t) => trackLanguage(t) === language), (t) => subtitleScore(t, language, script));
}
/** A label's words (words() form), one a token. */
const tokens = (s: string): string[] => words(s).split(' ').filter(Boolean);
type Phrase = readonly string[];
/** Phrases as folded tokens, longest first. */
const phraseList = (list: readonly string[]): Phrase[] => list.map((p) => tokens(p).map(fold)).sort((a, b) => b.length - a.length);
/** `t` without every run of tokens that is one of `phrases` (compared folded), and whether there was one. */
function without(t: readonly string[], phrases: readonly Phrase[]): { rest: string[]; found: boolean } {
	const rest: string[] = [];
	let found = false;
	for (let i = 0; i < t.length;) {
		const p = phrases.find((p) => p.every((w, j) => i + j < t.length && fold(t[i + j]) === w));
		if (p) { found = true; i += p.length; } else rest.push(t[i++]);
	}
	return { rest, found };
}
/** Words that mark a track as subtitles for the deaf and hard of hearing (speaker names, sounds), in English and in the
 * spoken languages' own words ('Español (Sordos)', 'Français SME'). */
const SDH_WORDS = phraseList(['sdh', 'cc', 'closed caption', 'closed captions', 'hearing impaired', 'hard of hearing', 'hoh',
	'sme', 'sourds et malentendants', 'sourds', 'malentendants', 'para sordos', 'sordos', 'para surdos', 'surdos',
	'für hörgeschädigte', 'hörgeschädigte', 'für gehörlose', 'gehörlose', 'для слабослышащих', 'слабослышащих', 'для глухих',
	'청각장애인용', '聴覚障害者用', '听障', '聽障']);
/** How full a track in `language` is: what defaultSubtitles takes the highest of. */
function subtitleScore(t: TrackChoice, language: string, script: HanScript): number {
	const name = words(t.name);
	const full = /\b(full|dialogue|dialog)\b/.test(name) && !/\b(no|non) dialogue\b/.test(name);
	const partial = t.isForced || (!full && (/\b(signs?|songs?|forced)\b/.test(name) || /\bs\s*[&+/]\s*s\b/i.test(t.name)));
	return (full ? 20 : 0) - (partial ? 100 : 0) + (t.isDefault ? 3 : 0) - (without(tokens(name), SDH_WORDS).found ? 1 : 0)
		+ (language === 'zh' && scriptOf(t) === script ? 0.5 : 0); // of equals, the one in `script`
}

/** What a label says a track goes without ('English Subs without Karaoke (ASS)'): that doesn't make it partial. */
const WITHOUT_PARTS = /(?<![\p{L}\p{N}])(?:without|no|non|sans|sin|sem|ohne) (?:karaoke|songs?|signs?|lyrics?)(?![\p{L}\p{N}])/gu;
/** Partial translations are never a source transcript, regardless of the language tag. */
export function isPartialSubtitle(track: Pick<TrackChoice, 'name' | 'isForced' | 'commentary' | 'description'>): boolean {
	const name = words(track.name ?? '').replace(WITHOUT_PARTS, ' ');
	return !!(track.isForced || track.commentary || track.description ||
		/\b(signs?|songs?|forced|karaoke|lyrics?|typesetting|partial|foreign|op|ed|opening|ending|commentary|description)\b|\bs s\b|\b(?:no|non) dialogue\b/.test(name));
}

/** Whether `language` is probably a dub, where subtitles in it are most likely a translation of the original and not
 * what's said. `stated`: the languages Wikidata states the work was made in (WorkMetadata.originalLanguages), which
 * decide where there are any. For Chinese and Cantonese they decide by the variety stated: Mandarin (`cmn`) makes `zh`
 * original, `yue` makes `yue` original, and plain Chinese (`zh`, the macrolanguage, which says nothing of the variety)
 * makes both; where none of the three is stated, both are dubs. For any other language, `cmn` counts as Chinese. Else `originals`:
 * the languages of the work's native titles, where Chinese and Cantonese count together, since a Hong Kong film's
 * Chinese title is tagged Chinese (`zh-hant`: The Last Dance's 破·地獄, "Breaking Hell"). Otherwise a file with several
 * languages could be either, Chinese and Cantonese again counting as one: a Hong Kong film's file often carries both,
 * and neither is then judged a dub, while one that has English audio too could still be any of them. */
export function likelyDub(language: string, originals: readonly string[], audio: readonly string[], stated: readonly string[] = []): boolean {
	const code = normalizeLanguage(language);
	if (stated.length) return isChinese(code) ? !statesVariety(stated.map(statedLanguage), code) : !isOriginalLanguage(code, stated);
	if (originals.length) return !isOriginalLanguage(code, originals) && !(isChinese(code) && originals.some((o) => isChinese(normalizeLanguage(o))));
	return new Set(audio.map(normalizeLanguage).filter(code => code && !NO_LANGUAGE_CODES.includes(code)).map((code) => isChinese(code) ? 'zh' : code)).size > 1;
}
/** Whether a work stated to be in `stated` (as statedLanguage reads them) was made in the Chinese variety `code`: its own
 * code says so (`cmn` for Mandarin, `zh`; `yue` for Cantonese), or the macrolanguage Chinese (`zh`), which covers both. */
const statesVariety = (stated: readonly string[], code: string) => stated.some((s) => s === 'zh' || s === (code === 'zh' ? 'cmn' : code));

const SIMPLIFIED = /简|簡[体體中]|(?<![a-z])(?:chs|sc|simplified|gbk?)(?![a-z])/i;
const TRADITIONAL = /繁|正體|(?<![a-z])(?:cht|tc|traditional|big5)(?![a-z])/i;
/** The Chinese script a track says it is in: from its tag's script or region subtag ('zh-Hans', 'zh-TW': scriptOfTag),
 * else from its name ('简体中文', '繁體中文', 'CHS'). Undefined when neither says, or the name says both ('简繁双语'). */
export function trackScript(t: { language: string; name?: string }): 'Hans' | 'Hant' | undefined {
	const tagged = scriptOfTag(t.language);
	if (tagged) return tagged;
	const name = (t.name ?? '').normalize('NFKC'), hans = SIMPLIFIED.test(name), hant = TRADITIONAL.test(name);
	return hans === hant ? undefined : hans ? 'Hans' : 'Hant';
}
/** The Chinese script a subtitle track is in, for every choice made by it (a translation's tie-break, a simplified and
 * traditional pair, D8): the one measured from its text (textScript) where its text decided its language (textDecides),
 * else the one its tag or label says (trackScript). A label's script is a claim, the text's is measured. Where nobody
 * read the track's text (the player; anywhere but the Get page), it is trackScript. */
export function scriptOf(t: Pick<TrackChoice, 'language' | 'name' | 'textLanguage' | 'textScript'>): HanScript | undefined {
	return (textDecides(t) ? t.textScript : undefined) ?? trackScript(t);
}

/** Words that only say which Chinese script a track is in: 'Chinese (Simplified)' and '中文（繁體）' are plain labels. */
const SCRIPT_WORDS = new Set(['simplified', 'traditional', '简体', '簡體', '簡体', '繁體', '繁体', '正體', '简', '繁', 'hans', 'hant', 'chs', 'cht', 'sc', 'tc', 'gb', 'big5']);
// A label that is only a script ('Simplified', '繁体': Evangelion 3.0+1.01, The Last Dance) leaves nothing, as no name does.
function withoutScript(name: string): string {
	const w = name.split(' ');
	while (w.length && SCRIPT_WORDS.has(w[w.length - 1])) w.pop();
	while (w.length && SCRIPT_WORDS.has(w[0])) w.shift();
	return w.join(' ');
}

/** Countries of origin (Wikidata's P495, by id) whose Chinese films are written in traditional characters: Taiwan, Hong
 * Kong, Macau, and British Hong Kong and Portuguese Macau, which older films give. On Wikidata (2026-11-23),
 * Cantonese-language films give Hong Kong 1,224 times, British Hong Kong 36, Taiwan 15; The Last Dance and Another World
 * give Hong Kong. */
export const TRADITIONAL_COUNTRIES: ReadonlySet<string> = new Set(['Q865', 'Q8646', 'Q14773', 'Q1054923', 'Q3916279']);
/** The People's Republic of China, mainland China and China (Link Click gives the first): a film made there, or with it,
 * is written in simplified characters, and its traditional track is a conversion, which may be localised for Taiwan
 * (主管 where its speech has 领导, "boss"). */
export const MAINLAND_COUNTRIES: ReadonlySet<string> = new Set(['Q148', 'Q19188', 'Q29520']);
/** The script a Chinese film's spoken line is written in where it was made (`madeIn`, its countries of origin by
 * Wikidata id): traditional for a film of Taiwan, Hong Kong or Macau made without the mainland; simplified otherwise,
 * and when no country is known. */
export function spokenScript(madeIn: readonly string[]): HanScript {
	return madeIn.some((c) => TRADITIONAL_COUNTRIES.has(c)) && !madeIn.some((c) => MAINLAND_COUNTRIES.has(c)) ? 'Hant' : 'Hans';
}

/** Whether `tracks` hold a full simplified and a full traditional Chinese track in `language`: only then can where a
 * film was made (spokenScript) change a choice, so only then does the Get page read the countries of a family's work. */
export function hasScriptPair(tracks: readonly TrackChoice[], language: string): boolean {
	if (language !== 'zh') return false;
	const scripts = tracks.filter((t) => t.supported && !isPartialSubtitle(t) && trackLanguage(t) === language).map(scriptOf);
	return scripts.includes('Hans') && scripts.includes('Hant');
}

/** Conservative spoken-language defaults: the plainly labelled track, else the qualified one (labelKind), and no guessing
 * between candidates, except that of a simplified and a traditional Chinese track, the one in the script of where the
 * film was made (spokenScript: simplified when `madeIn` is unknown). Two plain tracks are ambiguous, not a reason to take
 * a qualified one. */
export function defaultSpokenSubtitles(tracks: readonly TrackChoice[], language: string, madeIn: readonly string[] = []): number | null {
	const plain = spokenCandidates(tracks, language, 'plain');
	return onlyOne(plain.length ? plain : spokenCandidates(tracks, language, 'qualified'), language, spokenScript(madeIn));
}
/** The one of `candidates`, or the one in `script` of a simplified and a traditional Chinese pair; else null. */
function onlyOne(candidates: readonly TrackChoice[], language: string, script: HanScript): number | null {
	if (candidates.length === 2 && language === 'zh') {
		const scripts = candidates.map(scriptOf);
		if (scripts.includes('Hans') && scripts.includes('Hant')) return candidates[scripts.indexOf(script)].number;
	}
	return candidates.length === 1 ? candidates[0].number : null;
}

/** The languages a track's label may name as its own when it is in `language`: Chinese and Cantonese both where its text
 * decided between them (textDecides), since the label's Chinese makes the same claim as the tag the text overrode ('中文'
 * "Chinese" on written Cantonese, '粵語' "Cantonese" on written Chinese beside Cantonese audio); else `language` alone.
 * A label that says Mandarin and not Cantonese (namedVariety: '国语', 'Mandarin') on text read as Cantonese contradicts
 * the text, so is judged with `language` alone, and names another language. */
function ownLanguages(t: TrackChoice, language: string): readonly string[] {
	if (!textDecides(t) || (t.textLanguage === 'yue' && namedVariety(t.name) === 'zh')) return [language];
	return ['zh', 'yue'];
}
// '', 'jpn', 'Japanese' or '日本語', or the language's names together ('Japanese (日本語)', 'Japanese [ja]'), but not
// 'Japanese (Signs)', 'Japanese 2' or 'English (日本語)'; for Chinese and Cantonese, a script before or after the name
// is allowed ('Chinese (Simplified)', '中文（繁體）', 'Simplified Chinese', '繁體'). `own`: the languages whose names count
// as the track's (ownLanguages).
function plainLabel(t: TrackChoice, language: string, own: readonly string[]): boolean {
	return plainName(words(t.name ?? ''), language, own);
}
function plainName(name: string, language: string, own: readonly string[]): boolean {
	if (isChinese(language)) name = withoutScript(name);
	if (!name.includes(' ')) return !name || own.includes(languageFromName(name) ?? '');
	return onlyNames(name.split(' '), own);
}
/** Whether `tokens` (words() form) are nothing but the names (languageNames) and codes of `own`'s languages, each whole,
 * in any order: 'japanese 日本語', 'indonesian bahasa indonesia', 'japanese ja'. */
function onlyNames(tokens: readonly string[], own: readonly string[]): boolean {
	const names = own.flatMap((language) => [...languageNames(language), language, ...(info(language)?.aliases ?? [])])
		.map((n) => fold(words(n)).split(' ')).filter((n) => n[0]).sort((a, b) => b.length - a.length);
	const t = tokens.map(fold);
	for (let i = 0; i < t.length;) {
		const n = names.find((n) => n.every((w, j) => t[i + j] === w));
		if (!n) return false;
		i += n.length;
	}
	return true;
}
/** Words a label may add to its language's names and still name a full track in it, each seen on real files (the
 * media server's 712 Matroska files, 2026-11-18) or the same word in another spoken language: that it is subtitles, that
 * it is the full, main or official one, its format, the service it came from, and where the language is spoken beyond
 * the region names Intl knows (regionNames). Not 'secondary', honorifics, numbers, groups' or translators' names. */
const QUALIFIERS = phraseList([
	'sub', 'subs', 'subtitle', 'subtitles', 'subtítulos', 'subtítulo', 'legenda', 'legendas', 'sous titres', 'sous titre', 'untertitel',
	'субтитры', 'субтитри', 'altyazı', 'altyazi', '자막', '字幕', 'כתוביות', 'ترجمة', 'زیرنویس', 'उपशीर्षक',
	'full', 'complete', 'dialogue', 'dialog', 'primary', 'main', 'standard', 'official', 'original', 'styled',
	'completo', 'completos', 'completa', 'completas', 'diálogos', 'complet', 'complets', 'komplett', 'vollständig', 'полные', 'полный', 'повні',
	'without karaoke', 'no karaoke', 'without songs', 'no songs', 'without signs', 'no signs', 'without lyrics', 'no lyrics',
	'ass', 'ssa', 'srt', 'pgs', 'sup', 'vobsub', 'vtt', 'webvtt',
	'cr', 'crunchyroll', 'amzn', 'amazon', 'prime video', 'nf', 'netflix', 'dsnp', 'disney', 'hulu', 'hbo', 'hmax', 'max', 'atvp',
	'apple tv', 'itunes', 'bilibili', 'bstation', 'iqiyi', 'viki', 'wetv', 'funimation', 'hidive', 'adn', 'bd', 'bluray', 'blu ray',
	'dvd', 'web', 'web dl',
	'uk', 'us', 'usa', 'gb', 'br', 'latam', 'lat', 'la', 'eu', 'mx', 'ca', 'au', 'tw', 'cn', 'sg', '419',
	'british', 'american', 'australian', 'canadian', 'irish', 'indian', 'european', 'iberian', 'latin american', 'latinoamericano',
	'neutral', 'neutro', 'mexican', 'mexicano', 'brazilian', 'brasileiro', 'brasileño', 'europeu', 'canadien', 'québécois', 'belge',
	'suisse', 'swiss', 'austrian', 'mainland', '中国大陆', '中國大陸', '大陆', '大陸', '台灣', '台湾',
]);
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const REGION_CODES = LETTERS.flatMap((a) => LETTERS.map((b) => a + b)).filter((c) => c !== 'ZZ').concat('419', '150');
const REGIONS = new Map<string, Phrase[]>();
/** The world's regions as Intl names them in English and in `language` ('Brazil', 'Latin America', 'Brasil', 'España'),
 * long and short. For Chinese, not Hong Kong or Macau: Chinese subtitles from there may be written Cantonese. */
function regionNames(language: string): Phrase[] {
	let found = REGIONS.get(language);
	if (!found) {
		const names = new Set<string>();
		for (const locale of ['en', language]) for (const style of ['long', 'short'] as const) {
			let d: Intl.DisplayNames;
			try { d = new Intl.DisplayNames([locale], { type: 'region', style, fallback: 'none' }); } catch { continue; }
			for (const code of REGION_CODES) {
				if (language === 'zh' && (code === 'HK' || code === 'MO')) continue;
				try { const name = d.of(code); if (name && name !== code) names.add(name); } catch { /* not a region */ }
			}
		}
		found = phraseList([...names]);
		REGIONS.set(language, found);
	}
	return found;
}
/** The tiers a full track in the spoken language is chosen from, in order: only when no track is in a tier is the next
 * one looked at, and two tracks in one tier are ambiguous. */
const TIERS = ['plain', 'qualified', 'sdh', 'other', 'secondary'] as const;
type LabelKind = typeof TIERS[number];
/** What marks a track as the lesser of two in its language ('English Secondary subs', 'Spanish Subs Secndary'), or the
 * variant beside a standard one (Sephirotic's Evangelion: 'English Honorific Subtitles', 'Legenda com Honoríficos e Notas'). */
const SECONDARY = phraseList(['secondary', 'secndary', 'alternative', 'alternate', 'alt', 'honorific', 'honorifics', 'honoríficos', 'honorificos']);
/** Hong Kong and Macau: Chinese subtitles from there may be written Cantonese, so they come last. */
const CANTONESE_REGIONS = phraseList(['hong kong', 'hk', '香港', 'macau', 'macao', '澳门', '澳門']);
/** Labels of subtitles in two languages at once ('简日双语': Chinese and Japanese). */
const BILINGUAL = /双语|雙語|双字|雙字|(?<![\p{L}\p{N}])(?:bilingual|dual subs?)(?![\p{L}\p{N}])/u;
/** Whether `rest` (a label's tokens) names a language other than `language` (or than `own`'s, ownLanguages): 'English'
 * on a Japanese track, 'Cantonese' on a Chinese one whose text wasn't read, a Chinese script on anything but Chinese or
 * Cantonese, two languages at once. Short Latin tokens are not read as codes here ('ts', 'adv', 'qc'): only names count. */
function namesAnother(rest: readonly string[], language: string, own: readonly string[]): boolean {
	if (BILINGUAL.test(rest.join(' '))) return true;
	return rest.some((w) => {
		if (/^\p{Script=Latin}{1,3}$/u.test(w)) return false;
		if (!isChinese(language) && SCRIPT_WORDS.has(w)) return true;
		const named = languageFromName(w);
		return !!named && !own.includes(named);
	});
}
/** What a track's label says of it in `language`, its tier: 'plain' (plainLabel); 'qualified' (its language's names or
 * none, beside QUALIFIERS or region names only: 'Spanish (Latin America)', 'Brazil', 'English Subtitles (CR)'); 'sdh'
 * (either, beside SDH words: 'Japanese (SDH)', 'English (UK) [CC]'); 'secondary' (SECONDARY, and Chinese from Hong Kong
 * or Macau); 'other' (anything else it doesn't read: a group's or a translator's name, a number, honorifics). Null only
 * when the label names another language (namesAnother): then it says the tag is wrong, or the text is in two languages. */
function labelKind(t: TrackChoice, language: string): LabelKind | null {
	const own = ownLanguages(t, language);
	if (plainLabel(t, language, own)) return 'plain';
	const sdh = without(tokens(t.name ?? ''), SDH_WORDS);
	const rest = without(sdh.rest, [...QUALIFIERS, ...regionNames(language)]).rest;
	if (namesAnother(rest, language, own)) return null;
	const secondary = without(rest, language === 'zh' ? [...SECONDARY, ...CANTONESE_REGIONS] : SECONDARY);
	if (secondary.found) return 'secondary';
	if (rest.length < sdh.rest.length || sdh.found) {
		if (plainName(rest.join(' '), language, own)) return sdh.found ? 'sdh' : 'qualified';
	}
	return 'other';
}
/** For the debugger, by tier (TIERS): a track's note, the rule that chose it, and what the note says came first. */
const TIER_NOTES = ['plain', 'qualified', 'SDH', 'other label', 'secondary'];
const TIER_RULES = ['only-plain', 'qualified', 'sdh', 'other-label', 'secondary'];
const TIER_TRACKS = ['a plain track', 'a qualified track', 'an SDH track', 'a track with another label', 'a secondary track'];
/** Whether `t` is Cantonese in simplified characters (scriptOf): never a Cantonese film's spoken line, until such tracks
 * are measured against what is said (the design's decision D8). The film is transcribed; traditional written Cantonese
 * is a candidate. */
const simplifiedCantonese = (t: TrackChoice, language: string) => language === 'yue' && scriptOf(t) === 'Hans';
/** The full tracks in `language` whose label is of `kind`. */
function spokenCandidates(tracks: readonly TrackChoice[], language: string, kind: LabelKind): TrackChoice[] {
	return tracks.filter(t => t.supported && !isPartialSubtitle(t) && trackLanguage(t) === language && !simplifiedCantonese(t, language)
		&& labelKind(t, language) === kind);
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
	/** The work's original languages: those of its native titles. */
	originals?: readonly string[];
	/** The languages Wikidata states the work was made in (WorkMetadata.originalLanguages), which decide over `originals`
	 * whether the spoken language is a dub (likelyDub). */
	stated?: readonly string[];
	/** The work's countries of origin, by Wikidata id (spokenScript). */
	madeIn?: readonly string[];
	/** The viewer's choice: given (even as null), it stands, as rule "given". */
	lang?: L | null;
};
const UNTAGGED = ['', ...NO_LANGUAGE_CODES];
/** An audio track's language as chooseTracks reads it, and the Get page when the viewer chooses a track or a language: an
 * untagged track's tag as it is ('und', ''), so that it is in no language and only the one being learned claims it; a
 * tagged one's audioTrackLanguage, its title read when the tag says only Chinese. */
export const audioIn = (a: Pick<AudioChoice, 'language' | 'name'>) => { const code = normalizeLanguage(a.language); return UNTAGGED.includes(code) ? code : audioTrackLanguage(a); };
/** Whether an audio track says only Chinese: read as `zh` (audioIn) while neither its tag (`cmn`) nor its title
 * (namedVariety) names Mandarin or Cantonese, as reportedAudioLanguage reports it. Hong Kong files often tag their
 * Cantonese audio so, so such a track may be either (design part 1). */
export function saysOnlyChinese(a: { language: string; name?: string }): boolean {
	return reportedAudioLanguage(a) === 'zh';
}
/** Whether audio track `a` can be the audio of a learnsub in `lang`: it is in it (audioIn), or it says only Chinese and
 * `lang` is a Chinese spoken language (isChinese), which the tag does not contradict. chooseTracks and the Get page's
 * handlers read a track's fit by this; media/compatibility.ts languagesAgree likewise lets a recording reported as plain
 * Chinese be Cantonese. */
export function audioFits(a: AudioChoice, lang: string): boolean {
	return audioIn(a) === lang || (saysOnlyChinese(a) && isChinese(lang));
}
/** The audio track for `lang`: the first in it whose tag or title names it, else the first that fits it (audioFits): a
 * track that says only Chinese comes after any that names the variety, Mandarin or Cantonese, whatever their order. */
export function audioFor<A extends AudioChoice>(audio: readonly A[], lang: string): A | undefined {
	return audio.find((a) => audioIn(a) === lang && !saysOnlyChinese(a)) ?? audio.find((a) => audioFits(a, lang));
}
/** The audio track for a language the viewer chose from the Get page's list, `current` the one chosen before: it stays
 * if it fits the language (audioFits) and either names it or no track does, so choosing Mandarin or Cantonese on a file
 * whose only Chinese track says only Chinese keeps that track; else the one for the language (audioFor: the first that
 * names it, else the first that fits), so a track titled 国语 "Mandarin" or 粤语 "Cantonese" is taken over one that says
 * only Chinese; else `current`, as when the viewer is correcting a mis-tagged track. */
export function trackForChosen(audio: readonly AudioChoice[], current: number, lang: string): number {
	const now = audio.find((a) => a.number === current), names = (a: AudioChoice) => audioIn(a) === lang && !saysOnlyChinese(a);
	if (now && audioFits(now, lang) && (names(now) || !audio.some(names))) return current;
	return audioFor(audio, lang)?.number ?? current;
}
/** An audio track's language as the Get page's track list names it, by what the track says it is, in the site's
 * language (design part 2): a track that says only Chinese (saysOnlyChinese) is "Chinese" (languageName), all the file
 * says; any other in a spoken language (audioIn: a tag `cmn`, or a title 国语 "Mandarin" on a Chinese tag, reads as
 * `zh`, a title 粤语 "Cantonese" as Cantonese) is that language's short spoken name ("Mandarin", spokenName); any other
 * tag is its languageName ("Unknown language" for none). */
export function audioName(a: Pick<AudioChoice, 'language' | 'name'>): string {
	const code = audioIn(a);
	return saysOnlyChinese(a) ? languageName('zh') : isSpoken(code) ? spokenName(code, 'short') : languageName(normalizeLanguage(a.language) || 'und');
}
/** The debugger's note on an audio track's language: where its title, not its tag, gave it, it says so. */
const audioNote = (a: AudioChoice, language: string) => language === normalizeLanguage(a.language) ? '' : ', by its title';
/** The debugger's note on a track that says only Chinese (saysOnlyChinese), in place of its language. */
const ONLY_CHINESE = 'says only Chinese';

/** The Get page's defaults, in the order it takes them: the spoken language (defaultSpoken; untagged audio leaves it to
 * the one being learned), the audio track (audioFor: the first in that language, a track that says only Chinese after
 * any that names the variety; else the first), then chooseSubtitles. Each decision says which rule made it and what it
 * looked at: the spoken language's rule is 'chinese-learning' where the learner's Chinese variety claimed a track that
 * says only Chinese, and 'series' also where a series' variety did. */
export function chooseTracks<L extends string>(input: ChoiceInput<L>): TrackDecisions<L> {
	const { audio, spoken, native } = input, preferred = input.preferred ?? [];
	const learning = spoken.find((l) => l === input.learning);
	const lang: Decision<L | null> = input.lang !== undefined ? { value: input.lang, rule: 'given', considered: [] } : spokenLanguage();
	function spokenLanguage(): Decision<L | null> {
		const considered = audio.map((a) => {
			const code = audioIn(a);
			return { number: a.number, score: null, note: UNTAGGED.includes(code) ? 'untagged' : saysOnlyChinese(a) ? ONLY_CHINESE
				: (spoken.includes(code as L) ? `in ${code}` : `in ${code}, not a spoken language`) + audioNote(a, code) };
		});
		const tagged = defaultSpoken(audio, spoken, preferred, native, learning ?? null);
		if (tagged) {
			const rule = preferred.includes(tagged) ? 'series'
				: tagged === learning ? (audio.some((a) => audioIn(a) === tagged) ? 'learning' : 'chinese-learning')
				: tagged !== native ? 'first-foreign' : 'native';
			return { value: tagged, rule, considered };
		}
		const untagged = !audio.some((a) => !UNTAGGED.includes(normalizeLanguage(a.language)));
		return untagged && learning ? { value: learning, rule: 'untagged-learning', considered } : { value: null, rule: 'none', considered };
	}
	const spokenIn = lang.value;
	const inLanguage = spokenIn ? audioFor(audio, spokenIn) : undefined;
	const audioTrack: Decision<number | null> = {
		value: (inLanguage ?? audio[0])?.number ?? null,
		rule: inLanguage ? 'in-language' : audio.length ? 'first' : 'none',
		considered: audio.map((a) => { const code = audioIn(a); return { number: a.number, score: null, note: saysOnlyChinese(a) ? ONLY_CHINESE : `in ${code || 'und'}${audioNote(a, code)}` }; }),
	};
	return { lang, audioTrack, ...chooseSubtitles({ ...input, lang: spokenIn }) };
}

/** The subtitles' defaults for a spoken language already chosen: the fullest translation in the viewer's own language,
 * unless that is what's spoken (defaultSubtitles; of equal Chinese tracks, the traditional one, wherever the film was
 * made); with none, on a Cantonese film, its full written-Chinese track, likewise the traditional one of a pair (rule
 * "written-chinese": a Hong Kong film's Chinese subtitles translate its speech, E5; a partial track isn't one); and the
 * spoken subtitles defaultSpokenSubtitles chooses (rules "only-plain", "simplified" or "traditional" for a Chinese pair
 * chosen by spokenScript, "qualified"), else, when no track in the language has a plain or a qualified label, the one
 * labelled SDH (rule "sdh": its speaker names and sounds are less trouble than a transcription's mishearings); none when
 * the language is likely a dub (likelyDub), which is transcribed. */
export function chooseSubtitles<L extends string>(input: ChoiceInput<L> & { lang: L | null }): Pick<TrackDecisions<L>, 'trSubs' | 'srcSubs' | 'dub'> {
	const { text, native, lang } = input;
	const own = lang === native ? null : defaultSubtitles(text, native, 'Hant');
	// With nothing in the viewer's language, a Cantonese film's written-Chinese track: a translation of its speech, which
	// differs from it in 95.4% of the windows measured (E5). A Chinese track whose text was read as Cantonese isn't one
	// (trackLanguage). Nor is a partial one (isPartialSubtitle: forced, signs, songs, commentary, description), which
	// translates only some of the film: the viewer's own-language translation (`own`) may still be one, as before.
	const writtenChinese = own === null && lang === 'yue' && lang !== native;
	const trIn = writtenChinese ? 'zh' : native;
	const tr = writtenChinese ? defaultSubtitles(text.filter((t) => !isPartialSubtitle(t)), trIn, 'Hant') : own;
	const trConsidered = text.map((t) => trackLanguage(t) !== trIn ? { number: t.number, score: null, note: languageNote(t, trackLanguage(t)) }
		: !t.supported ? { number: t.number, score: null, note: 'unsupported' }
		: writtenChinese && isPartialSubtitle(t) ? { number: t.number, score: null, note: 'partial' }
		: { number: t.number, score: subtitleScore(t, trIn, 'Hant'),
			note: writtenChinese ? `written Chinese${labelLanguage(t) === trIn ? '' : ', by its text'}` : `in ${native}` });
	const trRule = lang === native ? 'native-spoken' : tr === null ? 'none' : writtenChinese ? 'written-chinese' : 'fullest';
	const trSubs = { value: tr, rule: trRule, considered: trConsidered };

	const dub = !!lang && likelyDub(lang, input.originals ?? [], input.audio.map(audioIn), input.stated ?? []);
	const tiers = TIERS.map((kind) => lang ? spokenCandidates(text, lang, kind) : []);
	// A tier only when the ones before it have no track at all: two plain tracks are ambiguous, not a reason to take a third.
	const chosenTier = Math.max(0, tiers.findIndex((tier) => tier.length));
	const pool = tiers[chosenTier];
	const srcConsidered = !lang ? [] : text.map((t) => {
		const tier = tiers.findIndex((tier) => tier.includes(t));
		const note = tier >= 0 ? TIER_NOTES[tier] + (tier > chosenTier ? `; ${TIER_TRACKS[chosenTier]} comes first` : '')
			: !t.supported ? 'unsupported' : isPartialSubtitle(t) ? 'partial'
			: trackLanguage(t) !== lang ? languageNote(t, trackLanguage(t)) : simplifiedCantonese(t, lang) ? 'in simplified characters'
			: `names another language: ${t.name}`;
		return { number: t.number, score: null, note };
	});
	const script = spokenScript(input.madeIn ?? []);
	const src = lang && !dub ? onlyOne(pool, lang, script) : null;
	const rule = !lang ? 'none' : dub ? 'dub'
		: src !== null ? (chosenTier === 0 ? (pool.length === 2 ? (script === 'Hant' ? 'traditional' : 'simplified') : 'only-plain') : TIER_RULES[chosenTier])
		: pool.length > 1 ? 'ambiguous' : 'none';
	return { trSubs, srcSubs: { value: src, rule, considered: srcConsidered }, dub };
}
