import { describe, expect, it } from 'vitest';
import { parseLearnsub } from './learnsub';
import { rebuild } from './timings';
import type { Timings } from '../learnsub/versions';
import full from './fixtures/B_kaworu.learnsub.json';
import fixture from './fixtures/B_kaworu.texts.timings.json';

const timings = fixture as Timings;
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('rebuilding a learnsub from its timings and its own text', () => {
	const old = parseLearnsub(full).units;

	it.each([0, 7])('preserves original audio track %i', (audioTrack) => {
		const { learnsub } = rebuild({ ...timings, audioTrack });
		expect(learnsub.audioTrack).toBe(audioTrack);
		expect(parseLearnsub(learnsub).audioTrack).toBe(audioTrack);
	});

	it('does not invent a selected audio track for older timings', () => {
		expect(rebuild(timings).learnsub).not.toHaveProperty('audioTrack');
	});
	it('preserves a downloaded timing correction through rebuilding and co-watch JSON without retiming units', () => {
		const source = { ...timings, audioTrack: 7, subtitleOffsetSeconds: -0.124 };
		const shared = parseLearnsub(JSON.parse(JSON.stringify(rebuild(source).learnsub)));
		expect(shared).toMatchObject({ audioTrack: 7, subtitleOffsetSeconds: -0.124 });
		expect(shared.units).toEqual(rebuild(timings).learnsub.units);
		expect(source.translations[0].units[0].start).toBe(timings.translations[0].units[0].start);
	});

	it('gives back the words, times and influences the pipeline had', () => {
		const { learnsub } = rebuild(timings);
		expect(learnsub.units.length).toBe(old.length);
		learnsub.units.forEach((u, k) => {
			const o = old[k];
			expect(u.src_words.map((w) => norm(w.surface))).toEqual(o.src_words.map((w) => norm(w.surface)));
			expect(u.tr_words.map((w) => norm(w.surface))).toEqual(o.tr_words.map((w) => norm(w.surface)));
			expect(u.src_words.map((w) => [w.start, w.end])).toEqual(o.src_words.map((w) => [w.start ?? null, w.end ?? null]));
			expect(u.influence).toEqual(o.influence);
		});
	});

	it('starts a line where each translation cue and each of its lines start', () => {
		const { units, texts } = timings.translations[0];
		rebuild(timings).learnsub.units.forEach((u, k) => {
			const cues = [...new Set(units[k].tr.map(([cue]) => cue))];
			const lines = cues.flatMap((c) => texts![c]!.split('\n'));
			const words = u.tr_words.map((w) => (w.br ? '\n' : ' ') + w.surface).join('');
			expect(words.split('\n').slice(1).map(norm)).toEqual(lines.map(norm));
		});
	});
});
