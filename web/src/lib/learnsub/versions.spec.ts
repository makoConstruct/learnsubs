import { describe, it, expect } from 'vitest';
import { upgradeTimings, validateTimings, CURRENT_VERSION, migrateToVersion } from './versions';

const legacy = () => ({ format: 'learnsub-timings', version: 1, lang: 'ja', audioTrack: 2, subtitleOffsetSeconds: -0.124,
	tracks: { src: { cues: [[1000, 3000, 'src']] }, en: { cues: [[1000, 3000, 'en']] } },
	texts: { src: ['猫'], en: ['Cat'] },
	units: [{ start: 1, end: 3, src: [[0, [0, 1], 1.2, 1.8]], en: [[0, [0, 3]]], influence: [[1]], read: [['ねこ', 'neko']] }] });

describe('permanent free migrations', () => {
	it('preserves all existing timings and relationships without inventing gloss', () => {
		const input = legacy(), snapshot = structuredClone(input);
		const t = upgradeTimings(input);
		expect(t.version).toBe(2);
		expect(CURRENT_VERSION).toBe(t.version);
		expect(t).toMatchObject({ lang: 'ja', audioTrack: 2, subtitleOffsetSeconds: -0.124 });
		expect(t.source).toEqual({ cues: [[1000, 3000, 'src']], texts: ['猫'] });
		expect(t.translations.english).toEqual({ cues: [[1000, 3000, 'en']], texts: ['Cat'], units: snapshot.units, provenance: 'unknown' });
		expect(t.translations.gloss).toBeUndefined();
		expect(input).toEqual(snapshot);
	});
	it('moves confirmed generated English into gloss with its existing influences', () => {
		const t = upgradeTimings(legacy(), { generated: ['en'] });
		expect(t.translations.english).toBeUndefined();
		expect(t.translations.gloss).toEqual({ cues: [[1000, 3000, 'en']], texts: ['Cat'], units: legacy().units, provenance: 'generated' });
		expect(upgradeTimings(t)).toEqual(t);
	});
	it('accepts structurally valid unversioned legacy files and keeps textless references', () => {
		const { version, texts, ...input } = legacy();
		const t = upgradeTimings(input, { generated: [], audioTrack: 7 });
		expect(t.audioTrack).toBe(2);
		expect(t.source.texts).toBeUndefined();
		expect(t.translations.english?.provenance).toBe('provided');
	});
	it('does not change current English into gloss using stale migration context', () => {
		const t = upgradeTimings(legacy());
		expect(upgradeTimings(t, { generated: ['en'] })).toEqual(t);
	});
	it('refuses unknown future versions and migrations requiring regeneration', () => {
		expect(() => upgradeTimings({ ...legacy(), version: 99 })).toThrow(/newer|update/i);
		expect(() => migrateToVersion(legacy(), 3, {}, [{ from: 1, to: 2, kind: 'regenerate', run: () => { throw new Error('must not execute'); } }])).toThrow(/regeneration/i);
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
		t.translations = {};
		expect(() => validateTimings(t)).toThrow(/translation/i);
	});
});
