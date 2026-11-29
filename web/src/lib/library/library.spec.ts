import { describe, expect, it } from 'vitest';
import { browseArgs, firstPageHref, pageHref, createRequestGate, translationFilter, translationStates, withGloss, glossParam, originalLanguagesOf, originalFirst, type Pairs } from './library';
import { isOriginalLanguage } from '../languages';

describe('library navigation', () => {
	it('reads supported filters and ignores retired metadata filters from a restored URL', () => {
		expect(browseArgs(new URLSearchParams('q=Moon&kind=movie&lang=fr&genre=Drama&country=FR&year=2009&decade=2000&after=one&after=two'))).toEqual({ q: 'Moon', kind: 'movie', lang: 'fr', cursor: 'two', limit: 24 });
	});
	it("defaults the language to the one the viewer is learning, unless the URL says otherwise", () => {
		expect(browseArgs(new URLSearchParams(''), 'ja')).toEqual({ lang: 'ja', limit: 24 });
		expect(browseArgs(new URLSearchParams('lang=all'), 'ja')).toEqual({ limit: 24 });
		expect(browseArgs(new URLSearchParams('lang=fr'), 'ja')).toEqual({ lang: 'fr', limit: 24 });
		expect(browseArgs(new URLSearchParams(''), 'ko')).toEqual({ lang: 'ko', limit: 24 });
		expect(browseArgs(new URLSearchParams(''), 'pl')).toEqual({ limit: 24 }); // Polish: not a language films are made in here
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
	it('goes back to the first page with the same filters, dropping only the cursors', () => {
		expect(firstPageHref(new URLSearchParams('q=Moon&lang=ja&genre=Q1&tr=de&translated=1&after=work-a&after=work-b'))).toBe('/listings?q=Moon&lang=ja&genre=Q1&tr=de&translated=1');
		expect(firstPageHref(new URLSearchParams('after=work-a'))).toBe('/listings');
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

describe('translationStates', () => {
	const pairs: Pairs = [{ spoken: 'en', works: 1, translations: [{ language: 'de', subtitles: 0, gloss: 1, any: 1 }] },
		{ spoken: 'ja', works: 12, translations: [{ language: 'en', subtitles: 12, gloss: 3, any: 12 }, { language: 'de', subtitles: 1, gloss: 3, any: 3 }] }];
	it('says what each recording has in the language', () => {
		expect(translationStates(pairs, 'de')).toEqual([{ spoken: 'en', state: 'all', kinds: ['gloss'] }, { spoken: 'ja', state: 'some', n: 3, total: 12 }]);
		expect(translationStates(pairs, 'en', 'ja')).toEqual([{ spoken: 'ja', state: 'all', kinds: ['subtitles', 'gloss'] }]);
	});
	it('offers a language nothing has yet, and has nothing to add to the language spoken', () => {
		expect(translationStates(pairs, 'fr', 'en')).toEqual([{ spoken: 'en', state: 'add' }]);
		expect(translationStates(pairs, 'en', 'en')).toEqual([{ spoken: 'en', state: 'same' }]);
	});
	it("doesn't credit a language to a recording that lacks it", () => {
		expect(translationStates([{ spoken: 'ja', works: 1, translations: [] }, pairs[0]], 'de', 'ja')).toEqual([{ spoken: 'ja', state: 'add' }]);
	});
});

describe('the listing\'s translation filter', () => {
	it('is the URL\'s language, else the viewer\'s own', () => {
		expect(translationFilter(new URLSearchParams('tr=de'), 'en')).toBe('de');
		expect(translationFilter(new URLSearchParams('tr=nonsense'), 'en')).toBe('en');
		expect(translationFilter(new URLSearchParams(''), 'fr')).toBe('fr');
	});
	it('filters only when asked', () => {
		expect(browseArgs(new URLSearchParams('tr=de'), null, 'en')).toEqual({ limit: 24 });
		expect(browseArgs(new URLSearchParams('tr=de&translated=1'), null, 'en')).toEqual({ limit: 24, translated: 'de' });
		expect(browseArgs(new URLSearchParams('translated=1'), null, 'fr')).toEqual({ limit: 24, translated: 'fr' });
	});
});

describe('carrying a gloss language', () => {
	it('adds it to a link, keeping the link\'s own query', () => {
		expect(withGloss('/library/film-1', 'ko')).toBe('/library/film-1?gloss=ko');
		expect(withGloss('/watch?entry=42', 'ko')).toBe('/watch?entry=42&gloss=ko');
		expect(withGloss('/entry/42', null)).toBe('/entry/42');
		expect(glossParam(new URL(withGloss('/watch?entry=1', 'zh-TW'), 'https://x.invalid').searchParams)).toBe('zh-TW');
	});
	it('reads only a language a gloss can be made in', () => {
		expect(glossParam(new URLSearchParams('gloss=ko'))).toBe('ko');
		expect(glossParam(new URLSearchParams('gloss=zh-TW'))).toBe('zh-TW');
		expect(glossParam(new URLSearchParams('gloss=nonsense'))).toBeNull();
		for (const tag of ['zh-HK', 'zh-tw', 'xx']) expect(glossParam(new URLSearchParams({ gloss: tag }))).toBeNull();
		expect(glossParam(new URLSearchParams(''))).toBeNull();
	});
});

describe('original language first', () => {
	const pairs: Pairs = [{ spoken: 'en', works: 1, translations: [{ language: 'de', subtitles: 0, gloss: 1, any: 1 }] },
		{ spoken: 'ja', works: 1, translations: [{ language: 'en', subtitles: 1, gloss: 1, any: 1 }] }];
	it('reads a work\'s original languages from its native titles', () => {
		expect(originalLanguagesOf([{ language: 'ja', native: true }, { language: 'en' }, { language: 'ja-JP', native: true }])).toEqual(['ja']);
		expect(originalLanguagesOf(undefined)).toEqual([]);
	});
	it('puts the original first and keeps the rest in order', () => {
		expect(originalFirst(['de', 'en', 'ja', 'fr'], (c) => c, ['ja'])).toEqual(['ja', 'de', 'en', 'fr']);
		expect(originalFirst(['de', 'en'], (c) => c, [])).toEqual(['de', 'en']);
	});
	it('counts Chinese and Cantonese together, since a Hong Kong film\'s Chinese title is tagged zh', () => {
		expect(originalFirst(['en', 'yue'], (c) => c, ['zh'])).toEqual(['yue', 'en']);
		expect(isOriginalLanguage('yue', ['zh'])).toBe(true);
		expect(isOriginalLanguage('zh', ['yue'])).toBe(true);
		expect(isOriginalLanguage('en', ['zh'])).toBe(false);
		expect(isOriginalLanguage('ja', ['zh'])).toBe(false);
	});
	it('leaves out a recording in the language being read, unless it\'s all there is, and puts the original first', () => {
		expect(translationStates(pairs, 'en')).toEqual([{ spoken: 'ja', state: 'all', kinds: ['subtitles', 'gloss'] }]);
		expect(translationStates(pairs, 'de', null, ['ja']).map((s) => s.spoken)).toEqual(['ja', 'en']);
		expect(translationStates([pairs[0]], 'en')).toEqual([{ spoken: 'en', state: 'same' }]);
	});
});
