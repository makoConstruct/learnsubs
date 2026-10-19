import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, type Unit } from '../render/learnsub';
import { plan, visible } from '../render/plan';
import { paginate, type PageLimits } from './pagination';

const theme = { ...DEFAULT_THEME, lead_in: 0, lead_out: 0, attack: 0, release: 0 };
const limits: PageLimits = { maxSeconds: 4, maxHeight: 300, maxLines: 8, boundary: 'natural' };
function dialogue(): Unit {
	return { id: 42, start: 0, end: 8,
		src_words: ['one', 'two.', 'three', 'four.'].map((surface, i) => ({ surface, core: surface, start: i * 2, end: i * 2 + 1 })),
		en_words: ['First', 'sentence.', 'Second', 'sentence.'].map((surface, i) => ({ surface, core: surface, br: i % 2 === 0 })),
		influence: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
}

describe('experimental display pagination', () => {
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
				expect(page.block.enAct.map(f => f(t))).toEqual(original.enAct.map(f => f(t)));
				expect(page.block.srcAct.map(f => f(t))).toEqual(original.srcAct.map(f => f(t)));
			}
		}
		expect(unit).toEqual(snapshot);
	});

	it('repeats cross-page translations instead of discarding their links and keeps unlinked text', () => {
		const unit = dialogue();
		unit.influence = [[1, 0, 1, 0], [0, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
		const pages = paginate([unit], theme, limits);
		expect(pages[0].translationWords).toEqual([0, 1]);
		expect(pages[1].translationWords).toEqual([0, 1, 2, 3]);
		expect(pages[1].repeatedTranslationWords).toBe(2);
	});

	it('uses rendered height including readings and English lines to split a short crowded group', () => {
		const unit = dialogue();
		unit.src_words.forEach(w => { w.kana = 'かな'; w.romaji = 'kana'; });
		const pages = paginate([unit], { ...theme, show_furigana: true, show_romaji: true }, { ...limits, maxSeconds: 20, maxHeight: 110 });
		expect(pages).toHaveLength(2);
		expect(pages.every(p => p.block.height <= 110)).toBe(true);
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
		long.en_words = []; long.influence = null;
		expect(paginate([long], theme, limits)[0].warnings).toContain('Duration exceeds target');
	});

	it('keeps all text when semantic links are unavailable and enforces line budgets where possible', () => {
		const unit = dialogue();
		unit.influence = null;
		const pages = paginate([unit], theme, limits);
		expect(pages.every(p => p.translationWords.length === 4)).toBe(true);
		const lines = paginate([dialogue()], theme, { ...limits, maxSeconds: 20, maxLines: 2 });
		expect(lines).toHaveLength(2);
		expect(lines.every(p => p.block.enLines.length + p.block.srcLines.length <= 2)).toBe(true);
	});

	it('rejects invalid limits instead of producing empty or non-finite pages', () => {
		for (const n of [0, -1, NaN, Infinity]) expect(() => paginate([dialogue()], theme, { ...limits, maxSeconds: n })).toThrow();
	});
});
