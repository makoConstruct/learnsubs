/** The in-memory learnsub, which layers assemble into (layers.ts): translations in any language, several per learnsub,
 * or none, for a source published before its translations (versions.ts hasTranslation). learnsubs/timings.py
 * validate_v3 keeps parity, but for the `provenance` the pipeline's export gives each translation, which repeats its kind
 * and isn't stored in a layer, and for a learnsub with no translation, which the pipeline never exports. */
export type Cue = [number, number, string];
export interface CueTrack { cues: Cue[]; texts?: (string | null)[] }

/** `subtitles`: a subtitle track the maker supplied. `gloss`: our very direct LLM translation of the spoken lines. */
export type TranslationKind = 'subtitles' | 'gloss';
export interface TimingUnit {
	start: number; end: number;
	src: [number, number[], number | null, number | null][];
	tr: [number, number[]][];
	influence: number[][] | null;
	read?: [string, string][];
}
export interface Translation extends CueTrack {
	kind: TranslationKind;
	language: string; // BCP 47 primary subtag, or 'und'
	units: TimingUnit[];
	/** The translation in its language's second script (languages.json `second`), by script: every line, and for each
	 * unit its `tr` references placed in that line. Its times, source words and influences are the units'. */
	scripts?: Record<string, SecondScript>;
}
export interface SecondScript { texts: string[]; tr: [number, number[]][][] }
export interface Timings {
	format: 'learnsub-timings'; version: 3; lang: string;
	audioTrack?: number; subtitleOffsetSeconds?: number;
	source: CueTrack;
	translations: Translation[];
	/** Text in the picture (signs, captions, screens, titles), by language: `signsFit`. */
	signs?: Record<string, Cue[]>;
}

function invalid(what: string): never { throw new Error(`Invalid learnsub: ${what}.`); }
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const integer = (x: unknown): x is number => finite(x) && Number.isSafeInteger(x) && x >= 0;

/** A learnsub's or a layer's signs: by language (as translations name theirs), each a list of [start ms, end ms, text]
 * in order of start, end >= start and the text not empty, with no lone surrogate (UTF-8 can't hold one). Parity with
 * learnsubs/timings.py signs_fit. */
export function signsFit(x: unknown): x is Record<string, Cue[]> {
	const sign = (c: unknown): c is Cue => Array.isArray(c) && c.length === 3 && finite(c[0]) && finite(c[1]) && c[1] >= c[0] && typeof c[2] === 'string' && c[2] !== ''
		&& !/\p{Cs}/u.test(c[2]);
	return object(x) && Object.entries(x).every(([language, cues]) => /^[a-z]{2,3}$/.test(language) && Array.isArray(cues)
		&& cues.every(sign) && cues.every((c: Cue, k) => k === 0 || cues[k - 1][0] <= c[0]));
}

function validateMetadata(x: Record<string, unknown>) {
	if (x.format !== 'learnsub-timings' || typeof x.lang !== 'string' || !x.lang) invalid('format or language');
	if (x.audioTrack !== undefined && !integer(x.audioTrack)) invalid('audio track');
	if (x.subtitleOffsetSeconds !== undefined && !finite(x.subtitleOffsetSeconds)) invalid('timing correction');
}
function validateTrack(x: unknown): asserts x is CueTrack {
	if (!object(x) || !Array.isArray(x.cues)) invalid('cue track');
	for (const c of x.cues) {
		if (!Array.isArray(c) || c.length !== 3 || !finite(c[0]) || !finite(c[1]) || c[1] < c[0] || typeof c[2] !== 'string') invalid('cue');
	}
	if (x.texts !== undefined && (!Array.isArray(x.texts) || x.texts.length !== x.cues.length || x.texts.some(t => t !== null && typeof t !== 'string'))) invalid('cue texts');
}
function validateUnits(x: unknown, source: CueTrack, translation: CueTrack): asserts x is TimingUnit[] {
	if (!Array.isArray(x)) invalid('units');
	const refs = (words: unknown, track: CueTrack, timed: boolean) => {
		if (!Array.isArray(words)) invalid('words');
		for (const w of words) {
			if (!Array.isArray(w) || w.length !== (timed ? 4 : 2) || !integer(w[0]) || w[0] >= track.cues.length || !Array.isArray(w[1]) || w[1].length % 2) invalid('word reference');
			let previous = 0;
			for (let k = 0; k < w[1].length; k += 2) {
				const a = w[1][k], b = w[1][k + 1], text = track.texts?.[w[0]];
				if (!integer(a) || !integer(b) || a < previous || b < a || typeof text === 'string' && b > [...text].length) invalid('word span');
				previous = b;
			}
			if (timed && ((w[2] !== null && !finite(w[2])) || (w[3] !== null && !finite(w[3])) || w[2] !== null && w[3] !== null && w[3] < w[2])) invalid('word timing');
		}
		return words.length;
	};
	for (const u of x) {
		if (!object(u) || !finite(u.start) || !finite(u.end) || u.end < u.start) invalid('unit timing');
		const ns = refs(u.src, source, true), ne = refs(u.tr, translation, false);
		if (u.influence !== null && (!Array.isArray(u.influence) || u.influence.length !== ne || u.influence.some(row => !Array.isArray(row) || row.length !== ns || row.some(v => !finite(v) || v < 0 || v > 1)))) invalid('influence dimensions or score');
		if (u.read !== undefined && (!Array.isArray(u.read) || u.read.length !== ns || u.read.some(r => !Array.isArray(r) || r.length !== 2 || r.some(v => typeof v !== 'string')))) invalid('readings alignment');
	}
}

export function validateV3(raw: unknown): asserts raw is Timings {
	if (!object(raw) || raw.version !== 3) invalid('version');
	validateMetadata(raw);
	validateTrack(raw.source);
	if (!Array.isArray(raw.translations)) invalid('translations');
	const seen = new Set<string>();
	for (const t of raw.translations as Translation[]) {
		if (!object(t) || (t.kind !== 'subtitles' && t.kind !== 'gloss')) invalid('translation kind');
		if (typeof t.language !== 'string' || !/^([a-z]{2,3})$/.test(t.language)) invalid('translation language');
		if (seen.has(`${t.kind}:${t.language}`)) invalid('duplicate translation');
		seen.add(`${t.kind}:${t.language}`);
		validateTrack(t);
		validateUnits(t.units, raw.source as CueTrack, t);
		if (t.scripts !== undefined) validateScripts(t.scripts, t);
	}
	if (raw.signs !== undefined && !signsFit(raw.signs)) invalid('signs');
}
/** Each rendering has the translation's lines and, unit by unit, its words: the same number, in the same lines. */
function validateScripts(x: unknown, t: Translation) {
	const bad = (): never => invalid('second script');
	if (!object(x)) bad();
	for (const r of Object.values(x as Record<string, unknown>)) {
		if (!object(r) || !Array.isArray(r.texts) || r.texts.length !== t.cues.length || r.texts.some(s => typeof s !== 'string')) bad();
		const { texts, tr } = r as unknown as SecondScript;
		if (!Array.isArray(tr) || tr.length !== t.units.length) bad();
		tr.forEach((words, k) => {
			const stored = t.units[k].tr;
			if (!Array.isArray(words) || words.length !== stored.length) bad();
			words.forEach((w, i) => {
				if (!Array.isArray(w) || w.length !== 2 || w[0] !== stored[i][0] || !Array.isArray(w[1]) || w[1].length % 2) bad();
				let previous = 0;
				for (let j = 0; j < w[1].length; j += 2) {
					const a = w[1][j], b = w[1][j + 1];
					if (!integer(a) || !integer(b) || a < previous || b < a || b > [...texts[w[0]]].length) bad();
					previous = b;
				}
			});
		});
	}
}
