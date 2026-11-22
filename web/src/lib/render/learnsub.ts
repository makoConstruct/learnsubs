/** The learnsub format written by learnsubs/render.py (out/<name>.json), and the theme. */
import defaultTheme from '../../../../themes/default.json';
import type { TranslationKind } from '../learnsub/versions';
import { groupsFit, signsFit, type Cue } from '../learnsub/v3';
import { normalizeLanguage } from '../languages';
import { Fault } from '../fault';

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
	/** reading aids, where the spoken language has them (languages.ts READING_AIDS; Japanese: the core in hiragana
	 * for over the word, and in romaji for the line below); '' where it has none for this word */
	above?: string;
	below?: string;
	/** a spoken word's short gloss, in the translation's language (Timings unit `glosses`); omitted for a word without */
	gloss?: string;
	/** a spoken word's gloss in each other script its translation is stored in, as translation words have `scripts`;
	 * inScript shows it as `gloss` */
	glosses?: Record<string, string>;
	/** a translation word in each other script its translation is stored in (languages.json `second`): Serbian, stored
	 * in Cyrillic, in Latin. A cowatch host sends these on, so each viewer reads in their own (inScript). */
	scripts?: Record<string, { surface: string; core: string }>;
}

/** Whether any translation word of `units` has its form in `script`. */
export const hasScript = (units: Unit[], script: string) =>
	units.some((u) => u.tr_words.some((w) => !!w.scripts && Object.hasOwn(w.scripts, script)));
/** `units` as they are read in `script`: each translation word that has that form shows it, and each spoken word that
 * has its gloss in it shows that gloss. The same units where there is no script to read in or no word has it. */
export function inScript(units: Unit[], script: string | null): Unit[] {
	if (!script || !hasScript(units, script)) return units;
	return units.map((u) => ({ ...u,
		src_words: u.src_words.map((w) => (w.glosses && Object.hasOwn(w.glosses, script) ? { ...w, gloss: w.glosses[script] } : w)),
		tr_words: u.tr_words.map((w) => {
			const form = w.scripts && Object.hasOwn(w.scripts, script) ? w.scripts[script] : undefined;
			return form ? { ...w, surface: form.surface, core: form.core } : w;
		}) }));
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
	/** Words that go together, by their places in `src_words` and `tr_words` (v3.ts groupsFit); omitted when none. */
	groups?: [number[], number[]][];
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
	/** Text in the picture, by language (Timings `signs`). */
	signs?: Record<string, Cue[]>;
}

/** `reading_inline`: the spoken language's `above` aid (show_above) replaces the word instead of riding over it
 * (languages.ts READING_AIDS). `show_gloss`: room is planned for the src words' glosses under them (plan.ts planUnit). */
export type Theme = typeof defaultTheme & { reading_inline?: boolean; max_below_cols?: number; show_gloss?: boolean };
export const DEFAULT_THEME: Theme = defaultTheme;

/** Normalize cached/co-watch render data before it reaches the current-only player. What is wrong with it is said as a
 * code (fault.ts): only a cowatch peer's reaches a viewer, as a failed transfer. Version 2 and older came from
 * players whose translations were all English. */
export function parseLearnsub(raw: unknown): Learnsub {
	const d = raw as { version?: number; translations?: unknown; units?: unknown; audioTrack?: number; subtitleOffsetSeconds?: number; signs?: unknown };
	if (!d || typeof d !== 'object') throw new Fault('learnsub.notObject');
	if (d.version !== undefined && d.version !== 1 && d.version !== 2 && d.version !== 3) throw new Fault('learnsub.newer');
	// A spoken word's aids were `kana` and `romaji` until 2026-11: a cowatch film put on before then has them so, in its
	// source's browser and with its peers.
	const named = (w: Word & { kana?: string; romaji?: string }): Word => {
		if (w.kana === undefined && w.romaji === undefined) return w;
		const { kana, romaji, ...word } = w, above = word.above ?? kana, below = word.below ?? romaji;
		return { ...word, ...(above !== undefined && { above }), ...(below !== undefined && { below }) };
	};
	const units = (rawUnits: unknown): Unit[] => {
		if (!Array.isArray(rawUnits)) throw new Fault('learnsub.units');
		const ids = new Set<number>(); // the player keys units by id
		return rawUnits.map((u) => {
			if (!u || !Number.isFinite(u.start) || !Number.isFinite(u.end) || u.end < u.start)
				throw new Fault('learnsub.unitTiming');
			if (!Number.isSafeInteger(u.id) || ids.has(u.id)) throw new Fault('learnsub.unitId');
			ids.add(u.id);
			const src_words = u.src_words ?? u.ja_words ?? [], tr_words = u.tr_words ?? u.en_words ?? []; // en_words: files and cowatch peers from before the rename
			const form = (w: unknown): w is { surface: string; core: string } => typeof (w as Word)?.surface === 'string' && typeof (w as Word)?.core === 'string';
			const record = (x: unknown, fits: (v: unknown) => boolean) => x === undefined || (!!x && typeof x === 'object' && !Array.isArray(x) && Object.values(x).every(fits));
			const glossed = (w: Word) => (w.gloss === undefined || typeof w.gloss === 'string') && record(w.glosses, (g) => typeof g === 'string');
			if (![src_words, tr_words].every(ws => Array.isArray(ws) && ws.every(form) && ws.every(glossed)) || !tr_words.every((w: Word) => record(w.scripts, form)))
				throw new Fault('learnsub.words');
			if (u.influence != null && (!Array.isArray(u.influence) || u.influence.length !== tr_words.length ||
				u.influence.some((row: unknown) => !Array.isArray(row) || row.length !== src_words.length || row.some(n => !Number.isFinite(n)))))
				throw new Fault('learnsub.influence');
			if (u.groups !== undefined && !groupsFit(u.groups, u.influence, [src_words.length, tr_words.length])) throw new Fault('learnsub.groups');
			return { id: u.id, start: u.start, end: u.end, src_words: src_words.map(named), tr_words, influence: u.influence ?? null,
				...(u.groups !== undefined && { groups: u.groups }) };
		});
	};
	let translations: RenderTranslation[] = [];
	if (d.version === 3) {
		if (!Array.isArray(d.translations)) throw new Fault('learnsub.noTranslation');
		translations = d.translations.map((tr) => {
			if (!tr || (tr.kind !== 'subtitles' && tr.kind !== 'gloss') || typeof tr.language !== 'string') throw new Fault('learnsub.translation');
			return { kind: tr.kind, language: normalizeLanguage(tr.language), units: units(tr.units) };
		});
	} else if (d.version === 2) {
		const old = (d.translations ?? {}) as Record<string, unknown>;
		if (old.english !== undefined) translations.push({ kind: 'subtitles', language: 'en', units: units(old.english) });
		if (old.gloss !== undefined) translations.push({ kind: 'gloss', language: 'en', units: units(old.gloss) });
	} else translations = [{ kind: 'subtitles', language: 'en', units: units(d.units) }];
	if (!translations.length) throw new Fault('learnsub.noTranslation');
	return {
		version: 3, translations, units: translations[0].units,
		...(d.audioTrack !== undefined && { audioTrack: d.audioTrack }),
		...(Number.isFinite(d.subtitleOffsetSeconds) && { subtitleOffsetSeconds: d.subtitleOffsetSeconds }),
		// Signs that aren't sound are left out: the film plays without them.
		...(signsFit(d.signs) && { signs: d.signs })
	};
}
