import { describe, expect, it } from 'vitest';
import { browseArgs, pageHref, createRequestGate } from './library';

describe('library navigation', () => {
	it('reads supported filters and ignores retired metadata filters from a restored URL', () => {
		expect(browseArgs(new URLSearchParams('q=Moon&kind=movie&lang=fr&genre=Drama&country=FR&year=2009&decade=2000&after=one&after=two'))).toEqual({ q: 'Moon', kind: 'movie', lang: 'fr', cursor: 'two', limit: 24 });
	});
	it("defaults the language to the one the viewer is learning, unless the URL says otherwise", () => {
		expect(browseArgs(new URLSearchParams(''), 'ja')).toEqual({ lang: 'ja', limit: 24 });
		expect(browseArgs(new URLSearchParams('lang=all'), 'ja')).toEqual({ limit: 24 });
		expect(browseArgs(new URLSearchParams('lang=fr'), 'ja')).toEqual({ lang: 'fr', limit: 24 });
		expect(browseArgs(new URLSearchParams(''), 'ko')).toEqual({ lang: 'ko', limit: 24 });
		expect(browseArgs(new URLSearchParams(''), 'it')).toEqual({ limit: 24 });
	});
	it('rejects invalid URL values before they reach Convex', () => {
		expect(browseArgs(new URLSearchParams('kind=bogus&lang=xx&year=no&decade=2001&q=%20'))).toEqual({ limit: 24 });
	});
	it('keeps filters and cursor history through next and previous pages', () => {
		const first = new URLSearchParams('lang=ja&q=Moon');
		const next = pageHref(first, 'work-a');
		expect(next).toBe('/listings?lang=ja&q=Moon&after=work-a');
		expect(pageHref(new URL(next, 'https://archive.test').searchParams, 'work-b')).toBe('/listings?lang=ja&q=Moon&after=work-a&after=work-b');
		expect(pageHref(new URLSearchParams('lang=ja&q=Moon&after=work-a&after=work-b'), null)).toBe('/listings?lang=ja&q=Moon&after=work-a');
	});
});

describe('identity request lifecycle', () => {
	it('does not confirm an old result after a different title is selected', async () => {
		const gate = createRequestGate();
		let release!: (value: string) => void;
		const selected: string[] = [];
		const pending = gate.run(() => new Promise<string>((resolve) => { release = resolve; }), (value) => selected.push(value), () => {});
		await gate.run(async () => 'new film', (value) => selected.push(value), () => {});
		release('old film');
		await pending;
		expect(selected).toEqual(['new film']);
	});
	it('unresolved cancellation suppresses late resolution and late errors', async () => {
		const gate = createRequestGate();
		let reject!: (error: Error) => void;
		const messages: string[] = [];
		const pending = gate.run(() => new Promise<string>((_, fail) => { reject = fail; }), (value) => messages.push(value), () => messages.push('error'));
		gate.invalidate();
		reject(new Error('request failed'));
		await pending;
		expect(messages).toEqual([]);
	});
	it('reports current request errors', async () => {
		const gate = createRequestGate();
		let failure = '';
		await gate.run(async () => { throw new Error('Identity unavailable'); }, () => {}, (error) => { failure = String(error); });
		expect(failure).toBe('Error: Identity unavailable');
	});
});
