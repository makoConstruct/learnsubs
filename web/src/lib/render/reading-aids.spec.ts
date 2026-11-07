import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { DEFAULT_THEME, type Unit, type Word } from './learnsub';
import { inlineText, plan, romajiText } from './plan';
import { rubySegments } from './furigana';
import { toAss } from './ass';
import Subtitles from './Subtitles.svelte';
import { READING_AIDS, SPOKEN, isRtl, readingTheme, textDir } from '../languages';

const unit = (src: Word[], en: string[]): Unit => ({
	id: 0, start: 1, end: 3, influence: en.map(() => src.map(() => 0.5)),
	src_words: src.map((w, j) => ({ ...w, start: 1 + j * 0.5, end: 1.4 + j * 0.5 })),
	tr_words: en.map((surface) => ({ surface, core: surface.replace(/[.,!?]/g, '') }))
});
const on = { furigana: true, romaji: true };
const dialogue = (s: string) => s.split('\n').filter((l) => l.startsWith('Dialogue:'));
const style = (s: string, name: string) => s.split('\n').find((l) => l.startsWith(`Style: ${name},`))!.split(',');

describe('reading aids by language', () => {
	it('names each language its aids and how the one above the words is drawn', () => {
		expect(SPOKEN).toHaveLength(19);
		expect(Object.keys(READING_AIDS).every((l) => SPOKEN.includes(l as never))).toBe(true);
		expect(READING_AIDS.ja).toEqual({ above: { id: 'furigana', mode: 'ruby' }, line: { id: 'romaji' } });
		expect(READING_AIDS.zh.above?.mode).toBe('ruby');
		expect(READING_AIDS.ru.above?.mode).toBe('inline');
		expect(READING_AIDS.ar.line?.id).toBe('transliteration');
		expect(READING_AIDS.ko.above).toBeUndefined();
		expect(READING_AIDS.fr).toBeUndefined();
		expect(readingTheme('ru', on)).toEqual({ show_furigana: true, show_romaji: false, reading_inline: true });
		expect(readingTheme('ko', on)).toEqual({ show_furigana: false, show_romaji: true, reading_inline: false });
		expect(readingTheme('ja', { furigana: false, romaji: true })).toEqual({ show_furigana: false, show_romaji: true, reading_inline: false });
		expect(readingTheme('ja', null)).toEqual({ show_furigana: false, show_romaji: false, reading_inline: false });
		expect(readingTheme('es', on)).toEqual({ show_furigana: false, show_romaji: false, reading_inline: false });
	});

	it('knows which languages are written right to left', () => {
		expect(['ar', 'fa', 'he', 'ur', 'ps'].every(isRtl)).toBe(true);
		expect(['ja', 'zh', 'en', 'hi', 'ru', '', null].some(isRtl)).toBe(false);
		expect(textDir('he')).toBe('rtl');
		expect(textDir('ko')).toBe('ltr');
	});
});

describe('readings in place of the words', () => {
	const ru = unit([{ surface: 'Привет, ', core: 'Привет', kana: 'Приве́т' }, { surface: 'мир', core: 'мир', kana: '' }], ['Hello', 'world']);

	it('replace the core, with no ruby row and no extra height', () => {
		expect(inlineText(ru.src_words[0])).toBe('Приве́т,');
		expect(inlineText(ru.src_words[1])).toBe('мир'); // no reading for this word: as written
		const th = { ...DEFAULT_THEME, ...readingTheme('ru', on) };
		const [b] = plan([ru], th), [off] = plan([ru], DEFAULT_THEME);
		expect(b.inline).toBe(true);
		expect(b.furigana).toBe(false);
		expect(b.romajiLines).toEqual([]);
		expect(b.height).toBe(off.height);
		expect(plan([ru], DEFAULT_THEME)[0].inline).toBe(false);
		const ass = dialogue(toAss([b], th, 'ru'));
		expect(ass.some((l) => l.includes('Приве́т,'))).toBe(true);
		expect(ass.some((l) => l.includes('\\pos('))).toBe(false);
		expect(dialogue(toAss([off], DEFAULT_THEME, 'ru')).some((l) => l.includes('Приве́т'))).toBe(false);
	});

	it('go with a transliteration line, right to left in .ass styles that take their direction from the text', () => {
		const ar = unit([{ surface: 'مرحبا', core: 'مرحبا', kana: 'مَرْحَبًا', romaji: 'marhaban' }, { surface: 'يا صديقي؟', core: 'يا صديقي', kana: '', romaji: 'ya sadiqi' }], ['Hi', 'friend?']);
		const th = { ...DEFAULT_THEME, ...readingTheme('ar', on) };
		const [b] = plan([ar], th);
		expect(b.inline && b.romajiLines.length === 1 && !b.furigana).toBe(true);
		expect(romajiText(ar.src_words[1])).toBe('ya sadiqi?');
		const ass = toAss([b], th, 'ar');
		expect(dialogue(ass).some((l) => l.includes('مَرْحَبًا'))).toBe(true);
		expect(style(ass, 'SRC').at(-1)).toBe('-1');
		expect(style(ass, 'TR').at(-1)).toBe('1');
		expect(style(toAss([b], th, 'ar', 0, 'fa'), 'TR').at(-1)).toBe('-1');
		expect(style(toAss([b], th, 'ja', 0, 'en'), 'SRC').at(-1)).toBe('1');
	});
});

describe('pinyin', () => {
	const zh = unit([{ surface: '中国', core: '中国', kana: 'zhōngguó' }, { surface: '很大。', core: '很大', kana: 'hěn dà' }, { surface: '吗', core: '吗', kana: '' }], ['China', 'is', 'big.']);

	it('goes over the whole word', () => {
		const segs = (w: Word) => rubySegments(w).map((s) => (s.ruby ? `${s.text}[${s.ruby}]` : s.text)).join('');
		expect(zh.src_words.map(segs)).toEqual(['中国[zhōngguó]', '很大[hěn dà]。', '吗']);
	});

	it('is placed over its words in .ass, in the Chinese font', () => {
		const th = { ...DEFAULT_THEME, ...readingTheme('zh', on) };
		const [b] = plan([zh], th);
		expect(b.furigana).toBe(true);
		expect(b.romajiLines).toEqual([]);
		const ass = toAss([b], th, 'zh');
		const ruby = dialogue(ass).filter((l) => l.includes('\\pos('));
		expect(ruby.map((l) => l.split('}').at(-1))).toEqual(['zhōngguó', 'zhōngguó', 'hěn dà', 'hěn dà']);
		const xs = ruby.map((l) => +l.match(/pos\(([\d.]+)/)![1]);
		expect(xs[0]).toBeLessThan(xs[2]);
		expect(style(ass, 'SRC')[1]).toBe('Noto Sans CJK SC');
		expect(style(ass, 'TR')[1]).toBe(DEFAULT_THEME.font);
	});
});

describe('on-screen lines', () => {
	it('carry their side’s language and direction', () => {
		const he = unit([{ surface: 'שלום', core: 'שלום', kana: 'שָׁלוֹם', romaji: 'shalom' }], ['مرحبا']);
		const theme = { ...DEFAULT_THEME, ...readingTheme('he', on) };
		const { body } = render(Subtitles, { props: { blocks: plan([he], theme), time: 1.2, theme, lang: 'he', trLang: 'ar' } });
		const lines = [...body.matchAll(/<div class="ln[^"]*"([^>]*)>/g)].map((m) => m[1]);
		expect(lines).toHaveLength(3); // pointed src, transliteration, translation
		expect(lines[0]).toMatch(/lang="he"/);
		expect(lines[0]).toMatch(/dir="rtl"/);
		expect(lines[1]).toMatch(/dir="ltr"/);
		expect(lines[2]).toMatch(/lang="ar"/);
		expect(lines[2]).toMatch(/dir="rtl"/);
		expect(body).toContain('שָׁלוֹם');
		expect(body).not.toContain('<ruby>');
	});
	it('draw traditional Chinese with traditional glyphs', () => {
		const zh = unit([{ surface: '這裡', core: '這裡' }], ['here']);
		const lines = (srcScript: string | null) => [...render(Subtitles, { props: { blocks: plan([zh], DEFAULT_THEME), time: 1.2, theme: DEFAULT_THEME, lang: 'zh', trLang: 'en', srcScript } })
			.body.matchAll(/<div class="ln[^"]*"([^>]*)>/g)].map((m) => m[1]);
		expect(lines('Hant')[0]).toMatch(/lang="zh-Hant".*font-family:'Noto Sans CJK TC'/);
		expect(lines(null)[0]).toMatch(/lang="zh".*font-family:'Noto Sans CJK SC'/);
		expect(lines('Hant')[1]).toMatch(/lang="en"/);
	});
});
