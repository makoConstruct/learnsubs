import { describe, expect, it } from 'vitest';
import type { Item, Track } from './bundle';
import { crowded, guides, joins, legend } from './guides';
import type { Palette } from './draw';
import { rows, type Laid, type View } from './view';

const item = (id: string | number, t0: number, t1: number, extra: Partial<Item> = {}): Item =>
	({ id: String(id), t0, t1, text: '', attrs: {}, from: [], ...extra });
const lane = (id: string, kind: Track['kind'], items: Item[], top: number, height = 20): Laid =>
	({ track: { id, name: id, kind, items }, top, height, stack: kind === 'interval' ? rows(items) : null });

// The variant v's lines and their boundaries (one cut for the translation's line 1), then its gloss's units and their
// boundaries, then its supplied translation's lines.
const cut = item(1, 2000, 2000, { attrs: { reason: 'translation' }, from: ['v.src.lines/1', 'v.subtitles.lines/1'] });
const laid: Laid[] = [
	lane('v.src.lines', 'interval', [item(0, 0, 1900), item(1, 2000, 3000)], 0),
	lane('v.boundaries.lines', 'point', [item(0, 0, 0, { attrs: { reason: 'segment' }, from: ['v.src.lines/0'] }), cut], 30, 16),
	lane('v.gloss.units', 'interval', [item(0, 0, 3000)], 60),
	lane('v.gloss.boundaries.units', 'point', [item(0, 0, 0, { attrs: { reason: 'no-overlap' } })], 90, 16),
	lane('v.subtitles.lines', 'interval', [item(0, 100, 1500), item(1, 1800, 2900)], 120)
];
const view: View = { t0: 0, t1: 4000, width: 400 };

describe('guides', () => {
	it('runs each boundary lane\'s lines through its own variant\'s or translation\'s lanes only', () => {
		expect(guides(laid, ['v'])).toEqual([{ lane: 1, top: 0, bottom: 46 }, { lane: 3, top: 60, bottom: 106 }]);
	});
	it('joins a line cut for the translation to the translation\'s line, start to start', () => {
		const [g] = guides(laid, ['v']);
		expect(joins(laid, g, view)).toEqual([{ a: 180, ya: 120 + 2 + 7, b: 200, yb: 38, reason: 'translation', inferred: false }]);
		const guessed = { ...laid[1], track: { ...laid[1].track, items: [{ ...cut, attrs: { ...cut.attrs, inferred: true } }] } };
		expect(joins([laid[0], guessed, ...laid.slice(2)], g, view)[0].inferred).toBe(true);
		expect(joins(laid, g, { t0: 3500, t1: 4000, width: 100 })).toEqual([]);
	});
	it('withholds the lines past one every 4 px', () => {
		const many = Array.from({ length: 101 }, (_, k) => item(k, k * 10, k * 10));
		expect(crowded(many, { t0: 0, t1: 1000, width: 400 })).toBe(true);
		expect(crowded(many.slice(0, 100), { t0: 0, t1: 1000, width: 400 })).toBe(false);
		expect(crowded(many, { t0: 0, t1: 500, width: 400 })).toBe(false);
	});
	it('lists a lane\'s reasons with their counts, in the lane\'s colours', () => {
		const pal = { reasons: ['red', 'blue'], ink: 'ink' } as Palette;
		const items = [item(0, 0, 0, { attrs: { reason: 'segment' } }), cut, item(2, 5, 5, { attrs: { reason: 'segment' } })];
		expect(legend(items, pal)).toEqual([{ reason: 'segment', count: 2, colour: 'red' }, { reason: 'translation', count: 1, colour: 'blue' }]);
	});
});
