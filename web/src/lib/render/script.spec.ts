/** A translation stored in two scripts (layers-second-script.json, which the pipeline writes: tests/test_layers.py),
 * from its layers to the words the player draws, in either script. */
import { describe, expect, it } from 'vitest';
import fixture from './fixtures/layers-second-script.json' with { type: 'json' };
import { assembleTimings, splitTimings, type Layers } from '../learnsub/layers';
import { validateV3, type Timings } from '../learnsub/v3';
import { rebuild } from './timings';
import { DEFAULT_THEME, hasScript, inScript, parseLearnsub, type Unit } from './learnsub';
import { learnsubAss } from './build';
import { convert } from '../scripts';

const layers = () => structuredClone({ lang: 'ja', source: fixture.layers.source, translations: fixture.layers.translations }) as unknown as Layers;
const timings = () => assembleTimings(layers());
const units = (t: Timings = timings()): Unit[] => rebuild(t, 0).learnsub.units;
const latin = (s: string) => convert('sr-Cyrl-Latn', s).text;
const without = () => { const t = timings(); delete t.translations[0].scripts; return t; };

describe('layers with a second script', () => {
	it('assemble with it, pass validation, and split back into the same layers', () => {
		const t = timings();
		expect(t.translations[0].scripts).toEqual(fixture.layers.translations[0].scripts);
		expect(() => validateV3(t)).not.toThrow();
		expect(splitTimings(t)).toEqual(layers());
	});
	it.each([
		['another number of lines', (r: Rendering) => { r.texts.pop(); }],
		['a line that is not text', (r: Rendering) => { (r.texts as unknown[])[0] = null; }],
		['another number of units', (r: Rendering) => { r.tr.pop(); }],
		['another number of words in a unit', (r: Rendering) => { r.tr[0].pop(); }],
		['a word in another line', (r: Rendering) => { r.tr[0][0][0] = 1; }],
		['a span past the end of its line', (r: Rendering) => { r.tr[0][2][1] = [10, 16]; }],
		['a span that runs backwards', (r: Rendering) => { r.tr[0][0][1] = [6, 0]; }],
	])('are refused with %s', (_, spoil) => {
		const t = timings();
		spoil(t.translations[0].scripts!.Latn);
		expect(() => validateV3(t)).toThrow('Invalid learnsub: second script');
	});
	it('are refused when the field is not renderings by script', () => {
		const t = timings();
		(t.translations[0] as unknown as { scripts: unknown }).scripts = [];
		expect(() => validateV3(t)).toThrow('Invalid learnsub: second script');
	});
});
type Rendering = { texts: string[]; tr: [number, number[]][][] };

describe('the drawn words', () => {
	it('each have their form in the second script, which is the site\'s own conversion of the stored one', () => {
		const drawn = units();
		expect(drawn.map(u => u.tr_words.map(w => w.surface))).toEqual([['Љубав', 'је', 'овде.'], ['Batou', 'и', 'Џон', 'иду', 'кући.']]);
		for (const u of drawn) for (const w of u.tr_words) {
			expect(w.scripts).toEqual({ Latn: { surface: latin(w.surface), core: latin(w.core) } });
		}
		expect(drawn[0].tr_words[0].scripts!.Latn).toEqual({ surface: 'Ljubav', core: 'Ljubav' });
		expect(drawn[0].tr_words[2].scripts!.Latn).toEqual({ surface: 'ovde.', core: 'ovde' });
	});
	it('are otherwise what they are without it: the same words, line starts, source words and influences', () => {
		const strip = (us: Unit[]) => us.map(u => ({ ...u, tr_words: u.tr_words.map(({ scripts: _, ...w }) => w) }));
		expect(strip(units())).toEqual(units(without()));
		expect(units(without()).some(u => u.tr_words.some(w => 'scripts' in w))).toBe(false);
	});
});

describe('inScript', () => {
	it('gives the units as they are read in that script', () => {
		const stored = units(), shown = inScript(stored, ['Latn']);
		expect(shown.map(u => u.tr_words.map(w => w.surface))).toEqual([['Ljubav', 'je', 'ovde.'], ['Batou', 'i', 'Džon', 'idu', 'kući.']]);
		expect(shown.map(u => u.tr_words.map(w => w.core))).toEqual([['Ljubav', 'je', 'ovde'], ['Batou', 'i', 'Džon', 'idu', 'kući']]);
		expect(shown.map(u => u.tr_words.map(w => !!w.br))).toEqual(stored.map(u => u.tr_words.map(w => !!w.br)));
		expect(shown.map(({ id, start, end, src_words, influence }) => ({ id, start, end, src_words, influence })))
			.toEqual(stored.map(({ id, start, end, src_words, influence }) => ({ id, start, end, src_words, influence })));
		expect(stored[0].tr_words[0].surface).toBe('Љубав'); // the stored units are left as they were
	});
	it('returns what it was given for no script, a script nothing has, and units without forms', () => {
		const stored = units(), plain = units(without());
		expect(inScript(stored, [])).toBe(stored);
		expect(inScript(stored, ['Grek'])).toBe(stored);
		expect(inScript(plain, ['Latn'])).toBe(plain);
	});
	it('hasScript says whether any word has that form', () => {
		expect(hasScript(units(), 'Latn')).toBe(true);
		expect(hasScript(units(), 'Grek')).toBe(false);
		expect(hasScript(units(without()), 'Latn')).toBe(false);
		expect(hasScript([], 'Latn')).toBe(false);
	});
});

describe('a drawn learnsub from a file or a cowatch peer', () => {
	const sent = () => structuredClone(rebuild(timings(), 0).learnsub);
	it('keeps each word\'s forms', () => {
		const parsed = parseLearnsub(sent());
		expect(parsed.translations[0].units[0].tr_words[0].scripts).toEqual({ Latn: { surface: 'Ljubav', core: 'Ljubav' } });
		expect(inScript(parsed.translations[0].units, ['Latn'])[1].tr_words[2].surface).toBe('Džon');
	});
	it('plays one from before the forms were kept, in its stored script', () => {
		const parsed = parseLearnsub(structuredClone(rebuild(without(), 0).learnsub));
		expect(hasScript(parsed.translations[0].units, 'Latn')).toBe(false);
		expect(parsed.translations[0].units[0].tr_words[0].surface).toBe('Љубав');
	});
	it.each([
		['a list', []], ['text', 'Ljubav'], ['a form without its core', { Latn: { surface: 'Ljubav' } }],
		['a form that is not text', { Latn: { surface: 1, core: 'x' } }], ['a form that is nothing', { Latn: null }],
	])('refuses forms that are %s', (_, forms) => {
		const learnsub = sent() as unknown as { translations: { units: { tr_words: { scripts?: unknown }[] }[] }[] };
		learnsub.translations[0].units[0].tr_words[0].scripts = forms;
		expect(() => parseLearnsub(learnsub)).toThrow();
	});
});

describe('the .ass file made outside the player (the job page)', () => {
	const cyrillic = /\p{Script=Cyrillic}/u;
	it('is written in the script asked for', () => {
		const latin = learnsubAss(timings(), DEFAULT_THEME, 0, ['Latn']).ass;
		expect(latin).toContain('Ljubav');
		expect(latin).not.toMatch(cyrillic);
	});
	it('is in the stored script when none is asked for, or the translation has no such form', () => {
		expect(learnsubAss(timings(), DEFAULT_THEME, 0).ass).toContain('Љубав');
		expect(learnsubAss(timings(), DEFAULT_THEME, 0, []).ass).toContain('Љубав');
		expect(learnsubAss(without(), DEFAULT_THEME, 0, ['Latn']).ass).toContain('Љубав');
	});
});
