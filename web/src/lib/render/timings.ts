/** The learnsub file (learnsubs/timings.py): timings and influences, with words referred to by position in their
 * subtitle cue. The archive's copy carries each cue's text and is sealed (sealed.ts); a timings file from disk
 * doesn't, and `rebuild` puts the text back from the viewer's own subtitle files. */
import { crc32, type SubCue } from '../subs/parse';
import type { Learnsub, Word } from './learnsub';

type Side = 'src' | 'en';
type Runs = number[]; // [a, b, a2, b2, ...]: spans of the cue's canonical text

export interface Timings {
	format: 'learnsub-timings';
	version: 1;
	lang: string;
	/** Selected audio track number in the original video. Absent in older files. */
	audioTrack?: number;
	/** Playback correction for this copy and selected track; canonical times stay unchanged. */
	subtitleOffsetSeconds?: number;
	tracks: Record<Side, { cues: [number, number, string][] }>;
	units: {
		start: number;
		end: number;
		src: [number, Runs, number | null, number | null][];
		en: [number, Runs][];
		influence: number[][] | null;
		read?: [string, string][]; // each src word's [kana, romaji]: only in the archive's copy, for Japanese
	}[];
	texts?: Record<Side, (string | null)[]>; // each cue's canonical text
}

export interface TrackMatch {
	found: number;
	total: number;
}

export function isTimings(x: unknown): x is Timings {
	return (x as Timings)?.format === 'learnsub-timings';
}

/** The text of each of the track's cues, found in the viewer's subtitles by crc32, nearest start time. */
function matchTrack(track: Timings['tracks'][Side], subs: SubCue[] | undefined): (string | null)[] {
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
	if (text) for (let k = 0; k < runs.length; k += 2) s += text.slice(runs[k], runs[k + 1]);
	s = s.replace(/\n/g, ' ');
	return { surface: s, core: s.replace(CORE, '') };
};

/** Rebuilds the learnsub, from its own text or else from subtitle files. These can come in any order (several
 * tracks of a video, say): each track of the learnsub takes whichever file matches it best. */
export function rebuild(
	t: Timings,
	subs: SubCue[][] = []
): { learnsub: Learnsub; match: Record<Side, TrackMatch>; texts: Record<Side, (string | null)[]> } {
	const best = (side: Side) => {
		let top: (string | null)[] = t.tracks[side].cues.map(() => null);
		for (const s of subs) {
			const texts = matchTrack(t.tracks[side], s);
			if (texts.filter((x) => x !== null).length > top.filter((x) => x !== null).length) top = texts;
		}
		return top;
	};
	const texts = t.texts ?? { src: best('src'), en: best('en') };
	const units = t.units.map((u, id) => {
		const src = u.src.map(([cue, runs, start, end], j): Word => {
			const r = u.read?.[j];
			return { ...word(texts.src[cue], runs), start, end, ...(r && { kana: r[0], romaji: r[1] }) };
		});
		const en = u.en.map(([cue, runs], i) => {
			// A word starts a line when it starts its cue, or the cue's text breaks the line since the previous word.
			const text = texts.en[cue], prev = u.en[i - 1]?.[0] === cue ? u.en[i - 1][1] : null;
			const br = !prev || (!!text && !!prev.length && !!runs.length && text.slice(prev.at(-1), runs[0]).includes('\n'));
			return { ...word(text, runs), ...(br && { br }) };
		});
		// Words whose cue isn't in the viewer's subtitles are dropped, with their influences.
		const keepS = src.flatMap((w, j) => (w.surface ? [j] : []));
		const keepE = en.flatMap((w, i) => (w.surface ? [i] : []));
		const influence = u.influence && keepS.length ? keepE.map((i) => keepS.map((j) => u.influence![i][j])) : u.influence && null;
		return { id, start: u.start, end: u.end, src_words: keepS.map((j) => src[j]), en_words: keepE.map((i) => en[i]), influence };
	});
	const stat = (side: Side): TrackMatch => ({
		found: texts[side].filter((x) => x !== null).length,
		total: t.tracks[side].cues.length
	});
	return { learnsub: { units, ...(t.audioTrack !== undefined && { audioTrack: t.audioTrack }),
		...(Number.isFinite(t.subtitleOffsetSeconds) && { subtitleOffsetSeconds: t.subtitleOffsetSeconds }) }, match: { src: stat('src'), en: stat('en') }, texts };
}
