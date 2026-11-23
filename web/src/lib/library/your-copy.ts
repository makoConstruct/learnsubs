import { audioTrackLanguage, isSecondaryTrack, trackLanguage, type AudioChoice } from '../render/track-choice';

/** A row of entries.byFile, as far as a title's page reads it: a recording the archive knows the viewer's file for, the
 * file's audio track for it, and whether it is a compatible copy (matched by comparing audio) and not the exact file. */
export type FileRow<E extends { _id: string; workId?: string }> = { entry: E; audioTrack: number | null; compatible: boolean };

/** What a title's page (`workId`) makes of the archive's rows for a file. `matched`: the row for each of this title's
 * recordings the file is known for, by recording id. `elsewhere`: where it fits none of them, the first recording it is
 * known for instead (another title's, or one with no title), to point the viewer there. `unknown`: no row at all, so a
 * new recording could be made from it. */
export function copyState<E extends { _id: string; workId?: string }>(rows: readonly FileRow<E>[], workId: string):
	{ matched: Map<string, FileRow<E>>; elsewhere: FileRow<E> | null; unknown: boolean } {
	const matched = new Map<string, FileRow<E>>();
	for (const row of rows) if (row.entry.workId === workId && !matched.has(row.entry._id)) matched.set(row.entry._id, row);
	return { matched, elsewhere: matched.size ? null : rows[0] ?? null, unknown: !rows.length };
}

/** The file's audio track to compare with each recording it isn't known for (`matched`: the ids of those it is), by
 * recording id: its first track in the recording's language (audioTrackLanguage: one tagged only Chinese is Cantonese
 * when its title says so) that isn't commentary or description. A file whose one track says no language is compared with
 * each. A recording the file has no such track for is left out. */
export function compareTracks(recordings: readonly { _id: string; lang: string }[], matched: ReadonlySet<string>,
	audio: readonly AudioChoice[]): Map<string, number> {
	const full = audio.filter((a) => !isSecondaryTrack(a));
	const untagged = audio.length === 1 && trackLanguage({ language: audio[0].language, name: audio[0].name ?? '' }) === 'und' ? full[0] : undefined;
	const tracks = new Map<string, number>();
	for (const r of recordings) {
		if (matched.has(r._id)) continue;
		const track = full.find((a) => audioTrackLanguage(a) === r.lang) ?? untagged;
		if (track) tracks.set(r._id, track.number);
	}
	return tracks;
}
