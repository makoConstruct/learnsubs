import { baseName } from './saveas';

/** A job's learnsub saved as the video it was made from, else as the job's title less what file systems refuse, and less
 * a video's extension (a plain cowatch film's title is its file's name; next-film.ts), followed by its translation's
 * `tag` (translationTags). */
export const downloadName = (handleName: string | null, title: string, tag?: string) => `${stem(handleName, title)}${tag ? `.${tag}` : ''}.ass`;
/** Several of a video's learnsubs, zipped (saveas.ts saveZip), named as downloadName names one. */
export const zipName = (handleName: string | null, title: string) => `${stem(handleName, title)}.learnsubs.zip`;
const stem = (handleName: string | null, title: string) =>
	handleName ? baseName(handleName) : title.replace(/\.(mkv|mp4|webm|m4v|mov|avi)$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'learnsub';

/** What each translation's file is tagged with ("learnsub.en", "gloss.zh-TW"), so a video's learnsubs sit side by side
 * and players list each as a track in its language: mpv, VLC and Jellyfin read the language from the last part before
 * the extension. The kind before it keeps them apart from the video's own subtitles ("Film.en.ass"), and a number tells
 * two of one kind and language apart. */
export function translationTags(list: readonly { kind: string; language: string; region?: string }[]) {
	const seen = new Map<string, number>();
	return list.map((x) => {
		const base = translationTag(x), { kind, language, region } = x, lang = region ? `${language}-${region}` : language;
		const n = (seen.get(base) ?? 0) + 1;
		seen.set(base, n);
		return n === 1 ? base : `${kind === 'gloss' ? 'gloss' : 'learnsub'}${n}.${lang}`;
	});
}
/** A translation's own tag, the same for it in every version: "learnsub.en", "gloss.zh-TW". */
export const translationTag = ({ kind, language, region }: { kind: string; language: string; region?: string }) =>
	`${kind === 'gloss' ? 'gloss' : 'learnsub'}.${region ? `${language}-${region}` : language}`;

/** Of a recording's versions, the newest of each translation (by translationTag), the newest version first: what a
 * download of all its translations holds. */
export function newestTranslations<V extends { _id: string; createdAt: number; translations: readonly { kind: string; language: string; region?: string }[] }>(versions: readonly V[]) {
	const seen = new Set<string>(), picked: { version: V; tag: string }[] = [];
	for (const version of [...versions].sort((a, b) => b.createdAt - a.createdAt))
		for (const x of version.translations) {
			const tag = translationTag(x);
			if (!seen.has(tag)) { seen.add(tag); picked.push({ version, tag }); }
		}
	return picked;
}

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
