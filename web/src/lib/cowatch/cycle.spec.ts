import { describe, expect, it } from 'vitest';
import { fromTail, place, refit, type Cycle } from './cycle';

describe('chat cycling', () => {
	it('writes down from the top, then wraps and covers the oldest without moving the rest', () => {
		let c: Cycle = { placed: [], cursor: 0 };
		for (const id of ['a', 'b', 'c']) c = place(c, id, 30, 100);
		expect(c.placed.map((p) => [p.id, p.y])).toEqual([['a', 0], ['b', 30], ['c', 60]]);
		c = place(c, 'd', 30, 100); // 90 + 30 > 100: wraps, covers a
		expect(c.placed.map((p) => [p.id, p.y])).toEqual([['b', 30], ['c', 60], ['d', 0]]);
		c = place(c, 'e', 40, 100); // 30..70 covers b and c
		expect(c.placed.map((p) => [p.id, p.y])).toEqual([['d', 0], ['e', 30]]);
		expect(c.cursor).toBe(70);
	});
	it('resumes from a scrolled-to-bottom log, wrapping on the next message', () => {
		const c = fromTail([{ id: 'a', h: 50 }, { id: 'b', h: 40 }, { id: 'c', h: 40 }], 100);
		expect(c.placed.map((p) => [p.id, p.y])).toEqual([['a', -30], ['b', 20], ['c', 60]]); // a is partly visible
		expect(place(c, 'd', 30, 100).placed.map((p) => p.id)).toEqual(['c', 'd']); // d covers a and b
		expect(place(c, 'd', 30, 100).placed.at(-1)!.y).toBe(0);
	});
	it('resumes a log that fits at the top, carrying on below it', () => {
		const c = fromTail([{ id: 'a', h: 30 }, { id: 'b', h: 40 }], 100);
		expect(c.placed.map((p) => [p.id, p.y])).toEqual([['a', 0], ['b', 30]]);
		expect(place(c, 'c', 30, 100).placed.map((p) => [p.id, p.y])).toEqual([['a', 0], ['b', 30], ['c', 70]]);
	});
	it('keeps what is on screen where it is through a change in height, while it still fits', () => {
		let c: Cycle = { placed: [], cursor: 0 };
		for (const id of ['a', 'b', 'c', 'd']) c = place(c, id, 30, 100); // d wrapped to the top
		const hs = new Map([['b', 30], ['c', 30], ['d', 30]]);
		expect(refit(c, hs, 200)).toBe(c);
		expect(refit(c, hs, 90)).toBe(c);
		expect(refit(c, hs, 80)).toBeUndefined(); // c is cut off
		expect(refit(c, new Map([...hs, ['b', 45]]), 100)).toBeUndefined(); // b reflowed
	});
});
