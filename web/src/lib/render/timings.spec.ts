import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseLearnsub } from './learnsub';
import { rebuild as rebuildCurrent } from './timings';
import { upgradeTimings, type LegacyTimings as Timings } from '../learnsub/versions';
const rebuild = (t: Timings, subs: Parameters<typeof rebuildCurrent>[1] = []) => rebuildCurrent(upgradeTimings(t), subs);
import { parseSubtitles } from '../subs/parse';
import full from './fixtures/B_kaworu.learnsub.json';
import timings from './fixtures/B_kaworu.timings.json';

const read = (f: string) => parseSubtitles(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'), f);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('rebuilding a learnsub from timings and the viewer\'s subtitles', () => {
	const old = parseLearnsub(full).units;

	it.each([0, 7])('preserves original audio track %i with supplied subtitles or sealed text', (audioTrack) => {
		const t = { ...(timings as Timings), audioTrack };
		const fromSubs = rebuild(t, [read('B_kaworu.src.srt'), read('B_kaworu.en.srt')]);
		const fromSealed = rebuild({ ...t, texts: { src: fromSubs.texts.src, en: fromSubs.texts.tr } });
		expect(fromSubs.learnsub.audioTrack).toBe(audioTrack);
		expect(parseLearnsub(fromSealed.learnsub).audioTrack).toBe(audioTrack);
		expect(fromSealed.learnsub).toEqual(fromSubs.learnsub);
	});

	it('does not invent a selected audio track for older timings', () => {
		expect(rebuild(timings as Timings).learnsub).not.toHaveProperty('audioTrack');
	});
	it('preserves a downloaded timing correction through rebuilding and co-watch JSON without retiming units', () => {
		const source = { ...(timings as Timings), audioTrack: 7, subtitleOffsetSeconds: -0.124 };
		const rebuilt = rebuild(source, [read('B_kaworu.src.srt'), read('B_kaworu.en.srt')]);
		const shared = parseLearnsub(JSON.parse(JSON.stringify(rebuilt.learnsub)));
		expect(shared).toMatchObject({ audioTrack: 7, subtitleOffsetSeconds: -0.124 });
		expect(shared.units).toEqual(rebuild(timings as Timings, [read('B_kaworu.src.srt'), read('B_kaworu.en.srt')]).learnsub.units);
		expect(source.units[0].start).toBe(timings.units[0].start);
	});

	it('gives back the words, times and influences the pipeline had, whichever order the files come in', () => {
		for (const files of [['B_kaworu.src.srt', 'B_kaworu.en.srt'], ['B_kaworu.en.srt', 'B_kaworu.src.srt']]) {
			const { learnsub, match } = rebuild(timings as Timings, files.map(read));
			expect(match.src.found).toBe(match.src.total);
			expect(match.tr.found).toBe(match.tr.total);
			expect(learnsub.units.length).toBe(old.length);
			learnsub.units.forEach((u, k) => {
				const o = old[k];
				expect(u.src_words.map((w) => norm(w.surface))).toEqual(o.src_words.map((w) => norm(w.surface)));
				expect(u.tr_words.map((w) => norm(w.surface))).toEqual(o.tr_words.map((w) => norm(w.surface)));
				expect(u.src_words.map((w) => [w.start, w.end])).toEqual(o.src_words.map((w) => [w.start ?? null, w.end ?? null]));
				expect(u.influence).toEqual(o.influence);
			});
		}
	});

	it('rebuilds the same from its own text, as the archive\'s sealed copy carries it', () => {
		const fromSubs = rebuild(timings as Timings, [read('B_kaworu.src.srt'), read('B_kaworu.en.srt')]);
		const own = rebuild({ ...(timings as Timings), texts: { src: fromSubs.texts.src, en: fromSubs.texts.tr } });
		expect(own.match).toEqual(fromSubs.match);
		expect(own.learnsub).toEqual(fromSubs.learnsub);
	});

	it('starts a line where each translation cue and each of its lines start', () => {
		const { learnsub, texts } = rebuild(timings as Timings, [read('B_kaworu.src.srt'), read('B_kaworu.en.srt')]);
		learnsub.units.forEach((u, k) => {
			const cues = [...new Set((timings as Timings).units[k].en.map(([cue]) => cue))];
			const lines = cues.flatMap((c) => texts.tr[c]!.split('\n'));
			const words = u.tr_words.map((w) => (w.br ? '\n' : ' ') + w.surface).join('');
			expect(words.split('\n').slice(1).map(norm)).toEqual(lines.map(norm));
		});
	});

	it('leaves out the words of cues the viewer\'s subtitles don\'t have', () => {
		const src = read('B_kaworu.src.srt');
		src[3].text += '!';
		const { learnsub, match } = rebuild(timings as Timings, [src, read('B_kaworu.en.srt')]);
		expect(match.src.found).toBe(match.src.total - 1);
		learnsub.units.forEach((u) => u.influence && expect(u.influence.length).toBe(u.tr_words.length));
	});
});
