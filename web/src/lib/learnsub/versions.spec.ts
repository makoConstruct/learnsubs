import { describe, it, expect } from 'vitest';
import { upgradeTimings, validateTimings, CURRENT_VERSION, migrateToVersion, defaultTranslation } from './versions';

const legacy = () => ({ format: 'learnsub-timings', version: 1, lang: 'ja', audioTrack: 2, subtitleOffsetSeconds: -0.124,
	tracks: { src: { cues: [[1000, 3000, 'src']] }, en: { cues: [[1000, 3000, 'en']] } },
	texts: { src: ['猫'], en: ['Cat'] },
	units: [{ start: 1, end: 3, src: [[0, [0, 1], 1.2, 1.8]], en: [[0, [0, 3]]], influence: [[1]], read: [['ねこ', 'neko']] }] });

const v3Units = (units: any[]) => units.map(({ en, ...u }) => ({ ...u, tr: en }));

describe('permanent free migrations', () => {
	it('preserves all existing timings and relationships without inventing gloss', () => {
		const input = legacy(), snapshot = structuredClone(input);
		const t = upgradeTimings(input);
		expect(t.version).toBe(3);
		expect(CURRENT_VERSION).toBe(t.version);
		expect(t).toMatchObject({ lang: 'ja', audioTrack: 2, subtitleOffsetSeconds: -0.124 });
		expect(t.source).toEqual({ cues: [[1000, 3000, 'src']], texts: ['猫'] });
		expect(t.translations).toEqual([{ kind: 'subtitles', language: 'en', cues: [[1000, 3000, 'en']], texts: ['Cat'], units: v3Units(snapshot.units), provenance: 'unknown' }]);
		expect(input).toEqual(snapshot);
	});
	it('moves confirmed generated English into gloss with its existing influences', () => {
		const t = upgradeTimings(legacy(), { generated: ['en'] });
		expect(t.translations).toEqual([{ kind: 'gloss', language: 'en', cues: [[1000, 3000, 'en']], texts: ['Cat'], units: v3Units(legacy().units), provenance: 'generated' }]);
		expect(upgradeTimings(t)).toEqual(t);
	});
	it('accepts structurally valid unversioned legacy files and keeps textless references', () => {
		const { version, texts, ...input } = legacy();
		const t = upgradeTimings(input, { generated: [], audioTrack: 7 });
		expect(t.audioTrack).toBe(2);
		expect(t.source.texts).toBeUndefined();
		expect(t.translations[0]).toMatchObject({ kind: 'subtitles', provenance: 'provided' });
	});
	it('does not change current English into gloss using stale migration context', () => {
		const t = upgradeTimings(legacy());
		expect(upgradeTimings(t, { generated: ['en'] })).toEqual(t);
	});
	it('refuses unknown future versions and migrations requiring regeneration', () => {
		expect(() => upgradeTimings({ ...legacy(), version: 99 })).toThrow(/newer|update/i);
		expect(() => migrateToVersion(legacy(), 2, {}, [{ from: 1, to: 2, kind: 'regenerate', run: () => { throw new Error('must not execute'); } }])).toThrow(/regeneration/i);
	});
});

describe('versioned validation', () => {
	it.each([
		['cue reference', (t: any) => { t.units[0].src[0][0] = 10; }],
		['word span', (t: any) => { t.units[0].en[0][1] = [0, 8]; }],
		['matrix dimensions', (t: any) => { t.units[0].influence = [[]]; }],
		['nonfinite timestamp', (t: any) => { t.units[0].start = Infinity; }],
		['readings alignment', (t: any) => { t.units[0].read = []; }]
	])('rejects invalid %s before conversion', (_, mutate) => {
		const t = legacy(); mutate(t);
		expect(() => upgradeTimings(t)).toThrow(/invalid/i);
	});
	it('requires a translation and validates current data too', () => {
		const t = upgradeTimings(legacy());
		t.translations = [];
		expect(() => validateTimings(t)).toThrow(/translation/i);
	});
});

describe('v3 translations in any language', () => {
	const v3 = () => {
		const t = upgradeTimings(legacy());
		return { ...t, translations: [t.translations[0], { ...t.translations[0], kind: 'gloss' as const, language: 'de', provenance: 'generated' as const }] };
	};
	it('upgrades v2 English and gloss to v3 English translations in order', () => {
		const t = upgradeTimings(legacy());
		const v2 = { format: 'learnsub-timings', version: 2, lang: 'ja', source: t.source,
			translations: { gloss: { ...t.translations[0], units: legacy().units, provenance: 'generated' }, english: { ...t.translations[0], units: legacy().units, provenance: 'provided' } } };
		for (const x of Object.values(v2.translations)) { delete (x as any).kind; delete (x as any).language; }
		expect(upgradeTimings(v2).translations.map(x => [x.kind, x.language, x.provenance])).toEqual([['subtitles', 'en', 'provided'], ['gloss', 'en', 'generated']]);
	});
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
