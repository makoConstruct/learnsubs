import { describe, expect, it } from 'vitest';
import type { Item, Matching, StageFile, Track } from './bundle';
import { bands, bundleSpans, comparePages, difference, matchingFor, mergedRef, notShown, overlapping, pageWords, placesOf, translationOf, translationsOf, triedTrack, unlinked, unplaced, type PagesAnswer, type TriedPage } from './matching';

const item = (id: string | number, t0: number, t1: number, extra: Partial<Item> = {}): Item =>
	({ id: String(id), t0, t1, text: '', attrs: {}, from: [], ...extra });
const track = (id: string, items: Item[]): Track => ({ id, name: id, kind: 'interval', items });
const cells = (prefix: string, ids: number[]) => ids.map((k) => ({ ref: `${prefix}/${k}`, text: `${prefix.split('.').at(-2)}${k}` }));
const unit = (t: string, id: number, rows: number[], cols: number[], matrices: Matching['matrices'] = {}, t0 = id * 1000): Matching =>
	({ id: `v.${t}.unit.${id}`, kind: 'unit', t0, t1: t0 + 900, rows: cells('v.src.words', rows), cols: cells(`v.${t}.words`, cols), matrices, attrs: {} });
const file = (stage: string, translation: StageFile['translation'], tracks: Track[], matchings: Matching[] = []): StageFile =>
	({ stage, variant: 'v', translation, tracks, matchings, data: {} });

// Gloss: units 0 and 1 merged into merged 0 (source words 0-3), unit 2 is merged 1 (source words 4, 5). Subtitles: one
// unit on source words 1-4.
const stages: StageFile[] = [
	file('pair', 'gloss', [track('v.gloss.units', [item(0, 0, 900), item(1, 1000, 1900), item(2, 2000, 2900)])]),
	file('influence', 'gloss', [track('v.gloss.merged', [item(0, 0, 1900, { from: ['v.gloss.units/0', 'v.gloss.units/1'] }),
		item(1, 2000, 2900, { from: ['v.gloss.units/2'] })])], [unit('gloss', 0, [0, 1, 2, 3], [0, 1, 2]), unit('gloss', 1, [4, 5], [3])]),
	file('pages', 'gloss', [track('v.gloss.pages', [item(0, 0, 1000, { from: ['v.gloss.merged/0'], attrs: { unit: '0' } }),
		item(1, 1000, 1900, { from: ['v.gloss.merged/0'], attrs: { unit: '0' } })])]),
	file('influence', 'subtitles', [], [unit('subtitles', 0, [1, 2, 3, 4], [0, 1], {}, 500)])
];

describe('matchingFor', () => {
	it('finds the merged unit of a page, a merged unit, a unit, and a word', () => {
		expect(matchingFor(stages, 'v.gloss.pages/1')).toEqual({ matching: stages[1].matchings[0], page: true });
		const tried = file('pages (tried)', 'gloss', [{ ...track('v.gloss.pages (tried)', [item(0, 2000, 2500, { from: ['v.gloss.merged/1'] })]) }]);
		expect(matchingFor([...stages, tried], 'v.gloss.pages (tried)/0')).toEqual({ matching: stages[1].matchings[1], page: true });
		expect(matchingFor(stages, 'v.gloss.merged/1')?.matching.id).toBe('v.gloss.unit.1');
		expect(matchingFor(stages, 'v.gloss.units/1')?.matching.id).toBe('v.gloss.unit.0');
		expect(matchingFor(stages, 'v.gloss.units/2')?.matching.id).toBe('v.gloss.unit.1');
		expect(matchingFor(stages, 'v.gloss.words/3')?.matching.id).toBe('v.gloss.unit.1');
		expect(matchingFor(stages, 'v.subtitles.words/1')).toEqual({ matching: stages[3].matchings[0], page: false });
	});
	it('takes a source word in both translations\' units from the one preferred, else the first', () => {
		expect(matchingFor(stages, 'v.src.words/2')?.matching.id).toBe('v.gloss.unit.0');
		expect(matchingFor(stages, 'v.src.words/2', 'v.subtitles')?.matching.id).toBe('v.subtitles.unit.0');
		expect(matchingFor(stages, 'v.src.words/0', 'v.subtitles')?.matching.id).toBe('v.gloss.unit.0');
	});
	it('is null for what belongs to no unit', () => {
		expect(matchingFor(stages, 'v.src.lines/0')).toBeNull();
		expect(matchingFor(stages, 'v.src.words/9')).toBeNull();
		expect(matchingFor(stages, 'v.gloss.units/7')).toBeNull();
	});
	it('names a matching\'s translation and merged unit', () => {
		expect(translationOf('v.gloss.unit.12')).toBe('v.gloss');
		expect(mergedRef('v.gloss.unit.12')).toBe('v.gloss.merged/12');
		expect(translationsOf(stages, 'v')).toEqual(['v.gloss', 'v.subtitles']);
	});
});

describe('not shown, unlinked and difference', () => {
	// [col][row]: translation word 1 has raw scores and none sharpened, and is shown; translation word 2 and source word 2
	// have no text, so the player doesn't show them (attrs.not_shown, from the pages stage).
	const m = { ...unit('gloss', 0, [0, 1, 2], [0, 1, 2], {
		raw: [[0.9, 0, 0.2], [0.3, 0.4, 0], [0, 0, 0]],
		sharp: [[1, 0, 0], [0, 0, 0], [0, 0, 0]]
	}), attrs: { not_shown: { rows: [2], cols: [2] } } };
	it('reads the words the player does not show from the matching', () => {
		const n = notShown(m);
		expect([[...n.rows], [...n.cols]]).toEqual([[2], [2]]);
		expect(notShown({ ...m, attrs: {} }).rows.size).toBe(0);
	});
	it('marks the shown words with no link after sharpening apart from those', () => {
		const u = unlinked(m);
		expect([[...u.rows], [...u.cols]]).toEqual([[1], [1]]);
		expect(unlinked(unit('gloss', 0, [0], [0], { raw: [[1]] })).rows.size).toBe(0); // no sharp: nothing to say
	});
	it('takes sharp − raw cell by cell, null where one is missing', () => {
		const d = difference({ ...m, matrices: { raw: [[0.5, null]], sharp: [[0.75, 1]] }, rows: m.rows.slice(0, 2), cols: m.cols.slice(0, 1) });
		expect(d).toEqual([[0.25, null]]);
		expect(difference(unit('gloss', 0, [0], [0], { sharp: [[1]] }))).toBeNull();
	});
});

describe('overlapping', () => {
	it('lists every unit of the other translation sharing a source word, by start', () => {
		const sub = stages[3].matchings[0];
		expect(overlapping(stages, sub).map((m) => m.id)).toEqual(['v.gloss.unit.0', 'v.gloss.unit.1']);
		expect(overlapping(stages, stages[1].matchings[1]).map((m) => m.id)).toEqual(['v.subtitles.unit.0']);
		expect(overlapping([stages[1]], stages[1].matchings[0])).toEqual([]);
	});
});

describe('pages', () => {
	const page = (unit: number, t0: number, t1: number, extra: Partial<TriedPage> = {}): TriedPage =>
		({ unit, part: 0, t0, t1, text: '', source_words: [], translation_words: [], ending: 'Group end', warnings: [], lines: 2, height: 80, ...extra });
	const bundle = bundleSpans(stages[2].tracks[0].items!);
	it('places the pages made again on the merged units the server placed them on, marking those the bundle hasn\'t', () => {
		const placed = [{ merged: '0', reason: null }, { merged: '1', reason: null }, { merged: null, reason: 'layer unit 2 isn\'t v.gloss.merged/2 (its words differ)' }];
		const answer = { limits: {}, base_limits: {}, units: [], placed, pages: [page(0, 0, 1000), page(0, 1000, 1500, { part: 1 }), page(0, 1500, 1900, { part: 2 }), page(1, 2000, 2900), page(2, 3000, 3500), page(5, 0, 1)] } as unknown as PagesAnswer;
		const t = triedTrack('v.gloss', answer, bundle);
		expect(t.id).toBe('v.gloss.pages (tried)');
		expect(t.items!.map((i) => [i.id, i.attrs.unit, i.from[0], i.attrs.differs])).toEqual([
			['0', '0', 'v.gloss.merged/0', false], ['1', '0', 'v.gloss.merged/0', true], ['2', '0', 'v.gloss.merged/0', true], ['3', '1', 'v.gloss.merged/1', true]
		]);
		// The unit not placed is not compared: listed apart with its reason, its page in neither the lane nor a count.
		expect(unplaced(answer)).toEqual([{ unit: 2, reason: placed[2].reason, pages: 1 }]);
		expect(comparePages(bundle, bundleSpans(t.items!)).after).toBe(4);
	});
	it('counts the pages each list has that the other hasn\'t', () => {
		const after = [{ unit: '0', t0: 0, t1: 1000 }, { unit: '0', t0: 1000, t1: 1500 }, { unit: '0', t0: 1500, t1: 1900 }];
		const c = comparePages(bundle, after);
		expect([c.before, c.after, c.added, c.removed, [...c.units]]).toEqual([2, 3, 2, 1, ['0']]);
		expect(comparePages(bundle, bundle).units.size).toBe(0);
	});
	it('says which words a page shows and which of its translation words another page repeats', () => {
		const pages = [{ src: [0, 1], tr: [0, 1] }, { src: [2], tr: [1, 2] }];
		const w = pageWords(pages, 1);
		expect([[...w.src], [...w.tr], [...w.repeated]]).toEqual([[2], [1, 2], [1]]);
	});
	it('reads a bundle page\'s word references as places in its matching', () => {
		const m = stages[1].matchings[0];
		const p = item(0, 0, 1, { attrs: { source_words: ['v.src.words/2', 'v.src.words/3', 'v.src.words/9'], translation_words: ['v.gloss.words/1'] } });
		expect(placesOf(m, p)).toEqual({ src: [2, 3], tr: [1] });
	});
});

describe('bands', () => {
	const words = (n: number, width: number, scale = 1) => Array.from({ length: n }, (_, k) => ({ pos: k * scale, width, k }));
	it('keeps one band while every row fits', () => {
		expect(bands([words(3, 50), words(2, 50, 1.5)], 200).map((b) => b.map((r) => r.map((w) => w.k)))).toEqual([[[0, 1, 2], [0, 1]]]);
	});
	it('starts a band for all rows where a row would overflow, keeping each row in order', () => {
		// Source words 100 px at 0..5, translation words 60 px at 0, 1.5, 3, 4.5: 3 source words fit 320 px.
		const laid = bands([words(6, 100), words(4, 60, 1.5)], 320);
		expect(laid.map((b) => b.map((r) => r.map((w) => w.k)))).toEqual([[[0, 1, 2], [0, 1]], [[3, 4, 5], [2, 3]]]);
	});
	it('gives a word wider than the room a row of its own', () => {
		expect(bands([words(2, 500)], 320).map((b) => b[0].length)).toEqual([1, 1]);
	});
});
