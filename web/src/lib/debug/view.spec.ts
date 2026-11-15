import { describe, expect, it } from 'vitest';
import type { Item, StageFile, Track } from './bundle';
import { FAR, Links, MIN_SPAN, MOVED, PICKED, UNTIMED, boxTop, fileTimes, groups, hit, lanes, links, linksShown, pairLinks, pan, rows, ticks, visible, x, zoom, type Laid, type View } from './view';

const item = (id: string | number, t0: number, t1: number, extra: Partial<Item> = {}): Item =>
	({ id: String(id), t0, t1, text: '', attrs: {}, from: [], ...extra });
const interval = (id: string, items: Item[]): Track => ({ id, name: id.split('.').at(-1)!, kind: 'interval', items });
const file = (stage: string, variant: string | null, translation: StageFile['translation'], tracks: Track[]): StageFile =>
	({ stage, variant, translation, tracks, matchings: [], data: {} });

describe('zoom', () => {
	const view: View = { t0: 10_000, t1: 30_000, width: 1000 };
	it('keeps the time zoomed at under the same x', () => {
		for (const [factor, at] of [[2, 12_345], [0.5, 15_000], [4, 10_000], [1.7, 20_000]]) {
			const z = zoom(view, factor, at, 600_000);
			expect(x(z, at)).toBeCloseTo(x(view, at), 6);
			expect(z.t1 - z.t0).toBeCloseTo((view.t1 - view.t0) / factor, 6);
			expect(z.width).toBe(1000);
		}
	});
	it('holds the span between 1 s and the film, inside the film', () => {
		const close = zoom(view, 1000, 20_000, 600_000);
		expect(close.t1 - close.t0).toBe(MIN_SPAN);
		expect(x(close, 20_000)).toBeCloseTo(x(view, 20_000), 6);
		expect(zoom(view, 0.001, 20_000, 60_000)).toEqual({ t0: 0, t1: 60_000, width: 1000 });
		// Zoomed out near the film's end: the view is moved back inside it.
		const out = zoom({ t0: 50_000, t1: 60_000, width: 1000 }, 0.5, 59_000, 60_000);
		expect(out).toEqual({ t0: 40_000, t1: 60_000, width: 1000 });
	});
	it('pans by ms without leaving the film', () => {
		expect(pan(view, -20_000, 600_000)).toEqual({ t0: 0, t1: 20_000, width: 1000 });
		expect(pan(view, 5_000, 600_000)).toEqual({ t0: 15_000, t1: 35_000, width: 1000 });
		expect(pan(view, 1e9, 40_000)).toEqual({ t0: 20_000, t1: 40_000, width: 1000 });
	});
});

describe('visible', () => {
	it('returns exactly the items overlapping the view, of a 10,000-item track', () => {
		let seed = 7;
		const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
		const items: Item[] = [];
		for (let k = 0, t = 0; k < 10_000; k++) {
			t += Math.floor(random() * 400);
			// Mostly short words, some long lines and some points.
			const length = random() < 0.02 ? Math.floor(random() * 30_000) : random() < 0.1 ? 0 : Math.floor(random() * 600);
			items.push(item(k, t, t + length));
		}
		for (const [t0, t1] of [[0, 1000], [123_456, 125_000], [500_000, 2_100_000], [-5000, 10], [999_999, 1_000_000], [1e9, 2e9]]) {
			const view = { t0, t1, width: 800 };
			expect(visible(items, view)).toEqual(items.filter((i) => i.t1 >= t0 && i.t0 <= t1));
		}
	});
	it('takes an empty track', () => expect(visible([], { t0: 0, t1: 10 })).toEqual([]));
});

describe('lanes', () => {
	const level: Track = { id: 'audio.level', name: 'level', kind: 'level', step_ms: 20, values: [0.1, 0.2] };
	const stages = [
		file('inputs', null, null, [level]),
		file('read', 'transcript', null, [interval('transcript.src.raw', [item(0, 0, 5)])]),
		file('transcribe', 'transcript', null, [interval('transcript.sound', [item(0, 0, 9)]), interval('transcript.chunks', [])]),
		file('align', 'transcript', null, [interval('transcript.src.words', [item(0, 0, 2)])]),
		file('source', 'transcript', null, [interval('transcript.src.lines', [item(0, 0, 5)]),
			{ id: 'transcript.boundaries.lines', name: 'boundaries.lines', kind: 'point', items: [item(0, 0, 0)] }]),
		file('text', 'transcript', 'gloss', [interval('transcript.gloss.lines', [item(0, 0, 5)])]),
		file('pair', 'transcript', 'gloss', [interval('transcript.gloss.placed', [item(0, 1, 6)]), interval('transcript.gloss.units', [item(0, 0, 6)])]),
		file('text', 'transcript', 'subtitles', [interval('transcript.subtitles.raw', [item(0, 0, 5)]), interval('transcript.subtitles.lines', [item(0, 0, 5)])]),
		file('read', 'subtitles', null, [interval('subtitles.src.raw', [item(0, 0, 5)])]),
		file('source', 'subtitles', null, [interval('subtitles.src.lines', [item(0, 400, 5400)])]),
		file('text', 'subtitles', 'subtitles', [interval('subtitles.subtitles.lines', [item(0, 0, 5)])])
	];
	const ids = lanes(stages).map((t) => t.id);

	it('puts the source as read above its lines, its lines above their words, and leaves out empty tracks', () => {
		expect(ids.indexOf('transcript.src.raw')).toBeLessThan(ids.indexOf('transcript.src.lines'));
		expect(ids.indexOf('transcript.src.lines')).toBeLessThan(ids.indexOf('transcript.src.words'));
		expect(ids).not.toContain('transcript.chunks');
	});
	it('orders the audio, then each variant in stage order, its translations after its source, raw to placed', () => {
		expect(ids).toEqual([
			'audio.level',
			'transcript.sound', 'transcript.src.raw', 'transcript.src.lines', 'transcript.src.words', 'transcript.boundaries.lines',
			'transcript.gloss.lines', 'transcript.gloss.placed', 'transcript.gloss.units',
			'transcript.subtitles.raw', 'transcript.subtitles.lines',
			'subtitles.src.raw', 'subtitles.src.lines', 'subtitles.subtitles.lines'
		]);
	});
	it('groups lanes under their variant and translation', () => {
		expect(groups(lanes(stages), ['transcript', 'subtitles']).map((g) => [g.variant, g.translation, g.tracks.length])).toEqual([
			[null, null, 1], ['transcript', null, 5], ['transcript', 'gloss', 3], ['transcript', 'subtitles', 2],
			['subtitles', null, 2], ['subtitles', 'subtitles', 1]
		]);
	});
	it('puts the compare stage\'s disagreements under the two source variants, above a hybrid', () => {
		const three = [file('source', 'subtitles', null, [interval('subtitles.src.lines', [item(0, 0, 5)])]),
			file('text', 'subtitles', 'gloss', [interval('subtitles.gloss.lines', [item(0, 0, 5)])]),
			file('align', 'transcript', null, [interval('transcript.src.words', [item(0, 0, 2)])]),
			file('align', 'hybrid', null, [interval('hybrid.src.words', [item(0, 0, 2)])]),
			file('compare', null, null, [interval('compare.disagreements', [item(0, 0, 2)])]),
			file('other', null, null, [interval('run.other', [item(0, 0, 2)])])];
		expect(lanes(three).map((t) => t.id)).toEqual(['subtitles.src.lines', 'subtitles.gloss.lines', 'transcript.src.words', 'compare.disagreements',
			'hybrid.src.words', 'run.other']);
		// Without both sources it goes with the run's other tracks.
		expect(lanes(three.slice(2)).map((t) => t.id)).toEqual(['transcript.src.words', 'hybrid.src.words', 'compare.disagreements', 'run.other']);
	});
	it('sorts a track whose items are out of order by their starts', () => {
		const out = lanes([file('pair', 'v', 'gloss', [interval('v.gloss.units', [item(0, 50, 60), item(1, 10, 20)])])]);
		expect(out[0].items!.map((i) => i.id)).toEqual(['1', '0']);
	});
});

describe('rows', () => {
	it('stacks overlapping intervals into at most three rows, marking the rest', () => {
		const items = [item(0, 0, 10), item(1, 5, 15), item(2, 6, 8), item(3, 7, 9), item(4, 10, 20), item(5, 30, 40)];
		const r = rows(items);
		expect(Array.from(r.row)).toEqual([0, 1, 2, 2, 0, 0]);
		expect(Array.from(r.over)).toEqual([0, 0, 0, 1, 0, 0]);
		expect(r.count).toBe(3);
		expect(rows([item(0, 0, 1), item(1, 1, 2)]).count).toBe(1);
	});
});

describe('ticks', () => {
	it('steps by 1, 2 or 5 of a power of ten, at least the given pixels apart', () => {
		const t = ticks({ t0: 1234, t1: 61_234, width: 1000 }, 80);
		const step = t[1] - t[0];
		expect(step).toBe(5000);
		expect(t[0]).toBe(5000);
		expect(t.at(-1)).toBe(60_000);
		expect(ticks({ t0: 0, t1: 1000, width: 1000 }, 80)[1]).toBe(100);
	});
});

describe('hit and links', () => {
	const view: View = { t0: 0, t1: 10_000, width: 1000 }; // 10 ms a px
	const raw = interval('v.src.raw', [item(0, 1000, 2000), item(1, 5000, 6000)]);
	const lines = interval('v.src.lines', [item(0, 1400, 2400, { from: ['v.src.raw/0'] }), item(1, 5000, 6000, { from: ['v.src.raw/1', 'v.src.gone/3'] }),
		item(2, 5500, 7000, { from: ['v.src.words/0'] })]);
	const units = interval('v.gloss.units', [item(0, 1000, 2400, { from: ['v.src.lines/0', 'v.src.raw/0'] })]);
	const words = interval('v.src.words', [item(0, 1400, 1500)]);
	const laid: Laid[] = [raw, lines, words, units].map((track, k) => ({ track, top: k * 40, height: 30, stack: rows(track.items!) }));

	it('finds the interval under the pointer in its row, or the nearest within 3 px', () => {
		expect(hit(laid[1], view, 150, 5)?.id).toBe('0');
		expect(hit(laid[1], view, 560, boxTop(1) + 2)?.id).toBe('2');
		expect(hit(laid[1], view, 560, 5)?.id).toBe('1');
		expect(hit(laid[0], view, 202, 5)?.id).toBe('0');
		expect(hit(laid[0], view, 205, 5)).toBeUndefined();
	});
	const rowsOf = (l: Links) => Array.from({ length: l.n }, (_, k) => ({ a: l.a[k], b: l.b[k], y0: l.y0[k], y1: l.y1[k],
		moved: !!(l.flags[k] & MOVED), far: !!(l.flags[k] & FAR), picked: !!(l.flags[k] & PICKED) }));
	it('draws a link from a target in a lane above, box middle to box middle, slanted where the item moved', () => {
		expect(rowsOf(links(laid, view))).toEqual([
			{ a: 100, b: 140, y0: 9, y1: 49, moved: true, far: false, picked: false },
			{ a: 500, b: 500, y0: 9, y1: 49, moved: false, far: false, picked: false },
			{ a: 140, b: 100, y0: 49, y1: 129, moved: true, far: true, picked: false },
			{ a: 100, b: 100, y0: 9, y1: 129, moved: true, far: true, picked: false }
		]);
	});
	it('counts a link as moved when only its end moved, marks the selected item\'s, and keeps to the lanes asked for', () => {
		const ends = interval('v.src.lines', [item(0, 1000, 2500, { from: ['v.src.raw/0'] })]);
		const two: Laid[] = [raw, ends].map((track, k) => ({ track, top: k * 40, height: 30, stack: rows(track.items!) }));
		expect(rowsOf(links(two, view, 'v.src.raw/0'))).toEqual([{ a: 100, b: 100, y0: 9, y1: 49, moved: true, far: false, picked: true }]);
		expect(links(two, view, null, { top: 75, bottom: 200 }).n).toBe(0);
		expect(links(two, view, null, { top: 35, bottom: 200 }).n).toBe(1);
	});
	it('draws a link whose item lane is below the window where it passes through it', () => {
		const far: Laid[] = [raw, lines].map((track, k) => ({ track, top: k * 200, height: 30, stack: rows(track.items!) }));
		// Lane tops 0 and 200: the links run from y 9 to 209; a window from 60 to 120 has neither lane in it.
		expect(links(far, view, null, { top: 60, bottom: 120 }).n).toBe(2);
		expect(links(far, view, null, { top: 220, bottom: 400 }).n).toBe(0);
	});
	it('counts the links reaching the view across, moved or still, of every lane wherever the window is', () => {
		// raw/0 → lines/0 moved, raw/1 → lines/1 still, words/0 → lines/2 is to a lane below (none); units/0 two moved.
		for (const ys of [undefined, { top: 0, bottom: 10 }, { top: 500, bottom: 900 }]) {
			const l = links(laid, view, null, ys);
			expect([l.moved, l.still]).toEqual([3, 1]);
		}
		// The selected item's (raw/0 to lines/0 and to units/0) are counted in neither.
		const picked = links(laid, view, 'v.src.raw/0');
		expect([picked.moved, picked.still]).toEqual([1, 1]);
		// A link off the view either side isn't counted, nor drawn: the view from 3 s to 4.5 s holds none of them.
		const off = links(laid, { t0: 3000, t1: 4500, width: 150 });
		expect([off.n, off.moved, off.still]).toEqual([0, 0, 0]);
		// One running across the view from before it to after it is.
		const across = links(laid, { t0: 1100, t1: 1300, width: 100 }); // raw/0 to lines/0 and lines/0 to units/0
		expect(across.moved).toBe(2);
	});
	it('draws every link to one per 2 px, then the moved ones, then the selected item\'s', () => {
		expect(linksShown({ moved: 200, still: 300 }, 1000)).toEqual({ show: 'all', hidden: 0 });
		expect(linksShown({ moved: 200, still: 301 }, 1000)).toEqual({ show: 'moved', hidden: 301 });
		expect(linksShown({ moved: 501, still: 0 }, 1000)).toEqual({ show: 'selected', hidden: 501 });
		// A one-minute run's 313 links across 820 px of lanes: all of them.
		expect(linksShown({ moved: 200, still: 113 }, 820).show).toBe('all');
	});
	it('draws and counts a link whose item is far from the view when its target is in it', () => {
		const late = interval('v.src.lines', [item(0, 50_000, 51_000, { from: ['v.src.raw/0'] })]);
		const two: Laid[] = [raw, late].map((track, k) => ({ track, top: k * 40, height: 30, stack: rows(track.items!) }));
		const l = links(two, view); // the view is 0 to 10 s: raw/0 at 1 s is in it, its line at 50 s five views away
		expect([l.n, l.moved, l.a[0], l.b[0]]).toEqual([1, 1, 100, 5000]);
	});
	it('reuses its arrays, growing them past 256 links', () => {
		const many = interval('v.src.lines', Array.from({ length: 600 }, (_, k) => item(k, k * 10, k * 10 + 5, { from: ['v.src.raw/0'] })));
		const two: Laid[] = [raw, many].map((track, k) => ({ track, top: k * 40, height: 30, stack: rows(track.items!) }));
		const out = new Links();
		expect(links(two, view, null, undefined, out)).toBe(out);
		expect(out.n).toBe(600);
		expect(links(laid, view, null, undefined, out).n).toBe(4);
	});
});

describe('pairLinks', () => {
	const view: View = { t0: 0, t1: 10_000, width: 1000 };
	const sub = interval('subtitles.src.words', [item(0, 1000, 1400), item(1, 3000, 3400), item(2, 9000, 9500)]);
	const between = interval('subtitles.gloss.lines', [item(0, 0, 5000)]);
	const heard = interval('transcript.src.words', [item(0, 1100, 1300), item(1, 3600, 3900), item(2, 12_000, 12_400)]);
	const laid: Laid[] = [sub, between, heard].map((track, k) => ({ track, top: k * 40, height: 30, stack: rows(track.items!) }));
	const pairs = [
		{ a: 'subtitles.src.words/0', b: 'transcript.src.words/0', t0: 1000, t1: 1100, different: false, untimed: false },
		{ a: 'subtitles.src.words/1', b: 'transcript.src.words/1', t0: 3000, t1: 3600, different: true, untimed: false },
		{ a: 'subtitles.src.words/2', b: 'transcript.src.words/2', t0: 9000, t1: 12_000, different: false, untimed: false },
		{ a: 'subtitles.src.words/9', b: 'transcript.src.words/1', t0: 3000, t1: 3600, different: false, untimed: false }
	];
	const rowsOf = (l: Links) => Array.from({ length: l.n }, (_, k) => [l.a[k], l.b[k], l.y0[k], l.y1[k], l.flags[k]]);
	it('joins each pair\'s words box middle to box middle, a different pair as moved, counting them as links are', () => {
		const l = pairLinks(laid, view, pairs);
		expect(rowsOf(l)).toEqual([[100, 110, 9, 89, 0], [300, 360, 9, 89, MOVED], [900, 1200, 9, 89, 0]]);
		expect([l.moved, l.still]).toEqual([1, 2]);
	});
	it('marks the selected word\'s, counts only the pairs reaching the view, and none whose lane is hidden', () => {
		const l = pairLinks(laid, view, pairs, 'transcript.src.words/1');
		expect(Array.from(l.flags.slice(0, l.n))).toEqual([0, MOVED | PICKED, 0]);
		expect([l.moved, l.still]).toEqual([0, 2]);
		const late = pairLinks(laid, { t0: 10_000, t1: 20_000, width: 1000 }, pairs);
		expect([late.n, late.still]).toEqual([1, 1]);
		expect(pairLinks(laid.slice(0, 2), view, pairs).n).toBe(0);
		expect(pairLinks(laid, view, pairs, null, { top: 100, bottom: 200 }).n).toBe(0);
	});
	it('flags a pair with an untimed word, its slant unmeasured, as untimed and counts it as it would otherwise be', () => {
		const l = pairLinks(laid, view, pairs.map((p, k) => ({ ...p, untimed: k < 2 })));
		expect(Array.from(l.flags.slice(0, l.n))).toEqual([UNTIMED, MOVED | UNTIMED, 0]);
		expect([l.moved, l.still]).toEqual([1, 2]);
	});
});

describe('fileTimes', () => {
	it('says whether a lane\'s items are on their file\'s own times: all, some or none', () => {
		const file = { attrs: { timeline: 'file' } };
		expect(fileTimes([item(0, 0, 1, file), item(1, 1, 2, file)])).toBe('file');
		expect(fileTimes([item(0, 0, 1), item(1, 1, 2, file)])).toBe('mixed');
		expect(fileTimes([item(0, 0, 1)])).toBeNull();
	});
});
