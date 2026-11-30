/** The in-memory learnsub, which layers assemble into (layers.ts): translations in any language, several per learnsub,
 * or none, for a source published before its translations (versions.ts hasTranslation). learnsubs/timings.py
 * validate_v3 keeps parity, but for the `provenance` the pipeline's export gives each translation, which repeats its kind
 * and isn't stored in a layer, and for a learnsub with no translation, which the pipeline never exports. Nor for a
 * Chinese layer's `script` and a source's `scripts`, which only layers carry (the pipeline's export never has them):
 * learnsubs/layers.py check_scripts is the Python check of the rule validateSourceScripts holds a source's to. */
import { isRegion, translationKey } from '../languages';

export type Cue = [number, number, string];
export interface CueTrack { cues: Cue[]; texts?: (string | null)[] }
/** The two scripts Chinese is written in: simplified and traditional. */
export type HanScript = 'Hans' | 'Hant';
export const HAN_SCRIPTS: readonly HanScript[] = ['Hans', 'Hant'];
/** `script`: the Han script the spoken lines are in, where the pipeline decided it (learnsubs/layers.py source_layer).
 * `scripts`: the lines in the other, by script, where converting changed some line: each line as long in code points
 * as its stored one, so a word's runs place it in either. */
export interface SourceTrack extends CueTrack { script?: HanScript; scripts?: Record<string, { texts: string[] }> }

/** `subtitles`: a subtitle track the maker supplied. `gloss`: our very direct LLM translation of the spoken lines. */
export type TranslationKind = 'subtitles' | 'gloss';
export interface TimingUnit {
	start: number; end: number;
	src: [number, number[], number | null, number | null][];
	tr: [number, number[]][];
	influence: number[][] | null;
	read?: [string, string][];
	/** Words that go together (groupsFit), by their places in `src` and `tr`; omitted when the unit has none. */
	groups?: [number[], number[]][];
	/** A short gloss of each word of `src`, in the translation's language, '' for a word without; omitted when every one
	 * is ''. */
	glosses?: string[];
	/** A gloss's idiom line for this unit (learnsubs/idiom.py): its words, all in one line of the translation's
	 * `idioms`, their influence on the unit's spoken words ([idiom word][spoken word]) and their groups, as a unit's. */
	idiom?: Idiom;
}
export interface Idiom { tr: [number, number[]][]; influence: number[][] | null; groups?: [number[], number[]][] }
export interface Translation extends CueTrack {
	kind: TranslationKind;
	language: string; // BCP 47 primary subtag, or 'und'
	/** A gloss in the words of one of its language's regions (languages.ts isRegion: TW, of zh); left out for one in
	 * none's, the mainland's for Chinese. Another translation than the same gloss without it. */
	region?: string;
	units: TimingUnit[];
	/** For Chinese, the Han script its text is in; its `scripts` then holds the other, its lines as long as these. */
	script?: HanScript;
	/** The translation in its language's second script (languages.json `second`), by script: every line, and for each
	 * unit its `tr` references placed in that line. Its times, source words and influences are the units'. */
	scripts?: Record<string, SecondScript>;
	/** A gloss's idiom lines, each a unit's (TimingUnit `idiom`): natural translations of its idiomatic lines, shown
	 * under them in the player's Advanced view. */
	idioms?: CueTrack;
}
/** `glosses`: for each unit its glosses in that script, null for a unit without; present when some unit has them. */
export interface SecondScript {
	texts: string[]; tr: [number, number[]][][]; glosses?: (string[] | null)[];
	/** The idiom lines in this script, and for each unit its idiom's words placed in its line (null for a unit without). */
	idioms?: { texts: string[]; tr: ([number, number[]][] | null)[] };
}
export interface Timings {
	format: 'learnsub-timings'; version: 3; lang: string;
	audioTrack?: number; subtitleOffsetSeconds?: number;
	source: SourceTrack;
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

/** A unit's groups of words that go together, each [src, tr]: a non-empty list, each side a non-empty, ascending list of
 * places among the unit's words on that side (`counts`), no word in two groups and three words or more in each; never on
 * a unit with nothing to link (`influence` null). Parity with learnsubs/timings.py validate_v3 grouped. */
export function groupsFit(x: unknown, influence: unknown, counts: [number, number]): x is [number[], number[]][] {
	if (influence == null || !Array.isArray(x) || !x.length) return false;
	const taken = [new Set<number>(), new Set<number>()];
	for (const group of x) {
		if (!Array.isArray(group) || group.length !== 2) return false;
		for (let k = 0; k < 2; k++) {
			const side: unknown = group[k];
			if (!Array.isArray(side) || !side.length) return false;
			for (let n = 0; n < side.length; n++) {
				const i = side[n];
				if (!integer(i) || i >= counts[k] || n > 0 && side[n - 1] >= i || taken[k].has(i)) return false;
				taken[k].add(i);
			}
		}
		if (group[0].length + group[1].length < 3) return false;
	}
	return true;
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
/** A gloss's idiom lines: optional, a track of their own (`idioms`), each line a unit's (`idiom`: its words in that
 * one line, their influence on the unit's spoken words, and groups as a unit's), no line two units'. Parity with
 * learnsubs/timings.py validate_v3. */
function validateUnits(x: unknown, source: CueTrack, translation: CueTrack, idioms?: CueTrack): asserts x is TimingUnit[] {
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
	const fits = (m: unknown, ne: number, ns: number) => m === null || Array.isArray(m) && m.length === ne
		&& m.every(row => Array.isArray(row) && row.length === ns && row.every(v => finite(v) && v >= 0 && v <= 1));
	const idiomLines = new Set<number>();
	for (const u of x) {
		if (!object(u) || !finite(u.start) || !finite(u.end) || u.end < u.start) invalid('unit timing');
		const ns = refs(u.src, source, true), ne = refs(u.tr, translation, false);
		if (!fits(u.influence, ne, ns)) invalid('influence dimensions or score');
		if (u.groups !== undefined && !groupsFit(u.groups, u.influence, [ns, ne])) invalid('groups');
		if (u.idiom !== undefined) {
			const i = u.idiom;
			if (!idioms || !object(i) || !('influence' in i) || Object.keys(i).some(k => !['tr', 'influence', 'groups'].includes(k))) invalid('idiom');
			const ni = refs(i.tr, idioms, false), lines = new Set((i.tr as [number][]).map(w => w[0]));
			if (lines.size !== 1 || [...lines].some(l => idiomLines.has(l))) invalid('idiom line');
			lines.forEach(l => idiomLines.add(l));
			if (!fits(i.influence, ni, ns)) invalid('idiom influence dimensions or score');
			if (i.groups !== undefined && !groupsFit(i.groups, i.influence, [ns, ni])) invalid('idiom groups');
		}
		if (u.glosses !== undefined && (!Array.isArray(u.glosses) || u.glosses.length !== ns || u.glosses.some(g => typeof g !== 'string')
			|| u.glosses.every(g => g === ''))) invalid('glosses');
		if (u.read !== undefined && (!Array.isArray(u.read) || u.read.length !== ns || u.read.some(r => !Array.isArray(r) || r.length !== 2 || r.some(v => typeof v !== 'string')))) invalid('readings alignment');
	}
}

export function validateV3(raw: unknown): asserts raw is Timings {
	if (!object(raw) || raw.version !== 3) invalid('version');
	validateMetadata(raw);
	validateTrack(raw.source);
	const hanScript = (x: unknown) => { if (x !== undefined && !HAN_SCRIPTS.includes(x as HanScript)) invalid('script'); };
	const source = raw.source as SourceTrack;
	hanScript(source.script);
	if (source.scripts !== undefined) validateSourceScripts(source.scripts, source);
	if (!Array.isArray(raw.translations)) invalid('translations');
	const seen = new Set<string>();
	for (const t of raw.translations as Translation[]) {
		if (!object(t) || (t.kind !== 'subtitles' && t.kind !== 'gloss')) invalid('translation kind');
		if (typeof t.language !== 'string' || !/^([a-z]{2,3})$/.test(t.language)) invalid('translation language');
		if (t.region !== undefined && (t.kind !== 'gloss' || typeof t.region !== 'string' || !isRegion(t.language, t.region))) invalid('translation region');
		if (seen.has(translationKey(t))) invalid('duplicate translation');
		seen.add(translationKey(t));
		validateTrack(t);
		if (t.idioms !== undefined) {
			if (t.kind !== 'gloss') invalid('idioms of a translation that isn\'t a gloss');
			validateTrack(t.idioms);
		}
		validateUnits(t.units, source, t, t.idioms);
		hanScript(t.script);
		if (t.scripts !== undefined) validateScripts(t.scripts, t);
	}
	if (raw.signs !== undefined && !signsFit(raw.signs)) invalid('signs');
}
/** The spoken lines' renderings, by Han script: each has a line for each cue, as long in code points as the stored line
 * at its place, since the source's words sit at the stored text's positions and are drawn at the same ones in it. A
 * stored line that is null (no text) has nothing to render, so a source with one has no rendering. Lengths are code
 * points, as the pipeline's (a character outside the BMP, 𡃁, is one), not UTF-16 units. Parity with
 * learnsubs/layers.py check_scripts. */
function validateSourceScripts(x: unknown, source: SourceTrack) {
	const bad = (): never => invalid('source script');
	if (!object(x)) bad();
	for (const [script, r] of Object.entries(x as Record<string, unknown>)) {
		if (!HAN_SCRIPTS.includes(script as HanScript) || !object(r) || !Array.isArray(r.texts) || r.texts.length !== source.cues.length) bad();
		(r as { texts: unknown[] }).texts.forEach((line, k) => {
			const stored = source.texts?.[k];
			if (typeof line !== 'string' || typeof stored !== 'string' || [...line].length !== [...stored].length) bad();
		});
	}
}
/** Each rendering has the translation's lines and, unit by unit, its words: the same number, in the same lines; and its
 * glosses, if it has them, unit by unit: none, or one string a spoken word. */
function validateScripts(x: unknown, t: Translation) {
	const bad = (): never => invalid('second script');
	if (!object(x)) bad();
	for (const r of Object.values(x as Record<string, unknown>)) {
		if (!object(r) || !Array.isArray(r.texts) || r.texts.length !== t.cues.length || r.texts.some(s => typeof s !== 'string')) bad();
		const { texts, tr, glosses } = r as unknown as SecondScript;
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
		if (glosses !== undefined && (!Array.isArray(glosses) || glosses.length !== t.units.length || glosses.some((g, k) => g !== null
			&& (!Array.isArray(g) || g.length !== t.units[k].src.length || g.some(s => typeof s !== 'string'))))) bad();
		const { idioms } = r as unknown as SecondScript;
		if (idioms !== undefined) {
			// its lines, one for each of the translation's, and each unit's idiom words placed in them as its stored ones are
			if (!t.idioms || !object(idioms) || !Array.isArray(idioms.texts) || idioms.texts.length !== t.idioms.cues.length
				|| idioms.texts.some(s => typeof s !== 'string') || !Array.isArray(idioms.tr) || idioms.tr.length !== t.units.length) bad();
			idioms.tr.forEach((words, k) => {
				const stored = t.units[k].idiom?.tr;
				if (words === null ? stored !== undefined : !stored || !Array.isArray(words) || words.length !== stored.length) bad();
				words?.forEach((w, i) => {
					if (!Array.isArray(w) || w.length !== 2 || w[0] !== stored![i][0] || !Array.isArray(w[1]) || w[1].length % 2) bad();
					let previous = 0;
					for (let j = 0; j < w[1].length; j += 2) {
						const a = w[1][j], b = w[1][j + 1];
						if (!integer(a) || !integer(b) || a < previous || b < a || b > [...idioms.texts[w[0]]].length) bad();
						previous = b;
					}
				});
			});
		}
	}
}
