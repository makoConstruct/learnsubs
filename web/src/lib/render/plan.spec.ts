import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, parseLearnsub, type Theme } from './learnsub';
import { plan, planUnit, visible } from './plan';
import learnsub from './fixtures/B_kaworu.learnsub.json';
import ref from './fixtures/B_kaworu.ref.json';

// ref was written by learnsubs/render.py (plan_unit + layout) for the same units and theme.
describe('plan matches render.py', () => {
	const blocks = plan(parseLearnsub(learnsub).units, ref.theme as Theme);

	it('makes the same blocks, placed the same way', () => {
		expect(blocks.map((b) => b.unit.id)).toEqual(ref.blocks.map((b) => b.id));
		blocks.forEach((b, k) => {
			const r = ref.blocks[k];
			expect([b.t0, b.t1, b.margin, b.height]).toEqual([r.t0, r.t1, r.margin, r.height].map((x) => expect.closeTo(x, 9)));
			expect([b.slot, b.trLines, b.srcLines]).toEqual([r.slot, r.tr_lines, r.src_lines]);
		});
	});

	it('animates every word the same way', () => {
		blocks.forEach((b, k) => {
			const r = ref.blocks[k];
			r.src.forEach((row, j) => row.forEach((x, n) => expect(b.srcAct[j](r.times[n])).toBeCloseTo(x, 9)));
			r.tr.forEach((row, i) => row.forEach((x, n) => expect(b.trAct[i](r.times[n])).toBeCloseTo(x, 9)));
		});
	});

	it('finds the blocks on screen', () => {
		for (let t = 0; t < 120; t += 0.37) {
			expect(visible(blocks, t)).toEqual(blocks.filter((b) => b.t0 <= t && t < b.t1));
		}
	});
});

describe('translation lines by language', () => {
	const th = DEFAULT_THEME;
	const unit = (tr: string[]) => ({
		id: 0, start: 0.5, end: 3, influence: null,
		src_words: [{ surface: 'Bonjour', core: 'Bonjour', start: 1, end: 1.5 }],
		tr_words: tr.map((w, k) => ({ surface: w, core: w, br: k === 0 }))
	});

	it('wraps Chinese by width: 17 two-character words fit on one line (68 columns), 20 take two', () => {
		expect(planUnit(unit(Array(17).fill('我们')), th, 'zh')!.trLines).toHaveLength(1);
		expect(planUnit(unit(Array(20).fill('我们')), th, 'zh')!.trLines).toHaveLength(2);
	});

	it('wraps English at seventy columns as before', () => {
		expect(planUnit(unit(Array(14).fill('word')), th, 'en')!.trLines).toHaveLength(1);
		expect(planUnit(unit(Array(15).fill('word')), th, 'en')!.trLines).toHaveLength(2);
	});

	it('joins words without spaces for languages written without them', () => {
		expect(planUnit(unit(['我', '不知道']), th, 'zh')!.trJoiner).toBe('');
		expect(planUnit(unit(['Hello', 'there']), th, 'de')!.trJoiner).toBe(' ');
	});
});
