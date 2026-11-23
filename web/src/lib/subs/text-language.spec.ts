import { describe, expect, it } from 'vitest';
import { dialogueTexts, languageFromText, subtitleLanguage, textTraits, withTextTraits } from './text-language';

const lines = (text: string) => Array.from({ length: 30 }, () => text);

describe('languageFromText', () => {
	it.each([
		['en', 'I don’t know what you want from me, but this is not the way to do it.'],
		['fr', 'Je ne sais pas ce que tu veux, mais ce n’est pas le moment de le dire.'],
		['de', 'Ich weiß nicht, was du willst, aber das ist nicht der richtige Weg.'],
		['es', 'No sé qué quieres de mí, pero este no es el momento para eso.'],
		['it', 'Non so cosa vuoi da me, ma questo non è il momento per parlarne.'],
		['nl', 'Ik weet niet wat je van me wilt, maar dit is niet het moment.'],
		['pl', 'Nie wiem, czego ode mnie chcesz, ale to nie jest dobry moment.'],
		['ja', 'お前が何をしたいのか分からないけど、今はその時じゃない。'],
		['ko', '네가 나한테 뭘 원하는지 모르겠지만 지금은 그럴 때가 아니야.'],
		['zh', '我不知道你想要什么，但现在不是时候。'],
		['yue', '我唔知你想點，但係而家唔係時候，佢哋都喺度。'],
		['ru', 'Я не знаю, что ты хочешь от меня, но это не время.'],
		['uk', 'Я не знаю, що ти хочеш від мене, але це не той час.'],
		['ar', 'لا أعرف ماذا تريد مني، لكن هذا ليس الوقت المناسب.'],
		['fa', 'من نمی‌دانم از من چه می‌خواهی، اما این زمان مناسب نیست.'],
		['th', 'ฉันไม่รู้ว่าคุณต้องการอะไรจากฉัน แต่ตอนนี้ไม่ใช่เวลา'],
		['he', 'אני לא יודע מה אתה רוצה ממני, אבל זה לא הזמן.'],
		['el', 'Δεν ξέρω τι θέλεις από μένα, αλλά δεν είναι η ώρα.']
	])('reads %s', (code, line) => {
		expect(languageFromText(lines(line))).toBe(code);
	});
	it('reads written Chinese with 佢 ("he") and 關係 ("relation") as Chinese: the 係 of 關係 is not Cantonese', () => {
		// "Their relationship is good, I don't know." 佢們 is a written form of "they" in Hong Kong's written Chinese.
		expect(languageFromText(lines('佢們的關係很好，我不知道。'))).toBe('zh');
		expect(languageFromText(lines('佢們的关係很好，我不知道。'))).toBe('zh');
		// 係 "is" beside 關係: Cantonese's own 係 still counts.
		expect(languageFromText(lines('佢們的關係係好好，我不知道。'))).toBe('yue');
	});
	it('says nothing on too little text, or between languages it can’t tell apart', () => {
		expect(languageFromText(['Oui.'])).toBeNull();
		expect(languageFromText(lines('Jeg ved det ikke, og det er ikke tid til det.'))).toBeNull(); // Danish or Norwegian
		expect(languageFromText(lines('12345 — ... ♪ ♪ ♪ 67890 !!!'))).toBeNull();
	});
});

describe('subtitleLanguage', () => {
	const french = lines('Je ne sais pas ce que tu veux, mais ce n’est pas le moment de le dire.');
	it('goes by the tag, then the name, then a file’s name, then the text, then the fallback', () => {
		expect(subtitleLanguage({ tag: 'ger', name: 'Français' }, french, 'en')).toBe('de');
		expect(subtitleLanguage({ tag: 'und', name: 'Français' }, french, 'en')).toBe('fr');
		expect(subtitleLanguage({ fileName: 'Film.2001.es.srt' }, french, 'en')).toBe('es');
		expect(subtitleLanguage({ fileName: 'Film.2001.pt-BR.srt' }, undefined, 'en')).toBe('pt');
		expect(subtitleLanguage({ fileName: 'Film_ENG.ass' }, undefined, 'de')).toBe('en');
		expect(subtitleLanguage({ fileName: 'Film.2001.German.srt' }, undefined, 'en')).toBe('de');
		expect(subtitleLanguage({ fileName: 'Film.2001.srt' }, french, 'en')).toBe('fr');
		expect(subtitleLanguage({ fileName: 'Film.2001.srt' }, undefined, 'en')).toBe('en');
	});
	it('trusts a code only at the end of a file name, where players put it', () => {
		expect(subtitleLanguage({ fileName: 'It.Follows.2014.srt' }, undefined, 'de')).toBe('de');
	});
	// "I don't know what you want, but now isn't the time; they're all here", in written Cantonese; "I don't know what
	// you want, but now isn't the time", in written Chinese.
	const cantonese = lines('我唔知你想點，但係而家唔係時候，佢哋都喺度。'), writtenChinese = lines('我不知道你想要什么，但现在不是时候。');
	it('takes a Chinese track\'s text over its tag or name, between written Chinese and written Cantonese only', () => {
		expect(subtitleLanguage({ tag: 'zh' }, cantonese, 'en')).toBe('yue');
		expect(subtitleLanguage({ tag: 'yue' }, writtenChinese, 'en')).toBe('zh');
		expect(subtitleLanguage({ name: '中文' }, cantonese, 'en')).toBe('yue'); // 中文 "Chinese"
		expect(subtitleLanguage({ tag: 'zh' }, undefined, 'en')).toBe('zh');
		expect(subtitleLanguage({ tag: 'zh' }, lines('お前が何をしたいのか分からないけど、今はその時じゃない。'), 'en')).toBe('zh'); // Japanese text
		expect(subtitleLanguage({ tag: 'en' }, cantonese, 'de')).toBe('en');
	});
	it('takes a Chinese file\'s text over the language its name gives, as over a tag', () => {
		expect(subtitleLanguage({ fileName: 'film.zh.srt' }, cantonese, 'en')).toBe('yue');
		expect(subtitleLanguage({ fileName: 'film.yue.srt' }, writtenChinese, 'en')).toBe('zh');
		expect(subtitleLanguage({ fileName: 'film.en.srt' }, cantonese, 'de')).toBe('en');
		expect(subtitleLanguage({ fileName: 'film.zh.srt' }, undefined, 'en')).toBe('zh');
	});
});

describe('textTraits', () => {
	const srt = (line: string) => Array.from({ length: 30 }, (_, i) => `${i + 1}\n00:00:${String(i + 10).padStart(2, '0')},000 --> 00:00:${String(i + 10).padStart(2, '0')},900\n${line}\n`).join('\n');
	it('is the language and the Chinese script a subtitle file\'s dialogue is in', () => {
		expect(textTraits(srt('我唔知你想點，但係而家唔係時候，佢哋都喺度。'))).toEqual({ textLanguage: 'yue', textScript: 'Hant' });
		expect(textTraits(srt('我唔知你想点，但系而家唔系时候，佢哋都喺度。'))).toEqual({ textLanguage: 'yue', textScript: 'Hans' }); // the same, simplified
		expect(textTraits(srt('我不知道你想要什么，但现在不是时候。'))).toEqual({ textLanguage: 'zh', textScript: 'Hans' });
		expect(textTraits(srt('我不知道你想要什麼，但現在不是時候。'))).toEqual({ textLanguage: 'zh', textScript: 'Hant' }); // the same, traditional
	});
	it('reads ASS and WebVTT files as well', () => {
		const line = '我唔知你想點，但係而家唔係時候，佢哋都喺度。'; // written Cantonese, traditional (as above)
		const ass = '[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'
			+ Array.from({ length: 30 }, (_, i) => `Dialogue: 0,0:00:${String(i + 10).padStart(2, '0')}.00,0:00:${String(i + 10).padStart(2, '0')}.90,Default,,0,0,0,,{\\an8}${line}`).join('\n');
		expect(textTraits(ass)).toEqual({ textLanguage: 'yue', textScript: 'Hant' });
		const vtt = 'WEBVTT\n\n' + Array.from({ length: 30 }, (_, i) => `00:00:${String(i + 10).padStart(2, '0')}.000 --> 00:00:${String(i + 10).padStart(2, '0')}.900\n我不知道你想要什么，但现在不是时候。\n`).join('\n'); // written Chinese, simplified
		expect(textTraits(vtt)).toEqual({ textLanguage: 'zh', textScript: 'Hans' });
	});
	it('sets each track\'s traits from its text, by number, and leaves a track with no text as it is (withTextTraits)', () => {
		const tracks = [{ number: 3, language: 'chi', name: '' }, { number: 4, language: 'chi', name: '' }, { number: 5, language: 'eng', name: '' }];
		const texts = new Map([[3, srt('我唔知你想點，但係而家唔係時候，佢哋都喺度。')], [5, srt('I don’t know what you want from me, but this is not the way to do it.')]]);
		expect(withTextTraits(tracks, texts)).toEqual([
			{ number: 3, language: 'chi', name: '', textLanguage: 'yue', textScript: 'Hant' }, // written Cantonese, as above
			{ number: 4, language: 'chi', name: '' },
			{ number: 5, language: 'eng', name: '', textLanguage: 'en' },
		]);
		expect(withTextTraits(tracks, new Map())).toEqual(tracks);
	});
	it('leaves out what it cannot tell', () => {
		expect(textTraits('')).toEqual({});
		expect(textTraits(srt('I don’t know what you want from me, but this is not the way to do it.'))).toEqual({ textLanguage: 'en' });
	});
});

describe('dialogueTexts', () => {
	it('reads SRT cues and ASS Dialogue lines', () => {
		expect(dialogueTexts('1\n00:00:01,000 --> 00:00:02,000\nBonjour\n\n2\n00:00:03,000 --> 00:00:04,000\nSalut\n')).toEqual(['Bonjour', 'Salut']);
		expect(dialogueTexts('[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\i1}Hallo, du\\NDa\n')).toEqual(['Hallo, du\nDa']);
	});
});
