import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { assembleTimings, splitTimings } from './layers';
import { validateV3, type Cue, type TimingUnit, type Timings, type Translation } from './v3';
import fixture from '../render/fixtures/B_kaworu.texts.timings.json';

const kaworu = () => structuredClone(fixture) as unknown as Timings;
const unit = (src: TimingUnit['src'], more: Partial<TimingUnit> = {}): TimingUnit =>
	({ start: 1, end: 2, src, tr: src.length ? [[0, [0, 3]]] : [], influence: null, ...more });
const translation = (units: TimingUnit[], more: Partial<Translation> = {}): Translation =>
	({ kind: 'subtitles', language: 'en', cues: [[1000, 2000, 'b']], texts: ['Cat'], units, ...more });
const timings = (translations: Translation[], more: Partial<Timings> = {}): Timings => ({
	format: 'learnsub-timings', version: 3, lang: 'ja', source: { cues: [[1000, 2000, 'a'], [2000, 3000, 'b']], texts: ['猫です', '犬'] },
	translations, ...more,
});
const roundTrips = (t: Timings) => {
	const before = structuredClone(t);
	validateV3(t);
	expect(assembleTimings(splitTimings(t))).toStrictEqual(before);
	// Layers are stored as JSON.
	expect(assembleTimings(JSON.parse(JSON.stringify(splitTimings(t))))).toStrictEqual(before);
	expect(t).toStrictEqual(before);
};
const cat: TimingUnit['src'][number] = [0, [0, 1], 1, 1.5], desu: TimingUnit['src'][number] = [0, [1, 3], 1.5, 2];

/** The fixture with a gloss over the same words, each in a unit of its own. */
const twoTranslations = () => {
	const t = kaworu(), [first] = t.translations;
	t.translations.push({
		...structuredClone(first), kind: 'gloss', language: 'en',
		units: first.units.flatMap(u => u.src.map(w => unit([w], { start: u.start, end: u.end }))),
	});
	return t;
};

describe('round trip', () => {
	it('round-trips exactly', () => {
		roundTrips(kaworu());
		roundTrips(twoTranslations());
		// a word with no runs and no times
		roundTrips(timings([translation([unit([[0, [], null, null]], { influence: [[0.5]] })])]));
		// one word with a reading, another without
		roundTrips(timings([translation([unit([cat, desu], { read: [['ねこ', 'neko'], ['', '']] })])]));
		// half a reading is a reading
		roundTrips(timings([translation([unit([cat, desu], { read: [['', 'neko'], ['です', '']] })])]));
	});
	it('keeps the top-level optional fields, zero included', () => {
		roundTrips(timings([translation([unit([cat])])], { audioTrack: 2, subtitleOffsetSeconds: -0.124 }));
		roundTrips(timings([translation([unit([cat])])], { audioTrack: 0, subtitleOffsetSeconds: 0 }));
	});
	it('keeps a unit with no words, and each translation in its place with its own cues', () => {
		roundTrips(timings([
			translation([unit([]), unit([cat])]),
			translation([unit([desu]), unit([cat], { start: 5, end: 6, influence: [[1]] })],
				{ kind: 'gloss', cues: [[1, 2, 'x'], [3, 4, 'y']], texts: ['Cat', 'Dog'] }),
			translation([unit([cat, desu])], { kind: 'gloss', language: 'fr' }),
		]));
	});
	it('keeps readings that two translations agree on', () => {
		const read = { read: [['ねこ', 'neko']] as [string, string][] };
		roundTrips(timings([translation([unit([cat], read)]), translation([unit([cat, desu], { read: [['ねこ', 'neko'], ['', '']] })], { kind: 'gloss' })]));
	});
	it('keeps signs, on the source layer', () => {
		const signs = { en: [[1000, 2000, 'EXIT'], [1500, 1500, 'B2']] as Cue[], fr: [[3000, 4000, 'SORTIE']] as Cue[] };
		const t = timings([translation([unit([cat])]), translation([unit([cat])], { language: 'fr' })], { signs });
		roundTrips(t);
		const { source, translations } = splitTimings(t);
		expect(source.signs).toStrictEqual(signs);
		expect(translations.map(tr => 'signs' in tr)).toEqual([false, false]);
		roundTrips(timings([translation([unit([cat])])], { signs: { en: [] } }));
	});
	it('takes the two optional fields out of the layers and returns them beside', () => {
		const s = splitTimings(timings([translation([unit([cat])])], { audioTrack: 0, subtitleOffsetSeconds: 1.5 }));
		expect(s).toMatchObject({ lang: 'ja', audioTrack: 0, subtitleOffsetSeconds: 1.5 });
		expect(JSON.stringify([s.source, s.translations])).not.toMatch(/audioTrack|subtitleOffsetSeconds/);
		expect(Object.keys(splitTimings(timings([translation([unit([cat])])]))).sort()).toEqual(['lang', 'source', 'translations']);
	});
});

describe('layers', () => {
	it('keeps each word once', () => {
		const t = twoTranslations(), count = new Set(t.translations[0].units.flatMap(u => u.src.map(w => JSON.stringify(w)))).size;
		const { source, translations } = splitTimings(t);
		expect(source.words).toHaveLength(count);
		for (const u of translations[1].units) expect(u.src.every(i => Number.isInteger(i) && i >= 0 && i < count)).toBe(true);
	});
	it('orders words by first appearance across translations', () => {
		const a: TimingUnit['src'][number] = [1, [0, 1], 2, 3];
		const { source, translations } = splitTimings(timings([translation([unit([desu, cat])]), translation([unit([a, cat, desu])], { kind: 'gloss' })]));
		expect(source.words.map(w => [w.cue, w.runs, w.start, w.end])).toEqual([desu, cat, a]);
		expect(translations.map(t => t.units[0].src)).toEqual([[0, 1], [2, 1, 0]]);
	});
	it('writes the shapes the layers are stored in', () => {
		const { source, translations: [tr] } = splitTimings(timings([translation([unit([cat, desu], { read: [['ねこ', 'neko'], ['', '']], influence: [[1, 0]] })])]));
		expect(source).toStrictEqual({
			format: 'learnsub-source', version: 5, lang: 'ja', cues: [[1000, 2000, 'a'], [2000, 3000, 'b']], shifts: [0, 0], texts: ['猫です', '犬'],
			words: [{ cue: 0, runs: [0, 1], start: 1, end: 1.5, read: ['ねこ', 'neko'] }, { cue: 0, runs: [1, 3], start: 1.5, end: 2 }],
		});
		expect(tr).toStrictEqual({
			format: 'learnsub-translation', version: 5, kind: 'subtitles', language: 'en', cues: [[1000, 2000, 'b']], texts: ['Cat'],
			units: [{ start: 1, end: 2, src: [0, 1], tr: [[0, [0, 3]]], influence: [[1, 0]] }],
		});
	});
	it('matches the fixtures Python is held to', () => {
		const shared = (name: string) => JSON.parse(readFileSync(new URL(`../render/fixtures/${name}`, import.meta.url), 'utf8'));
		const { source, translations } = splitTimings(kaworu());
		expect({ source, translations }).toStrictEqual(shared('B_kaworu.layers.json'));
		const mixed = shared('layers-mixed.json'), split = splitTimings(mixed.timings);
		expect({ source: split.source, translations: split.translations }).toStrictEqual(mixed.layers);
	});
	it('assembles subtitles added to a stored source, as the pipeline wrote them (test_addition.py)', () => {
		const { source, translation } = JSON.parse(readFileSync(new URL('../render/fixtures/layers-added-subtitles.json', import.meta.url), 'utf8'));
		const t = assembleTimings({ lang: source.lang, source, translations: [translation] });
		expect(t.translations[0]).toMatchObject({ kind: 'subtitles', language: 'de', texts: ['Guten Tag'] });
		expect(t.translations[0]).not.toHaveProperty('provenance');
		expect(t.translations[0].units[0].src.map((w) => w[0])).toEqual(source.words.map((w: { cue: number }) => w.cue));
		roundTrips(t);
	});
	it('reaches dedupe, readings and words without runs in the mixed fixture', () => {
		const { timings: t, layers } = JSON.parse(readFileSync(new URL('../render/fixtures/layers-mixed.json', import.meta.url), 'utf8'));
		roundTrips(t);
		const reads = layers.source.words.map((w: { read?: string[] }) => w.read).filter(Boolean);
		expect(t.translations).toHaveLength(2);
		expect(reads).toContainEqual(['', 'inu']);
		expect(reads).toContainEqual(['とり', '']);
		expect(layers.source.words.filter((w: { runs: number[] }) => !w.runs.length).length).toBeGreaterThan(1);
		expect(layers.source.words.filter((w: { cue: number; runs: number[]; start: number | null; read?: string[] }) => w.cue === 1 && !w.runs.length && w.start === null).map((w: { read?: string[] }) => w.read)).toEqual([['か', 'ka'], ['き', 'ki']]);
		expect(layers.source.words.length).toBeLessThan(t.translations.flatMap((tr: Translation) => tr.units.flatMap(u => u.src)).length);
	});
	it('makes no use of a source\'s shifts or a word\'s core', () => {
		const layers = splitTimings(timings([translation([unit([cat, desu], { read: [['ねこ', 'neko'], ['', '']] }), unit([[1, [], 2, 3]])])]));
		const before = assembleTimings(layers);
		// A core may be stored on any word, one without runs included.
		layers.source = { ...layers.source, shifts: [1.5, -0.25], words: layers.source.words.map((w, i) => ({ ...w, ...(i !== 1 && { core: '猫' }) })) };
		expect(layers.source.words.filter(w => w.core).map(w => w.runs)).toEqual([[0, 1], []]);
		expect(assembleTimings(layers)).toStrictEqual(before);
	});
	it('gathers one set of signs a language, the source layer\'s first, then translations\' in their order', () => {
		const layers = splitTimings(timings([translation([unit([cat])]), translation([unit([cat])], { kind: 'gloss' }), translation([unit([cat])], { language: 'fr' })]));
		const sign = (text: string): Cue[] => [[1000, 2000, text]];
		expect(assembleTimings(layers)).not.toHaveProperty('signs');
		layers.source.signs = { en: sign('source en') };
		layers.translations[0].signs = { en: sign('subtitles en'), fr: sign('subtitles fr') };
		layers.translations[2].signs = { fr: sign('fr fr'), de: sign('fr de') };
		expect(assembleTimings(layers).signs).toStrictEqual({ en: sign('source en'), fr: sign('subtitles fr'), de: sign('fr de') });
		delete layers.source.signs;
		expect(assembleTimings(layers).signs).toStrictEqual({ en: sign('subtitles en'), fr: sign('subtitles fr'), de: sign('fr de') });
	});
	it('assembles the stored fixtures, which have no signs, with no signs', () => {
		const shared = (name: string) => JSON.parse(readFileSync(new URL(`../render/fixtures/${name}`, import.meta.url), 'utf8'));
		for (const name of ['B_kaworu.layers.json', 'layers-mixed.json', 'layers-second-script.json']) {
			const stored = shared(name), { source, translations } = stored.layers ?? stored;
			expect(assembleTimings({ lang: source.lang, source, translations }), name).not.toHaveProperty('signs');
		}
	});
	it('keeps a unit\'s groups on its translation layer', () => {
		const t = timings([translation([unit([cat, desu], { influence: [[1, 0]], groups: [[[0, 1], [0]]] }), unit([cat])])]);
		roundTrips(t);
		const layers = splitTimings(t);
		expect(layers.translations[0].units.map(u => u.groups)).toEqual([[[[0, 1], [0]]], undefined]);
		expect(assembleTimings(layers).translations[0].units.map(u => u.groups)).toEqual([[[[0, 1], [0]]], undefined]);
		expect(assembleTimings(layers).translations[0].units[1]).not.toHaveProperty('groups');
	});
	it('keeps a unit\'s glosses on its translation layer, and its second script\'s', () => {
		const t = timings([translation([unit([cat, desu], { glosses: ['мачка', ''] }), unit([cat])], {
			language: 'sr', texts: ['Мач'], scripts: { Latn: { texts: ['Mač'], tr: [[[0, [0, 3]]], [[0, [0, 3]]]], glosses: [['mačka', ''], null] } },
		})]);
		roundTrips(t);
		const layers = splitTimings(t);
		expect(layers.translations[0].units.map(u => u.glosses)).toEqual([['мачка', ''], undefined]);
		expect(assembleTimings(layers).translations[0].units[1]).not.toHaveProperty('glosses');
		expect(assembleTimings(layers).translations[0].scripts!.Latn.glosses).toEqual([['mačka', ''], null]);
	});
	it('assembles layers that record a Han script and carry the other as a rendering', () => {
		// A Chinese film with Chinese subtitles, as the pipeline writes it (the design's "Layers"): each layer says the
		// script its text is in, and carries the other script's rendering. 汉语 "Chinese (the language)" is 漢語 in
		// traditional, 说汉语 "speaks Chinese" is 說漢語: the same lengths, so the rendering's `tr` is the stored `tr`.
		const layers = splitTimings(timings([translation([unit([[0, [0, 2], 1, 2]])], {
			language: 'zh', texts: ['说汉语'], scripts: { Hant: { texts: ['說漢語'], tr: [[[0, [0, 3]]]] } },
		})], { lang: 'zh', source: { cues: [[1000, 2000, 'a']], texts: ['汉语'] } }));
		const source = { ...layers.source, script: 'Hans', scripts: { Hant: { texts: ['漢語'] } } };
		const zh = { ...layers.translations[0], script: 'Hans' };
		// Layers are stored as JSON.
		const t = assembleTimings(JSON.parse(JSON.stringify({ lang: 'zh', source, translations: [zh] })));
		expect(() => validateV3(t)).not.toThrow();
		// The site carries both fields: each layer's `script`, and the source's rendering beside the translation's, so
		// the reader can show a line in either script; splitting gives the same layers back.
		expect(t.source).toStrictEqual({ cues: [[1000, 2000, 'a']], texts: ['汉语'], script: 'Hans', scripts: { Hant: { texts: ['漢語'] } } });
		expect(t.translations[0].script).toBe('Hans');
		expect(t.translations[0]).toMatchObject({ language: 'zh', texts: ['说汉语'], scripts: { Hant: { texts: ['說漢語'], tr: [[[0, [0, 3]]]] } } });
		expect(splitTimings(t)).toEqual(JSON.parse(JSON.stringify({ ...layers, source, translations: [zh] })));
	});
	it('keeps a gloss\'s region on its layer, and leaves it out of a translation without one', () => {
		const t = timings([translation([unit([cat])]), translation([unit([cat])], { kind: 'gloss', language: 'zh' }),
			translation([unit([cat])], { kind: 'gloss', language: 'zh', region: 'TW' })]);
		roundTrips(t);
		const layers = splitTimings(t);
		expect(layers.translations.map(l => [l.kind, l.language, l.region])).toEqual([['subtitles', 'en', undefined], ['gloss', 'zh', undefined], ['gloss', 'zh', 'TW']]);
		expect(layers.translations[1]).not.toHaveProperty('region');
		// Layers are stored as JSON, and assemble into the learnsub that splits into them.
		const stored = JSON.parse(JSON.stringify(layers));
		expect(splitTimings(assembleTimings(stored))).toStrictEqual(stored);
		expect(assembleTimings(stored).translations[1]).not.toHaveProperty('region');
	});
	it('accepts the language und', () => {
		roundTrips(timings([translation([unit([cat])], { language: 'und' })]));
	});
	it('never writes a blank reading, and refuses one when assembling', () => {
		const layers = splitTimings(timings([translation([unit([cat, desu], { read: [['ねこ', 'neko'], ['', '']] })])]));
		expect(layers.source.words.map(w => 'read' in w)).toEqual([true, false]);
		layers.source.words[1].read = ['', ''];
		expect(() => assembleTimings(layers)).toThrow(/blank reading/);
	});
});

describe('a learnsub that does not fit', () => {
	const gloss = { kind: 'gloss' } as const;
	it('refuses what validation refuses, before anything can be dropped', () => {
		const broken = (u: unknown) => timings([translation([u as TimingUnit])]);
		expect(() => splitTimings(broken(unit([cat], { read: null as unknown as undefined })))).toThrow(/Invalid learnsub/);
		expect(() => splitTimings(broken(unit([cat, desu], { read: [['a', 'b'], null] as unknown as [string, string][] })))).toThrow(/Invalid learnsub/);
		expect(() => splitTimings(broken(unit([[0, [0, 1], 1, 1.5, 9] as unknown as typeof cat])))).toThrow(/Invalid learnsub/);
		expect(() => splitTimings(broken(unit([[0, [0, 1], 1] as unknown as typeof cat])))).toThrow(/Invalid learnsub/);
	});
	it('throws when two translations time a word differently', () => {
		expect(() => splitTimings(timings([translation([unit([cat])]), translation([unit([[0, [0, 1], 1, 1.6]])], gloss)]))).toThrow(/times/);
		expect(() => splitTimings(timings([translation([unit([cat])]), translation([unit([[0, [0, 1], null, null]])], gloss)]))).toThrow(/times/);
	});
	it('keeps apart words with no runs, which nothing says are the same', () => {
		roundTrips(timings([translation([unit([[0, [], 1, 2]])]), translation([unit([[0, [], 3, 4], [0, [], 1, 2]])], gloss)]));
	});
	it('keeps apart unplaced words with different readings', () => {
		const lost: typeof cat = [0, [], null, null], read = { read: [['か', 'ka'], ['き', 'ki']] as [string, string][] };
		const t = timings([translation([unit([lost, lost], read)])]);
		roundTrips(t);
		expect(splitTimings(t).source.words).toStrictEqual([
			{ cue: 0, runs: [], start: null, end: null, read: ['か', 'ka'] }, { cue: 0, runs: [], start: null, end: null, read: ['き', 'ki'] }]);
		const reads = (...units: TimingUnit[]) => splitTimings(timings([translation(units)])).source.words.map(w => w.read);
		expect(reads(unit([lost], { read: [['か', 'ka']] }), unit([lost]))).toEqual([['か', 'ka'], undefined]);
		roundTrips(timings([translation([unit([lost], { read: [['か', 'ka']] }), unit([lost])])]));
	});
	it('stores an unplaced word once when its reading agrees, a blank reading and none being the same', () => {
		const lost: typeof cat = [0, [], null, null], read = { read: [['か', 'ka']] as [string, string][] };
		const same = timings([translation([unit([lost], read)]), translation([unit([lost], read)], gloss)]);
		roundTrips(same);
		expect(splitTimings(same).source.words).toHaveLength(1);
		const blankAndNone = timings([translation([unit([cat, lost], { read: [['ねこ', 'neko'], ['', '']] })]), translation([unit([lost])], gloss)]);
		roundTrips(blankAndNone);
		expect(splitTimings(blankAndNone).source.words).toHaveLength(2);
	});
	it('keeps two timings of a place within one translation, which lose nothing', () => {
		roundTrips(timings([translation([unit([[0, [0, 1], 1, 2]]), unit([[0, [0, 1], 3, 4]])])]));
	});
	it('throws on a word given different readings', () => {
		const read = (r: [string, string]) => ({ read: [r] });
		expect(() => splitTimings(timings([translation([unit([cat], read(['ねこ', 'neko']))]), translation([unit([cat], read(['ネコ', 'neko']))], gloss)]))).toThrow(/reading/);
		// within one translation too
		expect(() => splitTimings(timings([translation([unit([cat], read(['ねこ', 'neko'])), unit([cat], read(['ネコ', 'neko']))])]))).toThrow(/reading/);
	});
	it('throws when one translation has a reading for a word and another has none', () => {
		const read = { read: [['ねこ', 'neko']] as [string, string][] };
		expect(() => splitTimings(timings([translation([unit([cat], read)]), translation([unit([cat])], gloss)]))).toThrow(/reading/);
		expect(() => splitTimings(timings([translation([unit([cat])]), translation([unit([cat], read)], gloss)]))).toThrow(/reading/);
		expect(() => splitTimings(timings([translation([unit([cat, desu], { read: [['ねこ', 'neko'], ['', '']] })]), translation([unit([desu], { read: [['です', 'desu']] })], gloss)]))).toThrow(/reading/);
	});
	it('throws on a unit whose read is all empty', () => {
		expect(() => splitTimings(timings([translation([unit([cat, desu], { read: [['', ''], ['', '']] })])]))).toThrow(/empty/);
		expect(() => splitTimings(timings([translation([unit([], { read: [] })])]))).toThrow(/empty/);
	});
	it('throws on a read that does not line up with its words', () => {
		expect(() => splitTimings(timings([translation([unit([cat, desu], { read: [['ねこ', 'neko']] })])]))).toThrow(/read/);
	});
	it('throws on null or missing texts', () => {
		const t = (source: Timings['source']) => timings([translation([unit([cat])])], { source });
		expect(() => splitTimings(t({ cues: [[1000, 2000, 'a']] }))).toThrow(/texts/);
		expect(() => splitTimings(t({ cues: [[1000, 2000, 'a']], texts: [null] }))).toThrow(/texts/);
		expect(() => splitTimings(timings([translation([unit([cat])], { texts: undefined })]))).toThrow(/texts/);
		expect(() => splitTimings(timings([translation([unit([cat])], { texts: [null] })]))).toThrow(/texts/);
		expect(() => splitTimings(t({ cues: [[1000, 2000, 'a'], [3000, 4000, 'b']], texts: ['猫'] }))).toThrow(/texts/);
	});
	it('throws on a field the layers have no place for', () => {
		const t = timings([translation([unit([cat])])]);
		expect(() => splitTimings({ ...t, extra: 1 } as Timings)).toThrow(/extra/);
		expect(() => splitTimings({ ...t, source: { ...t.source, extra: 1 } } as Timings)).toThrow(/extra/);
		expect(() => splitTimings({ ...t, translations: [{ ...t.translations[0], extra: 1 }] } as unknown as Timings)).toThrow(/extra/);
		// The pipeline's export says a translation's provenance, which repeats its kind: a layer has no place for it.
		expect(() => splitTimings({ ...t, translations: [{ ...t.translations[0], provenance: 'provided' }] } as unknown as Timings)).toThrow(/provenance/);
		expect(() => splitTimings({ ...t, version: 2 } as unknown as Timings)).toThrow(/version/);
	});
});
