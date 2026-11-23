import { chooseSubtitles, isPartialSubtitle, trackLanguage, type AudioChoice, type TrackChoice } from '../render/track-choice';
import type { Level } from './level';

/** The file's text track a new version in this family would be made from, which BetterVersionNotice offers: the one
 * chooseSubtitles takes as the spoken text by default for the family's language, originals and countries of origin
 * (`madeIn`, which choose between a simplified and a traditional Chinese track), with its rules for plain labels, partial
 * tracks and likely dubs. None when it takes none, when the family has no version, or when one of its
 * versions is from supplied subtitles already (whatever its level, or while it is being made). */
export function betterVersionTrack<L extends string>(
	family: { lang: L; originals: readonly string[]; madeIn?: readonly string[]; versions: readonly { kind: 'transcript' | 'subtitles' }[] },
	file: { audio: readonly AudioChoice[]; text: readonly TrackChoice[] },
	viewer: { native: string; learning: string | null },
	spoken: readonly L[]
): number | null {
	if (!family.versions.length || family.versions.some((v) => v.kind === 'subtitles')) return null;
	return chooseSubtitles({ ...file, spoken, ...viewer, originals: family.originals, madeIn: family.madeIn, lang: family.lang }).srcSubs.value;
}

/** What a file can add a version from, in the order /get's Found view lists it: a text track of the file, or a
 * subtitle file the viewer has. */
export type VersionRow = { kind: 'track'; number: number; filled: boolean } | { kind: 'file' };

/** The spoken-language subtitles a file can add a version of this family from, each only where it could raise the
 * family's best level. A track: every full track in the family's language (`file.text` is those /get can make a
 * version from), while the family has no version from supplied subtitles (as betterVersionTrack: whatever its level,
 * or while it is being made); the one a new job would take by default first and `filled`, the rest by number. A
 * file: while no version is of level 3. Nothing on a likely dub, whose subtitles are most likely a translation, or
 * for a family with no version. */
export function versionRows<L extends string>(
	family: { lang: L; originals: readonly string[]; madeIn?: readonly string[]; versions: readonly { kind: 'transcript' | 'subtitles'; level: Level }[] },
	file: { audio: readonly AudioChoice[]; text: readonly TrackChoice[] },
	viewer: { native: string; learning: string | null },
	spoken: readonly L[]
): VersionRow[] {
	if (!family.versions.length) return [];
	const { dub, srcSubs } = chooseSubtitles({ ...file, spoken, ...viewer, originals: family.originals, madeIn: family.madeIn, lang: family.lang });
	if (dub) return [];
	const tracks = family.versions.some((v) => v.kind === 'subtitles') ? []
		: file.text.filter((t) => t.supported && trackLanguage(t) === family.lang && !isPartialSubtitle(t))
			.map((t): VersionRow & { kind: 'track' } => ({ kind: 'track', number: t.number, filled: t.number === srcSubs.value }))
			.sort((a, b) => Number(b.filled) - Number(a.filled) || a.number - b.number);
	return [...tracks, ...(family.versions.some((v) => v.level === 3) ? [] : [{ kind: 'file' } as const])];
}

/** Whether this browser has shown the notice for a family (/watch shows it once a family; /get whenever it holds). */
export const noticeSeen = (entryId: string): boolean => {
	try { return localStorage.getItem(`better-version-seen:${entryId}`) !== null; } catch { return false; /* private window */ }
};
export const markNoticeSeen = (entryId: string): void => {
	try { localStorage.setItem(`better-version-seen:${entryId}`, '1'); } catch { /* private window */ }
};
