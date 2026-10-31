/** A learnsub as a source layer plus one layer per translation, and back to today's v3 `Timings`. The split validates
 * its input as v3, then either gives layers that assemble back to the same JSON value (key order aside) or throws, so a
 * learnsub that doesn't fit is reported rather than damaged. That promise is about layers split wrote: assembling checks
 * only for a blank reading, and otherwise trusts what it's given. learnsubs/layers.py split keeps parity. */
import { validateV3, type Cue, type CueTrack, type Timings, type TimingUnit, type Translation, type TranslationKind } from './v3';

export type SourceWord = { cue: number; runs: number[]; start: number | null; end: number | null; read?: [string, string] };
export type SourceLayer = { format: 'learnsub-source'; version: 4; lang: string; cues: Cue[]; texts: string[]; words: SourceWord[] };
export type TranslationUnit = Omit<TimingUnit, 'src' | 'read'> & { src: number[] };
export type TranslationLayer = {
	format: 'learnsub-translation'; version: 4; kind: TranslationKind; language: string;
	provenance: Translation['provenance']; cues: Cue[]; texts: string[]; units: TranslationUnit[];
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
	known(t, ['format', 'version', 'lang', 'audioTrack', 'subtitleOffsetSeconds', 'source', 'translations'], 'learnsub');
	known(t.source, ['cues', 'texts'], 'source');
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
		known(tr, ['kind', 'language', 'provenance', 'cues', 'texts', 'units'], 'translation');
		return {
			format: 'learnsub-translation', version: 4, kind: tr.kind, language: tr.language, provenance: tr.provenance,
			cues: tr.cues, texts: texts(tr, 'translation'),
			units: tr.units.map(({ src, read, ...rest }) => {
				if (read?.every(blank)) invalid('a unit\'s read is all empty');
				return { ...rest, src: src.map((w, k) => word(w, read?.[k] ?? NO_READING, n)) };
			}),
		};
	});
	return {
		lang: t.lang,
		...(t.audioTrack !== undefined && { audioTrack: t.audioTrack }),
		...(t.subtitleOffsetSeconds !== undefined && { subtitleOffsetSeconds: t.subtitleOffsetSeconds }),
		source: { format: 'learnsub-source', version: 4, lang: t.lang, cues: t.source.cues, texts: texts(t.source, 'source'), words },
		translations,
	};
}

export function assembleTimings({ lang, audioTrack, subtitleOffsetSeconds, source, translations }: Layers): Timings {
	const { words } = source;
	if (words.some(w => w.read && blank(w.read))) invalid('a blank reading stored on a word');
	return {
		format: 'learnsub-timings', version: 3, lang,
		...(audioTrack !== undefined && { audioTrack }),
		...(subtitleOffsetSeconds !== undefined && { subtitleOffsetSeconds }),
		source: { cues: source.cues, texts: source.texts },
		translations: translations.map(({ kind, language, provenance, cues, texts, units }) => ({
			kind, language, provenance, cues, texts,
			units: units.map(({ src, ...rest }) => ({
				...rest,
				src: src.map((i): TimingUnit['src'][number] => [words[i].cue, words[i].runs, words[i].start, words[i].end]),
				...(src.some(i => words[i].read) && { read: src.map((i): [string, string] => words[i].read ?? ['', '']) }),
			})),
		})),
	};
}
