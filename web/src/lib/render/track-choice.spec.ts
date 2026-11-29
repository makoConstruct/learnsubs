import { describe, expect, it } from 'vitest';
import { SPOKEN } from '../languages';
import { readFileSync } from 'node:fs';
import { audioFits, audioName, audioTitle, repeatsLanguage, trackForChosen, audioTrackLanguage, reportedAudioLanguage, saysOnlyChinese, type AudioChoice, chooseSubtitles, chooseTracks, defaultAudio, defaultSpoken, defaultSubtitles, defaultSpokenSubtitles, hasScriptPair, isPartialSubtitle, trackLanguage, trackScript, type TrackChoice, likelyDub, isSecondaryTrack } from './track-choice';

const track = (number: number, language: string, name = '', extra: Partial<TrackChoice> = {}): TrackChoice => ({ number, language, name, isDefault: false, supported: true, ...extra });
describe('embedded track defaults', () => {
	it('normalizes ISO and regional language tags, and only infers names for missing tags', () => {
		for (const language of ['ja', 'jpn', 'JA-jp', 'jpn_JP']) expect(trackLanguage(track(1, language))).toBe('ja');
		for (const language of ['en', 'eng', 'en-US']) expect(trackLanguage(track(1, language))).toBe('en');
		expect(trackLanguage(track(1, 'und', '[English] Dialogue'))).toBe('en');
		expect(trackLanguage(track(1, '', '日本語'))).toBe('ja');
		expect(trackLanguage(track(1, 'jpn', 'English commentary'))).toBe('ja');
	});
	it('reads names typed without diacritics, and other names a language goes by', () => {
		const named = (name: string) => trackLanguage(track(1, 'und', name));
		expect(['Maori', 'Te Reo', 'Te Reo Māori'].map(named)).toEqual(['mi', 'mi', 'mi']);
		expect(['Francais', 'Espanol', 'Turkce'].map(named)).toEqual(['fr', 'es', 'tr']);
		expect(['Farsi', 'Mandarin', 'Latino', 'Norwegian', 'Tagalog'].map(named)).toEqual(['fa', 'zh', 'es', 'nb', 'fil']);
		expect(named('Nynorsk')).not.toBe('nb');
	});
	it('prefers Japanese main audio over a default dub and Japanese commentary', () => {
		expect(defaultAudio([track(1, 'eng', 'Dub', { isDefault: true }), track(2, 'jpn', 'Commentary'), track(3, 'ja', 'Main')], 'ja')).toBe(3);
		expect(defaultAudio([track(1, 'eng', 'Main'), track(2, 'jpn', 'Director', { commentary: true })], 'ja')).toBe(1);
		expect(defaultAudio([track(1, 'jpn', 'Main', { supported: false }), track(2, 'en', 'Main')], 'ja')).toBe(2);
		expect(defaultAudio([], 'ja')).toBeNull();
		expect(defaultAudio([track(1, 'eng', 'Dub', { isDefault: true }), track(2, 'fra', 'Main')], 'fr')).toBe(2);
	});
	it('makes a dual-audio release in the language that is not the viewer\'s own, unless a preferred one is there', () => {
		const spoken = ['en', 'ja', 'fr'] as const;
		const tracks = (...tags: string[]) => tags.map((language, i) => ({ number: i + 1, language }));
		expect(defaultSpoken(tracks('eng', 'jpn'), spoken, [], 'en')).toBe('ja');
		expect(defaultSpoken(tracks('jpn', 'eng'), spoken, [], 'ja')).toBe('en');
		expect(defaultSpoken(tracks('eng'), spoken, [], 'en')).toBe('en');
		expect(defaultSpoken(tracks('eng', 'jpn', 'fre'), spoken, ['fr'], 'en')).toBe('fr');
		expect(defaultSpoken(tracks('eng', 'jpn'), spoken, ['en'], 'en')).toBe('en');
		expect(defaultSpoken(tracks('und', 'kor'), spoken, [], 'en')).toBeNull();
	});
	it('prefers English dialogue over default signs/songs, forced and SDH', () => {
		const partial = track(1, 'eng', 'Signs & Songs', { isDefault: true });
		expect(defaultSubtitles([partial, track(2, 'en', '[Group] Dialogue')], 'en')).toBe(2);
		expect(defaultSubtitles([partial, track(2, 'eng', 'Full + Signs & Songs')], 'en')).toBe(2);
		expect(defaultSubtitles([track(1, 'en', 'S&S'), track(2, 'eng', 'English')], 'en')).toBe(2);
		expect(defaultSubtitles([track(1, 'en', 'SDH'), track(2, 'en', 'Dialogue')], 'en')).toBe(2);
		expect(defaultSubtitles([track(1, 'en', '', { isForced: true }), track(2, 'en', '')], 'en')).toBe(2);
	});
	it('keeps deterministic ties, can fall back to partial English, and ignores unsupported or other-language tracks', () => {
		expect(defaultSubtitles([track(7, 'eng', ''), track(2, 'en', '')], 'en')).toBe(7);
		expect(defaultSubtitles([track(1, 'eng', 'Forced', { isForced: true })], 'en')).toBe(1);
		expect(defaultSubtitles([track(1, 'eng', 'Full', { supported: false }), track(2, 'ja', 'Full')], 'en')).toBeNull();
	});
	it("picks the viewer's own language, from tags or names", () => {
		expect(defaultSubtitles([track(1, 'eng', 'Full'), track(2, 'ger', 'Deutsch')], 'de')).toBe(2);
		expect(defaultSubtitles([track(1, 'und', 'English'), track(2, 'und', 'Português (Brasil)')], 'pt')).toBe(2);
		expect(defaultSubtitles([track(1, 'eng', 'Full')], 'de')).toBeNull();
		expect(trackLanguage(track(1, 'chi', ''))).toBe('zh');
		expect(trackLanguage(track(1, 'und', '한국어'))).toBe('ko');
	});
	it("prefers simplified among equally good Chinese tracks in the viewer's own language", () => {
		expect(defaultSubtitles([track(1, 'und', 'CHT'), track(2, 'und', 'CHS'), track(3, 'eng', '')], 'zh')).toBe(2);
		expect(defaultSubtitles([track(1, 'zh-Hant', ''), track(2, 'zh-Hans', '')], 'zh')).toBe(2);
		// Only a tie-break: a default or fuller track still wins, and other languages keep the first of a tie.
		expect(defaultSubtitles([track(1, 'und', 'CHT', { isDefault: true }), track(2, 'und', 'CHS')], 'zh')).toBe(1);
		expect(defaultSubtitles([track(1, 'zh-Hant', 'Dialogue'), track(2, 'zh-Hans', 'Signs')], 'zh')).toBe(1);
		expect(defaultSubtitles([track(1, 'ja-Hant', ''), track(2, 'ja-Hans', '')], 'ja')).toBe(1);
	});
});

describe('conservative spoken-language subtitle defaults', () => {
 it.each(['', 'ja', 'jpn', 'Japanese', '日本語'])('accepts a single plainly labelled Japanese track: %s', name => {
  expect(defaultSpokenSubtitles([track(5, 'jpn', name)], 'ja')).toBe(5);
 });
 // A label that names the track's language more than once, in English, its own name or its code, is still plain.
 it.each(['Japanese (日本語)', '日本語 (Japanese)', 'Japanese / 日本語', 'Japanese - 日本語', 'Japanese, 日本語', 'JPN', 'Japanese [ja]',
  'Japanese [JPN]', 'Nihongo (日本語)', 'Japanese (Japanese)'])('accepts a Japanese track labelled only with its language\'s names: %s', name => {
  expect(defaultSpokenSubtitles([track(5, 'jpn', name)], 'ja')).toBe(5);
 });
 it.each([['ind', 'id', 'Indonesian (bahasa Indonesia)'], ['ind', 'id', 'Bahasa Indonesia'], ['may', 'ms', 'Malay (Bahasa Melayu)'],
  ['por', 'pt', 'Portuguese (Português)'], ['fre', 'fr', 'French / Français'], ['kor', 'ko', 'Korean (한국어)'], ['chi', 'zh', 'Chinese (中文)']])
 ('accepts other languages labelled only with their names: %s %s', (tag, language, name) => {
  expect(defaultSpokenSubtitles([track(5, tag, name)], language)).toBe(5);
 });
 it.each(['Japanese (Signs)', 'Japanese (Forced)', 'Japanese Commentary', 'Japanese (SDH)', '[CicakRumah] Japanese', 'Japanese (日本語) CicakRumah',
  'Japanese (English)', 'English (日本語)', 'Japanese 2', 'Japanese (日本語) 2', 'Japanese (Simplified)', 'Japanese (中文)'])
 ('does not take a Japanese label with anything but its names in it: %s', name => {
  expect(defaultSpokenSubtitles([track(5, 'jpn', name)], 'ja')).toBeNull();
 });
 it('does not take a label naming another language than the track\'s tag', () => {
  for (const name of ['English', 'English (英語)', 'Indonesian (bahasa Indonesia)', 'Chinese (中文)'])
   expect(defaultSpokenSubtitles([track(5, 'jpn', name)], 'ja'), name).toBeNull();
 });
 it('still pairs Chinese tracks named in two languages by their scripts', () => {
  expect(defaultSpokenSubtitles([track(1, 'chi', 'Chinese / 中文 (繁體)'), track(2, 'chi', 'Chinese / 中文 (简体)')], 'zh')).toBe(2);
  expect(defaultSpokenSubtitles([track(1, 'chi', 'Chinese (中文)'), track(2, 'chi', '中文')], 'zh')).toBeNull();
 });
 it.each(['English [Signs/Songs]', 'Signs & Songs', 'S&S', 'S+S', 'S/S', 'Forced', 'Karaoke', 'Lyrics', 'OP/ED', 'Opening and ending', 'Typesetting', 'Foreign parts only', 'Full + Signs & Songs'])('never selects partial native subtitles: %s', name => {
  const partial = track(5, 'jpn', name, {isDefault:true});
  expect(isPartialSubtitle(partial)).toBe(true);
  expect(defaultSpokenSubtitles([partial], 'ja')).toBeNull();
  expect(defaultSpokenSubtitles([partial, track(6,'ja','Japanese')], 'ja')).toBe(6);
 });
 it('rejects forced flags, conflicting labels, unknown names and ambiguous candidates', () => {
  for(const candidate of [track(1,'ja','',{isForced:true}), track(1,'ja','English [Full]'), track(1,'ja','[Group] Japanese'), track(1,'ja','SDH'), track(1,'und',''), track(1,'und','Full'), track(1,'ja','',{supported:false})]) {
   expect(defaultSpokenSubtitles([candidate], 'ja')).toBeNull();
  }
  expect(defaultSpokenSubtitles([track(1,'ja','',{isDefault:true}),track(2,'ja','Japanese')], 'ja')).toBeNull();
  expect(isPartialSubtitle(track(1,'ja','SDH'))).toBe(false);
 });
 it('accepts French language-only labels and leaves uncertain French tracks unselected', () => {
  expect(defaultSpokenSubtitles([track(1,'fra','Français')], 'fr')).toBe(1);
  expect(defaultSpokenSubtitles([track(1,'fr','French SDH')], 'fr')).toBeNull();
 });
 it('prefers the simplified track of a simplified/traditional Chinese pair', () => {
  expect(defaultSpokenSubtitles([track(4,'chi','简体中文'), track(5,'chi','繁體中文')], 'zh')).toBe(4);
  expect(defaultSpokenSubtitles([track(5,'chi','繁體中文'), track(4,'chi','简体中文')], 'zh')).toBe(4);
  expect(defaultSpokenSubtitles([track(1,'zh-Hant',''), track(2,'zh-Hans','')], 'zh')).toBe(2);
  expect(defaultSpokenSubtitles([track(1,'und','CHT'), track(2,'und','CHS')], 'zh')).toBe(2);
  // Link Click: '简体中文 BStation' is not a plain label, so the pair is #4 and #5.
  const linkClick = [track(3,'eng','Dialogue'), track(4,'chi','简体中文'), track(5,'chi','繁體中文'), track(6,'chi','简体中文 BStation')];
  expect(defaultSpokenSubtitles(linkClick, 'zh')).toBe(4);
 });
 it.each([
  ['Chinese (Simplified)', 'Chinese (Traditional)', 'chi', 'chi'],
  ['中文（简体）', '中文（繁體）', 'chi', 'chi'],
  ['Chinese (Simplified)', 'Chinese (Traditional)', 'zh-Hans', 'zh-Hant'],
  ['中文（简体）', '中文（繁體）', 'zh-Hans', 'zh-Hant'],
  ['中文（简体）', '繁體中文', 'chi', 'chi'],
  ['Chinese (Simplified)', '繁體中文', 'chi', 'chi'],
 ])('a script qualifier does not make a Chinese label ambiguous: %s + %s (%s, %s)', (hans, hant, hansTag, hantTag) => {
  expect(defaultSpokenSubtitles([track(1,hansTag,hans), track(2,hantTag,hant)], 'zh')).toBe(1);
  expect(defaultSpokenSubtitles([track(2,hantTag,hant), track(1,hansTag,hans)], 'zh')).toBe(1);
 });
 it('treats only a script as a qualifier, and only for Chinese', () => {
  for (const name of ['Chinese (Simplified)', '中文（简体）', '中文[繁體]', 'Simplified Chinese', 'Chinese CHT', '中文 (簡體)'])
   expect(defaultSpokenSubtitles([track(1,'chi',name)], 'zh'), name).toBe(1);
  // Other qualifiers still make a label not plain, and partial tracks stay out.
  for (const other of ['Chinese (Signs)', 'Chinese (SDH)', 'Chinese (forced)', '简体中文 BStation'])
   expect(defaultSpokenSubtitles([track(1,'chi',other), track(2,'chi','繁體中文')], 'zh'), other).toBe(2);
  expect(defaultSpokenSubtitles([track(1,'chi','Chinese (SDH)')], 'zh')).toBeNull();
  // Not Chinese: unchanged.
  expect(defaultSpokenSubtitles([track(1,'jpn','Japanese (Signs)')], 'ja')).toBeNull();
  expect(defaultSpokenSubtitles([track(1,'jpn','Japanese (Simplified)')], 'ja')).toBeNull();
  expect(defaultSpokenSubtitles([track(1,'eng','English (Traditional)')], 'en')).toBeNull();
 });
 it('still leaves Chinese tracks it cannot tell apart unselected', () => {
  expect(defaultSpokenSubtitles([track(1,'chi',''), track(2,'chi','')], 'zh')).toBeNull();
  expect(defaultSpokenSubtitles([track(1,'chi','简体中文'), track(2,'chi','CHS')], 'zh')).toBeNull();
  expect(defaultSpokenSubtitles([track(1,'zh-Hant',''), track(2,'zh-TW','')], 'zh')).toBeNull();
  // Only a pair: three plain Chinese tracks, two of them simplified, stay ambiguous.
  expect(defaultSpokenSubtitles([track(4,'chi','简体中文'), track(5,'chi','繁體中文'), track(6,'chi','CHS')], 'zh')).toBeNull();
  // Simplified and untitled: the untitled one's script is unknown.
  expect(defaultSpokenSubtitles([track(1,'chi','简体中文'), track(2,'chi','')], 'zh')).toBeNull();
  // Two simplified tracks, one with its script in brackets: both plain, so no pick.
  expect(defaultSpokenSubtitles([track(1,'chi','简体中文'), track(2,'chi','中文（简体）')], 'zh')).toBeNull();
  // Japanese is not paired by script.
  expect(defaultSpokenSubtitles([track(1,'ja-Hans',''), track(2,'ja-Hant','')], 'ja')).toBeNull();
 });
});

// Labels from real files (the 2026-11-18 scan of the media server): each names a full track in its tag's language with
// words that say only where the language is spoken, that the track is subtitles, full or primary, its format, or the
// service it came from.
describe('qualified labels: a second tier after plain ones', () => {
 it.each([
  ['spa', 'es', 'Spanish (Latin America)'], ['por', 'pt', 'Portuguese (Brazil)'], ['es', 'es', 'Latin American Spanish'],
  ['pt', 'pt', 'Iberian Portuguese'], ['pt-BR', 'pt', 'Brazil'], ['es-ES', 'es', 'Spain'], ['es-419', 'es', 'Latin America'],
  ['es-ES', 'es', 'European'], ['ar-SA', 'ar', 'Saudi Arabia'], ['es-419', 'es', 'CR_Spanish(Latin_America)'],
  ['en', 'en', 'English Subtitles (CR)'], ['en', 'en', 'CR_English'], ['en', 'en', 'CR'], ['ja', 'ja', 'Japanese Subtitles (AMZN)'],
  ['en', 'en', 'English subs'], ['chi', 'zh', 'Chinese Subs'], ['jpn', 'ja', 'Japanese Subtitle'], ['eng', 'en', 'English Subs (ASS)'],
  ['eng', 'en', 'English [Full]'], ['de', 'de', 'German Full'], ['eng', 'en', 'Full'], ['eng', 'en', 'Dialogue'], ['jpn', 'ja', '日本語 Full'],
  ['en', 'en', 'Original | English'], ['chi', 'zh', 'Chinese Subs Primary'], ['eng', 'en', 'Styled Subtitles'],
  ['eng', 'en', 'English Subs without Karaoke (ASS)'],
 ])('takes %s %s as qualified when no label is plain: %s', (tag, language, name) => {
  const t = track(5, tag, name);
  expect(isPartialSubtitle(t)).toBe(false);
  expect(defaultSpokenSubtitles([t], language)).toBe(5);
  expect(chooseSubtitles({ text: [t], audio: [], spoken: [language], native: 'xx', learning: null, lang: language }).srcSubs)
   .toMatchObject({ value: 5, rule: 'qualified', considered: [{ number: 5, score: null, note: 'qualified' }] });
 });
 // Localized: the same words in the languages a film can be spoken in.
 it.each([
  ['spa', 'es', 'Español (Latinoamérica)'], ['por', 'pt', 'Português (Brasil)'], ['fre', 'fr', 'Français (Canada)'],
  ['ger', 'de', 'Deutsch (Untertitel)'], ['jpn', 'ja', '日本語 字幕'], ['kor', 'ko', '한국어 자막'], ['rus', 'ru', 'Русский (полные)'],
  ['spa', 'es', 'Subtítulos (Español)'], ['tur', 'tr', 'Türkçe Altyazı'], ['chi', 'zh', '中文（台灣）'], ['chi', 'zh', '简体中文（中国大陆）'],
 ])('reads the qualifying words in other languages too: %s %s %s', (tag, language, name) => {
  expect(defaultSpokenSubtitles([track(5, tag, name)], language)).toBe(5);
 });
 it.each([
  ['zh-HK', 'zh', 'Hong Kong'], ['zh', 'zh', 'Cantonese Chinese'], ['chi', 'zh', 'Chinese (Hong Kong)'], ['chi', 'zh', '中文（香港）'],
  ['chi', 'zh', 'Chinese Subs Secondary'], ['spa', 'es', 'Spanish subs 1'], ['eng', 'en', 'English Honorific Subtitles by Sephirotic v1.3'],
  ['eng', 'en', 'Commie'], ['eng', 'en', '[MaruChanSubs]'], ['en', 'en', 'Full Dialogue [FBI]'], ['ru', 'ru', 'Goblin/Д. Пучков'],
  ['en-US', 'en', 'SDH / Dub Transcript'], ['eng', 'en', 'English (Traditional)'], ['jpn', 'ja', 'Japanese (Simplified)'],
 ])('does not read %s %s as plain or qualified: %s', (tag, language, name) => {
  expect(defaultSpokenSubtitles([track(5, tag, name)], language)).toBeNull();
 });
 // A group's or a translator's name, a number or 'Secondary' says nothing against the track: alone in its language, it is
 // the one (if its text isn't what's said after all, the job's fit check refuses it).
 it.each([
  ['eng', 'en', 'Commie', 'other-label'], ['eng', 'en', '[MaruChanSubs]', 'other-label'], ['en', 'en', 'Full Dialogue [FBI]', 'other-label'],
  ['ru', 'ru', 'Goblin/Д. Пучков', 'other-label'], ['eng', 'en', 'English Honorific Subtitles by Sephirotic v1.3', 'secondary'],
  ['spa', 'es', 'Spanish subs 1', 'other-label'], ['jpn', 'ja', '[CicakRumah] Japanese', 'other-label'], ['jpn', 'ja', 'Japanese 2', 'other-label'],
  ['en-US', 'en', 'SDH / Dub Transcript', 'other-label'], ['por', 'pt', 'Português  (Legenda por Sephirotic QC por romaNii v1.1)', 'other-label'],
  ['chi', 'zh', 'Chinese Subs Secondary', 'secondary'], ['zh-HK', 'zh', 'Hong Kong', 'secondary'], ['chi', 'zh', 'Chinese (Hong Kong)', 'secondary'],
  ['chi', 'zh', '中文（香港）', 'secondary'],
 ])('takes %s %s with a label it does not read when it is the only one: %s', (tag, language, name, rule) => {
  expect(chooseSubtitles({ text: [track(5, tag, name)], audio: [], spoken: [language], native: 'xx', learning: null, lang: language }).srcSubs)
   .toMatchObject({ value: 5, rule });
 });
 it.each([
  ['zh', 'zh', 'Cantonese Chinese'], ['eng', 'en', 'English (Traditional)'], ['jpn', 'ja', 'Japanese (Simplified)'], ['jpn', 'ja', 'Japanese (English)'],
  ['jpn', 'ja', 'English (日本語)'], ['jpn', 'ja', 'Japanese (中文)'], ['chi', 'zh', '简日双语'], ['ja', 'ja', 'English [Full]'],
 ])('never takes %s %s whose label names another language: %s', (tag, language, name) => {
  const src = chooseSubtitles({ text: [track(5, tag, name)], audio: [], spoken: [language], native: 'xx', learning: null, lang: language }).srcSubs;
  expect(src).toMatchObject({ value: null, rule: 'none' });
  expect(src.considered[0].note).toBe(`names another language: ${name}`);
 });
 it('takes a label it reads before one it does not, and that before a secondary one', () => {
  const sub = (language: string, ...text: TrackChoice[]) => chooseSubtitles({ text, audio: [], spoken: [language], native: 'xx', learning: null, lang: language }).srcSubs;
  // Neon Genesis Evangelion (Sephirotic): the main fan translation and a secondary one.
  expect(sub('en', track(3, 'eng', 'English Subtitles (2D4U TS/ADV Translation)'), track(4, 'eng', 'English Secondary subs (Central Anime/akaOPDR)')))
   .toMatchObject({ value: 3, rule: 'other-label', considered: [{ number: 3, note: 'other label' }, { number: 4, note: 'secondary; a track with another label comes first' }] });
  // Steins;Gate (deanzel): two groups' tracks and an official one.
  expect(sub('en', track(2, 'eng', 'Signs & Songs (BSEnc modified)'), track(3, 'eng', 'Commie (BSEnc modified)'), track(4, 'eng', 'Steins;Sub (deanzel modified)'),
   track(5, 'eng', 'Official Subs'))).toMatchObject({ value: 5, rule: 'qualified', considered: [{ note: 'partial' }, { note: 'other label; a qualified track comes first' },
   { note: 'other label; a qualified track comes first' }, { note: 'qualified' }] });
  // The Tatami Time Machine Blues: Hong Kong beside a simplified and a traditional track.
  expect(sub('zh', track(0, 'zh-HK', 'Hong Kong'), track(1, 'zh-Hans', 'Simplified'), track(2, 'zh-Hant', 'Traditional'))).toMatchObject({ value: 1, rule: 'simplified' });
  // The End of Evangelion (Sephirotic): standard before honorifics, in English and in Portuguese.
  expect(sub('en', track(1, 'eng', 'English Standard Subtitles by Sephirotic v1.3'), track(2, 'eng', 'English Honorific Subtitles by Sephirotic v1.3')))
   .toMatchObject({ value: 1, rule: 'other-label' });
  expect(sub('pt', track(1, 'por', 'Legenda Standard em Português por Sephirotic v1.3'), track(2, 'por', 'Legenda com Honoríficos e Notas em Português por Sephirotic v1.3')))
   .toMatchObject({ value: 1, rule: 'other-label' });
  expect(sub('en', track(2, 'eng', 'English Honorific Subtitles by Sephirotic v1.3'))).toMatchObject({ value: 2, rule: 'secondary' });
  // Two tracks it can't read are as ambiguous as two plain ones.
  expect(sub('en', track(1, 'eng', 'Commie'), track(2, 'eng', 'WhyNot'))).toMatchObject({ value: null, rule: 'ambiguous' });
 });
 it('reads a Chinese label that is only its script as plain, and pairs it', () => {
  // Evangelion 3.0+1.01 and The Last Dance.
  expect(defaultSpokenSubtitles([track(3, 'zh-Hans', 'Simplified'), track(4, 'zh-Hant', 'Traditional')], 'zh')).toBe(3);
  expect(defaultSpokenSubtitles([track(4, 'zh', '繁体'), track(3, 'zh', '简体')], 'zh')).toBe(3);
  expect(chooseSubtitles({ text: [track(3, 'zh', '简体'), track(4, 'zh', '繁体')], audio: [], spoken: ['zh'], native: 'xx', learning: null, lang: 'zh' })
   .srcSubs).toMatchObject({ value: 3, rule: 'simplified' });
 });
 it('takes a plain track before a qualified one, and a qualified one before SDH', () => {
  const sub = (...text: TrackChoice[]) => chooseSubtitles({ text, audio: [], spoken: ['es'], native: 'xx', learning: null, lang: 'es' }).srcSubs;
  expect(sub(track(1, 'spa', 'Spanish (Latin America)'), track(2, 'spa', 'Spanish'))).toMatchObject({ value: 2, rule: 'only-plain',
   considered: [{ number: 1, note: 'qualified; a plain track comes first' }, { number: 2, note: 'plain' }] });
  expect(sub(track(1, 'spa', 'Spanish SDH'), track(2, 'spa', 'Spanish (Latin America)'))).toMatchObject({ value: 2, rule: 'qualified',
   considered: [{ number: 1, note: 'SDH; a qualified track comes first' }, { number: 2, note: 'qualified' }] });
  // Link Click: '简体中文 BStation' is qualified, so the plain pair is still chosen from.
  expect(defaultSpokenSubtitles([track(4, 'chi', '简体中文'), track(5, 'chi', '繁體中文'), track(6, 'chi', '简体中文 BStation')], 'zh')).toBe(4);
 });
 it('chooses neither of two qualified tracks', () => {
  // Re:Zero S04E02 (ToonsHub): Spain and Latin America.
  expect(chooseSubtitles({ text: [track(9, 'es-419', 'Latin America'), track(10, 'es-ES', 'Spain')], audio: [], spoken: ['es'], native: 'xx',
   learning: null, lang: 'es' }).srcSubs).toMatchObject({ value: null, rule: 'ambiguous' });
 });
 it('reads SDH beside a region or a service as SDH', () => {
  // Alice and Steve (2026): the film's only English track.
  const alice = [track(0, 'eng', 'English (UK) [CC]'), track(1, 'chi', 'Chinese (Traditional)'), track(2, 'hrv', 'Croatian')];
  expect(chooseTracks({ audio: [{ number: 0, language: 'eng' }], text: alice, spoken: ['en', 'zh'], native: 'zh', learning: null }))
   .toMatchObject({ srcSubs: { value: 0, rule: 'sdh' }, trSubs: { value: 1 } });
  for (const [tag, language, name] of [['es-419', 'es', 'Latin America | CC'], ['es-ES', 'es', 'European (CC)'], ['pt-BR', 'pt', 'Brazil | CC'],
   ['en', 'en', 'Original | English | (SDH)'], ['spa', 'es', 'Español (Sordos)'], ['fre', 'fr', 'Français (sourds et malentendants)']])
   expect(chooseSubtitles({ text: [track(5, tag, name)], audio: [], spoken: [language], native: 'xx', learning: null, lang: language }).srcSubs,
    `${tag} ${name}`).toMatchObject({ value: 5, rule: 'sdh' });
 });
});

describe('trackScript', () => {
 it('reads the script from the tag, else from the name', () => {
  const script = (language: string, name = '') => trackScript({ language, name });
  expect(['zh-Hans', 'zh-CN', 'zh_SG', 'cmn-Hans', 'zh-Hans-HK'].map((l) => script(l))).toEqual(['Hans', 'Hans', 'Hans', 'Hans', 'Hans']);
  expect(['zh-Hant', 'zh-TW', 'zh-HK', 'zh-MO', 'cmn-Hant', 'zh-Hant-CN'].map((l) => script(l))).toEqual(['Hant', 'Hant', 'Hant', 'Hant', 'Hant', 'Hant']);
  expect(script('zh-Hant', '简体中文')).toBe('Hant');
  for (const name of ['简体中文', '簡体中文', '簡體中文', '简中', '簡中', '中文（简体）', 'CHS', 'chs&eng', 'SC', 'Simplified Chinese', 'Chinese (Simplified)', 'GB', 'GB2312', 'GBK', '简日双语'])
   expect(script('chi', name), name).toBe('Hans');
  for (const name of ['繁體中文', '繁体中文', '繁中', '正體中文', '中文(繁體)', 'CHT', 'TC', 'Traditional Chinese', 'BIG5'])
   expect(script('chi', name), name).toBe('Hant');
  for (const name of ['', '中文', 'Chinese', 'Mandarin', '國語', '简繁双语', 'chs&cht', 'Description', 'Rugby', 'Dialogue'])
   expect(script('chi', name), name).toBeUndefined();
 });
});

describe('Chinese track tags and names', () => {
 it('maps zh-yue to Cantonese and common Chinese labels to Chinese', () => {
  expect(trackLanguage(track(1,'zh-yue',''))).toBe('yue');
  for (const name of ['CHS', 'CHT', '简中', '簡中', '繁中', '國語', '国语', '普通话', '普通話', '华语', '華語', 'chs&eng'])
   expect(trackLanguage(track(1,'und',name)), name).toBe('zh');
  expect(trackLanguage(track(1,'und','粵語'))).toBe('yue');
 });
});

describe('isSecondaryTrack', () => {
	it('marks commentary and description, by name or disposition', () => {
		expect(isSecondaryTrack({ name: "Director's Commentary" })).toBe(true);
		expect(isSecondaryTrack({ name: 'Audio Description' })).toBe(true);
		expect(isSecondaryTrack({ name: '', commentary: true })).toBe(true);
		expect(isSecondaryTrack({ name: '', description: true })).toBe(true);
		expect(isSecondaryTrack({ name: 'Japanese 5.1' })).toBe(false);
		expect(isSecondaryTrack({})).toBe(false);
	});
});

describe('likelyDub', () => {
	it('goes by the work\'s original language where it is known', () => {
		expect(likelyDub('en', ['ja'], ['jpn', 'eng'])).toBe(true);
		expect(likelyDub('ja', ['ja'], ['jpn', 'eng'])).toBe(false);
		expect(likelyDub('fr', ['en'], ['fre'])).toBe(true);
		expect(likelyDub('pt', ['pt-BR'], ['por'])).toBe(false);
		expect(likelyDub('en', ['ja', 'en'], ['eng'])).toBe(false);
	});
	it('without one, a file with several spoken languages could be either', () => {
		expect(likelyDub('ja', [], ['jpn', 'eng'])).toBe(true);
		expect(likelyDub('ja', [], ['jpn', 'jpn'])).toBe(false);
		expect(likelyDub('ja', [], ['jpn', 'und'])).toBe(false);
		expect(likelyDub('ja', [], ['jpn'])).toBe(false);
	});
	it('does not call Cantonese or Mandarin a dub for being in one file together', () => {
		expect(likelyDub('yue', [], ['yue', 'zh'])).toBe(false);
		expect(likelyDub('zh', [], ['zh', 'yue'])).toBe(false);
		expect(likelyDub('yue', [], ['yue', 'zh', 'eng'])).toBe(true);  // another language too: either could be the dub
		expect(likelyDub('ja', [], ['jpn', 'eng'])).toBe(true);          // unchanged
	});
	it('takes Chinese and Cantonese together when only titles say, and a stated original language over titles', () => {
		// The Last Dance: its Chinese title 破·地獄 is tagged zh-hant, and Wikidata states Yue Chinese (P364)
		expect(likelyDub('yue', ['zh-hant', 'en'], ['zh', 'zh'])).toBe(false);
		expect(likelyDub('zh', ['yue'], ['yue'])).toBe(false);
		expect(likelyDub('yue', ['zh-hant', 'en'], ['yue', 'zh'], ['yue'])).toBe(false);
		expect(likelyDub('zh', ['zh-hant', 'en'], ['yue', 'zh'], ['yue'])).toBe(true);  // its Mandarin track is a dub
		expect(likelyDub('en', ['zh-hant', 'en'], ['yue', 'en'], ['yue'])).toBe(true);  // the stated language over an English title
		expect(likelyDub('ja', ['zh'], ['jpn'])).toBe(true);                             // other languages as before
		expect(likelyDub('yue', ['zh-hant'], ['yue', 'zh'], ['zh'])).toBe(false);         // "Chinese" stated: neither variety is a dub
		expect(likelyDub('zh', ['zh-hant'], ['yue', 'zh'], ['zh'])).toBe(false);
		expect(likelyDub('yue', ['zh-hant'], ['yue', 'zh'], ['cmn'])).toBe(true);         // Mandarin stated: the Cantonese track is a dub
		expect(likelyDub('zh', ['zh-hant'], ['yue', 'zh'], ['cmn'])).toBe(false);
		expect(likelyDub('zh', ['ja'], ['ja', 'zh'], ['ja'])).toBe(true);
	});
	it('takes a variety as original where it or "Chinese" is stated beside another language, and other languages as before', () => {
		// Two statements, Chinese and Cantonese: the macrolanguage covers Mandarin too.
		expect(likelyDub('zh', [], ['yue', 'zh'], ['zh', 'yue'])).toBe(false);
		expect(likelyDub('yue', [], ['yue', 'zh'], ['cmn', 'yue'])).toBe(false);
		expect(likelyDub('yue', [], ['yue', 'en'], ['en'])).toBe(true);
		// A stated language decides for any other language, by normalizeLanguage, Mandarin read as Chinese.
		expect(likelyDub('ja', ['en'], ['jpn', 'eng'], ['ja'])).toBe(false);
		expect(likelyDub('en', ['en'], ['jpn', 'eng'], ['ja'])).toBe(true);
		expect(likelyDub('en', [], ['eng'], ['cmn', 'en'])).toBe(false);
		// Without a statement, every case above in the titles' and the audio's rules is unchanged.
		expect(likelyDub('en', ['ja'], ['jpn', 'eng'], [])).toBe(true);
		expect(likelyDub('ja', [], ['jpn', 'eng'], [])).toBe(true);
	});
	it('reads a stated language in any form of its tag, Mandarin kept apart from Chinese', () => {
		for (const chinese of ['zho', 'zh-Hant', 'chi', 'ZH']) {
			expect(likelyDub('yue', [], ['yue', 'zh'], [chinese])).toBe(false);
			expect(likelyDub('zh', [], ['yue', 'zh'], [chinese])).toBe(false);
		}
		expect(likelyDub('yue', [], ['yue', 'zh'], ['cmn-Hans'])).toBe(true);
		expect(likelyDub('zh', [], ['yue', 'zh'], ['cmn-Hans'])).toBe(false);
		expect(likelyDub('zh', [], ['yue', 'zh'], ['zh-yue'])).toBe(true);
		expect(likelyDub('yue', [], ['yue', 'zh'], ['yue-HK'])).toBe(false);
	});
});

describe('chooseTracks: the Get page\'s decisions, in order', () => {
	const spoken = ['en', 'ja', 'fr', 'zh'];
	const base = { spoken, native: 'en', learning: 'ja' as string | null, audio: [] as { number: number; language: string; name?: string }[], text: [] as TrackChoice[] };
	it('makes a dual-audio release in the language being learned, on its track', () => {
		const c = chooseTracks({ ...base, audio: [{ number: 1, language: 'eng' }, { number: 2, language: 'jpn' }] });
		expect(c.lang).toMatchObject({ value: 'ja', rule: 'learning' });
		expect(c.audioTrack).toMatchObject({ value: 2, rule: 'in-language' });
	});
	it('names the other ways the language is found', () => {
		const audio = [{ number: 1, language: 'eng' }, { number: 2, language: 'jpn' }, { number: 3, language: 'fre' }];
		expect(chooseTracks({ ...base, audio, preferred: ['fr'] }).lang).toMatchObject({ value: 'fr', rule: 'series' });
		expect(chooseTracks({ ...base, audio, learning: null }).lang).toMatchObject({ value: 'ja', rule: 'first-foreign' });
		expect(chooseTracks({ ...base, audio: [{ number: 1, language: 'eng' }], learning: 'fr' }).lang).toMatchObject({ value: 'en', rule: 'native' });
		const given = chooseTracks({ ...base, audio, lang: 'fr' });
		expect(given.lang).toMatchObject({ value: 'fr', rule: 'given' });
		expect(given.audioTrack).toMatchObject({ value: 3, rule: 'in-language' });
	});
	it('leaves untagged audio to the language being learned, else to the viewer', () => {
		const audio = [{ number: 4, language: 'und' }, { number: 5, language: '' }];
		expect(chooseTracks({ ...base, audio }).lang).toMatchObject({ value: 'ja', rule: 'untagged-learning' });
		const none = chooseTracks({ ...base, audio, learning: null });
		expect(none.lang).toMatchObject({ value: null, rule: 'none' });
		expect(none.audioTrack).toMatchObject({ value: 4, rule: 'first' });
	});
	it('chooses nothing, without throwing, from a file with no tracks', () => {
		const c = chooseTracks({ ...base, learning: null });
		expect([c.lang.value, c.audioTrack.value, c.trSubs.value, c.srcSubs.value]).toEqual([null, null, null, null]);
		expect(c.audioTrack.rule).toBe('none');
		expect(c.dub).toBe(false);
	});
	it('chooses no translation when the spoken language is the viewer\'s own', () => {
		const c = chooseTracks({ ...base, audio: [{ number: 1, language: 'eng' }], text: [track(2, 'eng', 'English')], lang: 'en' });
		expect(c.trSubs).toMatchObject({ value: null, rule: 'native-spoken' });
	});
	it('transcribes a dub', () => {
		const c = chooseTracks({ ...base, audio: [{ number: 1, language: 'eng' }], text: [track(2, 'eng', '')], originals: ['ja'], lang: 'en', native: 'fr' });
		expect(c.dub).toBe(true);
		expect(c.srcSubs).toMatchObject({ value: null, rule: 'dub' });
	});
	it('chooses neither of two plain spoken tracks, and says it considered both', () => {
		const c = chooseTracks({ ...base, audio: [{ number: 1, language: 'jpn' }], text: [track(2, 'jpn', ''), track(3, 'jpn', 'Japanese')] });
		expect(c.srcSubs).toMatchObject({ value: null, rule: 'ambiguous' });
		expect(c.srcSubs.considered.map((x) => x.number)).toEqual([2, 3]);
		expect(chooseTracks({ ...base, audio: [{ number: 1, language: 'jpn' }], text: [track(3, 'jpn', 'Japanese')] }).srcSubs)
			.toMatchObject({ value: 3, rule: 'only-plain' });
	});
	it('chooses the simplified of a simplified and a traditional Chinese track', () => {
		const c = chooseTracks({ ...base, audio: [{ number: 1, language: 'chi' }], text: [track(2, 'zh-Hant', ''), track(3, 'zh-Hans', '')], learning: 'zh' });
		expect(c.srcSubs).toMatchObject({ value: 3, rule: 'simplified' });
	});
	it('chooses full dialogue over signs and songs, and shows the signs scored down', () => {
		const c = chooseTracks({ ...base, audio: [{ number: 1, language: 'jpn' }], text: [track(2, 'eng', 'Signs & Songs', { isDefault: true }), track(3, 'eng', 'Dialogue')] });
		expect(c.trSubs).toMatchObject({ value: 3, rule: 'fullest' });
		expect(c.trSubs.considered.find((x) => x.number === 2)!.score).toBeLessThan(0);
	});
	// Ghost in the Shell S01E01 (ToonsHub WEB-DL): Japanese and English audio, 21 subtitle tracks, the only Japanese one
	// named 'SDH'. Its subtitles beat the transcription there (names and about 40 words the transcriber misheard).
	const gits = {
		audio: [{ number: 0, language: 'jpn', name: '' }, { number: 1, language: 'eng', name: '' }],
		text: [track(0, 'eng', '', { isDefault: true }), track(1, 'eng', 'Forced', { isForced: true }), track(2, 'ara'),
			track(3, 'chi', 'Simplified'), track(4, 'chi', 'Traditional'), track(5, 'dut'), track(6, 'fre'), track(7, 'fre', 'Canada'),
			track(8, 'ger'), track(9, 'hin'), track(10, 'ind'), track(11, 'ita'), track(12, 'jpn', 'SDH'), track(13, 'kor'),
			track(14, 'may'), track(15, 'pol'), track(16, 'por', 'Brazil'), track(17, 'spa', 'Latin America'), track(18, 'spa', 'Spain'),
			track(19, 'tha'), track(20, 'tur')],
	};
	it('chooses the one SDH track in the spoken language when there is no plain one', () => {
		const c = chooseTracks({ ...base, ...gits, originals: ['ja'] });
		expect(c.lang.value).toBe('ja');
		expect(c.srcSubs).toMatchObject({ value: 12, rule: 'sdh' });
		expect(c.srcSubs.considered.find((x) => x.number === 12)!.note).toBe('SDH');
		expect(c.trSubs).toMatchObject({ value: 0, rule: 'fullest' });
		// Without the work's original languages, two spoken languages may mean a dub: still transcribed.
		expect(chooseTracks({ ...base, ...gits }).srcSubs).toMatchObject({ value: null, rule: 'dub' });
	});
	it.each(['SDH', 'Japanese SDH', 'Japanese (SDH)', '日本語 [SDH]', 'CC', 'Japanese [CC]', 'Closed Captions', 'Japanese (Hearing Impaired)', 'Hard of Hearing'])
	('reads an SDH label: %s', (name) => {
		const c = chooseTracks({ ...base, audio: [{ number: 1, language: 'jpn' }], text: [track(2, 'jpn', name)] });
		expect(c.srcSubs).toMatchObject({ value: 2, rule: 'sdh' });
	});
	it('prefers a plain spoken track to an SDH one, and says why the SDH one was passed over', () => {
		for (const text of [[track(2, 'jpn', 'SDH'), track(3, 'jpn', '')], [track(3, 'jpn', 'Japanese'), track(2, 'jpn', 'Japanese (SDH)', { isDefault: true })]]) {
			const c = chooseTracks({ ...base, audio: [{ number: 1, language: 'jpn' }], text });
			expect(c.srcSubs).toMatchObject({ value: 3, rule: 'only-plain' });
			expect(c.srcSubs.considered.find((x) => x.number === 2)!.note).toBe('SDH; a plain track comes first');
		}
		// Two plain tracks stay ambiguous: an SDH track does not settle it.
		const two = chooseTracks({ ...base, audio: [{ number: 1, language: 'jpn' }], text: [track(2, 'jpn', ''), track(3, 'jpn', 'Japanese'), track(4, 'jpn', 'SDH')] });
		expect(two.srcSubs).toMatchObject({ value: null, rule: 'ambiguous' });
	});
	it('does not take an SDH track in another language, a partial one, or one of two', () => {
		const audio = [{ number: 1, language: 'jpn' }];
		const other = chooseTracks({ ...base, audio, text: [track(2, 'eng', 'SDH'), track(3, 'eng', 'English (SDH)')] });
		expect(other.srcSubs).toMatchObject({ value: null, rule: 'none' });
		expect(other.srcSubs.considered.map((x) => x.note)).toEqual(['in en', 'in en']);
		// A Japanese tag with an English name is not a plain SDH label either.
		expect(chooseTracks({ ...base, audio, text: [track(2, 'jpn', 'English SDH')] }).srcSubs).toMatchObject({ value: null, rule: 'none' });
		for (const name of ['SDH Forced', 'Signs (SDH)', 'SDH Commentary'])
			expect(chooseTracks({ ...base, audio, text: [track(2, 'jpn', name)] }).srcSubs.value, name).toBeNull();
		// A group's name doesn't make it partial: alone in the language, it is taken, as a label not read.
		expect(chooseTracks({ ...base, audio, text: [track(2, 'jpn', '[Group] SDH')] }).srcSubs).toMatchObject({ value: 2, rule: 'other-label' });
		expect(chooseTracks({ ...base, audio, text: [track(2, 'jpn', 'SDH', { isForced: true })] }).srcSubs.value).toBeNull();
		expect(chooseTracks({ ...base, audio, text: [track(2, 'jpn', 'SDH', { supported: false })] }).srcSubs.value).toBeNull();
		expect(chooseTracks({ ...base, audio, text: [track(2, 'jpn', 'SDH'), track(3, 'jpn', 'CC')] }).srcSubs)
			.toMatchObject({ value: null, rule: 'ambiguous' });
	});
	it('chooses a plain translation over an SDH one, and an SDH one when it is the only one', () => {
		const audio = [{ number: 1, language: 'jpn' }];
		expect(chooseTracks({ ...base, audio, text: [track(2, 'eng', 'SDH'), track(3, 'eng', '')] }).trSubs).toMatchObject({ value: 3, rule: 'fullest' });
		expect(chooseTracks({ ...base, audio, text: [track(2, 'eng', 'English (SDH)')] }).trSubs).toMatchObject({ value: 2, rule: 'fullest' });
	});
	// Hanamaru Morning Radio E01 ([CicakRumah] TWTR.WEB-DL): Japanese audio; English, Indonesian and Japanese subtitles, each
	// named in English and in its own language.
	const hanamaru = {
		audio: [{ number: 0, language: 'jpn', name: 'Japanese (日本語)' }],
		text: [track(0, 'eng', 'English', { isDefault: true }), track(1, 'ind', 'Indonesian (bahasa Indonesia)'), track(2, 'jpn', 'Japanese (日本語)')],
	};
	it('takes a track named in English and in its own language as a plain one', () => {
		const c = chooseTracks({ ...base, ...hanamaru });
		expect(c.lang).toMatchObject({ value: 'ja', rule: 'learning' });
		expect(c.srcSubs).toMatchObject({ value: 2, rule: 'only-plain' });
		expect(c.srcSubs.considered.map((x) => x.note)).toEqual(['in en', 'in id', 'plain']);
		expect(c.trSubs).toMatchObject({ value: 0, rule: 'fullest' });
	});
	it('reads SDH on a label naming the language twice, and not before a plain one', () => {
		const audio = [{ number: 1, language: 'jpn' }];
		expect(chooseTracks({ ...base, audio, text: [track(2, 'jpn', 'Japanese (日本語) [SDH]')] }).srcSubs).toMatchObject({ value: 2, rule: 'sdh' });
		const both = chooseTracks({ ...base, audio, text: [track(2, 'jpn', 'Japanese (SDH)'), track(3, 'jpn', 'Japanese (日本語)')] });
		expect(both.srcSubs).toMatchObject({ value: 3, rule: 'only-plain' });
		expect(both.srcSubs.considered.find((x) => x.number === 2)!.note).toBe('SDH; a plain track comes first');
	});
	it('chooses the subtitles alone, for a language already chosen', () => {
		const input = { ...base, audio: [{ number: 1, language: 'jpn' }], text: [track(2, 'eng', 'Dialogue'), track(3, 'jpn', '')], lang: 'ja' };
		const { trSubs, srcSubs, dub } = chooseTracks(input);
		expect(chooseSubtitles(input)).toEqual({ trSubs, srcSubs, dub });
	});
});

describe('which of a simplified and a traditional Chinese track', () => {
	const pair = [track(4, 'chi', '简体中文'), track(5, 'chi', '繁體中文')];
	const sub = (madeIn: string[]) => chooseSubtitles({ text: pair, audio: [], spoken: ['zh'], native: 'en', learning: null, lang: 'zh', madeIn }).srcSubs;
	it('is the traditional one as the spoken line of a film made in Taiwan, Hong Kong or Macau', () => {
		for (const country of ['Q865', 'Q8646', 'Q14773', 'Q1054923', 'Q3916279']) expect(defaultSpokenSubtitles(pair, 'zh', [country]), country).toBe(5);
		expect(sub(['Q8646'])).toMatchObject({ value: 5, rule: 'traditional' });
	});
	it('is the simplified one otherwise: made on the mainland, with the mainland, elsewhere, or nobody knows where', () => {
		for (const madeIn of [['Q148'], ['Q8646', 'Q148'], ['Q865', 'Q19188'], ['Q30'], []]) expect(defaultSpokenSubtitles(pair, 'zh', madeIn), madeIn.join()).toBe(4);
		expect(defaultSpokenSubtitles(pair, 'zh')).toBe(4);
		expect(sub([])).toMatchObject({ value: 4, rule: 'simplified' });
	});
	it('is the traditional one as a translation, wherever the film was made', () => {
		const text = [track(1, 'zh-Hans', ''), track(2, 'zh-Hant', '')];
		expect(chooseSubtitles({ text, audio: [{ number: 0, language: 'jpn' }], spoken: ['ja', 'zh'], native: 'zh', learning: null, lang: 'ja' }).trSubs)
			.toMatchObject({ value: 2, rule: 'fullest' });
		expect(defaultSubtitles(text, 'zh', 'Hant')).toBe(2);
		expect(defaultSubtitles(text, 'zh')).toBe(1); // the plain player's default, unchanged
	});
});

describe('a Cantonese film\'s spoken line', () => {
	const choose = (lang: 'zh' | 'yue', text: TrackChoice[], madeIn: string[] = []) =>
		chooseTracks({ audio: [{ number: 1, language: lang }], text, spoken: ['zh', 'yue'], native: 'en', learning: null, madeIn }).srcSubs;
	it('is its traditional track, never a simplified one', () => {
		const pair = [track(3, 'yue', '简体'), track(4, 'yue', '繁體')];
		expect(choose('yue', pair)).toMatchObject({ value: 4, rule: 'only-plain',
			considered: [{ number: 3, note: 'in simplified characters' }, { number: 4, note: 'plain' }] });
		expect(choose('yue', pair, ['Q148'])).toMatchObject({ value: 4 });
		expect(choose('yue', [track(3, 'yue-Hans', ''), track(4, 'yue-Hant', '')])).toMatchObject({ value: 4, rule: 'only-plain' });
		expect(choose('yue', [track(3, 'yue', ''), track(4, 'yue', '粵語')])).toMatchObject({ value: null, rule: 'ambiguous' });
	});
	it('is no track when its only one is simplified, so the film is transcribed', () => {
		expect(choose('yue', [track(3, 'yue', '简体')])).toMatchObject({ value: null, rule: 'none' });
		expect(choose('yue', [track(3, 'yue-Hans', '粵語')])).toMatchObject({ value: null, rule: 'none' });
	});
	it('leaves a Chinese film\'s pair as it was', () => {
		expect(choose('zh', [track(3, 'zh', '简体'), track(4, 'zh', '繁體')])).toMatchObject({ value: 3, rule: 'simplified' });
		expect(choose('zh', [track(3, 'zh', '简体'), track(4, 'zh', '繁體')], ['Q8646'])).toMatchObject({ value: 4, rule: 'traditional' });
		expect(choose('zh', [track(3, 'zh', '简体')])).toMatchObject({ value: 3, rule: 'only-plain' });
	});
});

describe('whether a file has a simplified and a traditional Chinese track', () => {
	it('is so for a simplified and a traditional zh track, by tag or by name', () => {
		expect(hasScriptPair([track(4, 'chi', '简体中文'), track(5, 'chi', '繁體中文')], 'zh')).toBe(true);
		expect(hasScriptPair([track(1, 'zh-Hans', ''), track(2, 'zh-TW', ''), track(3, 'eng', '')], 'zh')).toBe(true);
	});
	it('is not for one track, two of the same script, a partial or unsupported one, or a pair in another language', () => {
		expect(hasScriptPair([track(4, 'chi', '简体中文')], 'zh')).toBe(false);
		expect(hasScriptPair([track(1, 'zh-Hans', ''), track(2, 'zh-CN', '')], 'zh')).toBe(false);
		expect(hasScriptPair([track(1, 'zh-Hans', ''), track(2, 'zh-Hant', 'Signs')], 'zh')).toBe(false);
		expect(hasScriptPair([track(1, 'zh-Hans', ''), track(2, 'zh-Hant', '', { supported: false })], 'zh')).toBe(false);
		expect(hasScriptPair([track(1, 'ja-Hans', ''), track(2, 'ja-Hant', '')], 'ja')).toBe(false);
		expect(hasScriptPair([track(1, 'zh-Hans', ''), track(2, 'zh-Hant', '')], 'ja')).toBe(false);
	});
});

describe('an audio track tagged only Chinese, by its title', () => {
	const lang = (language: string, name: string) => audioTrackLanguage({ language, name });
	it('is Cantonese when its title names Cantonese and not Mandarin', () => {
		// "Cantonese" in both scripts, formal and everyday; "Chinese (Cantonese)"
		for (const name of ['粤语', '粵語', '廣東話', '广东话', 'Cantonese', 'Chinese (Cantonese)', '中文(粤语)', '中文（粵語）'])
			expect(lang('chi', name), name).toBe('yue');
		for (const tag of ['zh', 'zho', 'zh-HK', 'zh-Hant']) expect(lang(tag, '粤语'), tag).toBe('yue');
	});
	it('stays Chinese for a Mandarin title, no title, a plain Chinese one, or both varieties', () => {
		// "Mandarin" (several spellings), "Chinese", "Cantonese/Mandarin"
		for (const name of ['国语', '國語', '普通话', '普通話', '华语', '華語', 'Mandarin', '', '中文', 'Chinese', '粤语/国语', 'Mandarin & Cantonese'])
			expect(lang('chi', name), name).toBe('zh');
	});
	it('reads no title over a tag that names the variety, or another language', () => {
		expect(lang('cmn', '粤语')).toBe('zh');          // cmn says Mandarin
		expect(lang('yue', '国语')).toBe('yue');
		expect(lang('zh-yue', '')).toBe('yue');
		expect(lang('jpn', 'Cantonese')).toBe('ja');
		expect(lang('und', '粤语')).toBe('yue');          // untagged: its name, as trackLanguage reads names
		expect(lang('eng', '')).toBe('en');              // any other language as before
	});
	it('chooses The Last Dance\'s Cantonese track as Cantonese, and its Mandarin one when Chinese is chosen', () => {
		const audio = [{ number: 1, language: 'zh', name: '国语' }, { number: 2, language: 'zh', name: '粤语' }]; // Mandarin first
		const c = chooseTracks({ audio, text: [], spoken: ['zh', 'yue'], native: 'en', learning: null });
		expect([c.lang.value, c.audioTrack.value]).toEqual(['zh', 1]); // first-foreign: the first track's language
		expect(chooseTracks({ audio, text: [], spoken: ['zh', 'yue'], native: 'en', learning: 'yue' }).audioTrack)
			.toMatchObject({ value: 2, rule: 'in-language' });
		expect(c.lang.considered.map((x) => x.note)).toEqual(['in zh', 'in yue, by its title']);
		expect(defaultAudio([track(1, 'zh', '国语', { isDefault: true }), track(2, 'zh', '粤语')], 'yue')).toBe(2);
	});
	it('is reported to the archive as Cantonese, Mandarin or plain Chinese, while track choice reads Mandarin as Chinese', () => {
		const report = (language: string, name: string) => reportedAudioLanguage({ language, name });
		expect([report('chi', '粤语'), report('chi', '国语'), report('chi', ''), report('cmn', ''), report('zh-yue', '')]).toEqual(['yue', 'cmn', 'zh', 'cmn', 'yue']);
		expect([lang('chi', '国语'), lang('cmn', '')]).toEqual(['zh', 'zh']); // "Mandarin": audioTrackLanguage as it was
		expect([report('chi', '粤语/国语'), report('jpn', ''), report('und', 'Japanese')]).toEqual(['zh', 'ja', 'und']); // both varieties; others as before
	});
	it('reads two Chinese tracks of different titles as Cantonese and Mandarin, which the dub test counts as one', () => {
		const audio = [{ number: 1, language: 'zh', name: '粤语' }, { number: 2, language: 'zh', name: '国语' }];
		const choose = (a: typeof audio) => chooseTracks({ audio: a, text: [], spoken: ['zh', 'yue', 'en'], native: 'en', learning: null });
		expect(choose(audio).lang.value).toBe('yue');
		expect(choose(audio).dub).toBe(false); // no originals known
		expect(choose([...audio, { number: 3, language: 'en', name: '' }]).dub).toBe(true); // English audio too: either could be the dub
	});
});

describe('an audio track that says only Chinese (design part 1)', () => {
	// Hong Kong files often tag Cantonese audio only "Chinese" (chi). `only` says nothing more; `mandarin` and `cantonese`
	// name their variety by their titles, 国语 "Mandarin" and 粤语 "Cantonese".
	const only: AudioChoice = { number: 1, language: 'chi' }, mandarin: AudioChoice = { number: 2, language: 'chi', name: '国语' };
	const cantonese: AudioChoice = { number: 3, language: 'chi', name: '粤语' };
	const spoken = ['zh', 'yue', 'ja', 'en'];
	type Row = { audio: AudioChoice[]; learning: string | null; preferred?: string[]; native?: string; lang: string; rule: string; track: number };
	const rows: Row[] = [
		{ audio: [only], learning: 'yue', lang: 'yue', rule: 'chinese-learning', track: 1 },
		{ audio: [only], learning: 'zh', lang: 'zh', rule: 'learning', track: 1 },
		{ audio: [only], learning: 'ja', lang: 'zh', rule: 'first-foreign', track: 1 },
		{ audio: [only], learning: null, lang: 'zh', rule: 'first-foreign', track: 1 },
		{ audio: [only], learning: null, preferred: ['yue'], lang: 'yue', rule: 'series', track: 1 },
		{ audio: [only], learning: 'yue', preferred: ['zh'], lang: 'zh', rule: 'series', track: 1 },
		{ audio: [only], learning: null, preferred: ['zh', 'yue'], lang: 'zh', rule: 'series', track: 1 },
		{ audio: [mandarin, only], learning: 'yue', lang: 'yue', rule: 'chinese-learning', track: 1 },
		{ audio: [only, mandarin], learning: 'yue', lang: 'yue', rule: 'chinese-learning', track: 1 },
		// Mandarin chosen: the track that names it, whatever the order.
		{ audio: [mandarin, only], learning: null, lang: 'zh', rule: 'first-foreign', track: 2 },
		{ audio: [only, mandarin], learning: null, lang: 'zh', rule: 'first-foreign', track: 2 },
		{ audio: [only, cantonese], learning: 'yue', lang: 'yue', rule: 'learning', track: 3 },
		{ audio: [only], native: 'zh', learning: 'yue', lang: 'yue', rule: 'chinese-learning', track: 1 },
	];
	const label = (r: Row) => `[${r.audio.map((a) => a === only ? 'only' : a === mandarin ? 'mandarin' : 'cantonese').join(', ')}]`
		+ `${r.native ? `, native ${r.native}` : ''}, learning ${r.learning}${r.preferred ? `, series [${r.preferred}]` : ''}`;
	for (const r of rows) it(`${label(r)}: ${r.lang} by ${r.rule}, on track ${r.track}`, () => {
		const c = chooseTracks({ audio: r.audio, text: [], spoken, native: r.native ?? 'en', learning: r.learning, preferred: r.preferred });
		expect(c.lang).toMatchObject({ value: r.lang, rule: r.rule });
		expect(c.audioTrack.value).toBe(r.track);
	});
	it('fits a Chinese spoken language, and no other, while a track that names its variety fits that one alone', () => {
		expect([saysOnlyChinese(only), saysOnlyChinese(mandarin), saysOnlyChinese(cantonese), saysOnlyChinese({ language: 'cmn' })]).toEqual([true, false, false, false]);
		expect(audioFits(only, 'yue')).toBe(true);
		expect(audioFits(only, 'zh')).toBe(true);
		expect(audioFits(only, 'ja')).toBe(false);
		expect(audioFits(mandarin, 'yue')).toBe(false);
		expect(audioFits(mandarin, 'zh')).toBe(true);
		expect(audioFits(cantonese, 'yue')).toBe(true);
	});
	it('reads a Chinese variety from the language registry, never as the literal Cantonese code', () => {
		// A variety added to the registry later (isChinese) is read as Cantonese is: no rule names 'yue' itself.
		const source = readFileSync(new URL('./track-choice.ts', import.meta.url), 'utf8');
		for (const name of ['defaultSpoken', 'chooseTracks', 'saysOnlyChinese', 'audioFits']) {
			const start = source.indexOf(`export function ${name}`);
			expect(start, name).toBeGreaterThanOrEqual(0);
			const body = source.slice(start, source.indexOf('\n}\n', start));
			expect(body, name).not.toMatch(/['"`]yue['"`]/);
		}
	});
	it('says so in the debugger\'s notes', () => {
		const c = chooseTracks({ audio: [only, mandarin], text: [], spoken, native: 'en', learning: 'yue' });
		expect(c.lang.considered.find((x) => x.number === 1)!.note).toBe('says only Chinese');
		expect(c.audioTrack.considered.find((x) => x.number === 1)!.note).toBe('says only Chinese');
		expect(c.lang.considered.find((x) => x.number === 2)!.note).toBe('in zh');
	});
	it('leaves a language the viewer gave as it is', () => {
		const c = chooseTracks({ audio: [only], text: [], spoken, native: 'en', learning: 'yue', lang: 'ja' });
		expect(c.lang).toMatchObject({ value: 'ja', rule: 'given' });
		expect(c.audioTrack).toMatchObject({ value: 1, rule: 'first' });
	});
	it('lets a series claim it for its variety only where the series is not also in Mandarin, before the learner', () => {
		const choose = (preferred: string[], learning: string | null) => chooseTracks({ audio: [only], text: [], spoken, native: 'en', learning, preferred }).lang;
		expect(choose(['yue', 'zh'], null)).toMatchObject({ value: 'zh', rule: 'series' }); // a series with zh reads it as zh
		expect(choose(['yue'], 'zh')).toMatchObject({ value: 'yue', rule: 'series' });
		expect(choose(['ja', 'yue'], null)).toMatchObject({ value: 'yue', rule: 'series' }); // no Japanese track: the series' variety
		// Ahead of a later series language that has a track of its own: a series in Cantonese and English whose file has
		// an untitled Chinese track and an English one is taken in Cantonese (before: English), as the Chinese track is
		// likely the original and the English one a dub.
		expect(chooseTracks({ audio: [only, { number: 4, language: 'eng' }], text: [], spoken, native: 'en', learning: null, preferred: ['yue', 'en'] }).lang)
			.toMatchObject({ value: 'yue', rule: 'series' });
	});
	describe('the track for a language the viewer chooses from the list (trackForChosen)', () => {
		const only2: AudioChoice = { number: 5, language: 'zh' }, eng: AudioChoice = { number: 4, language: 'eng' };
		type Move = { audio: AudioChoice[]; current: AudioChoice | null; lang: string; track: number; why: string };
		const moves: Move[] = [
			{ audio: [only], current: only, lang: 'yue', track: 1, why: 'stays: it fits, and no track names Cantonese' },
			{ audio: [only], current: only, lang: 'zh', track: 1, why: 'stays: it fits, and no track names Mandarin' },
			{ audio: [only, cantonese], current: only, lang: 'yue', track: 3, why: 'moves to the track titled Cantonese' },
			{ audio: [mandarin, only], current: only, lang: 'zh', track: 2, why: 'moves to the track titled Mandarin' },
			{ audio: [mandarin, only], current: mandarin, lang: 'yue', track: 1, why: 'moves to the track that says only Chinese' },
			{ audio: [only, only2], current: only2, lang: 'yue', track: 5, why: 'stays on the second of two that say only Chinese' },
			{ audio: [eng, only], current: eng, lang: 'yue', track: 1, why: 'moves from English to the track that says only Chinese' },
			{ audio: [eng, only], current: only, lang: 'ja', track: 1, why: 'stays where no track fits, as when correcting a mis-tagged one' },
		];
		for (const m of moves) it(`${m.lang} from track ${m.current?.number}: ${m.why}`, () => {
			expect(trackForChosen(m.audio, m.current!.number, m.lang)).toBe(m.track);
		});
		it('changes nothing on a file with no audio tracks', () => {
			expect(trackForChosen([], 0, 'yue')).toBe(0);
		});
	});
});

describe('an audio track\'s language on the Get page (design part 2)', () => {
	it('is named by what the track says it is, not by its tag', () => {
		const name = (language: string, name = '') => audioName({ language, name });
		expect(name('chi', '粤语')).toBe('Cantonese');  // "Cantonese"
		expect(name('chi', '国语')).toBe('Mandarin');   // "Mandarin"
		expect(name('cmn')).toBe('Mandarin');
		expect(name('chi')).toBe('Chinese');            // says only Chinese: all the file says
		expect(name('zh-Hant')).toBe('Chinese');
		expect(name('yue')).toBe('Cantonese');
		expect(name('eng', 'English')).toBe('English');
		expect(name('jpn')).toBe('Japanese');
		expect(name('und', '粤语')).toBe('Unknown language');
		expect(name('')).toBe('Unknown language');
		expect(name('ell')).toBe('Greek');
		expect(name('pol')).toBe('Polish');            // a language not spoken on the site: its own name
	});
});

describe('a track\'s name that only names its language', () => {
	it('is left out of the label, which names the language already', () => {
		expect(repeatsLanguage('English', 'en', 'English')).toBe(true);
		expect(repeatsLanguage('Français', 'fr', 'French')).toBe(true);    // its own name
		expect(repeatsLanguage(' francais ', 'fr', 'French')).toBe(true);  // trimmed, case and accents aside
		expect(repeatsLanguage('日本語', 'ja', 'Japanese')).toBe(true);       // "Japanese"
		expect(repeatsLanguage('', 'en', 'English')).toBe(true);
		expect(repeatsLanguage(undefined, 'en', 'English')).toBe(true);
		expect(repeatsLanguage('Mandarin', 'zh', 'Mandarin')).toBe(true);   // the name the label shows
	});
	it('on an audio track, is also the variety\'s word', () => {
		expect(repeatsLanguage('粤语', 'yue', 'Cantonese', true)).toBe(true); // "Cantonese"
		expect(repeatsLanguage('国语', 'zh', 'Mandarin', true)).toBe(true);   // "Mandarin"
		expect(repeatsLanguage('普通話', 'zh', 'Mandarin', true)).toBe(true); // "Putonghua"
	});
	it('is, for a language other than Chinese, only its English or own name, not a word the registry also reads it by', () => {
		expect(repeatsLanguage('Español', 'es', 'Spanish')).toBe(true);
		expect(repeatsLanguage('Spanish', 'es', 'Spanish')).toBe(true);
		expect(repeatsLanguage('Português', 'pt', 'Portuguese')).toBe(true);
		// Which dub or variety: a file's two Spanish or two Portuguese tracks are told apart by these.
		expect(repeatsLanguage('Latino', 'es', 'Spanish', true)).toBe(false);
		expect(repeatsLanguage('Castellano', 'es', 'Spanish', true)).toBe(false);
		expect(repeatsLanguage('Castilian', 'es', 'Spanish')).toBe(false);
		expect(repeatsLanguage('Brazilian', 'pt', 'Portuguese', true)).toBe(false);
	});
	it('stays where it says more: a kind of subtitles, a script, a role', () => {
		expect(repeatsLanguage('English (SDH)', 'en', 'English')).toBe(false);
		expect(repeatsLanguage('繁体', 'zh', 'Chinese')).toBe(false);  // "Traditional"
		expect(repeatsLanguage('简中', 'zh', 'Chinese')).toBe(false);  // "simplified Chinese", though Chinese's names list it
		expect(repeatsLanguage('CHT', 'zh', 'Chinese')).toBe(false);
		expect(repeatsLanguage('Commentary', 'en', 'English', true)).toBe(false);
		expect(repeatsLanguage('Chinese', 'yue', 'Cantonese')).toBe(false); // a Cantonese text in a track named Chinese
	});
});

describe('an audio track\'s title on the Get page', () => {
	it('is shown where another track has the same language and the title says more than the label', () => {
		// The Last Dance's 粤语 "Cantonese" and 国语 "Mandarin": the label names each already ("Cantonese", "Mandarin").
		const audio = [{ number: 1, language: 'zh', name: '粤语' }, { number: 2, language: 'zh', name: '国语' }];
		expect(audio.map((a) => audioTitle(a, audio))).toEqual([undefined, undefined]);
		const copy = [{ number: 1, language: 'chi', name: '粤语 5.1' }, { number: 2, language: 'zh', name: '国语' }]; // chi and zh are one language
		expect(audioTitle(copy[0], copy)).toBe('粤语 5.1');
		const chinese = [{ number: 1, language: 'chi', name: 'Chinese' }, { number: 2, language: 'chi', name: '国语' }];
		expect(chinese.map((a) => audioTitle(a, chinese))).toEqual([undefined, undefined]); // "Chinese", as its label says
	});
	it('is not shown for a track alone in its language, or one with no title', () => {
		const anotherWorld = [{ number: 1, language: 'yue' }]; // one untitled Cantonese track
		expect(audioTitle(anotherWorld[0], anotherWorld)).toBeUndefined();
		const two = [{ number: 1, language: 'eng', name: 'English' }, { number: 2, language: 'jpn', name: '日本語' }];
		expect(two.map((a) => audioTitle(a, two))).toEqual([undefined, undefined]);
		const untitled = [{ number: 1, language: 'zh', name: '' }, { number: 2, language: 'zh', name: '国语 DTS' }];
		expect(untitled.map((a) => audioTitle(a, untitled))).toEqual([undefined, '国语 DTS']);
	});
	it('is shown for any language, not only Chinese', () => {
		const audio = [{ number: 1, language: 'jpn', name: 'Main' }, { number: 2, language: 'jpn', name: 'Commentary' }];
		expect(audio.map((a) => audioTitle(a, audio))).toEqual(['Main', 'Commentary']);
	});
});

describe('a Chinese subtitle track, by its text', () => {
	// A Cantonese film: its one audio track is tagged Chinese and titled 粤语 "Cantonese".
	const choose = (text: TrackChoice[]) => chooseTracks({ audio: [{ number: 1, language: 'zh', name: '粤语' }], text, spoken: ['zh', 'yue'], native: 'en', learning: null }).srcSubs;
	it('is written Cantonese or written Chinese whatever its tag says, between those two only', () => {
		expect(trackLanguage(track(3, 'zh', '', { textLanguage: 'yue' }))).toBe('yue');
		expect(trackLanguage(track(3, 'chi', '中文', { textLanguage: 'yue' }))).toBe('yue');  // 中文 "Chinese"
		expect(trackLanguage(track(3, 'und', '中文', { textLanguage: 'yue' }))).toBe('yue');  // named Chinese
		expect(trackLanguage(track(3, 'yue', '', { textLanguage: 'zh' }))).toBe('zh');         // tagged Cantonese, written Chinese
		expect(trackLanguage(track(3, 'zh', '', { textLanguage: 'ja' }))).toBe('zh');
		expect(trackLanguage(track(3, 'eng', '', { textLanguage: 'yue' }))).toBe('en');
		expect(trackLanguage(track(3, 'und', '', { textLanguage: 'yue' }))).toBe('und');       // says nothing of Chinese
		expect(trackLanguage(track(3, 'zh', ''))).toBe('zh');                                   // not read yet
	});
	it('is a Cantonese film\'s spoken line when its text is written Cantonese in traditional characters', () => {
		expect(choose([track(3, 'zh', '', { textLanguage: 'yue', textScript: 'Hant' })])).toMatchObject({ value: 3, rule: 'only-plain' });
		expect(choose([track(3, 'zh', '')]).considered[0].note).toBe('in zh');
		expect(choose([track(3, 'yue', '', { textLanguage: 'zh' })]).considered[0].note).toBe('in zh, by its text');
	});
	it('is not, in simplified characters, even when only its text says so, or its label says otherwise (D8)', () => {
		expect(choose([track(3, 'zh', '', { textLanguage: 'yue', textScript: 'Hans' })])).toMatchObject({ value: null, rule: 'none',
			considered: [{ number: 3, note: 'in simplified characters' }] });
		// The script measured from its text wins over the one its label 繁體 "traditional" claims.
		expect(choose([track(3, 'zh', '繁體', { textLanguage: 'yue', textScript: 'Hans' })])).toMatchObject({ value: null, rule: 'none',
			considered: [{ number: 3, note: 'in simplified characters' }] });
		// And the other way: labelled 简体 "simplified", its text traditional.
		expect(choose([track(3, 'zh', '简体', { textLanguage: 'yue', textScript: 'Hant' })])).toMatchObject({ value: 3, rule: 'only-plain' });
		// A track whose text was read but said no script is judged by its label.
		expect(choose([track(3, 'zh', '简体', { textLanguage: 'yue' })])).toMatchObject({ value: null, considered: [{ note: 'in simplified characters' }] });
		expect(choose([track(3, 'zh', '繁體', { textLanguage: 'yue' })])).toMatchObject({ value: 3 });
	});
	it('takes a script from its text only where the text was read as Chinese or Cantonese', () => {
		// Not read: its label 简体 "simplified", as before.
		expect(choose([track(3, 'yue', '简体')])).toMatchObject({ value: null, considered: [{ note: 'in simplified characters' }] });
		expect(choose([track(3, 'yue', '繁體')])).toMatchObject({ value: 3 });
		// Read as Japanese: neither its language nor its script counts.
		expect(choose([track(3, 'yue', '', { textLanguage: 'ja', textScript: 'Hans' })])).toMatchObject({ value: 3, rule: 'only-plain' });
		expect(choose([track(3, 'yue', '简体', { textLanguage: 'ja', textScript: 'Hant' })])).toMatchObject({ value: null, considered: [{ note: 'in simplified characters' }] });
	});
	it('makes no simplified and traditional pair of a written-Chinese and a written-Cantonese track', () => {
		// The Last Dance's labels, 简体 "simplified" and 繁体 "traditional", with the traditional one read as Cantonese.
		const text = [track(4, 'chi', '简体', { textLanguage: 'zh' }), track(5, 'chi', '繁体', { textLanguage: 'yue' })];
		expect(hasScriptPair(text, 'zh')).toBe(false);
		expect(hasScriptPair([track(4, 'chi', '简体', { textLanguage: 'zh' }), track(5, 'chi', '繁体', { textLanguage: 'zh' })], 'zh')).toBe(true);
	});
	it('leaves every other language as its tag says', () => {
		const c = chooseTracks({ audio: [{ number: 1, language: 'jpn' }], text: [track(3, 'jpn', '', { textLanguage: 'yue' }), track(4, 'eng', '', { textLanguage: 'zh' })],
			spoken: ['ja', 'zh', 'yue'], native: 'en', learning: null });
		expect([c.srcSubs.value, c.trSubs.value]).toEqual([3, 4]);
		expect(c.srcSubs.considered.map((x) => x.note)).toEqual(['plain', 'in en']);
	});
});

describe('the label of a Chinese subtitle track whose text decided its variety', () => {
	const film = (audioName: string, text: TrackChoice[], native = 'en') =>
		chooseTracks({ audio: [{ number: 1, language: 'zh', name: audioName }], text, spoken: ['zh', 'yue'], native, learning: null }).srcSubs;
	const cantoneseFilm = (tag: string, name: string, extra: Partial<TrackChoice> = {}) => film('粤语', [track(3, tag, name, extra)]); // "Cantonese"
	const mandarinFilm = (tag: string, name: string, extra: Partial<TrackChoice> = {}) => film('国语', [track(3, tag, name, extra)]); // "Mandarin"
	const cantonese = { textLanguage: 'yue', textScript: 'Hant' } as const, writtenChinese = { textLanguage: 'zh', textScript: 'Hant' } as const;
	it('may name Chinese on written Cantonese: the label makes the tag\'s claim, which the text overrode', () => {
		// Plain: nothing but a script and the names of Chinese or Cantonese, each counted as the track's own.
		for (const name of ['', '繁體', '繁体', '粵語', '中文', '繁體中文', 'Chinese', 'Cantonese Chinese']) // "traditional", "Cantonese", "Chinese", "traditional Chinese"
			expect(cantoneseFilm('chi', name, cantonese), name).toMatchObject({ value: 3, rule: 'only-plain', considered: [{ note: 'plain' }] });
		// Qualified: 香港 "Hong Kong" is a region name beside no language name, or beside 中文 "Chinese".
		expect(cantoneseFilm('chi', '香港', cantonese)).toMatchObject({ value: 3, rule: 'qualified' });
		expect(cantoneseFilm('chi', '中文 (Hong Kong)', cantonese)).toMatchObject({ value: 3, rule: 'qualified' });
		expect(cantoneseFilm('chi', 'Chinese SDH', cantonese)).toMatchObject({ value: 3, rule: 'sdh' });
		expect(cantoneseFilm('chi', '中文 2', cantonese)).toMatchObject({ value: 3, rule: 'other-label' });
	});
	it('may name Cantonese on written Chinese', () => {
		// On a Mandarin film, a Chinese track labelled for the Cantonese audio it was made beside, read as written Chinese.
		for (const name of ['粵語', '粤语', 'Cantonese', '粤语 繁體']) // "Cantonese", "Cantonese traditional"
			expect(mandarinFilm('chi', name, writtenChinese), name).toMatchObject({ value: 3, rule: 'only-plain' });
		// On a Cantonese film, with a viewer who reads Chinese: in zh by its text, never "names another language".
		const c = film('粤语', [track(3, 'yue', '粵語', writtenChinese)], 'zh');
		expect(c).toMatchObject({ value: null, rule: 'none', considered: [{ number: 3, note: 'in zh, by its text' }] });
	});
	it('names another language when it says Mandarin and not Cantonese on written Cantonese: that contradicts the text', () => {
		for (const name of ['国语', '國語', 'Mandarin', '普通话', 'Mandarin Chinese']) // "Mandarin" (national language, common speech)
			expect(cantoneseFilm('chi', name, cantonese), name).toMatchObject({ value: null, rule: 'none', considered: [{ number: 3, note: `names another language: ${name}` }] });
		// Both varieties, as for audio: plain.
		for (const name of ['粤语/国语', 'Mandarin Cantonese']) // "Cantonese/Mandarin"
			expect(cantoneseFilm('chi', name, cantonese), name).toMatchObject({ value: 3, rule: 'only-plain' });
		// Written Chinese labelled Mandarin is plain, as it always was.
		expect(mandarinFilm('chi', '国语', writtenChinese)).toMatchObject({ value: 3, rule: 'only-plain' });
	});
	it('still names another language beside Chinese as the label rules always have', () => {
		for (const name of ['中文/English', 'Chinese English']) {
			expect(cantoneseFilm('chi', name, cantonese), name).toMatchObject({ value: null, rule: 'none', considered: [{ note: `names another language: ${name}` }] });
			expect(cantoneseFilm('yue', name), name).toMatchObject({ value: null, considered: [{ note: `names another language: ${name}` }] });
		}
		// 中英 "Chinese-English" is not read as two languages by the label rules; as before, it is another label.
		expect(cantoneseFilm('chi', '中英', cantonese)).toMatchObject({ value: 3, rule: 'other-label' });
		expect(cantoneseFilm('yue', '中英')).toMatchObject({ value: 3, rule: 'other-label' });
	});
	it('is judged as before when the text was not read, or was read as something else', () => {
		expect(cantoneseFilm('yue', '中文')).toMatchObject({ value: null, rule: 'none', considered: [{ note: 'names another language: 中文' }] });
		expect(cantoneseFilm('yue', '中文', { textLanguage: 'ja' })).toMatchObject({ value: null, considered: [{ note: 'names another language: 中文' }] });
		expect(mandarinFilm('zh', '粵語')).toMatchObject({ value: null, considered: [{ note: 'names another language: 粵語' }] });
		expect(cantoneseFilm('chi', '中文')).toMatchObject({ value: null, considered: [{ note: 'in zh' }] });
	});
	it('never makes simplified written Cantonese the spoken line (D8)', () => {
		expect(cantoneseFilm('chi', '中文', { textLanguage: 'yue', textScript: 'Hans' })).toMatchObject({ value: null, considered: [{ note: 'in simplified characters' }] });
		expect(cantoneseFilm('chi', '简体', { textLanguage: 'yue' })).toMatchObject({ value: null, considered: [{ note: 'in simplified characters' }] }); // "simplified", no script read
		// Its text's script wins over its label's: 简体中文 "simplified Chinese" read as traditional is plain.
		expect(cantoneseFilm('chi', '简体中文', { textLanguage: 'yue', textScript: 'Hant' })).toMatchObject({ value: 3, rule: 'only-plain' });
	});
	it('is noted by its text on the translation side too', () => {
		const tr = chooseTracks({ audio: [{ number: 1, language: 'zh', name: '国语' }], text: [track(3, 'zh', '', cantonese), track(4, 'yue', '', writtenChinese), track(5, 'zh', '')],
			spoken: ['zh', 'yue'], native: 'ja', learning: null }).trSubs;
		expect(tr.considered.map((x) => x.note)).toEqual(['in yue, by its text', 'in zh, by its text', 'in zh']);
	});
	it('leaves a track in any other language as it was', () => {
		const c = chooseTracks({ audio: [{ number: 1, language: 'jpn' }], text: [track(3, 'jpn', '日本語 Chinese', { textLanguage: 'zh' })], spoken: ['ja', 'zh', 'yue'], native: 'en', learning: null });
		expect(c.srcSubs).toMatchObject({ value: null, considered: [{ note: 'names another language: 日本語 Chinese' }] }); // 日本語 "Japanese"
	});
});

describe('written Chinese on a Cantonese film', () => {
	// The Last Dance's subtitles, 简体 "simplified" and 繁体 "traditional", beside its audio titled 粤语 "Cantonese".
	const pair = [track(4, 'zh', '简体'), track(5, 'zh', '繁体')];
	const audio = [{ number: 1, language: 'zh', name: '粤语' }];
	const subs = (native: string, text: TrackChoice[], lang = 'yue') =>
		chooseSubtitles({ text, audio, spoken: ['zh', 'yue'], native, learning: null, lang });
	it('is the translation selected when the file has none in the viewer\'s language: the traditional one of a pair', () => {
		expect(subs('en', pair).trSubs).toMatchObject({ value: 5, rule: 'written-chinese' });
		expect(subs('en', pair, 'yue').trSubs.considered.map((c) => c.note)).toEqual(['written Chinese', 'written Chinese']);
		expect(subs('ja', [track(4, 'zh', '简体')]).trSubs).toMatchObject({ value: 4, rule: 'written-chinese' });
	});
	it('gives way to a track in the viewer\'s own language', () => {
		expect(subs('en', [...pair, track(6, 'eng', 'English')]).trSubs).toMatchObject({ value: 6, rule: 'fullest' });
		expect(subs('zh', pair).trSubs).toMatchObject({ value: 5, rule: 'fullest' });
	});
	it('is never the spoken line, and is not taken for a Mandarin film or for a Cantonese viewer', () => {
		expect(subs('en', pair).srcSubs.value).toBeNull();
		expect(subs('en', pair, 'zh').trSubs).toMatchObject({ value: null, rule: 'none' });
		expect(subs('yue', pair).trSubs).toMatchObject({ value: null, rule: 'native-spoken' });
	});
	it('is not written Cantonese', () => {
		const cantonese = track(4, 'zh', '', { textLanguage: 'yue', textScript: 'Hant' });
		expect(subs('en', [cantonese]).trSubs).toMatchObject({ value: null, rule: 'none' });
		expect(subs('en', [cantonese]).srcSubs).toMatchObject({ value: 4 });
	});
	it('is a track read as written Chinese whatever its label says, or a Chinese one not read at all', () => {
		// Read as written Chinese, labelled 粵語 "Cantonese" for the audio beside it.
		expect(subs('en', [track(4, 'chi', '粵語', { textLanguage: 'zh', textScript: 'Hant' })]).trSubs).toMatchObject({ value: 4, rule: 'written-chinese' });
		// Tagged Cantonese, its text written Chinese: so noted.
		expect(subs('en', [track(4, 'yue', '', { textLanguage: 'zh' })]).trSubs)
			.toMatchObject({ value: 4, rule: 'written-chinese', considered: [{ note: 'written Chinese, by its text' }] });
		// A Chinese tag alone is written Chinese until its text says otherwise.
		expect(subs('en', [track(4, 'chi', '')]).trSubs).toMatchObject({ value: 4, rule: 'written-chinese' });
		// Of a written-Chinese and a written-Cantonese track, the written-Chinese one, which the spoken line isn't.
		const both = subs('en', [track(4, 'chi', '简体', { textLanguage: 'zh' }), track(5, 'chi', '繁体', { textLanguage: 'yue', textScript: 'Hant' })]);
		expect([both.trSubs.value, both.trSubs.rule, both.srcSubs.value]).toEqual([4, 'written-chinese', 5]);
	});
	it('is the traditional one of a pair whose scripts only their text says', () => {
		const read = [track(4, 'chi', '', { textLanguage: 'zh', textScript: 'Hans' }), track(5, 'chi', '', { textLanguage: 'zh', textScript: 'Hant' })];
		expect(subs('en', read).trSubs).toMatchObject({ value: 5, rule: 'written-chinese' });
		// A reader of Chinese: the translation's tie-break is traditional wherever the film was made, as for a labelled pair.
		expect(subs('zh', read).trSubs).toMatchObject({ value: 5, rule: 'fullest' });
	});
	it('is no track when the file has no Chinese one, or it isn\'t supported', () => {
		expect(subs('en', []).trSubs).toMatchObject({ value: null, rule: 'none', considered: [] });
		expect(subs('en', [track(4, 'fre', 'Français')]).trSubs).toMatchObject({ value: null, rule: 'none', considered: [{ note: 'in fr' }] });
		expect(subs('en', [track(4, 'zh', '', { supported: false })]).trSubs).toMatchObject({ value: null, rule: 'none', considered: [{ note: 'unsupported' }] });
	});
	it('is never a partial track (isPartialSubtitle): forced, signs, commentary or description', () => {
		const partial = { value: null, rule: 'none', considered: [{ note: 'partial' }] };
		expect(subs('en', [track(3, 'chi', 'Signs', { isForced: true })]).trSubs).toMatchObject(partial);
		expect(subs('en', [track(3, 'chi', 'Signs')]).trSubs).toMatchObject(partial);             // by its label alone
		expect(subs('en', [track(3, 'chi', 'Songs')]).trSubs).toMatchObject(partial);
		expect(subs('en', [track(3, 'chi', '', { isForced: true })]).trSubs).toMatchObject(partial); // by its flag alone
		expect(subs('en', [track(3, 'chi', '', { commentary: true })]).trSubs).toMatchObject(partial);
		expect(subs('en', [track(3, 'chi', 'Commentary')]).trSubs).toMatchObject(partial);
		expect(subs('en', [track(3, 'chi', '', { description: true })]).trSubs).toMatchObject(partial);
		// Beside a full track, the full one, as before.
		expect(subs('en', [track(3, 'chi', 'Signs', { isForced: true, isDefault: true }), track(4, 'chi', '繁体')]).trSubs) // "traditional"
			.toMatchObject({ value: 4, rule: 'written-chinese', considered: [{ number: 3, note: 'partial' }, { number: 4, note: 'written Chinese' }] });
	});
	it('may be a track for the deaf and hard of hearing, which is full (its speaker names and sounds are extra)', () => {
		expect(subs('en', [track(3, 'chi', 'SDH')]).trSubs).toMatchObject({ value: 3, rule: 'written-chinese' });
		expect(subs('en', [track(3, 'chi', 'SDH'), track(4, 'chi', '')]).trSubs).toMatchObject({ value: 4, rule: 'written-chinese' }); // of equals, not the SDH one
	});
	it('leaves the viewer\'s own-language translation as it was: a partial one is still the fullest there is', () => {
		expect(subs('en', [track(3, 'eng', 'Signs', { isForced: true })]).trSubs).toMatchObject({ value: 3, rule: 'fullest', considered: [{ note: 'in en' }] });
		expect(subs('en', [track(3, 'eng', 'Signs', { isForced: true }), ...pair]).trSubs).toMatchObject({ value: 3, rule: 'fullest' });
	});
	it('leaves every other film as it was', () => {
		// A Japanese film with Chinese subtitles and none in English: no translation, as before.
		expect(chooseSubtitles({ text: pair, audio: [{ number: 1, language: 'jpn' }], spoken: ['ja', 'zh', 'yue'], native: 'en', learning: null, lang: 'ja' }).trSubs)
			.toMatchObject({ value: null, rule: 'none', considered: [{ note: 'in zh' }, { note: 'in zh' }] });
	});
});

describe('a subtitle track\'s script, for every choice made by it', () => {
	// Two Chinese tracks with no script in their tags or labels, their text read as simplified and as traditional.
	const read = [track(4, 'chi', '', { textLanguage: 'zh', textScript: 'Hans' }), track(5, 'chi', '', { textLanguage: 'zh', textScript: 'Hant' })];
	const unread = [track(4, 'chi', ''), track(5, 'chi', '')];
	// Labelled 简体 "simplified" and 繁体 "traditional", their text read the other way round.
	const crossed = [track(4, 'chi', '简体', { textLanguage: 'zh', textScript: 'Hant' }), track(5, 'chi', '繁体', { textLanguage: 'zh', textScript: 'Hans' })];
	// Labelled as crossed, their text read as Japanese: the labels' scripts count.
	const otherLanguage = [track(4, 'chi', '简体', { textLanguage: 'ja', textScript: 'Hant' }), track(5, 'chi', '繁体', { textLanguage: 'ja', textScript: 'Hans' })];
	const labelled = [track(4, 'chi', '简体'), track(5, 'chi', '繁体')];
	it('makes a pair of tracks whose scripts only their text says, once read', () => {
		expect(hasScriptPair(read, 'zh')).toBe(true);
		expect(hasScriptPair(unread, 'zh')).toBe(false);
		expect(hasScriptPair(labelled, 'zh')).toBe(true); // labels, no text read: as before
	});
	it('breaks a tie by the text\'s script (defaultSubtitles), else the label\'s', () => {
		expect([defaultSubtitles(read, 'zh', 'Hans'), defaultSubtitles(read, 'zh', 'Hant')]).toEqual([4, 5]);
		expect([defaultSubtitles(crossed, 'zh', 'Hans'), defaultSubtitles(crossed, 'zh', 'Hant')]).toEqual([5, 4]);
		expect([defaultSubtitles(otherLanguage, 'zh', 'Hans'), defaultSubtitles(otherLanguage, 'zh', 'Hant')]).toEqual([4, 5]);
		expect([defaultSubtitles(labelled, 'zh', 'Hans'), defaultSubtitles(labelled, 'zh', 'Hant')]).toEqual([4, 5]); // as before
		expect([defaultSubtitles(unread, 'zh', 'Hans'), defaultSubtitles(unread, 'zh', 'Hant')]).toEqual([4, 4]);    // a tie: the first
	});
	it('chooses a Chinese film\'s spoken line of a pair by the text\'s script (onlyOne), else the label\'s', () => {
		const spoken = (text: TrackChoice[], madeIn: string[]) => defaultSpokenSubtitles(text, 'zh', madeIn);
		expect([spoken(read, []), spoken(read, ['Q8646'])]).toEqual([4, 5]);           // simplified; Hong Kong: traditional
		expect([spoken(crossed, []), spoken(crossed, ['Q8646'])]).toEqual([5, 4]);
		expect([spoken(otherLanguage, []), spoken(otherLanguage, ['Q8646'])]).toEqual([4, 5]);
		expect([spoken(labelled, []), spoken(labelled, ['Q8646'])]).toEqual([4, 5]);   // as before
		expect(spoken(unread, [])).toBeNull();                                            // two plain tracks, no pair
	});
	it('rules out simplified written Cantonese by the text\'s script, else the label\'s (D8)', () => {
		const cantonese = (name: string, textScript?: 'Hans' | 'Hant', textLanguage = 'yue') => chooseSubtitles({ text: [track(4, 'chi', name, { textLanguage, textScript })],
			audio: [{ number: 1, language: 'zh', name: '粤语' }], spoken: ['zh', 'yue'], native: 'en', learning: null, lang: 'yue' }).srcSubs.value;
		expect([cantonese('简体', 'Hant'), cantonese('繁体', 'Hans')]).toEqual([4, null]);
		expect(cantonese('', 'Hans', 'ja')).toBeNull(); // read as Japanese: in zh by its tag, not a Cantonese candidate
		expect([chooseSubtitles({ text: [track(4, 'yue', '简体', { textLanguage: 'ja', textScript: 'Hant' })], audio: [], spoken: ['yue'], native: 'en', learning: null, lang: 'yue' }).srcSubs.value,
			chooseSubtitles({ text: [track(4, 'yue', '简体')], audio: [], spoken: ['yue'], native: 'en', learning: null, lang: 'yue' }).srcSubs.value]).toEqual([null, null]);
	});
});

describe('the real track lists of The Last Dance and Another World', () => {
	// As the browser reads the media server's files (work/tekapo-zh-subs/mkv.jsonl, 2026-11-23): audio numbered from 1
	// among audio tracks, with BCP 47's primary subtag (mediabunny); subtitles by Matroska track number (mkv.ts).
	const lastDance = {
		audio: [{ number: 1, language: 'zh', name: '粤语' }, { number: 2, language: 'zh', name: '国语' }],       // "Cantonese", "Mandarin"
		text: [track(4, 'zh', '简体', { isDefault: true }), track(5, 'zh', '繁体', { isDefault: true })],       // "simplified", "traditional"
	};
	const anotherWorld = {
		audio: [{ number: 1, language: 'yue', name: '' }],
		text: [track(3, 'en-US', '', { isDefault: true }), track(4, 'es-419', ''), track(5, 'fr-FR', '')],
	};
	const viewer = { spoken: SPOKEN, native: 'en', learning: null };
	// Wikidata (2026-11-23): The Last Dance's titles 破·地獄 "Breaking Hell" (zh-hant; its English title is The Last Dance)
	// and The Last Dance (en), P364 Yue Chinese, P495 Hong Kong.
	const work = { originals: ['zh-hant', 'en'], madeIn: ['Q8646'], stated: ['yue'] };
	const rules = (c: ReturnType<typeof chooseTracks>) => [c.lang, c.audioTrack, c.srcSubs, c.trSubs].map((d) => [d.value, d.rule]);
	it('takes The Last Dance as Cantonese, on its Cantonese track, transcribed, with its traditional track as the translation', () => {
		const c = chooseTracks({ ...lastDance, ...viewer, ...work });
		expect(rules(c)).toEqual([['yue', 'first-foreign'], [1, 'in-language'], [null, 'none'], [5, 'written-chinese']]);
		expect(c.dub).toBe(false);
	});
	it('does the same once the Get page has read its subtitles\' text: both written Chinese, simplified and traditional', () => {
		// As textTraits reads them (the form, once it has read the tracks): written Chinese, in each track's own script.
		const read = { ...lastDance, text: [track(4, 'zh', '简体', { isDefault: true, textLanguage: 'zh', textScript: 'Hans' }),
			track(5, 'zh', '繁体', { isDefault: true, textLanguage: 'zh', textScript: 'Hant' })] };
		expect(rules(chooseTracks({ ...read, ...viewer, ...work }))).toEqual(rules(chooseTracks({ ...lastDance, ...viewer, ...work })));
		expect(rules(chooseTracks({ ...read, ...viewer }))).toEqual(rules(chooseTracks({ ...lastDance, ...viewer })));
		expect(rules(chooseTracks({ ...read, ...viewer, ...work }))).toEqual([['yue', 'first-foreign'], [1, 'in-language'], [null, 'none'], [5, 'written-chinese']]);
	});
	it('does the same before its work is chosen, its Cantonese and Mandarin audio together being no sign of a dub', () => {
		const c = chooseTracks({ ...lastDance, ...viewer });
		expect(rules(c)).toEqual([['yue', 'first-foreign'], [1, 'in-language'], [null, 'none'], [5, 'written-chinese']]);
		expect(c.dub).toBe(false);
	});
	it('takes its Mandarin track, when Chinese is chosen, as the dub Wikidata says it is', () => {
		const c = chooseTracks({ ...lastDance, ...viewer, ...work, lang: 'zh' });
		expect(rules(c)).toEqual([['zh', 'given'], [2, 'in-language'], [null, 'dub'], [null, 'none']]);
	});
	it('takes Another World as Cantonese, transcribed, with its English subtitles as the translation', () => {
		const c = chooseTracks({ ...anotherWorld, ...viewer, madeIn: ['Q8646'] });
		expect(rules(c)).toEqual([['yue', 'first-foreign'], [1, 'in-language'], [null, 'none'], [3, 'fullest']]);
	});
	it('reads the local copies as the debugger does (ffprobe: from 0, no BCP 47)', () => {
		const ld = { audio: [{ number: 0, language: 'chi', name: '粤语' }, { number: 1, language: 'chi', name: '国语' }],
			text: [track(0, 'chi', '简体', { isDefault: true }), track(1, 'chi', '繁体', { isDefault: true })] };
		expect(rules(chooseTracks({ ...ld, ...viewer }))).toEqual([['yue', 'first-foreign'], [0, 'in-language'], [null, 'none'], [1, 'written-chinese']]);
		// Another World's copy lost its yue tag (E0 "Limits"): only the viewer's choice makes it Cantonese.
		const aw = { audio: [{ number: 0, language: 'chi', name: '' }], text: [track(0, 'eng', '', { isDefault: true })] };
		expect(chooseTracks({ ...aw, ...viewer }).lang.value).toBe('zh');
	});
});
