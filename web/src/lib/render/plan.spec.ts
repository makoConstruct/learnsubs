import { describe, expect, it } from 'vitest';
import { parseLearnsub, type Theme } from './learnsub';
import { plan, visible } from './plan';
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
			expect([b.slot, b.trLines, b.srcLines]).toEqual([r.slot, r.en_lines, r.src_lines]);
		});
	});

	it('animates every word the same way', () => {
		blocks.forEach((b, k) => {
			const r = ref.blocks[k];
			r.src.forEach((row, j) => row.forEach((x, n) => expect(b.srcAct[j](r.times[n])).toBeCloseTo(x, 9)));
			r.en.forEach((row, i) => row.forEach((x, n) => expect(b.trAct[i](r.times[n])).toBeCloseTo(x, 9)));
		});
	});

	it('finds the blocks on screen', () => {
		for (let t = 0; t < 120; t += 0.37) {
			expect(visible(blocks, t)).toEqual(blocks.filter((b) => b.t0 <= t && t < b.t1));
		}
	});
});
