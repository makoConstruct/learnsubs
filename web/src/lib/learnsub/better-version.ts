import { chooseSubtitles, type AudioChoice, type TrackChoice } from '../render/track-choice';

/** The file's text track a new version in this family would be made from, which BetterVersionNotice offers: the one
 * chooseSubtitles takes as the spoken text by default for the family's language and originals, with its rules for plain
 * labels, partial tracks and likely dubs. None when it takes none, when the family has no version, or when one of its
 * versions is from supplied subtitles already (whatever its level, or while it is being made). */
export function betterVersionTrack<L extends string>(
	family: { lang: L; originals: readonly string[]; versions: readonly { kind: 'transcript' | 'subtitles' }[] },
	file: { audio: readonly AudioChoice[]; text: readonly TrackChoice[] },
	viewer: { native: string; learning: string | null },
	spoken: readonly L[]
): number | null {
	if (!family.versions.length || family.versions.some((v) => v.kind === 'subtitles')) return null;
	return chooseSubtitles({ ...file, spoken, ...viewer, originals: family.originals, lang: family.lang }).srcSubs.value;
}

/** Whether this browser has shown the notice for a family (/watch shows it once a family; /get whenever it holds). */
export const noticeSeen = (entryId: string): boolean => {
	try { return localStorage.getItem(`better-version-seen:${entryId}`) !== null; } catch { return false; /* private window */ }
};
export const markNoticeSeen = (entryId: string): void => {
	try { localStorage.setItem(`better-version-seen:${entryId}`, '1'); } catch { /* private window */ }
};
