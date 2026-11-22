import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, type Unit } from './learnsub';
import { plan, still, translationOnly, visible } from './plan';
import { displayPlan, paginate, PUNCTUATION, type PageLimits } from './pagination';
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
