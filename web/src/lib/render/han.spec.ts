/** A Chinese film whose layers record their script (layers-han.json, what stage 1's pipeline writes): a traditional
 * spoken line with its simplified rendering, a simplified Chinese gloss with its traditional one, a Serbian gloss. */
import { describe, expect, it } from 'vitest';
import fixture from './fixtures/layers-han.json' with { type: 'json' };
import taiwan from './fixtures/layers-taiwan.json' with { type: 'json' };
import { assembleTimings, splitTimings, type Layers } from '../learnsub/layers';
import { validateV3, type Timings } from '../learnsub/v3';
import { rebuild } from './rebuild';
import { DEFAULT_THEME, hasScript, inScript, parseLearnsub, type Unit } from './learnsub';
import { Fault } from '../fault';
import { render } from 'svelte/server';
import Subtitles from './Subtitles.svelte';
import { pausedPlan } from './study-view';
import { DEFAULT_LIMITS } from './pagination';
import { sideScript } from './han-script';
import { learnsubAss } from './build';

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

const units = (t: Timings = timings(), selection = 0) => rebuild(t, selection).learnsub.units;
const surfaces = (us: Unit[], side: 'src_words' | 'tr_words') => us.map((u) => u[side].map((w) => w.surface));
const glosses = (us: Unit[]) => us.map((u) => u.src_words.map((w) => w.gloss));

describe('the drawn words', () => {
	it('give each spoken word its form in the spoken line\'s rendering, placed by code points', () => {
		const [first, second] = units();
		expect(first.src_words.map((w) => w.scripts)).toEqual(['你', '快', '跟着', '我', '两年', '了'].map((s) => ({ Hans: { surface: s, core: s } })));
		// 𡃁 is one code point and two UTF-16 units: the word after it is still 说 "said"
		expect(second.src_words.map((w) => [w.surface, w.scripts!.Hans.surface])).toEqual([['那個', '那个'], ['𡃁仔', '𡃁仔'], ['說', '说']]);
	});
	it('carry the scripts the layers record', () => {
		const { learnsub } = rebuild(timings(), 0);
		expect(learnsub.sourceScript).toBe('Hant');
		expect(learnsub.translations.map((x) => x.script)).toEqual(['Hans', undefined]);
	});
	it('of a learnsub made before stage 1 have no forms and no scripts', () => {
		const { learnsub } = rebuild(before(), 0);
		expect(learnsub).not.toHaveProperty('sourceScript');
		expect(learnsub.translations[0]).not.toHaveProperty('script');
		expect(learnsub.units.some((u) => [...u.src_words, ...u.tr_words].some((w) => 'scripts' in w || 'glosses' in w))).toBe(false);
	});
});

describe('inScript', () => {
	it('reads the spoken line, the translation and the glosses under the spoken words in the script asked for', () => {
		const hans = inScript(units(), ['Hans']), hant = inScript(units(), ['Hant']);
		expect(surfaces(hans, 'src_words')).toEqual([['你', '快', '跟着', '我', '两年', '了'], ['那个', '𡃁仔', '说']]);
		expect(surfaces(hans, 'tr_words')).toEqual([['你', '跟着', '我', '快', '两年', '了'], ['那个', '小伙子', '说']]);
		expect(surfaces(hant, 'src_words')).toEqual([['你', '快', '跟著', '我', '兩年', '了'], ['那個', '𡃁仔', '說']]);
		expect(surfaces(hant, 'tr_words')).toEqual([['你', '跟著', '我', '快', '兩年', '了'], ['那個', '小夥子', '說']]);
		expect(glosses(hant)).toEqual([['你', '快要', '跟著', '我', '兩年', '了'], ['那個', '小夥子', '說']]);
	});
	it('reads the spoken words in the spoken line\'s script, and the glosses under them and the translation in the reader\'s', () => {
		const spokenHant = inScript(units(), ['Hans'], ['Hant']);
		expect(surfaces(spokenHant, 'src_words')).toEqual([['你', '快', '跟著', '我', '兩年', '了'], ['那個', '𡃁仔', '說']]);
		expect(glosses(spokenHant)).toEqual([['你', '快要', '跟着', '我', '两年', '了'], ['那个', '小伙子', '说']]);
		expect(surfaces(spokenHant, 'tr_words')).toEqual([['你', '跟着', '我', '快', '两年', '了'], ['那个', '小伙子', '说']]);
		const spokenHans = inScript(units(), ['Hant'], ['Hans']);
		expect(surfaces(spokenHans, 'src_words')).toEqual([['你', '快', '跟着', '我', '两年', '了'], ['那个', '𡃁仔', '说']]);
		expect(glosses(spokenHans)).toEqual([['你', '快要', '跟著', '我', '兩年', '了'], ['那個', '小夥子', '說']]);
		expect(surfaces(spokenHans, 'tr_words')).toEqual([['你', '跟著', '我', '快', '兩年', '了'], ['那個', '小夥子', '說']]);
	});
	it('reads with one list as with that list for both', () => {
		for (const read of [['Hans'], ['Hant'], ['Latn', 'Hant'], []]) expect(inScript(units(), read)).toEqual(inScript(units(), read, read));
		expect(surfaces(inScript(units(), ['Hans']), 'src_words')).toEqual([['你', '快', '跟着', '我', '两年', '了'], ['那个', '𡃁仔', '说']]);
	});
	it('reads a Serbian translation of a Chinese film by each side\'s own script', () => {
		const shown = inScript(units(timings(), 1), ['Latn', 'Hans']);
		expect(surfaces(shown, 'src_words')).toEqual([['你', '快', '跟着', '我', '两年', '了'], ['那个', '𡃁仔', '说']]);
		expect(surfaces(shown, 'tr_words')).toEqual([['Prati', 'me', 'skoro', 'dve', 'godine.'], ['Taj', 'momak', 'kaže.']]);
		expect(glosses(shown)).toEqual([['ti', 'skoro', 'prati', 'mene', 'dve godine', undefined], ['taj', 'momak', 'kaže']]);
		expect(surfaces(inScript(units(timings(), 1), ['Hant']), 'tr_words')[0][0]).toBe('Прати');
	});
	it('returns what it was given for no script, a script nothing has, and units without forms', () => {
		const stored = units(), old = units(before());
		expect(inScript(stored, [])).toBe(stored);
		expect(inScript(stored, ['Grek'])).toBe(stored);
		expect(inScript(old, ['Hans'])).toBe(old);
		expect(inScript(old, ['Hans'], ['Hant'])).toBe(old);
		expect(inScript(stored, ['Grek'], [])).toBe(stored);
	});
	it('is told by hasScript of a rendering only the spoken words have', () => {
		expect(hasScript(units(timings(), 1), 'Hans')).toBe(true);
		expect(hasScript(units(timings(), 1), 'Hant')).toBe(false);
		expect(hasScript(units(before(), 1), 'Hans')).toBe(false);
	});
});

describe('a drawn learnsub from a cowatch peer', () => {
	const sent = (t: Timings = timings()) => JSON.parse(JSON.stringify(rebuild(t, 0).learnsub));
	const code = (x: unknown) => { try { parseLearnsub(x); return null; } catch (e) { return (e as Fault).code; } };
	it('keeps the stored scripts and the spoken words\' forms', () => {
		const parsed = parseLearnsub(sent());
		expect(parsed.sourceScript).toBe('Hant');
		expect(parsed.translations.map((x) => x.script)).toEqual(['Hans', undefined]);
		expect(surfaces(inScript(parsed.translations[0].units, ['Hans']), 'src_words')[0]).toEqual(['你', '快', '跟着', '我', '两年', '了']);
	});
	it('from a host on an older build is drawn as written', () => {
		const parsed = parseLearnsub(sent(before()));
		expect(parsed).not.toHaveProperty('sourceScript');
		expect(inScript(parsed.translations[0].units, ['Hans'])).toBe(parsed.translations[0].units);
	});
	it.each([['Latn'], ['hant'], [7]])('refuses a stored script %s', (bad) => {
		expect(code({ ...sent(), sourceScript: bad })).toBe('learnsub.script');
		const learnsub = sent();
		learnsub.translations[0].script = bad;
		expect(code(learnsub)).toBe('learnsub.script');
	});
	it.each([['a list', []], ['text', '跟着'], ['a form without its core', { Hans: { surface: '跟着' } }], ['a form that is nothing', { Hans: null }]])(
		'refuses spoken-word forms that are %s', (_, forms) => {
			const learnsub = sent();
			learnsub.translations[0].units[0].src_words[2].scripts = forms;
			expect(code(learnsub)).toBe('learnsub.words');
		});
});

/** The same film with a second Chinese gloss, in Taiwan's words (layers-taiwan.json): stored in traditional, with its
 * simplified rendering. Its wording is the first's, as a fixture of structure. */
describe('layers with a gloss in Taiwan\'s words beside the mainland one', () => {
	const taiwanLayers = () => structuredClone({ lang: 'zh', ...taiwan.layers }) as unknown as Layers;
	const taiwanTimings = () => assembleTimings(taiwanLayers());
	it('assemble into a learnsub with two Chinese glosses, which passes validation, and split back into the same layers', () => {
		const t = taiwanTimings();
		expect(() => validateV3(t)).not.toThrow();
		expect(t.translations.map((x) => [x.kind, x.language, x.region, x.script])).toEqual(
			[['gloss', 'zh', undefined, 'Hans'], ['gloss', 'zh', 'TW', 'Hant'], ['gloss', 'sr', undefined, undefined]]);
		expect(t.translations[0]).not.toHaveProperty('region');
		expect(splitTimings(t)).toStrictEqual(taiwanLayers());
	});
	it('are drawn with each translation\'s region, and read in simplified where asked', () => {
		const { learnsub } = rebuild(taiwanTimings(), 1);
		expect(learnsub.translations.map((x) => [x.kind, x.language, x.region])).toEqual([['gloss', 'zh', undefined], ['gloss', 'zh', 'TW'], ['gloss', 'sr', undefined]]);
		expect(learnsub.translations[0]).not.toHaveProperty('region');
		expect(surfaces(learnsub.units, 'tr_words')).toEqual([['你', '跟著', '我', '快', '兩年', '了'], ['那個', '小夥子', '說']]);
		const hans = inScript(learnsub.units, ['Hans']);
		expect(surfaces(hans, 'tr_words')).toEqual([['你', '跟着', '我', '快', '两年', '了'], ['那个', '小伙子', '说']]);
		expect(glosses(hans)).toEqual([['你', '快要', '跟着', '我', '两年', '了'], ['那个', '小伙子', '说']]);
	});
	it('reach a cowatch peer with the region', () => {
		const parsed = parseLearnsub(JSON.parse(JSON.stringify(rebuild(taiwanTimings(), 1).learnsub)));
		expect(parsed.translations.map((x) => [x.language, x.region, x.script])).toEqual([['zh', undefined, 'Hans'], ['zh', 'TW', 'Hant'], ['sr', undefined, undefined]]);
		expect(parsed.translations[0]).not.toHaveProperty('region');
	});
});

describe('the study look while paused', () => {
	/** The paused page at 1.5 s, drawn as the player draws it for a viewer who reads in `read` and draws the spoken line
	 * in `spoken`. */
	const drawn = (read: string[], spoken = read) => {
		const us = inScript(units(), read, spoken);
		return render(Subtitles, { props: { blocks: pausedPlan(us, DEFAULT_THEME, 'zh', DEFAULT_LIMITS), time: 1.5, theme: DEFAULT_THEME, lang: 'zh', trLang: 'zh',
			srcScript: sideScript(us, 'src_words', 'zh', 'Hant', spoken), trScript: sideScript(us, 'tr_words', 'zh', 'Hans', read), study: true, stilled: true } }).body;
	};
	const lines = (html: string) => [...html.matchAll(/<div class="ln[^"]*" lang="([^"]*)"/g)].map((m) => m[1]);
	const glossed = (html: string) => [...html.matchAll(/<span class="gl[^"]*" lang="([^"]*)"[^>]*>([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`).slice(0, 6);
	it('draws each Chinese line as written, tagged by its own script, for a viewer with no preference', () => {
		expect(lines(drawn([]))).toEqual(['zh-Hant', 'zh-Hans']);
		expect(glossed(drawn([]))).toEqual(['你', '快要', '跟着', '我', '两年', '了'].map((g) => `zh-Hans ${g}`));
	});
	it('re-reads the spoken line, the translation and the glosses together when the script is switched', () => {
		expect(lines(drawn(['Hant']))).toEqual(['zh-Hant', 'zh-Hant']);
		expect(glossed(drawn(['Hant']))).toEqual(['你', '快要', '跟著', '我', '兩年', '了'].map((g) => `zh-Hant ${g}`));
		expect(lines(drawn(['Hans']))).toEqual(['zh-Hans', 'zh-Hans']);
	});
	it('draws the spoken line in its own script, and the translation and the glosses in the reader\'s', () => {
		// 跟著/跟着 "following": the spoken line alone is drawn in the script the reader's is not
		expect(drawn(['Hans'], ['Hant'])).toContain('跟著');
		expect(drawn(['Hant'], ['Hans'])).toContain('跟着');
		expect(lines(drawn(['Hans'], ['Hant']))).toEqual(['zh-Hant', 'zh-Hans']);
		expect(glossed(drawn(['Hans'], ['Hant']))).toEqual(['你', '快要', '跟着', '我', '两年', '了'].map((g) => `zh-Hans ${g}`));
		expect(lines(drawn(['Hant'], ['Hans']))).toEqual(['zh-Hans', 'zh-Hant']);
		expect(glossed(drawn(['Hant'], ['Hans']))).toEqual(['你', '快要', '跟著', '我', '兩年', '了'].map((g) => `zh-Hant ${g}`));
	});
});

describe('the .ass file', () => {
	const styles = (read: string[], spoken = read) => learnsubAss(timings(), DEFAULT_THEME, 0, read, spoken).ass.split('\n').filter((l) => l.startsWith('Style:')).map((l) => l.split(',').slice(0, 2).join(','));
	it('names the font of the script drawn on each side', () => {
		expect(styles([])).toEqual(['Style: SRC,Noto Sans CJK TC', 'Style: TR,Noto Sans CJK SC']);
		expect(styles(['Hans'])).toEqual(['Style: SRC,Noto Sans CJK SC', 'Style: TR,Noto Sans CJK SC']);
		expect(styles(['Hant'])).toEqual(['Style: SRC,Noto Sans CJK TC', 'Style: TR,Noto Sans CJK TC']);
		expect(styles(['Hans'], ['Hant'])).toEqual(['Style: SRC,Noto Sans CJK TC', 'Style: TR,Noto Sans CJK SC']);
		expect(styles(['Hant'], ['Hans'])).toEqual(['Style: SRC,Noto Sans CJK SC', 'Style: TR,Noto Sans CJK TC']);
	});
	it('is written in the script read', () => {
		const hans = learnsubAss(timings(), DEFAULT_THEME, 0, ['Hans']).ass, hant = learnsubAss(timings(), DEFAULT_THEME, 0, ['Hant']).ass;
		expect(hans).toContain('跟着'); expect(hans).not.toContain('跟著');
		expect(hant).toContain('跟著'); expect(hant).not.toContain('跟着');
	});
	it('is written with the spoken line in its own script, as the player draws it', () => {
		const dialogue = (read: string[], spoken: string[]) => learnsubAss(timings(), DEFAULT_THEME, 0, read, spoken).ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
		const src = (ls: string[]) => ls.filter((l) => l.includes(',SRC,')).join('\n'), tr = (ls: string[]) => ls.filter((l) => l.includes(',TR,')).join('\n');
		const spokenHant = dialogue(['Hans'], ['Hant']);
		expect(src(spokenHant)).toContain('跟著'); expect(src(spokenHant)).not.toContain('跟着');
		expect(tr(spokenHant)).toContain('跟着'); expect(tr(spokenHant)).not.toContain('跟著');
		const spokenHans = dialogue(['Hant'], ['Hans']);
		expect(src(spokenHans)).toContain('跟着'); expect(src(spokenHans)).not.toContain('跟著');
		expect(tr(spokenHans)).toContain('跟著'); expect(tr(spokenHans)).not.toContain('跟着');
	});
});
