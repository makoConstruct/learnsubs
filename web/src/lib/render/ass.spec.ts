import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, parseLearnsub, type Theme } from './learnsub';
import { plan } from './plan';
import { toAss } from './ass';
import learnsub from './fixtures/B_kaworu.learnsub.json';
import ref from './fixtures/B_kaworu.ref.json';

// B_kaworu.ref.ass was written by learnsubs/render.py (block_events) for the same units and theme.
describe('toAss matches render.py', () => {
	it('writes the same file', () => {
		const th = ref.theme as Theme;
		const want = readFileSync(new URL('./fixtures/B_kaworu.ref.ass', import.meta.url), 'utf8');
		const got = toAss(plan(parseLearnsub(learnsub).units, th), th, 'ja');
		const [g, w] = [got.split('\n'), want.split('\n')];
		g.forEach((line, k) => expect(line, `line ${k + 1}`).toBe(w[k]));
		expect(g.length).toBe(w.length);
	});

	// No group is drawn while the film plays: units that carry groups are written as they are without them.
	it('writes the same file when the units carry groups', () => {
		const th = ref.theme as Theme;
		const byId: Record<number, number[][][]> = { 3: [[[2, 3], [4, 5]]], 9: [[[0, 1, 3], [0, 1]]], 30: [[[6, 7], [9, 10]], [[10, 11], [5]]], 44: [[[0], [0, 1]]] };
		const units = parseLearnsub({ ...learnsub, units: learnsub.units.map((u) => (byId[u.id] ? { ...u, groups: byId[u.id] } : u)) }).units;
		expect(units.filter((u) => u.groups).map((u) => u.id)).toEqual([3, 9, 30, 44]);
		const want = readFileSync(new URL('./fixtures/B_kaworu.ref.ass', import.meta.url), 'utf8');
		expect(toAss(plan(units, th), th, 'ja')).toBe(want);
	});
});

describe('ASS export follows the player file sync', () => {
	const theme = { ...DEFAULT_THEME, attack: 0.25, release: 0.25, lead_in: 0, lead_out: 0 };
	const blocks = plan([{
		id: 1, start: 2, end: 5,
		src_words: [{ surface: 'Bonjour', core: 'Bonjour', start: 3, end: 3.5 }],
		tr_words: [{ surface: 'Hello', core: 'Hello' }], influence: [[1]]
	}], theme);

	it.each([[1, '0:00:01.00', '0:00:04.00'], [-1, '0:00:03.00', '0:00:06.00']])(
		'shifts cue times for offset %s without shifting relative word animations', (offset, start, end) => {
			const ass = toAss(blocks, theme, 'fr', offset);
			expect(ass).toContain(`Dialogue: 0,${start},${end},`);
			expect(ass).toContain('\\t(750,1000,');
			expect(blocks[0].t0).toBe(2);
		}
	);

	it('clips cues at video start and rebases their word animations', () => {
		const ass = toAss(blocks, theme, 'fr', 2.9);
		expect(ass).toContain('Dialogue: 0,0:00:00.00,0:00:02.10,');
		expect(ass).toContain('\\t(0,100,');
		expect(ass).not.toContain('\\t(-');
	});

	it('omits cues ending before the video starts', () => {
		expect(toAss(blocks, theme, 'fr', 5)).not.toContain('Dialogue:');
	});
});

describe('ASS translation lines by language', () => {
	const th = DEFAULT_THEME;
	const unit = (tr: string[]) => ({
		id: 1, start: 2, end: 5, influence: tr.map(() => [1]),
		src_words: [{ surface: 'Bonjour', core: 'Bonjour', start: 3, end: 3.5 }],
		tr_words: tr.map((w, k) => ({ surface: w, core: w, br: k === 0 }))
	});
	const trText = (ass: string) => ass.split('\n').find((l) => l.startsWith('Dialogue: 1,') && l.includes(',TR,'))!
		.split(',,').slice(2).join(',,').replace(/\{[^}]*\}/g, '');
	const style = (ass: string, name: string) => ass.split('\n').find((l) => l.startsWith(`Style: ${name},`))!.split(',');

	it('draws a Chinese translation without spaces', () => {
		expect(trText(toAss(plan([unit(['我', '不知道'])], th, 'zh'), th, 'fr', 0, 'zh'))).toBe('我不知道');
	});
	it('keeps the space between Thai clauses', () => {
		expect(trText(toAss(plan([unit(['ผม', 'ไม่รู้ ', 'ไป', 'ไหน'])], th, 'th'), th, 'fr', 0, 'th'))).toBe('ผมไม่รู้ ไปไหน');
	});
	it('keeps the spaces of a spaced translation', () => {
		expect(trText(toAss(plan([unit(['Hello', 'there'])], th, 'en'), th, 'fr', 0, 'en'))).toBe('Hello there');
	});
	it('gives each side a font for its script', () => {
		const ass = toAss(plan([unit(['مرحبا'])], th, 'ar'), th, 'ja', 0, 'ar');
		expect(style(ass, 'SRC')[1]).toBe('Noto Sans CJK JP');
		expect(style(ass, 'TR')[1]).toBe('Noto Sans Arabic');
		expect(style(toAss([], th, 'ur', 0, 'th'), 'SRC')[1]).toBe('Noto Nastaliq Urdu');
		expect(style(toAss([], { ...th, font: 'Arial' }, 'ja', 0, 'ar'), 'TR')[1]).toBe('Arial');
	});
	it('draws traditional Chinese in the traditional variant', () => {
		const ass = toAss([], th, 'zh', 0, 'zh', { src: 'Hant', tr: 'Hans' });
		expect(style(ass, 'SRC')[1]).toBe('Noto Sans CJK TC');
		expect(style(ass, 'TR')[1]).toBe('Noto Sans CJK SC');
		expect(style(toAss([], th, 'zh', 0, 'zh', { tr: 'Hant' }), 'TR')[1]).toBe('Noto Sans CJK TC');
		expect(style(toAss([], th, 'zh'), 'SRC')[1]).toBe('Noto Sans CJK SC');
	});
});
