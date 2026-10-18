/** The learnsub format written by learnsubs/render.py (out/<name>.json), and the theme. */
import defaultTheme from '../../../../themes/default.json';
import type { TranslationKind } from '../learnsub/versions';

export interface Word {
	surface: string;
	/** the word as asked about; '' for EN tokens that aren't spoken (a dialogue dash, "[door slams]") */
	core: string;
	/** starts a line of its EN cue (each cue's first word does) */
	br?: boolean;
	start?: number | null;
	end?: number | null;
	/** for learners (Japanese only, from the sealed archive copy): the core in hiragana, and in romaji */
	kana?: string;
	romaji?: string;
}

export interface Unit {
	id: number;
	start: number;
	end: number;
	src_words: Word[];
	en_words: Word[];
	/** influence[en][src], or null when the unit has nothing to link */
	influence: number[][] | null;
}

export interface Learnsub {
	version: 2;
	translations: Partial<Record<TranslationKind, Unit[]>>;
	units: Unit[];
	/** Selected audio track number in the original video, not the extracted upload. */
	audioTrack?: number;
	/** File/track playback correction: subtitleTime = mediaTime + this offset. */
	subtitleOffsetSeconds?: number;
}

export type Theme = typeof defaultTheme;
export const DEFAULT_THEME: Theme = defaultTheme;

/** Normalize cached/co-watch render data before it reaches the current-only player. */
export function parseLearnsub(raw: unknown): Learnsub {
	const d = raw as { version?: number; translations?: Partial<Record<TranslationKind, unknown>>; units?: unknown; audioTrack?: number; subtitleOffsetSeconds?: number };
	if (!d || typeof d !== 'object') throw new Error('not a learnsub file');
	if (d.version !== undefined && d.version !== 1 && d.version !== 2) throw new Error('Update Learnsubs to open this newer learnsub.');
	const units = (rawUnits: unknown): Unit[] => {
		if (!Array.isArray(rawUnits)) throw new Error('not a learnsub file: invalid translation units');
		return rawUnits.map((u) => {
			if (!u || !Number.isFinite(u.start) || !Number.isFinite(u.end) || u.end < u.start)
				throw new Error('not a learnsub file: invalid unit timing');
			const src_words = u.src_words ?? u.ja_words ?? [], en_words = u.en_words ?? [];
			if (![src_words, en_words].every(ws => Array.isArray(ws) && ws.every(w => typeof w?.surface === 'string' && typeof w?.core === 'string')))
				throw new Error('not a learnsub file: invalid words');
			if (u.influence != null && (!Array.isArray(u.influence) || u.influence.length !== en_words.length ||
				u.influence.some((row: unknown) => !Array.isArray(row) || row.length !== src_words.length || row.some(n => !Number.isFinite(n)))))
				throw new Error('not a learnsub file: invalid influence dimensions');
			return { id: u.id, start: u.start, end: u.end, src_words, en_words, influence: u.influence ?? null };
		});
	};
	const translations: Learnsub['translations'] = {};
	if (d.version === 2) {
		for (const kind of ['english', 'gloss'] as const) {
			if (d.translations?.[kind] !== undefined) translations[kind] = units(d.translations[kind]);
		}
		if (!translations.english && !translations.gloss) throw new Error('not a learnsub file: no translation');
	} else translations.english = units(d.units);
	return {
		version: 2, translations, units: translations.english ?? translations.gloss!,
		...(d.audioTrack !== undefined && { audioTrack: d.audioTrack }),
		...(Number.isFinite(d.subtitleOffsetSeconds) && { subtitleOffsetSeconds: d.subtitleOffsetSeconds })
	};
}
