import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, type Unit } from './learnsub';
import { plan, still, translationOnly, visible } from './plan';
import { DEFAULT_LIMITS, displayPlan, lineCount, MIN_PAGE_SECONDS, paginate, PUNCTUATION, type PageLimits } from './pagination';
import registry from '../../../../learnsubs/langs/languages.json' with { type: 'json' };
import { learnsubAss } from './build';
import { rebuild } from './timings';
import { toAss } from './ass';
import { readingTheme } from '../languages';
import type { Timings } from '../learnsub/versions';
import { render } from 'svelte/server';
import Subtitles from './Subtitles.svelte';

const theme = { ...DEFAULT_THEME, lead_in: 0, lead_out: 0, attack: 0, release: 0 };
const limits: PageLimits = { maxSeconds: 4, maxHeight: 300, maxLines: 8, boundary: 'natural' };
function dialogue(): Unit {
	return { id: 42, start: 0, end: 8,
		src_words: ['one', 'two.', 'three', 'four.'].map((surface, i) => ({ surface, core: surface, start: i * 2, end: i * 2 + 1 })),
		tr_words: ['First', 'sentence.', 'Second', 'sentence.'].map((surface, i) => ({ surface, core: surface, br: i % 2 === 0 })),
		influence: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
}

/** A unit of a real run: its source words as "surface start end" in a string and how many each cue has (`cues`), its
 * translation's words with "|" before each cue's first, its influence's lit cells as [translation, source, value] and its
 * sets. A word's core is its surface without the marks after it, as rebuild made them in these. */
function real(id: number, start: number, end: number, cues: number[], src: string, tr: string, cells: number[][], groups: [number[], number[]][]): Unit {
	const core = (s: string) => s.replace(/[.,?!]+$/u, '');
	const said = src.split(' ').flatMap((x, k, all) => k % 3 ? [] : [[x, +all[k + 1], +all[k + 2]] as const]);
	const cueOf = cues.flatMap((n, c) => Array(n).fill(c));
	const words = tr.split(' ');
	const influence = words.map(() => said.map(() => 0));
	for (const [i, j, x] of cells) influence[i][j] = x;
	return { id, start, end, groups, influence,
		src_words: said.map(([surface, s, e], j) => ({ surface, core: core(surface), start: s, end: e, cue: cueOf[j] })),
		tr_words: words.map(w => ({ surface: w.replace(/^\|/, ''), core: core(w.replace(/^\|/, '')), br: w.startsWith('|') })) };
}

describe('display pagination', () => {
	it('keeps overlapping groups in time order so the renderer never shows a future page', () => {
		const a = dialogue(), b = dialogue();
		b.id = 43; b.start = 1; b.end = 9;
		b.src_words.forEach(w => { w.start! += 1; w.end! += 1; });
		const blocks = paginate([a, b], theme, limits).map(p => p.block);
		for (const t of [1.5, 3.5, 4.5, 5.5, 7.5]) {
			expect(visible(blocks, t).map(b => b.unit.id).sort()).toEqual(blocks.filter(b => b.t0 <= t && t < b.t1).map(b => b.unit.id).sort());
		}
	});
	it('matches production placement when groups already fit, including overlapping padding', () => {
		const first = dialogue(), second = dialogue();
		second.id = 43; second.start = 8; second.end = 16;
		second.src_words.forEach(w => { w.start! += 8; w.end! += 8; });
		const units = [first, second];
		const original = plan(units, DEFAULT_THEME);
		const pages = paginate(units, DEFAULT_THEME, { ...limits, maxSeconds: 30 });
		expect(pages.map(p => [p.block.t0, p.block.t1, p.block.margin, p.block.slot])).toEqual(original.map(b => [b.t0, b.t1, b.margin, b.slot]));
	});
	it('splits a long group without changing its words, links or activation curves', () => {
		const unit = dialogue(), snapshot = structuredClone(unit), original = plan([unit], theme)[0];
		const pages = paginate([unit], theme, limits);
		expect(pages).toHaveLength(2);
		expect(pages.map(p => p.sourceWords)).toEqual([[0, 1], [2, 3]]);
		expect(pages.map(p => p.translationWords)).toEqual([[0, 1], [2, 3]]);
		expect(pages[0].block.t1).toBe(pages[1].block.t0);
		expect(new Set(pages.map(p => p.block.unit.id)).size).toBe(2);
		for (const page of pages) {
			expect(page.groupId).toBe(42);
			expect(page.block.sharp).toEqual(original.sharp);
			for (const t of [0.5, 2.5, 4.5, 6.5]) {
				expect(page.block.trAct.map(f => f(t))).toEqual(original.trAct.map(f => f(t)));
				expect(page.block.srcAct.map(f => f(t))).toEqual(original.srcAct.map(f => f(t)));
			}
		}
		expect(unit).toEqual(snapshot);
	});

	it('gives every page of a split group the whole unit’s set numbers', () => {
		// The group {s2, s3, t2}; t0 and t1 pair with s0 and s1; t3's only lit cell is with the grouped s3, so it is in none.
		const unit = { ...dialogue(), groups: [[[2, 3], [2]]] as [number[], number[]][] };
		expect(plan([unit], theme)[0]).toMatchObject({ srcSet: [0, 1, 2, 2], trSet: [0, 1, 2, -1] });
		const pages = paginate([unit], theme, limits);
		expect(pages.map(p => p.sourceWords)).toEqual([[0, 1], [2, 3]]);
		for (const page of pages) expect(page.block).toMatchObject({ srcSet: [0, 1, 2, 2], trSet: [0, 1, 2, -1] });
	});

	it('repeats cross-page translations instead of discarding their links and keeps unlinked text', () => {
		const unit = dialogue();
		unit.influence = [[1, 0, 1, 0], [0, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
		const pages = paginate([unit], theme, limits);
		expect(pages[0].translationWords).toEqual([0, 1]);
		expect(pages[1].translationWords).toEqual([0, 1, 2, 3]);
		expect(pages[1].repeatedTranslationWords).toBe(2);
	});

	it('preserves a translation cue break when its first word belongs to another page', () => {
		const unit = dialogue();
		unit.tr_words = [
			{ surface: 'yes', core: 'yes', br: true },
			{ surface: 'I', core: 'I', br: true },
			{ surface: 'agree', core: 'agree' }
		];
		unit.influence = [[1, 0, 0, 0], [0, 0, 1, 0], [1, 0, 0, 0]];
		const pages = paginate([unit], theme, limits);
		expect(pages[0].translationWords).toEqual([0, 2]);
		expect(pages[0].block.trLines).toEqual([[0], [2]]);
	});

	it('uses rendered height including readings and English lines to split a short crowded group', () => {
		const unit = dialogue();
		unit.src_words.forEach(w => { w.above = 'かな'; w.below = 'kana'; });
		// Room for one sentence: its spoken line with the readings over it, the romanized line and a translation line.
		const maxHeight = Math.ceil((theme.src_size * 2 + theme.above_size + theme.tr_size) * theme.line_height + theme.src_gap);
		const pages = paginate([unit], { ...theme, show_above: true, show_below: true }, { ...limits, maxSeconds: 20, maxHeight });
		expect(pages).toHaveLength(2);
		expect(pages.every(p => p.block.height <= maxHeight)).toBe(true);
	});

	it('falls back to word boundaries when one cue has no punctuation', () => {
		const unit = dialogue();
		unit.src_words.forEach(w => { w.surface = w.core = 'word'; });
		const pages = paginate([unit], theme, limits, [[0, 0, 0, 0]]);
		expect(pages).toHaveLength(2);
		expect(pages.flatMap(p => p.sourceWords)).toEqual([0, 1, 2, 3]);
	});

	it('keeps missing, overlapping and reversed timings intact rather than inventing boundaries', () => {
		for (const variant of ['missing', 'overlap', 'reversed']) {
			const unit = dialogue();
			if (variant === 'missing') unit.src_words[1].start = undefined;
			if (variant === 'overlap') unit.src_words.forEach(w => { w.start = 0; w.end = 8; });
			if (variant === 'reversed') unit.src_words.reverse();
			const pages = paginate([unit], theme, limits);
			expect(pages).toHaveLength(1);
			expect(pages[0].sourceWords).toEqual([0, 1, 2, 3]);
			expect(pages[0].warnings.length).toBeGreaterThan(0);
		}
	});

	it('preserves translation-only groups and reports an indivisible over-budget word', () => {
		const unit = dialogue();
		unit.src_words = []; unit.influence = null;
		const [page] = paginate([unit], theme, limits);
		expect(page.translationWords).toEqual([0, 1, 2, 3]);
		expect(page.warnings.length).toBeGreaterThan(0);
		const long = dialogue();
		long.src_words = [{ surface: 'long', core: 'long', start: 0, end: 8 }];
		long.tr_words = []; long.influence = null;
		expect(paginate([long], theme, limits)[0].warnings).toContain('Duration exceeds target');
	});

	it('keeps all text when semantic links are unavailable and enforces line budgets where possible', () => {
		const unit = dialogue();
		unit.influence = null;
		const pages = paginate([unit], theme, limits);
		expect(pages.every(p => p.translationWords.length === 4)).toBe(true);
		const lines = paginate([dialogue()], theme, { ...limits, maxSeconds: 20, maxLines: 2 });
		expect(lines).toHaveLength(2);
		expect(lines.every(p => p.block.trLines.length + p.block.srcLines.length <= 2)).toBe(true);
	});

	it('rejects invalid limits instead of producing empty or non-finite pages', () => {
		for (const n of [0, -1, NaN, Infinity]) expect(() => paginate([dialogue()], theme, { ...limits, maxSeconds: n })).toThrow();
	});

	it('prefers source cue boundaries carried by v3 words', () => {
		const unit = dialogue();
		unit.src_words.forEach((w, i) => { w.surface = w.core = 'word'; w.end = i * 2 + 2; w.cue = i === 0 ? 0 : 1; });
		const pages = paginate([unit], theme, { ...limits, maxSeconds: 5 });
		expect(pages[0].sourceWords).toEqual([0]);
		expect(pages[0].ending).toBe('Source cue boundary');
	});

	it('prefers a boundary at a fullwidth comma', () => {
		const unit = dialogue();
		['我，', '来了', '你', '走吧'].forEach((surface, i) => Object.assign(unit.src_words[i], { surface, core: surface, end: i * 2 + 2 }));
		const pages = paginate([unit], theme, { ...limits, maxSeconds: 5 });
		expect(pages[0].sourceWords).toEqual([0]);
		expect(pages[0].ending).toBe('Punctuation');
	});

	it('ends a page after the marks the pipeline cuts a long transcript line after (languages.json punctuation)', () => {
		const marks = registry.punctuation.sentence + registry.punctuation.clause;
		for (const ch of marks) expect([ch, PUNCTUATION.test(`a${ch}`)]).toEqual([ch, true]);
		for (let c = 0; c < 0x10000; c++) {
			const ch = String.fromCharCode(c);
			if (/\p{P}/u.test(ch)) expect([ch, PUNCTUATION.test(`a${ch}`)]).toEqual([ch, marks.includes(ch)]);
		}
		expect(PUNCTUATION.test('来了，」')).toBe(true);
	});

	it('preserves inline readings, transliteration and RTL direction on each page', () => {
		const unit = dialogue();
		unit.src_words.forEach(w => { w.surface = w.core = 'مرحبا'; w.above = 'مَرْحَبًا'; w.below = 'marhaban'; });
		const th = { ...theme, ...readingTheme('ar', { above: true, below: true }) };
		const pages = paginate([unit], th, limits);
		expect(pages).toHaveLength(2);
		for (const { block, sourceWords } of pages) {
			expect(block.inline).toBe(true);
			expect(block.ruby).toBe(false);
			expect(block.belowLines.flat()).toEqual(sourceWords);
			const html = render(Subtitles, { props: { blocks: [block], theme: th, time: block.t0 + 0.5, lang: 'ar', trLang: 'fa' } }).body;
			expect(html).toContain('dir="rtl"');
			expect(html).toContain('مَرْحَبًا');
			expect(html).toContain('marhaban');
		}
	});

	it('draws a translation alone and still: no src line, no readings, the same look all through', () => {
		const unit = dialogue();
		unit.src_words.forEach(w => { w.above = 'ABOVE'; w.below = 'below'; });
		const th = { ...theme, show_above: true, show_below: true };
		const blocks = displayPlan([unit], translationOnly(th), 'en', limits).map(still);
		for (const block of blocks) {
			expect(block.srcLines.length + block.belowLines.length).toBe(0);
			expect(block.sharp).toBeNull();
			const at = (time: number) => render(Subtitles, { props: { blocks: [block], theme: th, time, lang: 'ja', trLang: 'en' } }).body;
			const html = at(block.t0 + 0.01);
			expect(html).toContain('sentence.');
			for (const word of ['one', 'two', 'ABOVE', 'below']) expect(html).not.toContain(word);
			expect(at(block.t1 - 0.01)).toBe(html);
		}
	});

	it('merges pages too short to read, though the merged page is taller than the height target', () => {
		// Te Karere 2022-03-02, unit 105 (10:01-10:07): two English cues linked to nothing ("Yes, you're quite right
		// that's it gotten quite ugly." and "it was getting uglier and uglier.") are drawn on every page, so each held one
		// or two words: pages of 0.28, 0.24, 0.24 and 0.26 s, "you're" and "you're hearing".
		const unit = real(105, 596.28, 608.32, [9, 22, 12],
			'I 596.7 596.76 ngā 596.78 596.9 rā 596.96 597.12 tata 597.18 597.42 nei 597.46 597.66 tae 597.72 597.88 ai 597.92 598.06 ki 598.1 598.22 Weriweri 598.26 598.72 Me 599.51 599.59 te 599.65 599.73 aha, 599.77 599.93 Te 600.55 600.63 Okiwa 600.67 600.95 i 600.99 601.03 kī 601.09 601.23 koe 601.27 601.43 kei 601.47 601.57 te 601.61 601.69 rongo 601.71 601.93 koe 601.99 602.13 i 602.17 602.21 ētahi 602.23 602.57 e 602.63 602.69 hāmama 602.77 603.27 ana 603.33 603.49 i 603.53 603.57 runga 603.61 603.77 i 603.79 603.83 ngā 603.83 603.99 tīwharawhara. 604.07 604.71 He 605.19 605.25 aha 605.29 605.43 rātou 605.53 605.81 kōrero? 605.87 606.17 Kei 606.25 606.35 te 606.37 606.45 rongo 606.49 606.67 koe 606.75 606.89 i 606.93 606.99 wa 607.03 607.11 rātou 607.15 607.43 kōrero? 607.49 607.83',
			'|Yes, you’re quite right |that’s it gotten quite ugly. |Over the last few days |it was getting uglier and uglier. |Te Okiwa Mclean you’re saying |you’re hearing people screaming |over loudspeakers.',
			[[11, 3, 0.604], [12, 3, 0.445], [13, 2, 0.882], [20, 12, 0.809], [21, 13, 0.944], [23, 20, 0.635], [23, 35, 0.318], [23, 38, 0.469], [24, 15, 0.935], [26, 19, 0.878], [26, 37, 0.623], [27, 22, 0.984], [27, 33, 0.399], [28, 24, 0.984], [28, 25, 0.356], [29, 26, 0.322], [29, 27, 0.587], [30, 29, 0.436], [30, 30, 0.996]],
			[[[0, 1, 2, 4, 6, 9, 10], [13]], [[3], [11, 12]], [[17, 18, 19, 37], [25, 26]], [[20, 35, 38], [23]], [[22, 33], [27]], [[23, 24, 25], [28]], [[26, 27], [29]], [[29, 30], [30]]]);
		const pages = paginate([unit], DEFAULT_THEME, DEFAULT_LIMITS, [], 'en'), whole = plan([unit], DEFAULT_THEME, 'en')[0];
		const seconds = pages.map(p => +(p.block.t1 - p.block.t0).toFixed(2));
		expect(Math.min(...seconds), `${seconds}`).toBeGreaterThanOrEqual(MIN_PAGE_SECONDS);
		expect(Math.max(...seconds)).toBeLessThanOrEqual(DEFAULT_LIMITS.maxSeconds);
		expect(pages.flatMap(p => p.sourceWords)).toEqual(unit.src_words.map((_, j) => j));
		for (const [k, p] of pages.entries()) {
			expect(lineCount(p.block)).toBeLessThanOrEqual(DEFAULT_LIMITS.maxLines);
			if (k) expect(p.block.t0).toBe(pages[k - 1].block.t1);
			// Each page lights its words as the whole unit does.
			expect(p.block.sharp).toEqual(whole.sharp);
			for (const t of [597, 601.8, 602.1, 606.3, 606.6]) {
				expect(p.block.srcAct.map(f => f(t))).toEqual(whole.srcAct.map(f => f(t)));
				expect(p.block.trAct.map(f => f(t))).toEqual(whole.trAct.map(f => f(t)));
			}
		}
	});

	it('cuts a group again where its last page would be cut short by the next one', () => {
		// Te Karere 2022-03-02, units 11 and 12 (1:17-1:28): the 7 s limit left "i ētahi o" ("some of") a last page of
		// 0.64 s with "were unwilling to listen.", ended where unit 12 begins.
		const first = real(11, 76.96, 83.36, [21],
			'o 77.06 77.12 ngā 77.16 77.34 kaiporotē 77.44 78.16 hī 78.22 78.34 ka 78.76 78.9 tū 79.02 79.26 ko 79.32 79.42 te 79.44 79.52 ringa 79.56 79.74 kaha 79.82 80.08 o 80.24 80.28 ngā 80.32 80.46 pirihimana. 80.54 81.04 Hei 81.4 81.52 tā 81.56 81.68 ngā 81.72 81.9 pirihimana 81.94 82.46 anō, 82.5 82.74 i 82.8 82.86 ētahi 82.92 83.22 o 83.26 83.34',
			'|and that protest leaders |were unwilling to listen.', [[0, 0, 0.787], [2, 2, 0.992], [3, 3, 0.526]], [[[1, 2], [2]]]);
		const next = real(12, 83.36, 88.56, [16],
			'ngā 83.38 83.6 kaiporotē 83.84 84.54 hī 84.58 84.7 He 85.03 85.13 rākau 85.17 85.65 o 85.77 85.83 te 85.89 85.99 riri, 86.03 86.27 nā 86.65 86.79 konā 86.87 87.23 i 87.35 87.43 hua 87.47 87.67 ake 87.69 87.91 ai 87.97 88.13 he 88.17 88.29 whawhai 88.33 88.53',
			'|They say some protesters |carried weapons', [[1, 2, 0.433], [2, 3, 0.563], [3, 1, 0.999], [4, 2, 0.72], [5, 4, 0.988], [5, 7, 0.616]],
			[[[0, 1], [3]], [[2], [1, 4]], [[4, 5, 7], [5]]]);
		const pages = paginate([first, next], DEFAULT_THEME, DEFAULT_LIMITS, [], 'en');
		const ours = pages.filter(p => p.groupId === 11), theirs = pages.filter(p => p.groupId === 12);
		expect(ours.length).toBe(2);
		expect(ours.map(p => p.block.t1 - p.block.t0).every(s => s >= MIN_PAGE_SECONDS && s <= DEFAULT_LIMITS.maxSeconds)).toBe(true);
		expect(ours[1].block.t1).toBe(theirs[0].block.t0);
		expect(ours.flatMap(p => p.sourceWords)).toEqual(first.src_words.map((_, j) => j));
	});

	it('leaves a short page that could only be mended past the duration limit', () => {
		const unit = dialogue();
		unit.src_words = [['one', 0, 3.8], ['two', 3.8, 4.1], ['three', 4.1, 8]].map(([surface, start, end]) => ({ surface: surface as string, core: surface as string, start: start as number, end: end as number }));
		unit.influence = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 1]];
		const pages = paginate([unit], theme, limits);
		expect(pages.map(p => +(p.block.t1 - p.block.t0).toFixed(2))).toEqual([3.8, 0.3, 3.9]);
	});

	it('uses the same paginated v3 translation and offset for player and download', () => {
		const t: Timings = {
			format: 'learnsub-timings', version: 3, lang: 'ja', subtitleOffsetSeconds: 1,
			source: { cues: [[0, 8000, '']], texts: ['水水水水'] },
			translations: ['en', 'fr'].map(language => ({
				kind: 'subtitles', language, cues: [[0, 8000, '']],
				texts: [language === 'en' ? 'water' : 'eau'],
				units: [{ start: 0, end: 8, src: [0, 1, 2, 3].map(i => [0, [i, i + 1], i * 2, i * 2 + 1]),
					tr: [[0, [0, language === 'en' ? 5 : 3]]], influence: [[1, 1, 1, 1]],
					read: [0, 1, 2, 3].map(() => ['みず', 'mizu']) }]
			}))
		};
		const snapshot = structuredClone(t);
		for (const selection of [0, 1]) {
			const { learnsub } = rebuild(t, selection);
			expect(learnsub.units[0].src_words.map(w => w.cue)).toEqual([0, 0, 0, 0]);
			const blocks = displayPlan(learnsub.units, theme);
			expect(blocks.length).toBeGreaterThan(1);
			expect(learnsubAss(t, theme, selection).ass).toBe(toAss(blocks, theme, 'ja', 1, t.translations[selection].language));
		}
		expect(t).toEqual(snapshot);
	});
});
