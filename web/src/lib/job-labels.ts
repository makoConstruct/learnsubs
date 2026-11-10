import { baseName } from './saveas';

/** A job's learnsub saved as the video it was made from, else as the job's title less what file systems refuse, and less
 * a video's extension (a plain cowatch film's title is its file's name; next-film.ts). */
export const downloadName = (handleName: string | null, title: string) =>
	`${handleName ? baseName(handleName) : title.replace(/\.(mkv|mp4|webm|m4v|mov|avi)$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'learnsub'}.ass`;

/** " · 2024 · Season 1, episode 3", what follows a job's title (and its other titles) in its kicker: the episode only
 * with both its numbers. */
export function jobKickerTail(job: { year?: number; media?: { kind: string; seasonNumber?: number; episodeNumber?: number } },
	seasonEpisode: (season: number, episode: number) => string) {
	const m = job.media;
	const episode = m?.kind === 'episode' && m.seasonNumber !== undefined && m.episodeNumber !== undefined ? seasonEpisode(m.seasonNumber, m.episodeNumber) : '';
	return [job.year, episode].filter(Boolean).map((part) => ` · ${part}`).join('');
}

/** Why a job failed, as its page says it (job.fail.<code>): the codes jobs.ts and the pipeline (report.py's Refused)
 * store. Any other, and a job from before codes, which has only its English detail, is `other`. */
const FAILURES = new Set(['cancelled', 'expired', 'noReport', 'subsMismatch', 'subsCoverage', 'subsTooLong', 'noDialogue', 'freeLimit',
	'audioLonger', 'keyMismatch']);
export const failure = (code: string | undefined) => (code !== undefined && FAILURES.has(code) ? code : 'other');

/** Why a done job's supplied subtitles weren't added, as its page says it (job.fail.<code>): only the codes a skipped
 * translation is refused with (learnsubs/job.py check_chars, check_coverage; ingest.py), whose words fit subtitles that
 * were left out. Any other says nothing. */
const SKIPPED = new Set(['subsCoverage', 'subsTooLong', 'noDialogue', 'freeLimit']);
export const skippedReason = (code?: string): string | null => (code !== undefined && SKIPPED.has(code) ? code : null);
