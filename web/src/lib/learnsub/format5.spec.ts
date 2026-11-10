import { describe, it, expect } from 'vitest';
import { deriveShifts, Format5Error, toFormat5Source, toFormat5Translation } from './format5';
import type { SourceWord } from './layers';
import type { Cue } from './v3';

/** Lines 3 s long, 4 s apart from 10 s, each with two timed words and one untimed. The timed words span 0.8 s whose
 * middle is `shifts[i]` s after the line's middle; they start nearer the middle than the line does, and their own
 * middles average elsewhere, so only the middle of their span gives the shift. A null line has no timed words. */
function film(shifts: (number | null)[]): { cues: Cue[]; words: SourceWord[] } {
	const cues: Cue[] = [], words: SourceWord[] = [];
	shifts.forEach((shift, cue) => {
		const start = 10 + 4 * cue, at = start + 1.5 + (shift ?? 0);
		cues.push([start * 1000, (start + 3) * 1000, `c${cue}`]);
		if (shift !== null) words.push({ cue, runs: [0, 1], start: at - 0.4, end: at - 0.1 }, { cue, runs: [1, 2], start: at - 0.1, end: at + 0.4 });
		words.push({ cue, runs: [], start: null, end: null });
	});
	return { cues, words };
}
const v4Source = (shifts: (number | null)[]) => {
	const { cues, words } = film(shifts);
	return { format: 'learnsub-source', version: 4, lang: 'ja', cues, texts: cues.map(() => '猫です'), words };
};
const v4Translation = () => ({ format: 'learnsub-translation', version: 4, kind: 'subtitles', language: 'en', provenance: 'provided',
	cues: [[10000, 13000, 'e']], texts: ['Cat'], units: [{ start: 10, end: 13, src: [0, 1], tr: [[0, [0, 3]]], influence: null }] });
const repeat = <T>(n: number, x: T) => Array<T>(n).fill(x);

describe('the shifts of a source from before format 5', () => {
	it('gives a transcript shifts of 0', () => {
		const layer = v4Source(repeat(12, 1.5));
		expect(toFormat5Source(layer, 'transcript')).toStrictEqual({
			format: 'learnsub-source', version: 5, lang: 'ja', cues: layer.cues, shifts: repeat(12, 0), texts: layer.texts, words: layer.words });
	});
	it('finds a shift the lines share', () => {
		expect(deriveShifts(film(repeat(12, 1.5)))).toStrictEqual(repeat(12, 1.5));
		const layer = v4Source(repeat(12, 1.5));
		expect(toFormat5Source(layer, 'subtitles')).toStrictEqual({
			format: 'learnsub-source', version: 5, lang: 'ja', cues: layer.cues, shifts: repeat(12, 1.5), texts: layer.texts, words: layer.words });
		// rounded to 3 places, as the pipeline writes a shift
		expect(deriveShifts(film([1 / 3]))).toStrictEqual([0.333]);
		// nothing to tell it by
		expect(deriveShifts(film(repeat(3, null)))).toStrictEqual([0, 0, 0]);
		expect(deriveShifts({ cues: [[0, 1000, 'a']], words: [] })).toStrictEqual([0]);
	});
	it('gives a line without timed words its neighbours’ shift', () => {
		// The first twelve lines are 0.5 s off and the rest 2 s: a line without words takes the shift of the lines near
		// it, not 0 and not the film's.
		const shifts: (number | null)[] = [...repeat(12, 0.5), ...repeat(12, 2)];
		shifts[3] = shifts[20] = null;
		expect(deriveShifts(film(shifts))).toStrictEqual([...repeat(12, 0.5), ...repeat(12, 2)]);
	});
	it('takes the median, so one odd line does not move the rest', () => {
		// A mean over nine would put the lines near it 0.28 s later, and the odd line itself would keep its 4 s.
		const shifts = repeat(12, 1.5);
		shifts[6] = 4;
		expect(deriveShifts(film(shifts))).toStrictEqual(repeat(12, 1.5));
	});
	it('takes it over the nine nearest lines: four odd lines in a row move nothing, and five move only themselves', () => {
		// Over seven lines, four would win near them; over eleven, five would not.
		const four = repeat(20, 1.5), five = repeat(20, 1.5);
		four.fill(4, 8, 12);
		five.fill(4, 8, 13);
		expect(deriveShifts(film(four))).toStrictEqual(repeat(20, 1.5));
		expect(deriveShifts(film(five))).toStrictEqual(five);
		// At the start of the film, the nine lines after it: here five of them are odd.
		const early = repeat(20, 1.5);
		early.fill(4, 4, 9);
		expect(deriveShifts(film(early))).toStrictEqual([...repeat(9, 4), ...repeat(11, 1.5)]);
	});
});

describe('format 5', () => {
	it('leaves a format 5 layer alone and refuses any other version', () => {
		const source = { ...toFormat5Source(v4Source([2]), 'subtitles'), words: [{ cue: 0, runs: [], start: 1, end: 2, core: '猫' }] };
		expect(toFormat5Source(source, 'transcript')).toBe(source);
		const translation = toFormat5Translation(v4Translation());
		expect(toFormat5Translation(translation)).toBe(translation);
		for (const version of [3, 6, undefined, '4']) {
			expect(() => toFormat5Source({ ...v4Source([1]), version }, 'subtitles')).toThrow(/version/);
			expect(() => toFormat5Translation({ ...v4Translation(), version })).toThrow(/version/);
		}
		expect(() => toFormat5Source(v4Translation(), 'subtitles')).toThrow(/source/);
		expect(() => toFormat5Translation(v4Source([1]))).toThrow(/translation/);
		for (const nothing of [null, 'x', []]) {
			expect(() => toFormat5Source(nothing, 'subtitles')).toThrow();
			expect(() => toFormat5Translation(nothing)).toThrow();
		}
	});
	it('drops provenance from a translation', () => {
		const { provenance, ...rest } = v4Translation();
		expect(toFormat5Translation(v4Translation())).toStrictEqual({ ...rest, version: 5 });
	});
});

describe('a format 4 layer that is not as format 4 was written', () => {
	const source = (change: (layer: Record<string, unknown>) => void) => { const layer: Record<string, unknown> = v4Source([1, 2]); change(layer); return layer; };
	const translation = (change: (layer: Record<string, unknown>) => void) => { const layer: Record<string, unknown> = v4Translation(); change(layer); return layer; };
	it.each([
		['no words', source(l => { delete l.words; }), /words/],
		['no cues', source(l => { delete l.cues; }), /cues/],
		['no texts', source(l => { delete l.texts; }), /texts/],
		['no language', source(l => { delete l.lang; }), /lang/],
		['words that are not a list', source(l => { l.words = {}; }), /words/],
		['a line whose times are not numbers', source(l => { l.cues = [['0', 1000, 'c'], [2000, 3000, 'd']]; }), /cues/],
		['a text for only some of its lines', source(l => { l.texts = ['猫です']; }), /texts/],
		['a line with no text', source(l => { l.texts = ['猫です', null]; }), /texts/],
		['a word in a line it does not have', source(l => { l.words = [{ cue: 2, runs: [], start: 1, end: 2 }]; }), /words/],
		['a word whose time is not a number', source(l => { l.words = [{ cue: 0, runs: [], start: '1', end: 2 }]; }), /words/],
		['a word with a field format 5 has no place for', source(l => { l.words = [{ cue: 0, runs: [], start: 1, end: 2, lemma: '猫' }]; }), /words/],
		['a field format 5 has no place for', source(l => { l.provenance = 'provided'; }), /field/]
	])('refuses a source with %s', (_, layer, why) => {
		for (const kind of ['subtitles', 'transcript'] as const) {
			expect(() => toFormat5Source(layer, kind)).toThrow(Format5Error);
			expect(() => toFormat5Source(layer, kind)).toThrow(why);
		}
	});
	it.each([
		['no units', translation(l => { delete l.units; }), /units/],
		['no cues', translation(l => { delete l.cues; }), /cues/],
		['no texts', translation(l => { delete l.texts; }), /texts/],
		['no language', translation(l => { delete l.language; }), /language/],
		['a kind that is neither', translation(l => { l.kind = 'dub'; }), /kind/],
		['units that are not a list', translation(l => { l.units = 'none'; }), /units/],
		['a unit without its source words', translation(l => { l.units = [{ start: 10, end: 13, tr: [], influence: null }]; }), /units/],
		['a unit whose source words are not numbered', translation(l => { l.units = [{ start: 10, end: 13, src: [[0, [0, 1], 1, 2]], tr: [], influence: null }]; }), /units/],
		['a field format 5 has no place for', translation(l => { l.words = []; }), /field/]
	])('refuses a translation with %s', (_, layer, why) => {
		expect(() => toFormat5Translation(layer)).toThrow(Format5Error);
		expect(() => toFormat5Translation(layer)).toThrow(why);
	});
	it('takes a translation written without provenance, a source with no words and a film with no lines', () => {
		const { provenance, ...bare } = v4Translation();
		expect(toFormat5Translation(bare)).toStrictEqual({ ...bare, version: 5 });
		expect(toFormat5Source({ ...v4Source([1]), words: [] }, 'subtitles').shifts).toStrictEqual([0]);
		expect(toFormat5Source({ ...v4Source([]) }, 'subtitles')).toMatchObject({ version: 5, cues: [], shifts: [], words: [] });
	});
	it('says what is wrong with a layer and nothing of what it holds', () => {
		const told = (run: () => unknown) => { try { run(); } catch (error) { return (error as Error).message; } throw new Error('took it'); };
		const secret = 'ひみつのせりふ';
		for (const message of [
			told(() => toFormat5Source({ ...v4Source([1]), texts: [secret, secret] }, 'subtitles')),
			told(() => toFormat5Source({ ...v4Source([1]), version: secret }, 'subtitles')),
			told(() => toFormat5Source({ ...v4Source([1]), [secret]: 1 }, 'subtitles')),
			told(() => toFormat5Source({ ...v4Source([1]), format: secret }, 'subtitles')),
			told(() => toFormat5Translation({ ...v4Translation(), kind: secret })),
			told(() => toFormat5Translation({ ...v4Translation(), version: secret }))
		]) expect(message).not.toContain(secret);
	});
});
