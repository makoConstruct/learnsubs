import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, parseLearnsub, type Theme } from './learnsub';
import { GLOSS_MAX_EM, plan, planUnit, visible, type Act } from './plan';
import { EM, width } from './furigana';
import { sets } from './sets';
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

	// No group is drawn while the film plays: a block of a unit with groups is planned as the unit without them, but for
	// its sets, which the groups make.
	it('plans a unit with groups as the unit without them', () => {
		const byId: Record<number, number[][][]> = { 3: [[[2, 3], [4, 5]]], 9: [[[0, 1, 3], [0, 1]]], 30: [[[6, 7], [9, 10]], [[10, 11], [5]]], 44: [[[0], [0, 1]]] };
		const units = parseLearnsub({ ...learnsub, units: learnsub.units.map((u) => (byId[u.id] ? { ...u, groups: byId[u.id] } : u)) }).units;
		const grouped = plan(units, ref.theme as Theme);
		expect(grouped.filter((b) => b.unit.groups).map((b) => b.unit.id)).toEqual([3, 9, 30, 44]);
		grouped.forEach((g, k) => {
			const b = blocks[k], times = ref.blocks[k].times;
			expect(Object.keys(g)).toEqual(Object.keys(b));
			for (const key of (Object.keys(b) as (keyof typeof b)[]).filter((k) => k !== 'srcSet' && k !== 'trSet')) {
				const [x, y] = [g[key], b[key]];
				if (key === 'unit') expect({ ...g.unit, groups: undefined }).toEqual({ ...b.unit, groups: undefined });
				else if (Array.isArray(y) && typeof y[0] === 'function') {
					expect((x as Act[]).map((f) => times.map(f)), `${key} of unit ${b.unit.id}`).toEqual((y as Act[]).map((f) => times.map(f)));
				} else expect(x, `${key} of unit ${b.unit.id}`).toEqual(y);
			}
		});
	});

	it('gives each block its unit’s sets of its sharpened matrix', () => {
		expect(blocks.some((b) => b.trSet.some((n) => n >= 0))).toBe(true);
		for (const b of blocks) expect({ src: b.srcSet, tr: b.trSet }).toEqual(sets(b.unit, b.sharp));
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

describe('sets of a block', () => {
	const words = (n: number, at: number) =>
		Array.from({ length: n }, (_, k) => ({ surface: `w${k}`, core: `w${k}`, start: at + k, end: at + k + 0.5 }));

	it('numbers the words of a linked unit by their sets', () => {
		// An identity matrix sharpens to itself, so each translated word pairs with its spoken word.
		const u = { id: 0, start: 0, end: 3, src_words: words(2, 0), tr_words: words(2, 0), influence: [[1, 0], [0, 1]] };
		expect(planUnit(u, DEFAULT_THEME)).toMatchObject({ srcSet: [0, 1], trSet: [0, 1] });
		// With a group of s1 and both translated words, the group is the only set.
		expect(planUnit({ ...u, groups: [[[1], [0, 1]]] }, DEFAULT_THEME)).toMatchObject({ srcSet: [-1, 0], trSet: [0, 0] });
	});

	it('gives a unit shown plainly no sets', () => {
		const u = { id: 0, start: 0, end: 3, src_words: words(2, 0), tr_words: words(2, 0), influence: null };
		expect(planUnit(u, DEFAULT_THEME)).toMatchObject({ sharp: null, srcSet: [-1, -1], trSet: [-1, -1] });
		const bare = { ...u, src_words: [], influence: [[1], [1]] };
		expect(planUnit(bare, DEFAULT_THEME)).toMatchObject({ sharp: null, srcSet: [], trSet: [-1, -1] });
	});
});

describe('room for glosses', () => {
	const th = { ...DEFAULT_THEME, show_gloss: true };
	const unit = (glosses: (string | undefined)[], surface = '猫') => ({
		id: 0, start: 0, end: 9, influence: null, tr_words: [{ surface: 'Cats', core: 'Cats' }],
		src_words: glosses.map((gloss, k) => ({ surface, core: surface, start: k * 0.5, end: k * 0.5 + 0.4, ...(gloss !== undefined && { gloss }) }))
	});
	/** A block's planned values, without its activations (functions, which are new each plan). */
	const values = (b: ReturnType<typeof planUnit>) => b && { ...b, srcAct: b.srcAct.length, trAct: b.trAct.length };

	it('adds the glosses’ row under each spoken line', () => {
		const u = unit(['cat', undefined, 'cat']);
		const off = planUnit(u, DEFAULT_THEME)!, on = planUnit(u, th)!;
		expect(off.gloss).toBe(false);
		expect(on.gloss).toBe(true);
		expect(on.srcLines).toEqual(off.srcLines);
		expect(on.height).toBeCloseTo(off.height + on.srcLines.length * th.above_size * th.line_height, 9);
	});

	it('counts a gloss in its word’s width, wrapping one longer than the most a gloss takes', () => {
		// Twenty one-column words are one line alone; their glosses are far wider than they are, and each wraps once.
		const gloss = 'a gloss of several words', most = GLOSS_MAX_EM * EM * th.above_size;
		expect(width(gloss, th.above_size)).toBeGreaterThan(most);
		expect(width('a gloss of', th.above_size)).toBeLessThan(most);
		const u = unit(Array(20).fill(gloss), 'a');
		expect(planUnit(u, DEFAULT_THEME)!.srcLines).toHaveLength(1);
		const on = planUnit(u, th)!, n = on.srcLines.length;
		expect(n).toBeGreaterThan(1);
		const lh = th.line_height;
		expect(on.height).toBeCloseTo(th.tr_size * lh + th.src_gap + n * th.src_size * lh + n * 2 * th.above_size * lh, 9);
	});

	it('plans a unit without glosses, or without its spoken line, as without show_gloss', () => {
		const bare = unit([undefined, undefined]);
		expect(values(planUnit(bare, th))).toEqual(values(planUnit(bare, DEFAULT_THEME)));
		const glossed = unit(['cat', 'cat']), hidden = { ...th, show_src: false };
		expect(values(planUnit(glossed, hidden))).toEqual(values(planUnit(glossed, { ...DEFAULT_THEME, show_src: false })));
		expect(planUnit(glossed, hidden)!.gloss).toBe(false);
	});
});

describe('the translation hidden', () => {
	const u = {
		id: 0, start: 0, end: 9, influence: [[1, 0], [0, 1]],
		tr_words: [{ surface: 'Black', core: 'Black' }, { surface: 'cat', core: 'cat' }],
		src_words: [{ surface: '黒', core: '黒', start: 1, end: 1.4, gloss: 'black' }, { surface: '猫', core: '猫', start: 2, end: 2.4, gloss: 'cat' }],
		idiom: { words: [{ surface: 'Cat', core: 'Cat' }], influence: [[0, 1]] }
	};
	const hidden = { ...DEFAULT_THEME, show_tr: false };

	it('plans the spoken words alone, flashing as they are said, at their own height', () => {
		const shown = planUnit(u, DEFAULT_THEME)!, b = planUnit(u, hidden)!;
		expect(b.trLines).toEqual([]);
		expect(b.srcLines).toEqual(shown.srcLines);
		expect(b.height).toBeCloseTo(shown.height - shown.trLines.length * DEFAULT_THEME.tr_size * DEFAULT_THEME.line_height, 9);
		expect([b.srcAct[0](1.2), b.srcAct[0](2.2), b.srcAct[1](2.2)].map(Math.round)).toEqual([1, 0, 1]);
	});

	it('keeps the glosses and drops the idiom line in the study look', () => {
		const b = planUnit(u, { ...hidden, show_gloss: true, show_idiom: true })!;
		expect(b.gloss).toBe(true);
		expect(b.idiom).toBeUndefined();
		expect(b.trLines).toEqual([]);
	});
});
