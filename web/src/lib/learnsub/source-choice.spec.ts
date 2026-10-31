import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSource, forgetSource, rememberedSource, rememberSource, sourceOffset } from './source-choice';

const source = (_id: string, kind: 'transcript' | 'subtitles', createdAt: number, ...languages: string[]) =>
	({ _id, kind, createdAt, translations: languages.map((language) => ({ language })) });

describe('defaultSource', () => {
	it('takes the remembered source, if it still exists', () => {
		const sources = [source('a', 'transcript', 1), source('b', 'subtitles', 2, 'de')];
		expect(defaultSource(sources, 'de', 'a')).toBe('a');
		expect(defaultSource(sources, 'de', 'gone')).toBe('b');
	});
	it("then a source with the viewer's language", () => {
		expect(defaultSource([source('a', 'transcript', 1, 'de'), source('b', 'subtitles', 2, 'fr')], 'de', null)).toBe('a');
	});
	it('then subtitles over a transcript', () => {
		expect(defaultSource([source('a', 'subtitles', 1, 'fr'), source('b', 'transcript', 2, 'fr')], 'de', null)).toBe('a');
	});
	it("prefers subtitles among the sources with the viewer's language", () => {
		const sources = [source('a', 'subtitles', 1), source('b', 'subtitles', 2, 'de'), source('c', 'transcript', 3, 'de')];
		expect(defaultSource(sources, 'de', null)).toBe('b');
	});
	it('then the newest', () => {
		expect(defaultSource([source('a', 'transcript', 1), source('b', 'transcript', 3), source('c', 'transcript', 2)], 'de', null)).toBe('b');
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

	it('is kept for its family', () => {
		const items: Record<string, string> = {};
		vi.stubGlobal('localStorage', storage(items));
		rememberSource('entry1', 'source2');
		expect(items).toEqual({ 'learnsub-source:entry1': 'source2' });
		expect(rememberedSource('entry1')).toBe('source2');
		expect(rememberedSource('entry2')).toBeNull();
		forgetSource('entry1');
		expect(rememberedSource('entry1')).toBeNull();
	});
	it('is nothing in a private window', () => {
		const refuses = () => { throw new DOMException('denied'); };
		vi.stubGlobal('localStorage', { getItem: refuses, setItem: refuses, removeItem: refuses });
		expect(() => rememberSource('entry1', 'source2')).not.toThrow();
		expect(() => forgetSource('entry1')).not.toThrow();
		expect(rememberedSource('entry1')).toBeNull();
	});
});
