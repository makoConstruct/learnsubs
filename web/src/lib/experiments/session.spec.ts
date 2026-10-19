import { expect, it } from 'vitest';
import { DEFAULT_LIMITS } from './pagination';
import { loadTimings, readExperiment, DEFAULT_RENDERING, type Experiment } from './session';

const experiment: Experiment = { format: 'learnsubs-pagination-experiment', version: 1, algorithm: 1,
	input: { name: 'episode.timings.json', sha256: 'a'.repeat(64) }, translation: 'english',
	limits: DEFAULT_LIMITS, rendering: DEFAULT_RENDERING, offset: -0.5, time: 12.5, rate: 1.25, audioTrack: 2, notes: 'Compare dialogue.' };
it('round-trips experiment settings but refuses a different input or unsupported algorithm', () => {
	expect(readExperiment(JSON.stringify(experiment), 'a'.repeat(64))).toEqual(experiment);
	expect(() => readExperiment(JSON.stringify(experiment), 'b'.repeat(64))).toThrow(/different timings/i);
	expect(() => readExperiment(JSON.stringify({ ...experiment, algorithm: 99 }), 'a'.repeat(64))).toThrow(/algorithm/i);
});
it('rejects malformed controls before they reach line wrapping or playback', () => {
	for (const patch of [{ rendering: { ...DEFAULT_RENDERING, enChars: 0 } }, { rendering: { ...DEFAULT_RENDERING, romaji: 'yes' } },
		{ limits: { ...DEFAULT_LIMITS, maxSeconds: null } }, { time: -1 }, { translation: 'spanish' }, { rate: 0 }, { audioTrack: -1 }]) {
		expect(() => readExperiment(JSON.stringify({ ...experiment, ...patch }), 'a'.repeat(64))).toThrow();
	}
});
it('loads a full legacy backup and explains why a text-free archive is unusable offline', () => {
	const legacy = { format: 'learnsub-timings', version: 1, lang: 'fr', tracks: { src: { cues: [[0, 1000, 'x']] }, en: { cues: [[0, 1000, 'y']] } },
		texts: { src: ['Bonjour'], en: ['Hello'] }, units: [{ start: 0, end: 1, src: [[0, [0, 7], 0, 1]], en: [[0, [0, 5]]], influence: [[1]] }] };
	expect(loadTimings(JSON.stringify(legacy)).source.texts).toEqual(['Bonjour']);
	expect(() => loadTimings(JSON.stringify({ ...legacy, texts: undefined }))).toThrow(/text.*backup/i);
});
