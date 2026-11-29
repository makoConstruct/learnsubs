import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { DEFAULT_THEME, type Unit, type Word } from './learnsub';
import { inlineText, plan, belowText } from './plan';
import { EM, RUBY_PAD_EM, rubySegments, width } from './furigana';
import { toAss } from './ass';
import Subtitles from './Subtitles.svelte';
import { READING_AIDS, SPOKEN, isRtl, readingTheme, textDir } from '../languages';

const unit = (src: Word[], en: string[]): Unit => ({
	id: 0, start: 1, end: 3, influence: en.map(() => src.map(() => 0.5)),
	src_words: src.map((w, j) => ({ ...w, start: 1 + j * 0.5, end: 1.4 + j * 0.5 })),
	tr_words: en.map((surface) => ({ surface, core: surface.replace(/[.,!?]/g, '') }))
});
const on = { above: true, below: true };
const dialogue = (s: string) => s.split('\n').filter((l) => l.startsWith('Dialogue:'));
const style = (s: string, name: string) => s.split('\n').find((l) => l.startsWith(`Style: ${name},`))!.split(',');

describe('reading aids by language', () => {
	it('names each language its aids and how the one above the words is drawn', () => {
		expect(SPOKEN).toHaveLength(24);
		expect(Object.keys(READING_AIDS).every((l) => SPOKEN.includes(l as never))).toBe(true);
		expect(READING_AIDS.ja).toEqual({ above: { id: 'furigana', draw: 'ruby' }, below: { id: 'romaji' } });
		expect(READING_AIDS.zh.above?.draw).toBe('ruby');
		expect(READING_AIDS.ru.above?.draw).toBe('inline');
		expect(READING_AIDS.ar.below?.id).toBe('transliteration');
		expect(READING_AIDS.ko.above).toBeUndefined();
		expect(READING_AIDS.fr).toBeUndefined();
		expect(readingTheme('ru', on)).toEqual({ show_above: true, show_below: false, reading_inline: true });
		expect(readingTheme('ko', on)).toEqual({ show_above: false, show_below: true, reading_inline: false });
		expect(readingTheme('ja', { above: false, below: true })).toEqual({ show_above: false, show_below: true, reading_inline: false });
		expect(readingTheme('ja', null)).toEqual({ show_above: false, show_below: false, reading_inline: false });
		expect(readingTheme('es', on)).toEqual({ show_above: false, show_below: false, reading_inline: false });
	});

	it('knows which languages are written right to left', () => {
		expect(['ar', 'fa', 'he', 'ur', 'ps'].every(isRtl)).toBe(true);
		expect(['ja', 'zh', 'en', 'hi', 'ru', '', null].some(isRtl)).toBe(false);
		expect(textDir('he')).toBe('rtl');
		expect(textDir('ko')).toBe('ltr');
	});
});

describe('readings in place of the words', () => {
	const ru = unit([{ surface: 'Привет, ', core: 'Привет', above: 'Приве́т' }, { surface: 'мир', core: 'мир', above: '' }], ['Hello', 'world']);

	it('replace the core, with no ruby row and no extra height', () => {
		expect(inlineText(ru.src_words[0])).toBe('Приве́т,');
		expect(inlineText(ru.src_words[1])).toBe('мир'); // no reading for this word: as written
		const th = { ...DEFAULT_THEME, ...readingTheme('ru', on) };
		const [b] = plan([ru], th), [off] = plan([ru], DEFAULT_THEME);
		expect(b.inline).toBe(true);
		expect(b.ruby).toBe(false);
		expect(b.belowLines).toEqual([]);
		expect(b.height).toBe(off.height);
		expect(plan([ru], DEFAULT_THEME)[0].inline).toBe(false);
		const ass = dialogue(toAss([b], th, 'ru'));
		expect(ass.some((l) => l.includes('Приве́т,'))).toBe(true);
		expect(ass.some((l) => l.includes('\\pos('))).toBe(false);
		expect(dialogue(toAss([off], DEFAULT_THEME, 'ru')).some((l) => l.includes('Приве́т'))).toBe(false);
	});

	it('go with a transliteration line, right to left in .ass styles that take their direction from the text', () => {
		const ar = unit([{ surface: 'مرحبا', core: 'مرحبا', above: 'مَرْحَبًا', below: 'marhaban' }, { surface: 'يا صديقي؟', core: 'يا صديقي', above: '', below: 'ya sadiqi' }], ['Hi', 'friend?']);
		const th = { ...DEFAULT_THEME, ...readingTheme('ar', on) };
		const [b] = plan([ar], th);
		expect(b.inline && b.belowLines.length === 1 && !b.ruby).toBe(true);
		expect(belowText(ar.src_words[1])).toBe('ya sadiqi?');
		const ass = toAss([b], th, 'ar');
		expect(dialogue(ass).some((l) => l.includes('مَرْحَبًا'))).toBe(true);
		expect(style(ass, 'SRC').at(-1)).toBe('-1');
		expect(style(ass, 'TR').at(-1)).toBe('1');
		expect(style(toAss([b], th, 'ar', 0, 'fa'), 'TR').at(-1)).toBe('-1');
		expect(style(toAss([b], th, 'ja', 0, 'en'), 'SRC').at(-1)).toBe('1');
	});
});

describe('pinyin', () => {
	const zh = unit([{ surface: '中国', core: '中国', above: 'zhōngguó' }, { surface: '很大。', core: '很大', above: 'hěn dà' }, { surface: '吗', core: '吗', above: '' }], ['China', 'is', 'big.']);

	it('goes over the whole word', () => {
		const segs = (w: Word) => rubySegments(w).map((s) => (s.ruby ? `${s.text}[${s.ruby}]` : s.text)).join('');
		expect(zh.src_words.map(segs)).toEqual(['中国[zhōngguó]', '很大[hěn dà]。', '吗']);
	});

	it('is placed over its words in .ass, in the Chinese font', () => {
		const th = { ...DEFAULT_THEME, ...readingTheme('zh', on) };
		const [b] = plan([zh], th);
		expect(b.ruby).toBe(true);
		expect(b.belowLines).toEqual([]);
		const ass = toAss([b], th, 'zh');
		const ruby = dialogue(ass).filter((l) => l.includes('\\pos('));
		expect(ruby.map((l) => l.split('}').at(-1))).toEqual(['zhōngguó', 'zhōngguó', 'hěn dà', 'hěn dà']);
		const xs = ruby.map((l) => +l.match(/pos\(([\d.]+)/)![1]);
		expect(xs[0]).toBeLessThan(xs[2]);
		expect(style(ass, 'SRC')[1]).toBe('Noto Sans CJK SC');
		expect(style(ass, 'TR')[1]).toBe(DEFAULT_THEME.font);
	});
});

describe('readings wider than their words', () => {
	const th = { ...DEFAULT_THEME, ...readingTheme('zh', on) };
	const words = (n: number): Word[] => Array.from({ length: n }, () => ({ surface: '装', core: '装', above: 'zhuāng' }));
	/** Each reading's left and right edge in a line of .ass, in script px. */
	const edges = (ass: string, above: number) => dialogue(ass).filter((l) => l.includes('\\pos(') && l.startsWith('Dialogue: 0')).map((l) => {
		const x = +l.match(/pos\(([\d.]+)/)![1], w = width(l.split('}').at(-1)!, above);
		return [x - w / 2, x + w / 2];
	});

	it('keep apart in .ass, each over its word, on a line still centred', () => {
		const [b] = plan([unit(words(6), ['Dress'])], th);
		const ass = toAss([b], th, 'zh'), at = edges(ass, th.above_size);
		expect(at).toHaveLength(6);
		const apart = at.slice(1).map(([left], i) => left - at[i][1]);
		for (const gap of apart) expect(gap).toBeGreaterThanOrEqual(2 * RUBY_PAD_EM * EM * th.above_size);
		expect((at[0][0] + at[5][1]) / 2).toBeCloseTo(640, 0);
		// the words are spaced by what the readings need: the line holds scaled spaces wider than the plain word gap
		const line = dialogue(ass).find((l) => l.includes('装') && !l.includes('\\pos('))!;
		const scales = [...line.matchAll(/\\fscx([\d.]+)\} \{/g)].map((m) => +m[1]);
		expect(scales).toHaveLength(5);
		for (const scale of scales) expect(scale).toBeGreaterThan(100);
	});
	it('leave the plain word gap where they fit', () => {
		const small = { ...th, above_size: 8 };
		const [b] = plan([unit(words(6), ['Dress'])], small);
		const line = dialogue(toAss([b], small, 'zh')).find((l) => l.includes('装') && !l.includes('\\pos('))!;
		expect([...line.matchAll(/\\fscx([\d.]+)\} \{/g)].map((m) => +m[1])).toEqual([45, 45, 45, 45, 45]);
	});
	it('break the line by their width, not the words’ alone', () => {
		// 30 hanzi are 60 columns of the theme's 80, and their pinyin far more.
		const long = unit(words(30), ['Dress']);
		expect(plan([long], { ...th, show_above: false })[0].srcLines).toHaveLength(1);
		expect(plan([long], { ...th, above_size: 8 })[0].srcLines).toHaveLength(1);
		const lines = plan([long], th)[0].srcLines;
		expect(lines.length).toBeGreaterThan(1);
		const reading = width('zhuāng', th.above_size) + 2 * RUBY_PAD_EM * EM * th.above_size, column = EM * th.src_size / 2;
		for (const line of lines) expect(line.length * reading / column).toBeLessThanOrEqual(th.max_src_cols * 1.1);
	});
});

describe('on-screen lines', () => {
	it('carry their side’s language and direction', () => {
		const he = unit([{ surface: 'שלום', core: 'שלום', above: 'שָׁלוֹם', below: 'shalom' }], ['مرحبا']);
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
