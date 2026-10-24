/** The learnsub file (learnsubs/timings.py): timings and influences, with words referred to by position in their
 * subtitle cue. The archive's copy carries each cue's text and is sealed (sealed.ts); a timings file from disk
 * doesn't, and `rebuild` puts the text back from the viewer's own subtitle files. */
import { crc32, type SubCue } from '../subs/parse';
import type { Learnsub, Word } from './learnsub';
import { defaultTranslation, validateTimings, type Timings, type CueTrack } from '../learnsub/versions';
import { t } from '../i18n/index.svelte';
export type { Timings } from '../learnsub/versions';

type Side = 'src' | 'tr'; // the spoken language and the translation
type Runs = number[]; // [a, b, a2, b2, ...]: spans of the cue's canonical text

export interface TrackMatch {
	found: number;
	total: number;
}

export function isTimings(x: unknown): x is Timings {
	try { validateTimings(x); return true; } catch { return false; }
}

/** The text of each of the track's cues, found in the viewer's subtitles by crc32, nearest start time. */
function matchTrack(track: CueTrack, subs: SubCue[] | undefined): (string | null)[] {
	const byCrc = new Map<string, SubCue[]>();
	for (const c of subs ?? []) {
		const k = crc32(c.text);
		byCrc.set(k, [...(byCrc.get(k) ?? []), c]);
	}
	return track.cues.map(([start, , crc]) => {
		const cands = byCrc.get(crc);
		if (!cands) return null;
		const best = cands.reduce((a, b) => (Math.abs(b.start - start) < Math.abs(a.start - start) ? b : a));
		return Math.abs(best.start - start) < 10_000 ? best.text : null;
	});
}

const CORE = /^[^\p{L}\p{N}\p{M}_]+|[^\p{L}\p{N}\p{M}_]+$/gu;
const word = (text: string | null, runs: Runs): Word => {
	let s = '';
	const characters = [...(text ?? '')]; // Python references Unicode codepoints, not UTF-16 units.
	for (let k = 0; k < runs.length; k += 2) s += characters.slice(runs[k], runs[k + 1]).join('');
	s = s.replace(/\n/g, ' ');
	return { surface: s, core: s.replace(CORE, '') };
};

/** Rebuilds the learnsub, from its own text or else from subtitle files. These can come in any order (several
 * tracks of a video, say): each track of the learnsub takes whichever file matches it best. */
function rebuildTranslation(learnsub: Timings, subs: SubCue[][], selection: number) {
	const translation = learnsub.translations[selection];
	if (!translation) throw new Error(t('watch.error.noSuchTranslation'));
	const tracks = { src: learnsub.source, tr: translation };
	const best = (side: Side) => {
		let top: (string | null)[] = tracks[side].cues.map(() => null);
		for (const s of subs) {
			const texts = matchTrack(tracks[side], s);
			if (texts.filter((x) => x !== null).length > top.filter((x) => x !== null).length) top = texts;
		}
		return tracks[side].texts?.map((text, i) => text ?? top[i]) ?? top;
	};
	const texts = { src: best('src'), tr: best('tr') };
	const units = translation.units.map((u, id) => {
		const src = u.src.map(([cue, runs, start, end], j): Word => {
			const r = u.read?.[j];
			return { ...word(texts.src[cue], runs), cue, start, end, ...(r && { kana: r[0], romaji: r[1] }) };
		});
		const tr = u.tr.map(([cue, runs], i) => {
			// A word starts a line when it starts its cue, or the cue's text breaks the line since the previous word.
			const text = texts.tr[cue], prev = u.tr[i - 1]?.[0] === cue ? u.tr[i - 1][1] : null;
			const br = !prev || (!!text && !!prev.length && !!runs.length && [...text].slice(prev.at(-1), runs[0]).includes('\n'));
			return { ...word(text, runs), ...(br && { br }) };
		});
		// Words whose cue isn't in the viewer's subtitles are dropped, with their influences.
		const keepS = src.flatMap((w, j) => (w.surface ? [j] : []));
		const keepE = tr.flatMap((w, i) => (w.surface ? [i] : []));
		const influence = u.influence && keepS.length ? keepE.map((i) => keepS.map((j) => u.influence![i][j])) : u.influence && null;
		return { id, start: u.start, end: u.end, src_words: keepS.map((j) => src[j]), tr_words: keepE.map((i) => tr[i]), influence };
	});
	const stat = (side: Side): TrackMatch => ({
		found: texts[side].filter((x) => x !== null).length,
		total: tracks[side].cues.length
	});
	return { units, match: { src: stat('src'), tr: stat('tr') }, texts };
}

/** All callers normalize at the load boundary; rendering sees only the current format. */
export function rebuild(t: Timings, subs: SubCue[][] = [], selection = defaultTranslation(t, 'en')):
	{ learnsub: Learnsub; match: Record<Side, TrackMatch>; texts: Record<Side, (string | null)[]> } {
	const selected = rebuildTranslation(t, subs, selection);
	const translations = t.translations.map(({ kind, language }, i) =>
		({ kind, language, units: i === selection ? selected.units : rebuildTranslation(t, subs, i).units }));
	return { learnsub: { version: 3, units: selected.units, translations,
		...(t.audioTrack !== undefined && { audioTrack: t.audioTrack }),
		...(t.subtitleOffsetSeconds !== undefined && { subtitleOffsetSeconds: t.subtitleOffsetSeconds }) },
		match: selected.match, texts: selected.texts };
}

export function hasTexts(t: Timings): boolean {
	return !!t.source.texts && t.source.texts.every(text => text !== null)
		&& t.translations.every(track => !!track.texts && track.texts.every(text => text !== null));
}

/** Fill missing legacy text for every translation, retaining already embedded text. */
export function withTexts(t: Timings, subs: SubCue[][] = []): Timings {
	// Inputs can be Svelte proxies; copy only the records whose text fields we fill.
	const result: Timings = { ...t, source: { ...t.source }, translations: [...t.translations] };
	t.translations.forEach((translation, i) => {
		const { texts } = rebuildTranslation(t, subs, i);
		result.source.texts = texts.src;
		result.translations[i] = { ...translation, texts: texts.tr };
	});
	return result;
}
