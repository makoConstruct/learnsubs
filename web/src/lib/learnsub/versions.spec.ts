import { describe, it, expect } from 'vitest';
import { validateTimings, defaultTranslation, upperTranslation, hasBothKinds, hasTranslation, pickingRegion, type Timings, type Translation } from './versions';

const current = (): Timings => ({ format: 'learnsub-timings', version: 3, lang: 'ja', audioTrack: 2, subtitleOffsetSeconds: -0.124,
	source: { cues: [[1000, 3000, 'src']], texts: ['猫'] },
	translations: [{ kind: 'subtitles', language: 'en', cues: [[1000, 3000, 'en']], texts: ['Cat'],
		units: [{ start: 1, end: 3, src: [[0, [0, 1], 1.2, 1.8]], tr: [[0, [0, 3]]], influence: [[1]], read: [['ねこ', 'neko']] }] }] });

describe('validation', () => {
	it.each([
		['cue reference', (t: any) => { t.translations[0].units[0].src[0][0] = 10; }],
		['word span', (t: any) => { t.translations[0].units[0].tr[0][1] = [0, 8]; }],
		['matrix dimensions', (t: any) => { t.translations[0].units[0].influence = [[]]; }],
		['nonfinite timestamp', (t: any) => { t.translations[0].units[0].start = Infinity; }],
		['readings alignment', (t: any) => { t.translations[0].units[0].read = []; }]
	])('rejects invalid %s', (_, mutate) => {
		const t = current(); mutate(t);
		expect(() => validateTimings(t)).toThrow(/invalid/i);
	});
	it('refuses another version', () => {
		expect(() => validateTimings({ ...current(), version: 2 })).toThrow(/version/);
	});
	it('accepts a source with no translation, which its job publishes before any', () => {
		const sourceOnly = { ...current(), translations: [] };
		expect(() => validateTimings(sourceOnly)).not.toThrow();
		expect(hasTranslation(sourceOnly)).toBe(false);
		expect(hasTranslation(current())).toBe(true);
		expect(() => validateTimings({ ...current(), translations: undefined })).toThrow(/translation/i);
	});
	it('accepts a learnsub with no audio track or texts', () => {
		const { audioTrack, ...t } = current();
		delete t.source.texts;
		expect(() => validateTimings(t)).not.toThrow();
	});
});

describe('groups (learnsubs/timings.py validate_v3 grouped)', () => {
	/** A learnsub of one unit of four spoken and three translated words, with these groups. */
	const grouped = (groups: unknown, influence: number[][] | null = [0, 1, 2].map(() => [0.5, 0.5, 0.5, 0.5])): Timings => ({
		format: 'learnsub-timings', version: 3, lang: 'fr', source: { cues: [[1000, 2000, 'a']], texts: ['a b c d'] },
		translations: [{ kind: 'subtitles', language: 'en', cues: [[1000, 2000, 'b']], texts: ['e f g'],
			units: [{ start: 1, end: 2, src: [0, 2, 4, 6].map(i => [0, [i, i + 1], 1, 2]), tr: [0, 2, 4].map(i => [0, [i, i + 1]]), influence,
				groups: groups as [number[], number[]][] }] }] });
	it('accepts groups of a unit\'s spoken and translated words, in any order', () => {
		expect(() => validateTimings(grouped([[[0, 1], [0]], [[3], [1, 2]]]))).not.toThrow();
		expect(() => validateTimings(grouped([[[0, 1, 2, 3], [0, 1, 2]]]))).not.toThrow();
		expect(() => validateTimings(grouped([[[3], [1, 2]], [[0, 1], [0]]]))).not.toThrow();
	});
	it.each([
		['not a list', { src: [0, 1], tr: [0] }],
		['no groups', null],
		['an empty list', []],
		['a group not a list', [7]],
		['a group of three lists', [[[0, 1], [0], [1]]]],
		['a group of one list', [[[0, 1, 2]]]],
		['a side not a list', [[[0, 1], 0]]],
		['an index not an integer', [[[0, 1.5], [0]]]],
		['an index a boolean', [[[0, true], [0]]]],
		['an index a string', [[[0, '1'], [0]]]],
		['a negative index', [[[-1, 0], [0]]]],
		['a spoken index out of range', [[[0, 4], [0]]]],
		['a translated index out of range', [[[0, 1], [3]]]],
		['a side out of order', [[[1, 0], [0]]]],
		['a word twice in a side', [[[0, 0], [1]]]],
		['a spoken word in two groups', [[[0, 1], [0]], [[1, 2], [2]]]],
		['a translated word in two groups', [[[0, 1], [0]], [[2, 3], [0]]]],
		['an empty spoken side', [[[], [0, 1, 2]]]],
		['an empty translated side', [[[0, 1, 2], []]]],
		['fewer than three words', [[[0], [0]]]],
	])('refuses %s', (_, groups) => {
		expect(() => validateTimings(grouped(groups))).toThrow('Invalid learnsub: groups.');
	});
	it('refuses groups on a unit without influence', () => {
		expect(() => validateTimings(grouped([[[0, 1], [0]]], null))).toThrow('Invalid learnsub: groups.');
	});
});

describe('glosses (learnsubs/timings.py validate_v3)', () => {
	/** A learnsub of one unit of three spoken and two translated words, with these glosses, and these in its second
	 * script when given. */
	const glossed = (glosses: unknown, { influence = [[0.5, 0.5, 0.5], [0.5, 0.5, 0.5]], script }: { influence?: number[][] | null; script?: unknown } = {}): Timings => ({
		format: 'learnsub-timings', version: 3, lang: 'fr', source: { cues: [[1000, 2000, 'a']], texts: ['a b c'] },
		translations: [{ kind: 'subtitles', language: 'sr', cues: [[1000, 2000, 'b']], texts: ['д ђ'],
			units: [{ start: 1, end: 2, src: [0, 2, 4].map(i => [0, [i, i + 1], 1, 2]), tr: [0, 2].map(i => [0, [i, i + 1]]), influence,
				...(glosses !== undefined && { glosses: glosses as string[] }) }],
			...(script !== undefined && { scripts: { Latn: { texts: ['d đ'], tr: [[[0, [0, 1]], [0, [2, 3]]]], glosses: script } } as never }) }] });
	it('accepts a gloss a spoken word, some empty, with or without influence, and none', () => {
		expect(() => validateTimings(glossed(['јед', '', 'три']))).not.toThrow();
		expect(() => validateTimings(glossed(['', 'два', '']))).not.toThrow();
		expect(() => validateTimings(glossed(['јед', 'два', 'три'], { influence: null }))).not.toThrow();
		expect(() => validateTimings(glossed(undefined))).not.toThrow();
	});
	it.each([
		['not a list', 'јед'],
		['nothing', null],
		['an object', { 0: 'јед' }],
		['an empty list', []],
		['fewer than the spoken words', ['јед', 'два']],
		['more than the spoken words', ['јед', 'два', 'три', 'четири']],
		['a gloss not a string', ['јед', 2, 'три']],
		['a gloss that is nothing', ['јед', null, 'три']],
		['a gloss that is a list', ['јед', ['два'], 'три']],
		['every gloss empty', ['', '', '']],
	])('refuses %s', (_, glosses) => {
		expect(() => validateTimings(glossed(glosses))).toThrow('Invalid learnsub: glosses.');
		expect(() => validateTimings(glossed(glosses, { influence: null }))).toThrow('Invalid learnsub: glosses.');
	});
	it('accepts a second script\'s glosses, a list a unit, and a unit\'s null', () => {
		expect(() => validateTimings(glossed(['јед', '', 'три'], { script: [['jed', '', 'tri']] }))).not.toThrow();
		expect(() => validateTimings(glossed(undefined, { script: [null] }))).not.toThrow();
	});
	it.each([
		['not a list', 'jed'],
		['nothing', null],
		['fewer items than units', []],
		['more items than units', [['jed', '', 'tri'], null]],
		['a unit\'s not a list', ['jed']],
		['a unit\'s fewer than its spoken words', [['jed', '']]],
		['a unit\'s more than its spoken words', [['jed', '', 'tri', 'četiri']]],
		['a gloss not a string', [['jed', 2, 'tri']]],
	])('refuses a second script\'s glosses %s', (_, script) => {
		expect(() => validateTimings(glossed(['јед', '', 'три'], { script }))).toThrow('Invalid learnsub: second script.');
	});
});

describe('signs (text in the picture, learnsubs/timings.py signs_fit)', () => {
	const signs = (s: unknown) => ({ ...current(), signs: s });
	it('accepts signs by language in order of start, an empty set and a sign with no length included', () => {
		expect(() => validateTimings(signs({ en: [[1000, 2500, 'EXIT'], [1000, 1000, 'B2'], [4000, 5000, '出口']], fr: [] }))).not.toThrow();
		expect(() => validateTimings(signs({}))).not.toThrow();
	});
	it.each([
		['a language as a tag', { EN: [[0, 1, 'a']] }],
		['a region', { 'en-US': [[0, 1, 'a']] }],
		['a reversed sign', { en: [[2000, 1000, 'a']] }],
		['a non-string text', { en: [[0, 1, 7]] }],
		['an empty text', { en: [[0, 1, '']] }],
		['an unsorted set', { en: [[2000, 3000, 'a'], [1000, 4000, 'b']] }],
		['a time that is no number', { en: [[false, 1, 'a']] }],
		['an infinite time', { en: [[0, Infinity, 'a']] }],
		['a sign of four', { en: [[0, 1, 'a', 'b']] }],
		['a set that is no list', { en: { 0: [0, 1, 'a'] } }],
		['signs that are a list', [[0, 1, 'a']]],
		['no signs', null],
	])('refuses %s', (_, s) => {
		expect(() => validateTimings(signs(s))).toThrow(/Invalid learnsub: signs/);
	});
});

describe('v3 translations in any language', () => {
	const v3 = () => {
		const t = current();
		return { ...t, translations: [t.translations[0], { ...t.translations[0], kind: 'gloss' as const, language: 'de' }] };
	};
	it('validates kinds, languages and duplicates', () => {
		expect(() => validateTimings(v3())).not.toThrow();
		const bad = (f: (t: any) => void) => { const t: any = v3(); f(t); return () => validateTimings(t); };
		expect(bad(t => { t.translations[1].language = 'de-DE'; })).toThrow(/language/);
		expect(bad(t => { t.translations[1].kind = 'english'; })).toThrow(/kind/);
		expect(bad(t => { t.translations[1] = { ...t.translations[0] }; })).toThrow(/duplicate/);
		expect(bad(t => { t.translations[0].units[0].tr = [[0, [0, 9]]]; })).toThrow(/span/);
	});
	it("defaults to the viewer's language, their subtitles before our gloss", () => {
		const t = v3();
		expect(defaultTranslation(t, 'de')).toBe(1);
		expect(defaultTranslation(t, 'en')).toBe(0);
		expect(defaultTranslation(t, 'fr')).toBe(0);
		expect(defaultTranslation({ translations: [{ kind: 'gloss', language: 'en' }, { kind: 'subtitles', language: 'en' }] }, 'en')).toBe(1);
	});
	it('with nothing in the viewer\'s language, takes the translation made first, not the lowest language code', () => {
		expect(defaultTranslation({ translations: [{ kind: 'gloss', language: 'en' }, { kind: 'gloss', language: 'ar' }] }, 'de')).toBe(0);
	});
	it("takes the kind the viewer prefers where it's in their language", () => {
		const both = { translations: [{ kind: 'subtitles', language: 'en' }, { kind: 'gloss', language: 'en' }] } as const;
		expect(defaultTranslation(both, 'en', 'gloss')).toBe(1);
		expect(defaultTranslation(both, 'en', 'subtitles')).toBe(0);
		expect(defaultTranslation({ translations: [{ kind: 'subtitles', language: 'en' }, { kind: 'gloss', language: 'de' }] }, 'en', 'gloss')).toBe(0);
	});
	const film = (...ts: [Translation['kind'], string, string?][]) => ({ translations: ts.map(([kind, language, region]) => ({ kind, language, ...(region && { region }) })) });
	it('gives a viewer whose browser names Taiwan the Taiwan gloss, and anyone else the mainland one', () => {
		const both = film(['gloss', 'zh', 'TW'], ['gloss', 'zh']);
		expect(defaultTranslation(both, 'zh', 'gloss', 'TW')).toBe(0);
		expect(defaultTranslation(both, 'zh', 'gloss')).toBe(1);
		expect(defaultTranslation(both, 'en')).toBe(1);                                           // reads no Chinese: the mainland one
		expect(defaultTranslation(film(['gloss', 'zh']), 'zh', 'gloss', 'TW')).toBe(0);           // only the mainland one
		expect(defaultTranslation(film(['gloss', 'en'], ['gloss', 'zh', 'TW']), 'zh')).toBe(1);   // only the Taiwan one
		expect(defaultTranslation(film(['gloss', 'zh', 'TW'], ['subtitles', 'zh']), 'zh', 'subtitles', 'TW')).toBe(1); // the kind preferred comes first
		expect(defaultTranslation(film(['gloss', 'de'], ['gloss', 'zh', 'TW']), 'de', 'gloss', 'TW')).toBe(0);         // language before region
	});
	it('puts above the lower line the other kind in its language, in the viewer\'s region\'s words', () => {
		const three = film(['gloss', 'zh'], ['gloss', 'zh', 'TW'], ['subtitles', 'zh']);
		expect(upperTranslation(three, 2, 'TW')).toBe(1);   // a Taiwan viewer: the Taiwan gloss over the subtitles
		expect(upperTranslation(three, 2)).toBe(0);         // anyone else: the mainland one
		expect(upperTranslation(three, 1, 'TW')).toBe(2);   // either gloss below: the subtitles above
		expect(upperTranslation(three, 0, 'TW')).toBe(2);
		const mainland = film(['gloss', 'zh'], ['subtitles', 'zh']);
		expect(upperTranslation(mainland, 1, 'TW')).toBe(0); // only the mainland gloss: that one
		expect(upperTranslation(mainland, 1)).toBe(0);
	});
	it('puts above a film\'s lower line, where nothing has a region, what it did before regions', () => {
		const t = film(['subtitles', 'en'], ['gloss', 'de'], ['gloss', 'en'], ['subtitles', 'de']);
		for (const region of [undefined, 'TW']) {
			expect(upperTranslation(t, 0, region)).toBe(2);  // the other kind in its language
			expect(upperTranslation(t, 1, region)).toBe(3);
			expect(upperTranslation(film(['subtitles', 'en'], ['gloss', 'de']), 0, region)).toBe(1); // else the other kind
			expect(upperTranslation(film(['gloss', 'en'], ['gloss', 'de']), 0, region)).toBe(1);     // else the first other
			expect(upperTranslation(film(['gloss', 'en']), 0, region)).toBe(0);                      // else the only one
		}
	});
});
describe('a translation\'s region (learnsubs/timings.py validate_v3)', () => {
	/** current() with a gloss in Chinese, once for each of `regions` (null: without one). */
	const chineseGlosses = (...regions: unknown[]): any => {
		const t = current();
		for (const region of regions) t.translations.push({ ...t.translations[0], kind: 'gloss', language: 'zh', ...(region !== null && { region }) } as any);
		return t;
	};
	it('makes a gloss in a region\'s words another translation than one without', () => {
		expect(() => validateTimings(chineseGlosses(null, 'TW'))).not.toThrow();
		expect(() => validateTimings(chineseGlosses('TW'))).not.toThrow();
		expect(() => validateTimings(current())).not.toThrow(); // no region anywhere: as before
		for (const regions of [[null, null], ['TW', 'TW']]) expect(() => validateTimings(chineseGlosses(...regions)), String(regions)).toThrow(/duplicate translation/);
	});
	it.each([
		['on subtitles', () => { const t = chineseGlosses(null); Object.assign(t.translations[0], { language: 'zh', region: 'TW' }); return t; }],
		['of German', () => { const t = chineseGlosses(null); Object.assign(t.translations[1], { language: 'de', region: 'TW' }); return t; }],
		['Hong Kong', () => chineseGlosses('HK')],
		['null', () => { const t = chineseGlosses(null); t.translations[1].region = null; return t; }],
		['empty', () => chineseGlosses('')],
		['not a string', () => chineseGlosses(['TW'])],
	])('refuses a region %s', (_, make) => {
		expect(() => validateTimings(make())).toThrow('Invalid learnsub: translation region');
	});
});
describe('hasBothKinds', () => {
	it('needs a gloss and subtitles, both in the viewer\'s language', () => {
		const en = { translations: [{ kind: 'subtitles', language: 'en' }, { kind: 'gloss', language: 'en' }] } as const;
		expect(hasBothKinds(en, 'en')).toBe(true);
		expect(hasBothKinds(en, 'de')).toBe(false);
		expect(hasBothKinds({ translations: [{ kind: 'gloss', language: 'de' }, { kind: 'gloss', language: 'zh' }] }, 'zh')).toBe(false);
		expect(hasBothKinds({ translations: [{ kind: 'subtitles', language: 'en' }, { kind: 'gloss', language: 'de' }] }, 'en')).toBe(false);
	});
});

describe('pickingRegion', () => {
	const both = [{ kind: 'gloss', language: 'zh' }, { kind: 'gloss', language: 'zh', region: 'TW' }, { kind: 'gloss', language: 'sr' }] as const;
	const films: readonly (readonly Pick<Translation, 'kind' | 'language' | 'region'>[])[] = [
		both,
		[{ kind: 'subtitles', language: 'zh' }, { kind: 'gloss', language: 'zh' }, { kind: 'gloss', language: 'zh', region: 'TW' }],
		[{ kind: 'gloss', language: 'zh', region: 'TW' }, { kind: 'gloss', language: 'sr' }], // one Chinese gloss
		[{ kind: 'gloss', language: 'zh', region: 'TW' }, { kind: 'subtitles', language: 'zh' }, { kind: 'gloss', language: 'sr' }],
		[{ kind: 'subtitles', language: 'en' }, { kind: 'gloss', language: 'zh' }],
		[{ kind: 'subtitles', language: 'en' }, { kind: 'gloss', language: 'sr' }], // no Chinese translation
		[],
	];
	it('gives the region only where it picks another translation than none would', () => {
		expect(pickingRegion({ translations: both }, 'zh', 'TW')).toBe('TW');
		expect(pickingRegion({ translations: films[1] }, 'zh', 'TW')).toBe('TW'); // the upper gloss over the subtitles
		expect(pickingRegion({ translations: films[2] }, 'zh', 'TW')).toBeUndefined();
		expect(pickingRegion({ translations: films[3] }, 'zh', 'TW')).toBeUndefined();
		expect(pickingRegion({ translations: films[4] }, 'zh', 'TW')).toBeUndefined();
		expect(pickingRegion({ translations: [] }, 'zh', 'TW')).toBeUndefined();
		expect(pickingRegion({ translations: both }, 'zh', undefined)).toBeUndefined();
	});
	it('picks as the region itself does, for every kind and lower translation', () => {
		for (const translations of films) for (const viewer of ['zh', 'en']) {
			const region = pickingRegion({ translations }, viewer, 'TW');
			for (const kind of ['gloss', 'subtitles'] as const)
				expect(defaultTranslation({ translations }, viewer, kind, region)).toBe(defaultTranslation({ translations }, viewer, kind, 'TW'));
			translations.forEach((_, lower) => expect(upperTranslation({ translations }, lower, region)).toBe(upperTranslation({ translations }, lower, 'TW')));
		}
	});
});
