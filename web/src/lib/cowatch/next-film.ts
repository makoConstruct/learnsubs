import type { ConvexClient } from 'convex/browser';
import { api } from '../../../convex/_generated/api';
import { t } from '../i18n/index.svelte';
import { openForViewer } from '../learnsub/open-entry';
import { defaultTranslation, hasTranslation } from '../learnsub/versions';
import type { ArchiveMatch } from '../media/archive-match';
import { videoDuration } from '../media/probe';
import { learningLanguage } from '../native-language.svelte';
import { embeddedAudio } from '../render/embedded-audio';
import { rebuild } from '../render/timings';
import { defaultAudio } from '../render/track-choice';
import { VIDEO_TYPES } from '../saveas';
import { embeddedSubtitles } from '../subs/embedded';
import type { Meta } from './meta';

/** A film a controller puts on in place of the one that's on, as /watch's share() would start a session with it. */
export type NextFilm = { meta: Meta; duration: number };

const EXTENSIONS = VIDEO_TYPES.flatMap((p) => Object.values(p.accept).flat());
export const isVideoFile = (f: File) => f.type.startsWith('video/') || EXTENSIONS.some((x) => f.name.toLowerCase().endsWith(x));

/** The film that's on, put on by this peer from this file: picking it again changes nothing. */
export const sameFilm = (film: { fp?: string; source: string } | null, fp: string, me: string) => film?.fp === fp && film.source === me;

async function duration(file: File) {
	const seconds = await videoDuration(file);
	if (seconds === undefined) throw new Error(t('site.series.noVideo'));
	return seconds;
}

async function audio(file: File) {
	const choices = await embeddedAudio(file);
	if (choices.length && !choices.some((c) => c.supported)) throw new Error(t('watch.error.noDecodableAudio'));
	return choices;
}

export async function plainFilm(file: File): Promise<NextFilm> {
	const seconds = await duration(file), choices = await audio(file);
	const audioTrack = defaultAudio(choices, learningLanguage.code);
	const subtitles = await embeddedSubtitles(file).catch(() => []);
	return { meta: { kind: 'plain', title: file.name, ...(audioTrack !== null && { audioTrack }), subtitles }, duration: seconds };
}

/** The matched entry's learnsub, opened with this file, from the viewer's default source, in the viewer's translation;
 * a source with no translation yet is the plain film, in the track it was made from, as /watch plays it. */
export async function learnsubFilm(client: ConvexClient, file: File, fp: string, match: ArchiveMatch, native: string): Promise<NextFilm> {
	const entry = await client.query(api.entries.byNo, { no: match.no });
	if (!entry) throw new Error(t('watch.error.noTimings'));
	const seconds = await duration(file), choices = await audio(file);
	const { sources } = await client.query(api.entries.layers, { entryId: entry._id });
	const { timings, matchedAudioTrack } = await openForViewer(client, entry, file, fp, native, sources);
	const audioTrack = matchedAudioTrack ?? timings.audioTrack ?? defaultAudio(choices, timings.lang);
	if (!hasTranslation(timings))
		return { meta: { kind: 'plain', title: entry.title, ...(audioTrack !== null && { audioTrack }), subtitles: [] }, duration: seconds };
	const { learnsub } = rebuild(timings, defaultTranslation(timings, native));
	return { meta: { learnsub: { ...learnsub, ...(audioTrack !== null && { audioTrack }),
		subtitleOffsetSeconds: timings.subtitleOffsetSeconds ?? 0 }, lang: timings.lang, title: entry.title }, duration: seconds };
}
