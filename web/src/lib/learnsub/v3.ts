/** Current v3 storage contract: translations in any language, several per learnsub. learnsubs/timings.py validate_v3 keeps
 * parity. Future migrations must retain this module. */
import { validateMetadata, validateTrack, validateUnits, type Cue, type CueTrack } from './v2';
export type { Cue, CueTrack };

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
	provenance: 'provided' | 'generated' | 'unknown';
	units: TimingUnit[];
}
export interface Timings {
	format: 'learnsub-timings'; version: 3; lang: string;
	audioTrack?: number; subtitleOffsetSeconds?: number;
	source: CueTrack;
	translations: Translation[];
}

function invalid(what: string): never { throw new Error(`Invalid learnsub: ${what}.`); }
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

export function validateV3(raw: unknown): asserts raw is Timings {
	if (!object(raw) || raw.version !== 3) invalid('version');
	validateMetadata(raw);
	validateTrack(raw.source);
	if (!Array.isArray(raw.translations) || !raw.translations.length) invalid('missing translation');
	const seen = new Set<string>();
	for (const t of raw.translations as Translation[]) {
		if (!object(t) || (t.kind !== 'subtitles' && t.kind !== 'gloss')) invalid('translation kind');
		if (typeof t.language !== 'string' || !/^([a-z]{2,3})$/.test(t.language)) invalid('translation language');
		if (seen.has(`${t.kind}:${t.language}`)) invalid('duplicate translation');
		seen.add(`${t.kind}:${t.language}`);
		validateTrack(t);
		if (!['provided', 'generated', 'unknown'].includes(t.provenance)) invalid('translation provenance');
		// v2's validator reads the translation side from `en`; check the same shape under `tr`.
		if (!Array.isArray(t.units)) invalid('units');
		validateUnits(t.units.map(u => object(u) ? { ...u, en: u.tr } : u), raw.source as CueTrack, t);
	}
}
