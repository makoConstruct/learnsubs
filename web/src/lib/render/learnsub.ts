/** The learnsub format written by learnsubs/render.py (out/<name>.json), and the theme. */
import defaultTheme from '../../../../themes/default.json';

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
	units: Unit[];
	/** Selected audio track number in the original video, not the extracted upload. */
	audioTrack?: number;
	/** File/track playback correction: subtitleTime = mediaTime + this offset. */
	subtitleOffsetSeconds?: number;
}

export type Theme = typeof defaultTheme;
export const DEFAULT_THEME: Theme = defaultTheme;

/** Accepts both the current format and the older one that said `ja_` where it now says `src_`. */
export function parseLearnsub(raw: unknown): Learnsub {
	const d = raw as { units?: Record<string, unknown>[]; audioTrack?: number; subtitleOffsetSeconds?: number };
	if (!Array.isArray(d?.units)) throw new Error('not a learnsub file: no "units"');
	return {
		...(d.audioTrack !== undefined && { audioTrack: d.audioTrack }),
		...(Number.isFinite(d.subtitleOffsetSeconds) && { subtitleOffsetSeconds: d.subtitleOffsetSeconds }),
		units: d.units.map((u) => ({
			id: u.id as number,
			start: u.start as number,
			end: u.end as number,
			src_words: (u.src_words ?? u.ja_words ?? []) as Word[],
			en_words: (u.en_words ?? []) as Word[],
			influence: (u.influence ?? null) as number[][] | null
		}))
	};
}
