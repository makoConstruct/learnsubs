import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Level } from './level';
import { chosenAt, forgetSource, opening, ranked, rememberedSource, rememberSource, sourceOffset } from './source-choice';

const v = (_id: string, level: Level, createdAt: number, ...languages: string[]) =>
	({ _id, level, createdAt, translations: languages.map((language) => ({ language })) });
const makingOf = <V>(version: V, making: boolean) => ({ ...version, making });

describe('ranked', () => {
	it("puts a translation in the viewer's language first, then the higher level, then the newer", () => {
		expect(ranked([v('a', 3, 1, 'fr'), v('b', 2, 2, 'de'), v('c', 1, 3, 'de'), v('d', 2, 4, 'de')], 'de').map((x) => x._id)).toEqual(['d', 'b', 'c', 'a']);
		expect(ranked([v('a', 2, 1), v('b', 3, 2), v('c', 3, 3)], 'de').map((x) => x._id)).toEqual(['c', 'b', 'a']);
	});
});

describe('opening', () => {
	const two = [v('t', 2, 10, 'de'), v('s', 3, 20, 'de')];
	it('opens the only version: there is nothing to ask', () => {
		expect(opening([two[0]], 'de', null, false)).toEqual({ open: 't' });
	});
	it('asks, in the order of preference, with no choice yet or one that has gone', () => {
		expect(opening(two, 'de', null, false)).toEqual({ ask: [two[1], two[0]] });
		expect(opening(two, 'de', { id: 'gone', at: 30 }, false)).toEqual({ ask: [two[1], two[0]] });
	});
	it('opens the choice, unless a version of a higher level has been made since', () => {
		expect(opening(two, 'de', { id: 't', at: 30 }, false)).toEqual({ open: 't' });
		expect(opening(two, 'de', { id: 't', at: 15 }, false)).toEqual({ ask: [two[1], two[0]] });
		expect(opening(two, 'de', { id: 's', at: 5 }, false)).toEqual({ open: 's' });
		expect(opening([v('a', 2, 1), v('b', 2, 2)], 'de', { id: 'a', at: 0 }, false)).toEqual({ open: 'a' });
	});
	it('opens the best, whatever was chosen, with the preference on', () => {
		expect(opening(two, 'de', { id: 't', at: 30 }, true)).toEqual({ open: 's' });
	});
	it('opens the choice while the higher version made since is still being made: its translations may not be there yet', () => {
		const t = makingOf(two[0], false), s = makingOf(two[1], true);
		expect(opening([t, s], 'de', { id: 't', at: 15 }, false)).toEqual({ open: 't' });
		expect(opening([t, { ...s, making: false }], 'de', { id: 't', at: 15 }, false)).toEqual({ ask: [{ ...s, making: false }, t] });
	});
	it("asks of a higher version made since only if it ranks above the choice: a translation in the viewer's language comes first", () => {
		const chosen = v('t', 2, 10, 'de'), higher = v('s', 3, 20, 'fr');
		expect(opening([chosen, higher], 'de', { id: 't', at: 15 }, false)).toEqual({ open: 't' });
		const neither = [v('t', 2, 10, 'fr'), v('s', 3, 20, 'fr')];
		expect(opening(neither, 'de', { id: 't', at: 15 }, false)).toEqual({ ask: [neither[1], neither[0]] });
	});
	it('has nothing to open or offer in a family with no versions', () => {
		expect(opening([], 'de', null, false)).toEqual({ ask: [] });
	});
});

describe('chosenAt', () => {
	const two = [v('t', 2, 10), v('s', 3, 20)];
	it("is the browser's clock, or the newest version's creation if the clock is behind it", () => {
		expect(chosenAt(two, 100)).toBe(100);
		expect(chosenAt(two, 5)).toBe(20);
		expect(chosenAt([], 5)).toBe(5);
	});
	it('is now, unless said otherwise', () => {
		vi.spyOn(Date, 'now').mockReturnValue(42);
		try { expect(chosenAt(two)).toBe(42); } finally { vi.restoreAllMocks(); }
	});
});

describe('sourceOffset', () => {
	it("is the member's offset less the source's", () => {
		expect(sourceOffset(1.5, 0.5)).toBe(1);
	});
});

describe('the remembered source', () => {
	afterEach(() => { vi.unstubAllGlobals(); });
	const storage = (items: Record<string, string> = {}) => ({ getItem: (k: string) => items[k] ?? null, setItem: (k: string, v: string) => { items[k] = v; }, removeItem: (k: string) => { delete items[k]; } });

	it('is kept for its family, with when it was chosen', () => {
		const items: Record<string, string> = {};
		vi.stubGlobal('localStorage', storage(items));
		rememberSource('e', 's', 7);
		expect(rememberedSource('e')).toEqual({ id: 's', at: 7 });
		expect(rememberedSource('other')).toBeNull();
		forgetSource('e');
		expect(rememberedSource('e')).toBeNull();
	});
	it('is chosen now, unless said otherwise', () => {
		vi.stubGlobal('localStorage', storage());
		vi.spyOn(Date, 'now').mockReturnValue(42);
		try {
			rememberSource('e', 's');
			expect(rememberedSource('e')).toEqual({ id: 's', at: 42 });
		} finally { vi.restoreAllMocks(); }
	});
	it('reads one kept before its time was, as chosen before every version', () => {
		vi.stubGlobal('localStorage', storage());
		localStorage.setItem('learnsub-source:e', 'old');
		expect(rememberedSource('e')).toEqual({ id: 'old', at: 0 });
	});
	it('is nothing in a private window', () => {
		const refuses = () => { throw new DOMException('denied'); };
		vi.stubGlobal('localStorage', { getItem: refuses, setItem: refuses, removeItem: refuses });
		expect(() => rememberSource('e', 's')).not.toThrow();
		expect(() => forgetSource('e')).not.toThrow();
		expect(rememberedSource('e')).toBeNull();
	});
});
