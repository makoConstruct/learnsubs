/** The learnsub format written by learnsubs/render.py (out/<name>.json), and the theme. */
import defaultTheme from '../../../../themes/default.json';
import type { TranslationKind } from '../learnsub/versions';
import { normalizeLanguage } from '../languages';
import { t } from '../i18n/index.svelte';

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
	/** a translation word in each other script its translation is stored in (languages.json `second`): Serbian, stored
	 * in Cyrillic, in Latin. A cowatch host sends these on, so each viewer reads in their own (inScript). */
	scripts?: Record<string, { surface: string; core: string }>;
}

/** Whether any translation word of `units` has its form in `script`. */
export const hasScript = (units: Unit[], script: string) =>
	units.some((u) => u.tr_words.some((w) => !!w.scripts && Object.hasOwn(w.scripts, script)));
/** `units` as they are read in `script`: each translation word that has that form shows it. The same units where
 * there is no script to read in or no word has it. */
export function inScript(units: Unit[], script: string | null): Unit[] {
	if (!script || !hasScript(units, script)) return units;
	return units.map((u) => ({ ...u, tr_words: u.tr_words.map((w) => {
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
export type Theme = typeof defaultTheme & { reading_inline?: boolean; max_romaji_cols?: number };
export const DEFAULT_THEME: Theme = defaultTheme;

/** Normalize cached/co-watch render data before it reaches the current-only player. Version 2 and older came from
 * players whose translations were all English. */
export function parseLearnsub(raw: unknown): Learnsub {
	const d = raw as { version?: number; translations?: unknown; units?: unknown; audioTrack?: number; subtitleOffsetSeconds?: number };
	if (!d || typeof d !== 'object') throw new Error(t('watch.error.notLearnsub'));
	if (d.version !== undefined && d.version !== 1 && d.version !== 2 && d.version !== 3) throw new Error(t('watch.error.newerLearnsub'));
	const units = (rawUnits: unknown): Unit[] => {
		if (!Array.isArray(rawUnits)) throw new Error(t('watch.error.invalidUnits'));
		const ids = new Set<number>(); // the player keys units by id
		return rawUnits.map((u) => {
			if (!u || !Number.isFinite(u.start) || !Number.isFinite(u.end) || u.end < u.start)
				throw new Error(t('watch.error.invalidUnitTiming'));
			if (!Number.isSafeInteger(u.id) || ids.has(u.id)) throw new Error(t('watch.error.invalidUnitId'));
			ids.add(u.id);
			const src_words = u.src_words ?? u.ja_words ?? [], tr_words = u.tr_words ?? u.en_words ?? []; // en_words: files and cowatch peers from before the rename
			const form = (w: unknown): w is { surface: string; core: string } => typeof (w as Word)?.surface === 'string' && typeof (w as Word)?.core === 'string';
			const forms = (x: unknown) => x === undefined || (!!x && typeof x === 'object' && !Array.isArray(x) && Object.values(x).every(form));
			if (![src_words, tr_words].every(ws => Array.isArray(ws) && ws.every(form)) || !tr_words.every((w: Word) => forms(w.scripts)))
				throw new Error(t('watch.error.invalidWords'));
			if (u.influence != null && (!Array.isArray(u.influence) || u.influence.length !== tr_words.length ||
				u.influence.some((row: unknown) => !Array.isArray(row) || row.length !== src_words.length || row.some(n => !Number.isFinite(n)))))
				throw new Error(t('watch.error.invalidInfluence'));
			return { id: u.id, start: u.start, end: u.end, src_words, tr_words, influence: u.influence ?? null };
		});
	};
	let translations: RenderTranslation[] = [];
	if (d.version === 3) {
		if (!Array.isArray(d.translations)) throw new Error(t('watch.error.noTranslation'));
		translations = d.translations.map((tr) => {
			if (!tr || (tr.kind !== 'subtitles' && tr.kind !== 'gloss') || typeof tr.language !== 'string') throw new Error(t('watch.error.invalidTranslation'));
			return { kind: tr.kind, language: normalizeLanguage(tr.language), units: units(tr.units) };
		});
	} else if (d.version === 2) {
		const old = (d.translations ?? {}) as Record<string, unknown>;
		if (old.english !== undefined) translations.push({ kind: 'subtitles', language: 'en', units: units(old.english) });
		if (old.gloss !== undefined) translations.push({ kind: 'gloss', language: 'en', units: units(old.gloss) });
	} else translations = [{ kind: 'subtitles', language: 'en', units: units(d.units) }];
	if (!translations.length) throw new Error(t('watch.error.noTranslation'));
	return {
		version: 3, translations, units: translations[0].units,
		...(d.audioTrack !== undefined && { audioTrack: d.audioTrack }),
		...(Number.isFinite(d.subtitleOffsetSeconds) && { subtitleOffsetSeconds: d.subtitleOffsetSeconds })
	};
}
