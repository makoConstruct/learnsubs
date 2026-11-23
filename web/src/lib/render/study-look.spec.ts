import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { DEFAULT_THEME, type Theme, type Unit, type Word } from './learnsub';
import { plan, still, translationOnly, type Block } from './plan';
import { displayPlan } from './pagination';
import Subtitles from './Subtitles.svelte';
import { parseP3 } from './wide-gamut';
import { readingTheme } from '../languages';

// Spoken A B C D E, translated a b c d. a goes with A, c with D, and the group of B and C with d: the sets are A a (0),
// B C d (1) and D c (2); E and b are in none.
const words = (src: Word[], tr: string[]): Pick<Unit, 'src_words' | 'tr_words'> => ({
	src_words: src.map((w, j) => ({ ...w, start: 1 + j * 0.5, end: 1.4 + j * 0.5 })),
	tr_words: tr.map((surface) => ({ surface, core: surface }))
});
const five = (src: Word[]): Unit => ({
	id: 0, start: 1, end: 4, ...words(src, ['aa', 'bb', 'cc', 'dd']),
	influence: [[1, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 1, 0], [0, 1, 0, 0, 0]],
	groups: [[[1, 2], [3]]]
});
const latin = five(['A', 'B', 'C', 'D', 'E'].map((s) => ({ surface: s, core: s, gloss: `gloss of ${s}` })));
const japanese = five([
	{ surface: '行って', core: '行って', above: 'いって', below: 'itte', gloss: 'go (and)' },
	{ surface: '私', core: '私', above: 'わたくし', below: 'watakushi', gloss: 'me' },
	{ surface: 'を', core: 'を', above: '', below: 'o' },
	{ surface: '叩く', core: '叩く', above: 'たたく', below: 'tataku', gloss: 'hit' },
	{ surface: 'か', core: 'か', above: '', below: 'ka', gloss: '[question]' }
]);
const th: Theme = { ...DEFAULT_THEME, show_gloss: true };
const jaTh: Theme = { ...th, ...readingTheme('ja', { above: true, below: true }) };

const draw = (blocks: Block[], time: number, theme: Theme, props: Record<string, unknown> = {}) =>
	render(Subtitles, { props: { blocks, time, theme, lang: 'ja', trLang: 'en', ...props } }).body;
/** The markup without the hydration comments and the component's scoped class. */
const bare = (html: string) => html.replace(/<!--.*?-->/g, '').replace(/ ?svelte-[a-z0-9]+/g, '').replace(/ class=""/g, '');
/** Each word span of the fill or outline layers, in order: its style and its text, readings left out. */
function spans(html: string, layer: 'fill' | 'outline') {
	return bare(html).split(/<span class="layer /).filter((s) => s.startsWith(layer)).flatMap((s) =>
		[...s.matchAll(/<span style="([^"]*)">(.*?)<\/span>/g)].map((m) => ({ style: m[1], text: m[2].replace(/<rt.*?<\/rt>/g, '').replace(/<[^>]*>/g, ''), inner: m[2] })));
}
const styleOf = (html: string, layer: 'fill' | 'outline', text: string) => spans(html, layer).filter((s) => s.text === text).map((s) => s.style);
const rgb = (hex: string, op = 1) => `rgb(${[1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)).join(' ')} / ${op})`;
const px = (x: number) => `calc(${x.toFixed(3)} * var(--u))`;
/** Today's fill of a word in colour `col` at activation 0 or 1. */
const fill = (col: string, a: 0 | 1) => `color:${col};-webkit-text-stroke:${px(2 * th.thicken * a)} ${col}`;
const outline = (a: 0 | 1) => `-webkit-text-stroke:${px(2 * (th.outline + th.thicken * a))} rgb(0 0 0 / 1);`;
const IDLE = rgb(th.idle_color), WHITE = rgb(th.active_color), P = th.pause_colors.map((c) => rgb(c));
// A is said from 1 to 1.4; at 1.2 it and a are fully active, and every other word at rest.
const SAID = 1.2;

describe('the study look', () => {
	const blocks = plan([latin], th);

	it('is drawn exactly as today with study off, whatever the sets and glosses', () => {
		expect(blocks[0].srcSet).toEqual([0, 1, 1, 2, -1]);
		expect(blocks[0].trSet).toEqual([0, -1, 2, 1]);
		const without = plan([{ ...latin, groups: undefined, influence: latin.influence, src_words: latin.src_words.map(({ gloss, ...w }) => w) }], DEFAULT_THEME)
			.map((b) => ({ ...b, srcSet: b.srcSet.map(() => -1), trSet: b.trSet.map(() => -1) }));
		for (const t of [0, SAID, 2.2, 3.5]) {
			const today = draw(without, t, DEFAULT_THEME);
			expect(draw(blocks, t, th)).toBe(today);
			expect(draw(blocks, t, th, { study: false, stilled: true })).toBe(today);
		}
		expect(styleOf(draw(blocks, SAID, th), 'fill', 'B')).toEqual([fill(IDLE, 0)]);
		expect(styleOf(draw(blocks, SAID, th), 'fill', 'A')).toEqual([fill(WHITE, 1)]);
	});

	it('colours each set’s words over the activation while playing', () => {
		const html = draw(blocks, SAID, th, { study: true });
		expect(styleOf(html, 'fill', 'A')).toEqual([fill(WHITE, 1)]); // being said: white and thickened, as today
		expect(styleOf(html, 'outline', 'A')[0]).toContain(outline(1));
		expect(styleOf(html, 'fill', 'aa')).toEqual([fill(WHITE, 1)]);
		expect(styleOf(html, 'fill', 'B')).toEqual([fill(P[1], 0)]);
		expect(styleOf(html, 'fill', 'C')).toEqual([fill(P[1], 0)]);
		expect(styleOf(html, 'fill', 'dd')).toEqual([fill(P[1], 0)]);
		expect(styleOf(html, 'fill', 'D')).toEqual([fill(P[2], 0)]);
		expect(styleOf(html, 'fill', 'cc')).toEqual([fill(P[2], 0)]);
		expect(styleOf(html, 'fill', 'E')).toEqual([fill(IDLE, 0)]);
		expect(styleOf(html, 'fill', 'bb')).toEqual([fill(IDLE, 0)]);
		expect(styleOf(html, 'outline', 'B')[0]).toContain(outline(0));
		// once A has been said, it is its set's colour
		expect(styleOf(draw(blocks, 3.5, th, { study: true }), 'fill', 'A')).toEqual([fill(P[0], 0)]);
	});

	it('draws nothing active while stilled', () => {
		const html = draw(blocks, SAID, th, { study: true, stilled: true });
		expect(styleOf(html, 'fill', 'A')).toEqual([fill(P[0], 0)]);
		expect(styleOf(html, 'fill', 'aa')).toEqual([fill(P[0], 0)]);
		expect(styleOf(html, 'outline', 'A')[0]).toContain(outline(0));
		for (const layer of ['fill', 'outline'] as const) for (const s of spans(html, layer)) {
			expect(s.style).not.toContain(WHITE);
			expect(s.style).toContain(`-webkit-text-stroke:${px(layer === 'fill' ? 0 : 2 * th.outline)}`);
		}
	});

	it('draws the sets in Display P3 where the screen shows it, and nothing else', () => {
		const P3 = th.pause_colors_p3.map((c) => `color(display-p3 ${parseP3(c).join(' ')} / 1)`);
		const stilled = draw(blocks, SAID, th, { study: true, stilled: true, wide: true });
		expect(styleOf(stilled, 'fill', 'A')).toEqual([fill(P3[0], 0)]);
		expect(styleOf(stilled, 'fill', 'dd')).toEqual([fill(P3[1], 0)]);
		expect(styleOf(stilled, 'fill', 'cc')).toEqual([fill(P3[2], 0)]);
		expect(styleOf(stilled, 'fill', 'E')).toEqual([fill(IDLE, 0)]); // in no set: the idle colour, as in sRGB
		expect(styleOf(stilled, 'outline', 'A')).toEqual(styleOf(draw(blocks, SAID, th, { study: true, stilled: true }), 'outline', 'A'));
		// while playing, a word being said goes from its set's colour to the active colour, white in P3 too
		const playing = draw(blocks, SAID, th, { study: true, wide: true });
		expect(styleOf(playing, 'fill', 'A')).toEqual([fill('color(display-p3 1 1 1 / 1)', 1)]);
		expect(styleOf(playing, 'fill', 'B')).toEqual([fill(P3[1], 0)]);
		// without the study look, nothing changes
		expect(draw(blocks, SAID, th, { wide: true })).toBe(draw(blocks, SAID, th));
	});

	it('colours the reading over a word, the reading in its place and its romanised form', () => {
		const html = draw(plan([japanese], jaTh), SAID, jaTh, { study: true, stilled: true });
		// the reading over 私 rides in its word's span, at its idle weight
		const watakushi = spans(html, 'fill').find((s) => s.inner.includes('わたくし'))!;
		expect(watakushi.style).toBe(fill(P[1], 0));
		expect(watakushi.inner).toContain(`<rt style="-webkit-text-stroke-width:${px(0)}">わたくし</rt>`);
		expect(styleOf(html, 'fill', 'watakushi')).toEqual([fill(P[1], 0)]);
		expect(styleOf(html, 'fill', 'o')).toEqual([fill(P[1], 0)]);
		expect(styleOf(html, 'fill', 'tataku')).toEqual([fill(P[2], 0)]);
		expect(styleOf(html, 'fill', 'ka')).toEqual([fill(IDLE, 0)]);
		const ruTh = { ...th, ...readingTheme('ru', { above: true, below: true }) };
		const ru = five(['Привет,', 'мой', 'дорогой', 'старый', 'друг'].map((s) => ({ surface: s, core: s.replace(',', ''), above: s === 'мой' ? 'мо́й' : '' })));
		const inPlace = draw(plan([ru], ruTh), SAID, ruTh, { study: true, stilled: true, lang: 'ru' });
		expect(styleOf(inPlace, 'fill', 'мо́й')).toEqual([fill(P[1], 0)]);
	});

	it('gives the ninth set the first colour', () => {
		const n = 9, eye = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => +(i === j)));
		const u: Unit = { id: 0, start: 1, end: 6, influence: eye, ...words(Array.from({ length: n }, (_, k) => ({ surface: `s${k}`, core: `s${k}` })), Array.from({ length: n }, (_, k) => `t${k}`)) };
		const html = draw(plan([u], th), SAID, th, { study: true, stilled: true });
		expect(styleOf(html, 'fill', 's8')).toEqual([fill(P[0], 0)]);
		expect(styleOf(html, 'fill', 't8')).toEqual([fill(P[0], 0)]);
		expect(styleOf(html, 'fill', 's7')).toEqual([fill(P[7], 0)]);
	});

	it('leaves a unit shown plainly and a still block as they are', () => {
		const plain: Unit = { ...latin, influence: null, groups: undefined, src_words: latin.src_words.map(({ gloss, ...w }) => w) };
		const pb = plan([plain], th);
		expect(pb[0].sharp).toBeNull();
		for (const t of [SAID, 3.5]) expect(draw(pb, t, th, { study: true, stilled: true })).toBe(draw(pb, t, th));
		const unglossed = { ...latin, src_words: plain.src_words };
		for (const stills of [plan([unglossed], th).map(still), displayPlan([unglossed], translationOnly(th)).map(still)]) {
			expect(stills[0].trSet.some((s) => s >= 0)).toBe(true); // it keeps its sets, and is drawn plainly all the same
			for (const t of [SAID, 3.5]) expect(draw(stills, t, th, { study: true, stilled: true })).toBe(draw(stills, t, th));
		}
	});
});

describe('glosses', () => {
	/** Each gloss drawn, by layer: its style and text. */
	const glosses = (html: string) => [...bare(html).matchAll(/<span class="gl"[^>]* style="([^"]*)">(.*?)<\/span>/g)].map((m) => ({ style: m[1], text: m[2] }));
	const jb = plan([japanese], jaTh);

	it('are drawn only in the study look, under the words that have one, in both layers', () => {
		expect(jb[0].gloss).toBe(true);
		expect(glosses(draw(jb, SAID, jaTh))).toEqual([]);
		const html = draw(jb, SAID, jaTh, { study: true });
		expect(glosses(html).map((g) => g.text)).toEqual(['go (and)', 'me', 'hit', '[question]', 'go (and)', 'me', 'hit', '[question]']);
		// each sits in a column with its own word, the word first
		expect(bare(html)).toMatch(/<span class="gw"><span style="[^"]*">.*?私.*?<\/span><span class="gl" lang="en" dir="ltr" style="[^"]*">me<\/span><\/span>/);
		expect(bare(html)).not.toMatch(/<span class="gw"><span style="[^"]*">を/);
		// under the spoken line only: none under the romanised line or the translation
		const lines = bare(html).split('<div class="ln"');
		expect(lines.filter((l) => l.includes('class="gl"'))).toHaveLength(1);
	});

	it('are idle and outlined as the readings are, playing or stilled', () => {
		const rs = jaTh.above_size / jaTh.src_size;
		for (const stilled of [false, true]) {
			const [o1, o2, o3, o4, f1] = glosses(draw(jb, SAID, jaTh, { study: true, stilled }));
			for (const o of [o1, o2, o3, o4]) {
				expect(o.style).toContain(`-webkit-text-stroke-width:${px(2 * rs * jaTh.outline)}`);
				expect(o.style).not.toContain(WHITE);
			}
			expect(f1.style).toContain(fill(IDLE, 0) + `;-webkit-text-stroke-width:${px(0)}`);
			expect(f1.style).toContain(`line-height:calc(${jaTh.above_size * jaTh.line_height} * var(--u))`);
		}
	});

	it('are drawn in a unit shown plainly too', () => {
		const plain = plan([{ ...japanese, influence: null, groups: undefined }], jaTh);
		expect(glosses(draw(plain, SAID, jaTh, { study: true })).map((g) => g.text)).toContain('me');
	});

	it('are in the translation’s language, direction and font', () => {
		const html = bare(draw(jb, SAID, jaTh, { study: true, trLang: 'zh', trScript: 'Hant' }));
		expect(html).toMatch(/<span class="gl" lang="zh-Hant" dir="ltr" style="font-family:'Noto Sans CJK TC',sans-serif;line-height:/);
		expect(bare(draw(jb, SAID, jaTh, { study: true, trLang: 'ar' }))).toMatch(/<span class="gl" lang="ar" dir="rtl" style="/);
		// under a Chinese line, drawn in the Chinese variant, a Japanese gloss is in the Japanese one, the theme's own
		const zh = bare(draw(jb, SAID, jaTh, { study: true, lang: 'zh', trLang: 'ja' }));
		expect(zh).toMatch(/<div class="ln" lang="zh" dir="ltr" style="font-family:'Noto Sans CJK SC',sans-serif;/);
		expect(zh).toMatch(/<span class="gl" lang="ja" dir="ltr" style="font-family:'Noto Sans CJK JP',sans-serif;line-height:/);
	});

	it('need the block planned with room for them', () => {
		const roomless = plan([japanese], { ...jaTh, show_gloss: false });
		expect(glosses(draw(roomless, SAID, jaTh, { study: true }))).toEqual([]);
	});

	it('are counted in a page of a unit drawn over pages', () => {
		const [page] = displayPlan([japanese], jaTh);
		expect(page.gloss).toBe(true);
		expect(page.height).toBeGreaterThan(displayPlan([japanese], { ...jaTh, show_gloss: false })[0].height);
	});
});
