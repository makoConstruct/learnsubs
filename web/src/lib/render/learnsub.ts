/** The learnsub format written by learnsubs/render.py (out/<name>.json), and the theme. */
import defaultTheme from '../../../../themes/default.json';
import type { TranslationKind } from '../learnsub/versions';
import { groupsFit, HAN_SCRIPTS, signsFit, type Cue, type HanScript } from '../learnsub/v3';
import { isRegion, normalizeLanguage } from '../languages';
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
	/** the word in each other script its line is stored in, the same word placed in that script's line: a translation
	 * word in its language's second script (languages.json `second`: Serbian, stored in Cyrillic, in Latin), a spoken
	 * word in each rendering of the spoken line (v3.ts SourceTrack `scripts`: Chinese, simplified beside traditional).
	 * A cowatch host sends these on, so each viewer reads in their own (inScript). */
	scripts?: Record<string, { surface: string; core: string }>;
}

/** Whether any spoken or translation word of `units` has its form in `script`. */
export const hasScript = (units: Unit[], script: string) =>
	units.some((u) => [u.src_words, u.tr_words, u.idiom?.words ?? []].some((ws) => ws.some((w) => !!w.scripts && Object.hasOwn(w.scripts, script))));
/** `units` as they are read in two lists of scripts, each in order of preference (a Chinese one and Latin can both be
 * read, each where a line has it: a Serbian translation of a Chinese film): `reader`, the scripts the viewer reads their
 * own language in (native-language.svelte.ts scriptsRead), and `spoken`, those the film's spoken line is drawn in
 * (spokenScriptsRead), which differ where a viewer draws a Cantonese line traditional and reads their Chinese simplified
 * (2026-11-25 design, part 7). Each spoken word that has a form in one of `spoken` shows the first such; each spoken
 * word's gloss, written in the translation's language, likewise from its `glosses` by `reader`, and each translation
 * word by `reader`. The same units where no word has a form in any script of either list. */
export function inScript(units: Unit[], reader: readonly string[], spoken: readonly string[] = reader): Unit[] {
	if (![...reader, ...spoken].some((script) => hasScript(units, script))) return units;
	const first = <T>(forms: Record<string, T> | undefined, scripts: readonly string[]) => {
		const script = forms && scripts.find((s) => Object.hasOwn(forms, s));
		return script ? forms![script] : undefined;
	};
	const shown = (w: Word, scripts: readonly string[]): Word => { const form = first(w.scripts, scripts); return form ? { ...w, surface: form.surface, core: form.core } : w; };
	return units.map((u) => ({ ...u,
		src_words: u.src_words.map((w) => { const gloss = first(w.glosses, reader); return shown(gloss !== undefined ? { ...w, gloss } : w, spoken); }),
		tr_words: u.tr_words.map((w) => shown(w, reader)),
		...(u.idiom && { idiom: { ...u.idiom, words: u.idiom.words.map((w) => shown(w, reader)) } }) }));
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
	/** A gloss's idiom line (v3.ts TimingUnit `idiom`): a natural translation of an idiomatic line, its words lit by
	 * their own influence ([idiom word][src word]) and coloured by their own groups (by places in `src_words` and
	 * `words`), drawn under the translation in Advanced view; omitted for a line without. */
	idiom?: { words: Word[]; influence: number[][] | null; groups?: [number[], number[]][] };
}

/** `script`: for Chinese, the Han script its stored text is in (v3.ts Translation), where the pipeline recorded it.
 * `region`: a gloss in the words of one of its language's regions (v3.ts Translation), left out where it has none. */
export interface RenderTranslation { kind: TranslationKind; language: string; region?: string; script?: HanScript; units: Unit[] }
export interface Learnsub {
	version: 3;
	translations: RenderTranslation[];
	/** for Chinese, the Han script the spoken lines are stored in (v3.ts SourceTrack), where the pipeline recorded it */
	sourceScript?: HanScript;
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
 * (languages.ts READING_AIDS). `show_gloss`: room is planned for the src words' glosses under them (plan.ts planUnit).
 * `show_idiom`: and for a gloss's idiom lines under the translation (Advanced view). `show_tr`: false to draw no translation
 * lines (nor idiom lines), only the spoken words; shown when absent. */
export type Theme = typeof defaultTheme & { reading_inline?: boolean; max_below_cols?: number; show_gloss?: boolean; show_idiom?: boolean; show_tr?: boolean };
export const DEFAULT_THEME: Theme = defaultTheme;

/** Normalize cached/co-watch render data before it reaches the current-only player. What is wrong with it is said as a
 * code (fault.ts): only a cowatch peer's reaches a viewer, as a failed transfer. Version 2 and older came from
 * players whose translations were all English. */
export function parseLearnsub(raw: unknown): Learnsub {
	const d = raw as { version?: number; translations?: unknown; units?: unknown; sourceScript?: unknown; audioTrack?: number; subtitleOffsetSeconds?: number; signs?: unknown };
	if (!d || typeof d !== 'object') throw new Fault('learnsub.notObject');
	// A layer's Han script, absent from a host on a build from before they were recorded (2026-11-23).
	const hanScript = (x: unknown): HanScript | undefined => {
		if (x !== undefined && !HAN_SCRIPTS.includes(x as HanScript)) throw new Fault('learnsub.script');
		return x as HanScript | undefined;
	};
	if (d.version !== undefined && d.version !== 1 && d.version !== 2 && d.version !== 3) throw new Fault('learnsub.newer');
	const sourceScript = hanScript(d.sourceScript);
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
			if (![src_words, tr_words].every(ws => Array.isArray(ws) && ws.every(form) && ws.every(glossed) && ws.every((w: Word) => record(w.scripts, form))))
				throw new Fault('learnsub.words');
			if (u.influence != null && (!Array.isArray(u.influence) || u.influence.length !== tr_words.length ||
				u.influence.some((row: unknown) => !Array.isArray(row) || row.length !== src_words.length || row.some(n => !Number.isFinite(n)))))
				throw new Fault('learnsub.influence');
			if (u.groups !== undefined && !groupsFit(u.groups, u.influence, [src_words.length, tr_words.length])) throw new Fault('learnsub.groups');
			// A gloss's idiom line, absent from a host on a build from before idiom lines (2026-11-30).
			const idiom = u.idiom as Unit['idiom'];
			if (idiom !== undefined) {
				const words = idiom?.words;
				if (!Array.isArray(words) || !words.length || !words.every((w) => form(w) && record(w.scripts, form))
					|| idiom.influence != null && (!Array.isArray(idiom.influence) || idiom.influence.length !== words.length
						|| idiom.influence.some((row: unknown) => !Array.isArray(row) || row.length !== src_words.length || row.some(n => !Number.isFinite(n))))
					|| idiom.groups !== undefined && !groupsFit(idiom.groups, idiom.influence ?? null, [src_words.length, words.length]))
					throw new Fault('learnsub.idiom');
			}
			return { id: u.id, start: u.start, end: u.end, src_words: src_words.map(named), tr_words, influence: u.influence ?? null,
				...(u.groups !== undefined && { groups: u.groups }),
				...(idiom !== undefined && { idiom: { words: idiom.words, influence: idiom.influence ?? null, ...(idiom.groups !== undefined && { groups: idiom.groups }) } }) };
		});
	};
	let translations: RenderTranslation[] = [];
	if (d.version === 3) {
		if (!Array.isArray(d.translations)) throw new Fault('learnsub.noTranslation');
		translations = d.translations.map((tr) => {
			if (!tr || (tr.kind !== 'subtitles' && tr.kind !== 'gloss') || typeof tr.language !== 'string') throw new Fault('learnsub.translation');
			const script = hanScript(tr.script), language = normalizeLanguage(tr.language);
			// A gloss's region, absent from a host on a build from before regions (2026-11-23).
			if (tr.region !== undefined && (tr.kind !== 'gloss' || typeof tr.region !== 'string' || !isRegion(language, tr.region)))
				throw new Fault('learnsub.region');
			return { kind: tr.kind, language, ...(tr.region !== undefined && { region: tr.region as string }), ...(script && { script }), units: units(tr.units) };
		});
	} else if (d.version === 2) {
		const old = (d.translations ?? {}) as Record<string, unknown>;
		if (old.english !== undefined) translations.push({ kind: 'subtitles', language: 'en', units: units(old.english) });
		if (old.gloss !== undefined) translations.push({ kind: 'gloss', language: 'en', units: units(old.gloss) });
	} else translations = [{ kind: 'subtitles', language: 'en', units: units(d.units) }];
	if (!translations.length) throw new Fault('learnsub.noTranslation');
	return {
		version: 3, translations, units: translations[0].units,
		...(sourceScript && { sourceScript }),
		...(d.audioTrack !== undefined && { audioTrack: d.audioTrack }),
		...(Number.isFinite(d.subtitleOffsetSeconds) && { subtitleOffsetSeconds: d.subtitleOffsetSeconds }),
		// Signs that aren't sound are left out: the film plays without them.
		...(signsFit(d.signs) && { signs: d.signs })
	};
}
