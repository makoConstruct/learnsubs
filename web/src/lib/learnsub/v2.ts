/** Frozen v2 storage contract. Future migrations must retain this module. */
export type TranslationKind = 'english' | 'gloss';
export type Cue = [number, number, string];
export interface TimingUnit {
	start: number; end: number;
	src: [number, number[], number | null, number | null][];
	en: [number, number[]][];
	influence: number[][] | null;
	read?: [string, string][];
}
export interface CueTrack { cues: Cue[]; texts?: (string | null)[] }
export interface Translation extends CueTrack {
	units: TimingUnit[];
	provenance: 'provided' | 'generated' | 'unknown';
}
export interface Timings {
	format: 'learnsub-timings'; version: 2; lang: string;
	audioTrack?: number; subtitleOffsetSeconds?: number;
	source: CueTrack;
	translations: Partial<Record<TranslationKind, Translation>>;
}

function invalid(what: string): never { throw new Error(`Invalid learnsub: ${what}.`); }
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const integer = (x: unknown): x is number => finite(x) && Number.isSafeInteger(x) && x >= 0;

export function validateMetadata(x: Record<string, unknown>) {
	if (x.format !== 'learnsub-timings' || typeof x.lang !== 'string' || !x.lang) invalid('format or language');
	if (x.audioTrack !== undefined && !integer(x.audioTrack)) invalid('audio track');
	if (x.subtitleOffsetSeconds !== undefined && !finite(x.subtitleOffsetSeconds)) invalid('timing correction');
}
export function validateTrack(x: unknown): asserts x is CueTrack {
	if (!object(x) || !Array.isArray(x.cues)) invalid('cue track');
	for (const c of x.cues) {
		if (!Array.isArray(c) || c.length !== 3 || !finite(c[0]) || !finite(c[1]) || c[1] < c[0] || typeof c[2] !== 'string') invalid('cue');
	}
	if (x.texts !== undefined && (!Array.isArray(x.texts) || x.texts.length !== x.cues.length || x.texts.some(t => t !== null && typeof t !== 'string'))) invalid('cue texts');
}
export function validateUnits(x: unknown, source: CueTrack, translation: CueTrack): asserts x is TimingUnit[] {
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
		const ns = refs(u.src, source, true), ne = refs(u.en, translation, false);
		if (u.influence !== null && (!Array.isArray(u.influence) || u.influence.length !== ne || u.influence.some(row => !Array.isArray(row) || row.length !== ns || row.some(v => !finite(v) || v < 0 || v > 1)))) invalid('influence dimensions or score');
		if (u.read !== undefined && (!Array.isArray(u.read) || u.read.length !== ns || u.read.some(r => !Array.isArray(r) || r.length !== 2 || r.some(v => typeof v !== 'string')))) invalid('readings alignment');
	}
}
export function validateV2(raw: unknown): asserts raw is Timings {
	if (!object(raw) || raw.version !== 2) invalid('version');
	validateMetadata(raw);
	validateTrack(raw.source);
	if (!object(raw.translations) || !Object.keys(raw.translations).length) invalid('missing translation');
	for (const [kind, track] of Object.entries(raw.translations)) {
		if (kind !== 'english' && kind !== 'gloss') invalid('translation kind');
		validateTrack(track);
		const t = track as Translation;
		if (!['provided', 'generated', 'unknown'].includes(t.provenance)) invalid('translation provenance');
		validateUnits(t.units, raw.source, track);
	}
}
