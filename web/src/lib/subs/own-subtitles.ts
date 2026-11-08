/** A video's own subtitle tracks as translations it could add to a source it has opened (/watch): which can be chosen,
 * and what would be uploaded for them. */
import { analyseSubtitles, type SubAnalysis } from './analyse';
import { dialogueTexts, subtitleLanguage } from './text-language';
import { ms, srtOf, srtStamp, STAMP } from './parse';
import { isSecondaryTrack, trackLanguage } from '../render/track-choice';
import { isTranslationLanguage, normalizeLanguage } from '../languages';

type Span = { readonly start: number; readonly end: number };

// How much of a source's dialogue a track must cover. Signs-only and partial tracks and tracks for another cut fall below
// it, and pairing would leave most of the film without them. serve.MIN_SOURCE_OVERLAP says the same to the pipeline.
export const MIN_SOURCE_OVERLAP = 0.5;

/** Spans sorted and joined where they meet. */
function joined(spans: readonly Span[]) {
	const out: { start: number; end: number }[] = [];
	for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
		const last = out.at(-1);
		if (last && start <= last.end) last.end = Math.max(last.end, end);
		else out.push({ start, end });
	}
	return out;
}

/** The fraction of the source's dialogue time a track's cues cover, both on the source's timeline. serve.subtitle_overlap. */
export function subtitleOverlap(cues: readonly Span[], sourceCues: readonly Span[]): number {
	const source = joined(sourceCues), track = joined(cues);
	const total = source.reduce((sum, s) => sum + s.end - s.start, 0);
	if (!total) return 0;
	let covered = 0, i = 0;
	for (const s of source) {
		while (i < track.length && track[i].end <= s.start) i++;
		for (let j = i; j < track.length && track[j].start < s.end; j++) covered += Math.min(s.end, track[j].end) - Math.max(s.start, track[j].start);
	}
	return covered / total;
}

const assStamp = (t: number) => {
	const iso = new Date(Math.round(t / 10) * 10).toISOString();
	return `${+iso.slice(11, 13)}:${iso.slice(14, 22)}`;
};
const ASS_LINE = /^((?:Dialogue|Comment):[^,]*,)([^,]*),([^,]*)(,.*)$/;
const stampsOf = (text: string) => [...text.matchAll(STAMP)].map((m) => ms(m[1], m[2], m[3], m[4]));

/** An SRT or ASS file with its lines' times moved by `seconds`. A line that would then end by the film's start is left out;
 * one that would begin before it begins there. */
export function shiftSubtitles(text: string, seconds: number): string {
	const by = Math.round(seconds * 1000);
	if (!by) return text;
	const out: string[] = [];
	let dropping = false; // an SRT cue's lines, up to the next cue's times: the number before those stays as the kept cue's
	for (const line of text.split('\n')) {
		const ass = line.match(ASS_LINE), times = ass ? stampsOf(`${ass[2]} ${ass[3]}`) : stampsOf(line);
		if (times.length !== 2 || !(ass || line.includes('-->'))) {
			if (!dropping) out.push(line);
			continue;
		}
		const [start, end] = times.map((t) => Math.max(0, t + by));
		dropping = end <= 0;
		if (dropping) { if (ass) dropping = false; continue; }
		out.push(ass ? `${ass[1]}${assStamp(start)},${assStamp(end)}${ass[4]}` : `${srtStamp(start)} --> ${srtStamp(end)}`);
	}
	return out.join('\n');
}

export type TrackOption<T> = {
	track: T;
	language: string;
	untagged: boolean; // read as the viewer's language: its tag and name don't say
	text: string; // the file to upload: on the source's timeline
	analysis: SubAnalysis;
	usable: boolean;
};

export type SubsContext = { spoken: string; viewer: string; has: readonly string[]; sourceCues: readonly Span[]; offsetSeconds: number };

/** The language a track would be added to a source in, or null when it can't be: a commentary, a language that can't be
 * a translation, the film's own (a viewer's translation in the film's language isn't one) or one the source has subtitles
 * in. What a track says of itself decides this, with nothing of its text read. */
export function offerableLanguage(track: { language: string; name: string }, { spoken, viewer, has }: Pick<SubsContext, 'spoken' | 'viewer' | 'has'>, lines?: readonly string[]) {
	// Untagged and unnamed: its text, once read, can say what it's in; else it's taken to be the viewer's.
	const tag = trackLanguage(track), untagged = tag === 'und', language = untagged ? subtitleLanguage({}, lines, viewer) : tag;
	if (isSecondaryTrack(track) || !isTranslationLanguage(language) || normalizeLanguage(language) === normalizeLanguage(spoken) || has.includes(language)) return null;
	return { language, untagged };
}

/** The tracks offerable to a source, as read. They can be used if, on the source's timeline, they have dialogue and cover
 * enough of it. `offsetSeconds` is what the player adds to a member's time for the source's (open-entry: sourceOffset). */
export function translationTrackOptions<T extends { language: string; name: string; text: string }>(tracks: readonly T[], context: SubsContext): TrackOption<T>[] {
	const { sourceCues, offsetSeconds } = context;
	const other = srtOf(sourceCues.map((c) => ({ start: c.start, end: c.end, text: '-' }))); // its times tell typeset dialogue from signs, as the pipeline's does
	return tracks.flatMap((track) => {
		const offerable = offerableLanguage(track, context, dialogueTexts(track.text));
		if (!offerable) return [];
		const text = shiftSubtitles(track.text, offsetSeconds), analysis = analyseSubtitles(text, other);
		const usable = analysis.dialogue > 0 && subtitleOverlap(analysis.times, sourceCues) >= MIN_SOURCE_OVERLAP;
		return [{ track, ...offerable, text, analysis, usable }];
	});
}
