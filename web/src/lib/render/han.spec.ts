/** A Chinese film whose layers record their script (layers-han.json, what stage 1's pipeline writes): a traditional
 * spoken line with its simplified rendering, a simplified Chinese gloss with its traditional one, a Serbian gloss. */
import { describe, expect, it } from 'vitest';
import fixture from './fixtures/layers-han.json' with { type: 'json' };
import { assembleTimings, splitTimings, type Layers } from '../learnsub/layers';
import { validateV3, type Timings } from '../learnsub/v3';

const layers = () => structuredClone({ lang: 'zh', source: fixture.layers.source, translations: fixture.layers.translations }) as unknown as Layers;
const timings = () => assembleTimings(layers());
/** The same film as layers made before stage 1: no `script`, and no rendering but the Serbian gloss's Latin. */
const before = (): Timings => {
	const l = layers();
	delete l.source.script; delete l.source.scripts; delete l.translations[0].scripts;
	for (const t of l.translations) delete t.script;
	return assembleTimings(l);
};

describe('layers that record a Han script', () => {
	it('assemble with each script and the spoken line\'s rendering, pass validation, and split back into the same layers', () => {
		const t = timings();
		expect(() => validateV3(t)).not.toThrow();
		expect(t.source).toStrictEqual({ cues: fixture.layers.source.cues, texts: ['你快跟著我兩年了', '那個𡃁仔說'], script: 'Hant',
			scripts: { Hans: { texts: ['你快跟着我两年了', '那个𡃁仔说'] } } });
		expect(t.translations.map((x) => x.script)).toEqual(['Hans', undefined]);
		expect(t.translations[0].scripts!.Hant.texts).toEqual(['你跟著我快兩年了', '那個小夥子說']);
		expect(splitTimings(t)).toEqual(layers());
	});
	it('made before stage 1 assemble with neither field, and pass validation', () => {
		const t = before();
		expect(() => validateV3(t)).not.toThrow();
		expect(t.source).toStrictEqual({ cues: fixture.layers.source.cues, texts: ['你快跟著我兩年了', '那個𡃁仔說'] });
		expect(t.translations[0]).not.toHaveProperty('script');
	});
	type Rendering = { texts: unknown[] };
	it.each([
		['another number of lines', (r: Rendering) => { r.texts.pop(); }],
		['a line that is not text', (r: Rendering) => { r.texts[0] = null; }],
		// 6 code points where the stored 那個𡃁仔說 has 5; both are 6 UTF-16 units long
		['a line one code point longer', (r: Rendering) => { r.texts[1] = '那个小伙仔说'; }],
		['a line one code point shorter', (r: Rendering) => { r.texts[0] = '你快跟着我两年'; }],
	])('are refused with a spoken-line rendering of %s', (_, spoil) => {
		const t = timings();
		spoil(t.source.scripts!.Hans as Rendering);
		expect(() => validateV3(t)).toThrow('Invalid learnsub: source script');
	});
	it('are refused with a spoken-line rendering that is not renderings by Han script', () => {
		for (const scripts of [[], { Hans: { texts: 'x' } }, { Latn: { texts: ['你快跟着我两年了', '那个𡃁仔说'] } }]) {
			const t = timings();
			(t.source as { scripts: unknown }).scripts = scripts;
			expect(() => validateV3(t), JSON.stringify(scripts)).toThrow('Invalid learnsub: source script');
		}
	});
	it('accept a rendering line as long in code points, whatever its length in UTF-16', () => {
		const t = timings();
		t.source.scripts!.Hans.texts[1] = '那个小仔说'; // 5 code points and 5 UTF-16 units, beside the stored 5 and 6
		expect(() => validateV3(t)).not.toThrow();
	});
	it('are refused with a script that is not Hans or Hant', () => {
		const source = timings(), translation = timings();
		(source.source as { script: unknown }).script = 'hant';
		(translation.translations[0] as { script: unknown }).script = 'Latn';
		expect(() => validateV3(source)).toThrow('Invalid learnsub: script');
		expect(() => validateV3(translation)).toThrow('Invalid learnsub: script');
	});
});
