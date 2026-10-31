import { describe, expect, it } from 'vitest';
import { defaultAudio, defaultSpoken, defaultSubtitles, defaultSpokenSubtitles, isPartialSubtitle, trackLanguage, type TrackChoice, likelyDub, isSecondaryTrack } from './track-choice';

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
		expect(defaultSpoken(['eng', 'jpn'], spoken, [], 'en')).toBe('ja');
		expect(defaultSpoken(['jpn', 'eng'], spoken, [], 'ja')).toBe('en');
		expect(defaultSpoken(['eng'], spoken, [], 'en')).toBe('en');
		expect(defaultSpoken(['eng', 'jpn', 'fre'], spoken, ['fr'], 'en')).toBe('fr');
		expect(defaultSpoken(['eng', 'jpn'], spoken, ['en'], 'en')).toBe('en');
		expect(defaultSpoken(['und', 'kor'], spoken, [], 'en')).toBeNull();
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
});

describe('conservative spoken-language subtitle defaults', () => {
 it.each(['', 'ja', 'jpn', 'Japanese', '日本語'])('accepts a single plainly labelled Japanese track: %s', name => {
  expect(defaultSpokenSubtitles([track(5, 'jpn', name)], 'ja')).toBe(5);
 });
 it.each(['English [Signs/Songs]', 'Signs & Songs', 'S&S', 'S+S', 'S/S', 'Forced', 'Karaoke', 'Lyrics', 'OP/ED', 'Opening and ending', 'Typesetting', 'Foreign parts only', 'Full + Signs & Songs'])('never selects partial native subtitles: %s', name => {
  const partial = track(5, 'jpn', name, {isDefault:true});
  expect(isPartialSubtitle(partial)).toBe(true);
  expect(defaultSpokenSubtitles([partial], 'ja')).toBeNull();
  expect(defaultSpokenSubtitles([partial, track(6,'ja','Japanese')], 'ja')).toBe(6);
 });
 it('rejects forced flags, conflicting labels, unknown names and ambiguous candidates', () => {
  for(const candidate of [track(1,'ja','',{isForced:true}), track(1,'ja','English [Full]'), track(1,'ja','Full'), track(1,'ja','Dialogue'), track(1,'ja','[Group] Japanese'), track(1,'ja','SDH'), track(1,'und',''), track(1,'ja','',{supported:false})]) {
   expect(defaultSpokenSubtitles([candidate], 'ja')).toBeNull();
  }
  expect(defaultSpokenSubtitles([track(1,'ja','',{isDefault:true}),track(2,'ja','Japanese')], 'ja')).toBeNull();
  expect(isPartialSubtitle(track(1,'ja','SDH'))).toBe(false);
 });
 it('accepts French language-only labels and leaves uncertain French tracks unselected', () => {
  expect(defaultSpokenSubtitles([track(1,'fra','Français')], 'fr')).toBe(1);
  expect(defaultSpokenSubtitles([track(1,'fr','French SDH')], 'fr')).toBeNull();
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
});
