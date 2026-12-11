import { describe, expect, it } from 'vitest';
import { held } from './hold';

const r = (...pairs: [number, number][]) => pairs.map(([start, end]) => ({ start, end }));

describe('held', () => {
	it('advances up to 1 s (from 0 at the film start) and holds up to 3 s', () => {
		expect(held(r([0.5, 2], [10, 12]))).toEqual(r([0, 5], [9, 15]));
	});
	it('gives a short gap to the advance first, then the hold', () => {
		expect(held(r([2, 3], [5, 6]))).toEqual(r([1, 4], [4, 9]));
		expect(held(r([2, 3], [3.5, 5]))).toEqual(r([1, 3], [3, 8]));
	});
	it('changes nothing between lines that abut', () => {
		expect(held(r([2, 3], [3, 4]))).toEqual(r([1, 3], [3, 7]));
	});
	it('holds only into time when no other line is shown', () => {
		expect(held(r([2, 6], [3, 4]))).toEqual(r([1, 9], [3, 4]));
		expect(held(r([2, 5], [3, 5], [9, 10]))).toEqual(r([1, 8], [3, 8], [8, 13]));
	});
	it('keeps the input order when the input is not sorted', () => {
		expect(held(r([10, 12], [0.5, 2]))).toEqual(r([9, 15], [0, 5]));
	});
	it('works in any unit', () => {
		expect(held(r([2000, 3000]), 1000, 3000)).toEqual(r([1000, 6000]));
	});
	it('leaves lines of no length as they are, and out of the gaps', () => {
		expect(held(r([2, 5], [5, 5], [9, 10]))).toEqual(r([1, 8], [5, 5], [8, 13]));
		expect(held(r([2, 5], [7, 7], [9, 10]))).toEqual(r([1, 8], [7, 7], [8, 13]));
	});
	it('takes no lines', () => {
		expect(held([])).toEqual([]);
	});
});
