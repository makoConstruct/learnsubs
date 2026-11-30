/** A gloss's idiom lines (learnsubs/idiom.py): validated, stored in layers, rebuilt into units, planned only in Advanced
 * view, lit by their own links and coloured as the spoken words they link to, and passed between cowatch peers. */
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { DEFAULT_THEME, parseLearnsub, type Theme } from './learnsub';
import { planUnit, type Block } from './plan';
import { rebuild } from './rebuild';
import { playingPlan, pausedPlan } from './study-view';
import { assembleTimings, splitTimings } from '../learnsub/layers';
import { validateV3, type Timings } from '../learnsub/v3';
import Subtitles from './Subtitles.svelte';

const IDIOM = 'Let bygones be bygones';
/** A gloss of one spoken line of three words, its idiom line linking its first two words to the spoken first and third. */
function timings(): Timings {
	return {
		format: 'learnsub-timings', version: 3, lang: 'ja',
		source: { cues: [[1000, 3000, 'a']], texts: ['水に 流して くれ'] },
		translations: [{
			kind: 'gloss', language: 'en', cues: [[1000, 3000, 'b']], texts: ['Wash it in water'],
			idioms: { cues: [[1000, 3000, 'c']], texts: [IDIOM] },
			units: [{
				start: 1, end: 3, src: [[0, [0, 2], 1, 1.5], [0, [3, 6], 1.5, 2], [0, [7, 9], 2, 2.5]],
				tr: [[0, [0, 4]], [0, [5, 7]], [0, [8, 10]], [0, [11, 16]]],
				influence: [[0, 1, 0], [0, 0, 0], [0, 0, 0], [1, 0, 0]],
				idiom: { tr: [[0, [0, 3]], [0, [4, 11]], [0, [12, 14]], [0, [15, 22]]], influence: [[0, 0, 1], [1, 0, 0], [0, 0, 0], [0, 0, 0]],
					groups: [[[0], [1, 2, 3]]] }
			}]
		}]
	} as Timings;
}
const unitOf = (t: Timings) => rebuild(t, 0).learnsub.units[0];
const th: Theme = { ...DEFAULT_THEME, lead_in: 0, lead_out: 0, attack: 0, release: 0 };
const limits = { maxSeconds: 7, maxHeight: 400, maxLines: 8, boundary: 'natural' as const };

describe('a gloss’s idiom lines', () => {
	it('are valid as the pipeline writes them, and held to what it holds them to', () => {
		validateV3(timings());
		const broken = (change: (t: Timings) => void) => { const t = timings(); change(t); expect(() => validateV3(t)).toThrow(); };
		const idiom = (t: Timings) => t.translations[0].units[0].idiom!;
		broken((t) => { t.translations[0].kind = 'subtitles'; });
		broken((t) => { delete t.translations[0].idioms; });
		broken((t) => { idiom(t).influence = [[0, 0, 1]]; });
		broken((t) => { idiom(t).tr = [[1, [0, 3]]]; });
		broken((t) => { idiom(t).tr = [[0, [0, 99]]]; });
		broken((t) => { (idiom(t) as unknown as Record<string, unknown>).text = IDIOM; });
		broken((t) => { idiom(t).groups = [[[0], [9]]]; });
		broken((t) => { t.translations[0].units.push({ ...t.translations[0].units[0], start: 3, end: 4 }); }); // one line, two units
	});

	it('are stored in the gloss’s layer and assembled back as they were', () => {
		const layers = splitTimings(timings());
		expect(layers.translations[0].idioms).toEqual({ cues: [[1000, 3000, 'c']], texts: [IDIOM] });
		expect(assembleTimings(layers)).toEqual(timings());
	});

	it('are rebuilt into the unit with their own words, links and groups', () => {
		const u = unitOf(timings());
		expect(u.idiom!.words.map((w) => w.surface)).toEqual(['Let', 'bygones', 'be', 'bygones']);
		expect(u.idiom!.words[0].br).toBe(true);
		expect(u.idiom!.influence).toEqual([[0, 0, 1], [1, 0, 0], [0, 0, 0], [0, 0, 0]]);
		expect(u.idiom!.groups).toEqual([[[0], [1, 2, 3]]]);
		const t = timings();
		delete t.translations[0].idioms;
		delete t.translations[0].units[0].idiom;
		expect(unitOf(t).idiom).toBeUndefined();
	});

	it('take their words in the reader’s other script, where the gloss has its lines in one', () => {
		const t = timings();
		t.translations[0].scripts = { Latn: { texts: ['Wash it in water'], tr: [t.translations[0].units[0].tr],
			idioms: { texts: ['LET BYGONES BE BYGONES'], tr: [t.translations[0].units[0].idiom!.tr] } } };
		validateV3(t);
		expect(unitOf(t).idiom!.words[1].scripts).toEqual({ Latn: { surface: 'BYGONES', core: 'BYGONES' } });
	});

	it('are planned only in Advanced view, under the translation and adding to its height', () => {
		const u = unitOf(timings());
		const [advanced] = playingPlan([u], th, 'en', limits, true), [plain] = playingPlan([u], th, 'en', limits, false);
		const [paused] = pausedPlan([u], th, 'en', limits);
		expect(plain.idiom).toBeUndefined();
		expect(paused.idiom).toBeUndefined();
		expect(advanced.idiom!.lines).toEqual([[0, 1, 2, 3]]);
		const without = planUnit({ ...u, idiom: undefined }, { ...th, show_gloss: true, show_idiom: true })!;
		expect(advanced.height - without.height).toBeCloseTo(th.src_gap + th.above_size * th.line_height);
	});

	it('light by their own links, and take the colour of the spoken word they link to', () => {
		const b = planUnit(unitOf(timings()), { ...th, show_idiom: true })!;
		const i = b.idiom!;
		// "Let" links to the spoken third word (said 2-2.5 s), "bygones" to the first (1-1.5 s)
		expect([i.act[0](1.2), i.act[0](2.2), i.act[1](1.2), i.act[1](2.2)].map(Math.round)).toEqual([0, 1, 1, 0]);
		// the idiom's group (spoken first word, "bygones be bygones") takes the spoken first word's set; "Let", alone with
		// the spoken third word, takes that word's
		expect(i.set.slice(1)).toEqual([b.srcSet[0], b.srcSet[0], b.srcSet[0]]);
		expect(i.set[0]).toBe(b.srcSet[2] >= 0 ? b.srcSet[2] : Math.max(...b.srcSet) + 1);
	});

	it('are drawn under the translation at the readings’ size', () => {
		const [block] = playingPlan([unitOf(timings())], th, 'en', limits, true);
		const html = render(Subtitles, { props: { blocks: [block] as Block[], time: 2, theme: th, lang: 'ja', trLang: 'en', study: true } }).body;
		const lines = html.split('class="ln').slice(1);
		const size = (word: string) => Number(lines.find((l) => l.includes(`>${word}<`))!.match(/font-size:calc\(([\d.]+)/)![1]);
		expect(lines.findIndex((l) => l.includes('>Wash<'))).toBeLessThan(lines.findIndex((l) => l.includes('>Let<')));
		expect(size('Let') / size('Wash')).toBeCloseTo(th.above_size / th.tr_size);
	});

	it('pass between cowatch peers, and one that is malformed is refused', () => {
		const sent = rebuild(timings(), 0).learnsub;
		expect(parseLearnsub(JSON.parse(JSON.stringify(sent))).units[0].idiom).toEqual(sent.units[0].idiom);
		const bad = JSON.parse(JSON.stringify(sent));
		bad.translations[0].units[0].idiom.influence = [[1]];
		expect(() => parseLearnsub(bad)).toThrow('learnsub.idiom');
		const older = JSON.parse(JSON.stringify(sent));
		delete older.translations[0].units[0].idiom;
		expect(parseLearnsub(older).units[0].idiom).toBeUndefined();
	});
});

