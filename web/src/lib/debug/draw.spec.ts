import { describe, expect, it, vi } from 'vitest';
import { drawPairLinks, peak, type Palette } from './draw';
import { Links, MOVED, PICKED, UNTIMED } from './view';

describe('peak', () => {
	it('finds the loudest of a feature film\'s level (400,000 values) without spreading them into a call', () => {
		const values: (number | null)[] = Array.from({ length: 400_000 }, (_, k) => (k % 997) / 10_000);
		values[123_456] = 0.75;
		values[7] = null;
		expect(peak(values)).toBe(0.75);
		expect(peak([])).toBe(1e-6);
		expect(peak([null, 0])).toBe(1e-6);
	});
});

describe('drawPairLinks', () => {
	/** What each stroke drew: its colour, dash and the links' starts (x), on a canvas that records them. */
	function strokes(links: Links) {
		vi.stubGlobal('window', { devicePixelRatio: 1 });
		const out: { colour: string; dash: number[]; from: number[] }[] = [];
		let path: number[] = [], dash: number[] = [];
		const ctx = {
			strokeStyle: '', globalAlpha: 1, lineWidth: 1,
			setTransform() {}, clearRect() {}, translate() {}, beginPath: () => { path = []; }, lineTo() {},
			moveTo: (x: number) => { path.push(x); }, setLineDash: (d: number[]) => { dash = d; },
			stroke() { if (path.length) out.push({ colour: ctx.strokeStyle, dash, from: path }); }
		};
		const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
		drawPairLinks(canvas, links, 100, 50, 0, { dim: 'dim', differ: 'differ', pick: 'pick' } as Palette);
		vi.unstubAllGlobals();
		return { out, dash };
	}
	it('draws a link with an untimed word dotted, apart from the timed ones of its kind, and leaves the dash off', () => {
		const links = new Links();
		for (const [x, flags] of [[1, 0], [2, UNTIMED], [3, MOVED], [4, MOVED | UNTIMED], [5, PICKED | UNTIMED]]) links.push(x, x, 0, 40, flags);
		const { out, dash } = strokes(links);
		expect(out).toEqual([
			{ colour: 'dim', dash: [], from: [1] }, { colour: 'dim', dash: [1, 3], from: [2] },
			{ colour: 'differ', dash: [], from: [3] }, { colour: 'differ', dash: [1, 3], from: [4] },
			{ colour: 'pick', dash: [1, 3], from: [5] }
		]);
		expect(dash).toEqual([]);
	});
});
