import { describe, it, expect } from 'vitest';
import { validateTimings, defaultTranslation, hasBothKinds, hasTranslation, type Timings } from './versions';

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
