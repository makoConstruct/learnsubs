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
