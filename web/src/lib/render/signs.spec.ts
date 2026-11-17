import { describe, expect, it } from 'vitest';
import { columnsOf, groupAt, HOLD_MS, signGroups } from './signs';
import type { Cue } from '../learnsub/v3';

describe('sign groups', () => {
	it('puts signs whose times overlap in one group, in their stored order', () => {
		const signs: Cue[] = [[1000, 4000, 'Mom'], [1200, 5000, 'Darling, are you home yet?'], [4500, 6000, "I'm so sorry"], [7000, 9000, 'Later']];
		expect(signGroups(signs)).toEqual([
			{ start: 1000, end: 6000, texts: ['Mom', 'Darling, are you home yet?', "I'm so sorry"] },
			{ start: 7000, end: 9000, texts: ['Later'] }
		]);
	});

	it('holds a brief sign for 1.5 s', () => {
		expect(HOLD_MS).toBe(1500);
		expect(signGroups([[2000, 2300, 'EXIT']])).toEqual([{ start: 2000, end: 3500, texts: ['EXIT'] }]);
	});

	it('groups after the hold: a sign starting while a brief one is held joins it', () => {
		expect(signGroups([[0, 500, 'A'], [500, 2000, 'B']])).toEqual([{ start: 0, end: 2000, texts: ['A', 'B'] }]);
		expect(signGroups([[2000, 2300, 'EXIT'], [2800, 3000, 'OPEN']])).toEqual([{ start: 2000, end: 4300, texts: ['EXIT', 'OPEN'] }]);
	});

	it('starts a new group at a sign starting just as a held one ends', () => {
		expect(signGroups([[2000, 2300, 'EXIT'], [3500, 6000, 'OPEN']])).toEqual([
			{ start: 2000, end: 3500, texts: ['EXIT'] },
			{ start: 3500, end: 6000, texts: ['OPEN'] }
		]);
	});

	it('starts a new group at a sign starting just as the group ends', () => {
		expect(signGroups([[0, 2000, 'A'], [2000, 4000, 'B']]).map((g) => g.texts)).toEqual([['A'], ['B']]);
	});
});

describe('the group at a time', () => {
	const groups = signGroups([[1000, 3000, 'A'], [1500, 2500, 'B'], [5000, 5200, 'C'], [6500, 8000, 'D'], [10000, 12000, 'E']]);

	it('finds the group shown, whichever way the film was sought', () => {
		const at = (ms: number) => groupAt(groups, ms)?.texts ?? null;
		expect(at(10500)).toEqual(['E']);
		expect(at(1000)).toEqual(['A', 'B']);
		expect(at(6500)).toEqual(['D']);
		expect(at(5100)).toEqual(['C']);
		expect(at(6499)).toEqual(['C']); // held, up to the next group's start
		expect(at(2999)).toEqual(['A', 'B']);
		expect(at(11999)).toEqual(['E']);
	});

	it('finds none in a gap, before the first group or after the last', () => {
		expect(groupAt(groups, 0)).toBeNull();
		expect(groupAt(groups, 999)).toBeNull();
		expect(groupAt(groups, 3000)).toBeNull();
		expect(groupAt(groups, 9000)).toBeNull();
		expect(groupAt(groups, 12000)).toBeNull();
		expect(groupAt([], 1000)).toBeNull();
	});
});

describe('the card in columns', () => {
	it('keeps one column, in order', () => {
		expect(columnsOf(['a', 'b', 'c'], 1)).toEqual([['a', 'b', 'c']]);
	});

	it('splits equal signs evenly, down each column in order', () => {
		const texts = Array.from({ length: 12 }, (_, k) => `Sign ${String(k + 1).padStart(2, '0')}`);
		expect(columnsOf(texts, 2)).toEqual([texts.slice(0, 6), texts.slice(6)]);
		expect(columnsOf(texts, 3)).toEqual([texts.slice(0, 4), texts.slice(4, 8), texts.slice(8)]);
	});

	it('balances by length, not count', () => {
		const long = 'x'.repeat(100);
		expect(columnsOf([long, 'a', 'b', 'c'], 2)).toEqual([[long], ['a', 'b', 'c']]);
	});

	it('never makes more columns than texts', () => {
		expect(columnsOf(['a', 'b'], 4)).toEqual([['a'], ['b']]);
		expect(columnsOf([], 3)).toEqual([[]]);
	});
});
