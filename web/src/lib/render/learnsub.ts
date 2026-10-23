/** The learnsub format written by learnsubs/render.py (out/<name>.json), and the theme. */
import defaultTheme from '../../../../themes/default.json';
import type { TranslationKind } from '../learnsub/versions';
import { normalizeLanguage } from '../languages';

export interface Word {
	surface: string;
	/** the word as asked about; '' for translation tokens that aren't spoken (a dialogue dash, "[door slams]") */
	core: string;
	/** starts a line of its translation cue (each cue's first word does) */
	br?: boolean;
	/** Source cue identity for natural display boundaries; not an archive format change. */
	cue?: number;
	start?: number | null;
	end?: number | null;
	/** reading aids, where the spoken language's pipeline module makes them (languages.ts READING_AIDS; Japanese: the
	 * core in hiragana, and in romaji); '' where it has none for this word */
	kana?: string;
	romaji?: string;
}

export interface Unit {
	id: number;
	start: number;
	end: number;
	src_words: Word[];
	/** the translation's words */
	tr_words: Word[];
	/** influence[translation word][src word], or null when the unit has nothing to link */
	influence: number[][] | null;
}

export interface RenderTranslation { kind: TranslationKind; language: string; units: Unit[] }
export interface Learnsub {
	version: 3;
	translations: RenderTranslation[];
	/** the selected translation's units */
	units: Unit[];
	/** Selected audio track number in the original video, not the extracted upload. */
	audioTrack?: number;
	/** File/track playback correction: subtitleTime = mediaTime + this offset. */
	subtitleOffsetSeconds?: number;
}

/** `reading_inline`: the spoken language's above-aid (show_furigana) replaces the word instead of riding over it
 * (languages.ts READING_AIDS). */
export type Theme = typeof defaultTheme & { reading_inline?: boolean };
export const DEFAULT_THEME: Theme = defaultTheme;

/** Normalize cached/co-watch render data before it reaches the current-only player. Version 2 and older came from
 * players whose translations were all English. */
export function parseLearnsub(raw: unknown): Learnsub {
	const d = raw as { version?: number; translations?: unknown; units?: unknown; audioTrack?: number; subtitleOffsetSeconds?: number };
	if (!d || typeof d !== 'object') throw new Error('not a learnsub file');
	if (d.version !== undefined && d.version !== 1 && d.version !== 2 && d.version !== 3) throw new Error('Update Learnsubs to open this newer learnsub.');
	const units = (rawUnits: unknown): Unit[] => {
		if (!Array.isArray(rawUnits)) throw new Error('not a learnsub file: invalid translation units');
		const ids = new Set<number>(); // the player keys units by id
		return rawUnits.map((u) => {
			if (!u || !Number.isFinite(u.start) || !Number.isFinite(u.end) || u.end < u.start)
				throw new Error('not a learnsub file: invalid unit timing');
			if (!Number.isSafeInteger(u.id) || ids.has(u.id)) throw new Error('not a learnsub file: invalid or repeated unit id');
			ids.add(u.id);
			const src_words = u.src_words ?? u.ja_words ?? [], tr_words = u.tr_words ?? u.en_words ?? []; // en_words: files and cowatch peers from before the rename
			if (![src_words, tr_words].every(ws => Array.isArray(ws) && ws.every(w => typeof w?.surface === 'string' && typeof w?.core === 'string')))
				throw new Error('not a learnsub file: invalid words');
			if (u.influence != null && (!Array.isArray(u.influence) || u.influence.length !== tr_words.length ||
				u.influence.some((row: unknown) => !Array.isArray(row) || row.length !== src_words.length || row.some(n => !Number.isFinite(n)))))
				throw new Error('not a learnsub file: invalid influence dimensions');
			return { id: u.id, start: u.start, end: u.end, src_words, tr_words, influence: u.influence ?? null };
		});
	};
	let translations: RenderTranslation[] = [];
	if (d.version === 3) {
		if (!Array.isArray(d.translations)) throw new Error('not a learnsub file: no translation');
		translations = d.translations.map((t) => {
			if (!t || (t.kind !== 'subtitles' && t.kind !== 'gloss') || typeof t.language !== 'string') throw new Error('not a learnsub file: invalid translation');
			return { kind: t.kind, language: normalizeLanguage(t.language), units: units(t.units) };
		});
	} else if (d.version === 2) {
		const old = (d.translations ?? {}) as Record<string, unknown>;
		if (old.english !== undefined) translations.push({ kind: 'subtitles', language: 'en', units: units(old.english) });
		if (old.gloss !== undefined) translations.push({ kind: 'gloss', language: 'en', units: units(old.gloss) });
	} else translations = [{ kind: 'subtitles', language: 'en', units: units(d.units) }];
	if (!translations.length) throw new Error('not a learnsub file: no translation');
	return {
		version: 3, translations, units: translations[0].units,
		...(d.audioTrack !== undefined && { audioTrack: d.audioTrack }),
		...(Number.isFinite(d.subtitleOffsetSeconds) && { subtitleOffsetSeconds: d.subtitleOffsetSeconds })
	};
}
