/** A learnsub as stored (format 5): a source layer plus one layer per translation, and back to today's v3 `Timings`.
 * The pipeline writes the layers (learnsubs/layers.py); assembling reads them, makes no use of a source's `shifts` or a
 * word's `core` (the player and the .ass export draw from unit and word times), checks only for a blank reading, and
 * otherwise trusts what it's given. splitTimings is test tooling: it makes the layers of a v3 learnsub, with shifts of 0,
 * validating its input first, and either gives layers that assemble back to the same JSON value (key order aside) or
 * throws. Assembling carries a Chinese layer's `script` and a source's `scripts` (its lines in the other Han script)
 * onto the learnsub, as it does a translation's `scripts`, and a gloss's `region`. The shared fixtures in
 * ../render/fixtures/layers-*.json are what it writes, and tests/test_layers.py holds the pipeline to them, except
 * layers-han.json and layers-taiwan.json. layers-han.json is the pipeline's own output (made with learnsubs/layers.py,
 * a Chinese film whose layers record their script and the lines in the other), which no Python test holds.
 * layers-taiwan.json is a fixture of structure, made from it by a script (not by the pipeline): its layers plus,
 * second, a gloss in Taiwan's words (`region` TW) with the first Chinese gloss's wording, stored in traditional (the
 * first's `scripts.Hant` lines and glosses, its cue ids the crc of those lines) and with its simplified rendering in
 * `scripts.Hans` as learnsubs/layers.py _han_script writes one (the first's own lines, each unit's `tr` as it is, its
 * glosses). */
import { validateV3, type Cue, type CueTrack, type HanScript, type SecondScript, type SourceTrack, type Timings, type TimingUnit, type TranslationKind } from './v3';

/** `core`: the word's core, stored only where the pipeline's rebuild would get it wrong from its text. */
export type SourceWord = { cue: number; runs: number[]; start: number | null; end: number | null; read?: [string, string]; core?: string };
/** `shifts` (s), one per line: where alignment found its speech, less the line's own time. `signs`, here and on a
 * supplied translation's layer: the film's signs put on that layer's timeline (Timings `signs`). `script` and `scripts`,
 * for Chinese: the Han script the lines are in, and the lines in the other (SourceTrack). */
export type SourceLayer = {
	format: 'learnsub-source'; version: 5; lang: string; cues: Cue[]; shifts: number[]; texts: string[]; words: SourceWord[]; signs?: Timings['signs'];
	script?: HanScript; scripts?: SourceTrack['scripts'];
};
export type TranslationUnit = Omit<TimingUnit, 'src' | 'read'> & { src: number[] };
export type TranslationLayer = {
	format: 'learnsub-translation'; version: 5; kind: TranslationKind; language: string;
	/** A gloss in the words of one of its language's regions (Translation `region`); left out where it has none. */
	region?: string;
	cues: Cue[]; texts: string[]; units: TranslationUnit[];
	/** A gloss's idiom lines (Translation `idioms`), each a unit's `idiom`, with their text (learnsubs/layers.py). */
	idioms?: { cues: Cue[]; texts: string[] };
	/** For Chinese, the Han script its text is in; `scripts` then holds the other (learnsubs/layers.py). */
	script?: HanScript;
	/** In its language's second script, where it has one and the text isn't in it already (learnsubs/layers.py). */
	scripts?: Record<string, SecondScript>;
	signs?: Timings['signs'];
};
/** The layers, and what a learnsub keeps outside them. */
export type Layers = { lang: string; audioTrack?: number; subtitleOffsetSeconds?: number; source: SourceLayer; translations: TranslationLayer[] };

function invalid(what: string): never { throw new Error(`Learnsub doesn't fit layers: ${what}.`); }
const NO_READING: [string, string] = ['', ''];
const blank = (r: [string, string]) => r[0] === '' && r[1] === '';

function known(x: object, fields: string[], what: string) {
	for (const k of Object.keys(x)) if (!fields.includes(k)) invalid(`${what} field ${k}`);
}
function texts({ texts }: CueTrack, what: string): string[] {
	if (!texts || texts.some(t => typeof t !== 'string')) invalid(`${what} texts`);
	return texts as string[];
}

export function splitTimings(t: Timings): Layers {
	validateV3(t);
	known(t, ['format', 'version', 'lang', 'audioTrack', 'subtitleOffsetSeconds', 'source', 'translations', 'signs'], 'learnsub');
	known(t.source, ['cues', 'texts', 'script', 'scripts'], 'source');
	const words: SourceWord[] = [], index = new Map<string, number>();
	const placedBy = new Map<string, number>(); // cue and runs -> the translation that first gave them times
	const word = ([cue, runs, start, end]: TimingUnit['src'][number], reading: [string, string], n: number) => {
		// A word's runs identify it. One without them isn't identified by place, so its reading is part of what it is.
		const key = JSON.stringify(runs.length ? [cue, runs, start, end] : [cue, runs, start, end, reading]), found = index.get(key);
		if (found !== undefined) {
			const had = words[found].read ?? NO_READING;
			if (had[0] !== reading[0] || had[1] !== reading[1]) invalid(`different readings for a word in cue ${cue}`);
			return found;
		}
		if (runs.length) { // words without runs say nothing about which characters they are, so can't be compared
			const place = JSON.stringify([cue, runs]);
			if ((placedBy.get(place) ?? n) !== n) invalid(`different times for a word in cue ${cue}`);
			placedBy.set(place, n);
		}
		index.set(key, words.length);
		return words.push({ cue, runs, start, end, ...(!blank(reading) && { read: reading }) }) - 1;
	};
	const translations = t.translations.map((tr, n): TranslationLayer => {
		known(tr, ['kind', 'language', 'region', 'cues', 'texts', 'units', 'idioms', 'script', 'scripts'], 'translation');
		return {
			format: 'learnsub-translation', version: 5, kind: tr.kind, language: tr.language, ...(tr.region !== undefined && { region: tr.region }),
			cues: tr.cues, texts: texts(tr, 'translation'),
			units: tr.units.map(({ src, read, ...rest }) => {
				if (read?.every(blank)) invalid('a unit\'s read is all empty');
				return { ...rest, src: src.map((w, k) => word(w, read?.[k] ?? NO_READING, n)) };
			}),
			...(tr.idioms && { idioms: { cues: tr.idioms.cues, texts: texts(tr.idioms, 'idiom') } }),
			...(tr.script && { script: tr.script }),
			...(tr.scripts && { scripts: tr.scripts }),
		};
	});
	return {
		lang: t.lang,
		...(t.audioTrack !== undefined && { audioTrack: t.audioTrack }),
		...(t.subtitleOffsetSeconds !== undefined && { subtitleOffsetSeconds: t.subtitleOffsetSeconds }),
		source: { format: 'learnsub-source', version: 5, lang: t.lang, cues: t.source.cues, shifts: t.source.cues.map(() => 0), texts: texts(t.source, 'source'), words,
			...(t.signs && { signs: t.signs }), ...(t.source.script && { script: t.source.script }), ...(t.source.scripts && { scripts: t.source.scripts }) },
		translations,
	};
}

export function assembleTimings({ lang, audioTrack, subtitleOffsetSeconds, source, translations }: Layers): Timings {
	const { words } = source;
	if (words.some(w => w.read && blank(w.read))) invalid('a blank reading stored on a word');
	// One set of signs a language: the source layer's, then the translations' in their order, the first kept.
	const withSigns = [source, ...translations].filter(layer => layer.signs), signs = new Map<string, Cue[]>();
	for (const layer of withSigns) for (const [language, cues] of Object.entries(layer.signs!)) if (!signs.has(language)) signs.set(language, cues);
	return {
		format: 'learnsub-timings', version: 3, lang,
		...(audioTrack !== undefined && { audioTrack }),
		...(subtitleOffsetSeconds !== undefined && { subtitleOffsetSeconds }),
		source: { cues: source.cues, texts: source.texts, ...(source.script && { script: source.script }), ...(source.scripts && { scripts: source.scripts }) },
		translations: translations.map(({ kind, language, region, cues, texts, units, idioms, script, scripts }) => ({
			kind, language, ...(region !== undefined && { region }), cues, texts, ...(idioms && { idioms }), ...(script && { script }), ...(scripts && { scripts }),
			units: units.map(({ src, ...rest }) => ({
				...rest,
				src: src.map((i): TimingUnit['src'][number] => [words[i].cue, words[i].runs, words[i].start, words[i].end]),
				...(src.some(i => words[i].read) && { read: src.map((i): [string, string] => words[i].read ?? ['', '']) }),
			})),
		})),
		...(withSigns.length > 0 && { signs: Object.fromEntries(signs) }),
	};
}
