import { describe, expect, it } from 'vitest';
import { chooseSubtitles, chooseTracks, defaultAudio, defaultSpoken, defaultSubtitles, defaultSpokenSubtitles, isPartialSubtitle, trackLanguage, trackScript, type TrackChoice, likelyDub, isSecondaryTrack } from './track-choice';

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
  'Japanese (English)', 'English (日本語)', 'Japanese 2', 'Japanese (日本語) 2', '日本語 Full', 'Japanese (Simplified)', 'Japanese (中文)'])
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
		for (const name of ['SDH Forced', 'Signs (SDH)', 'SDH Commentary', '[Group] SDH'])
			expect(chooseTracks({ ...base, audio, text: [track(2, 'jpn', name)] }).srcSubs.value, name).toBeNull();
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
