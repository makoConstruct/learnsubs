import { isOriginalLanguage, languageFromName, languageName, normalizeLanguage } from '../languages';
import { t } from '../i18n/index.svelte';
/** Embedded metadata wins; names fill missing language tags and distinguish full dialogue from partial tracks. */
export type TrackChoice = Readonly<{
	number: number; language: string; name: string; isDefault: boolean; supported: boolean;
	isForced?: boolean; commentary?: boolean; description?: boolean; original?: boolean;
}>;

const words = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function trackLanguage(track: Pick<TrackChoice, 'language' | 'name'>): string {
	const tag = normalizeLanguage(track.language);
	if (tag && !['und', 'mul', 'zxx', 'mis'].includes(tag)) return tag;
	return languageFromName(track.name) ?? 'und';
}

function best(tracks: readonly TrackChoice[], score: (t: TrackChoice) => number): number | null {
	const candidates = tracks.filter((t) => t.supported);
	return candidates.reduce<TrackChoice | null>((a, b) => !a || score(b) > score(a) ? b : a, null)?.number ?? null;
}

/** A commentary or description track: never what a film's dialogue is matched by, or played by default. */
export function isSecondaryTrack(t: { name?: string; commentary?: boolean; description?: boolean }): boolean {
	return !!(t.commentary || t.description || /\b(commentary|descriptive|audio description|described audio)\b/.test(words(t.name ?? '')));
}

export function defaultAudio(tracks: readonly TrackChoice[], language: string | null): number | null {
	const preferred = language && trackLanguage({ language, name: '' });
	return best(tracks, (t) => {
		return (trackLanguage(t) === preferred ? 100 : 0) - (isSecondaryTrack(t) ? 200 : 0) + (t.isDefault ? 5 : 0) + (t.original ? 3 : 0);
	});
}

/** The language a learnsub would be made in, from the audio tracks' language tags: the first of `preferred` (a series'
 * languages, then the one the viewer is learning) that a track is in, else the first of `spoken` the tracks are in other
 * than the viewer's own (`native`; a dual-audio release's dub in their own language is not what they came to learn),
 * else their own. Null when no track is in one of `spoken`. */
export function defaultSpoken<L extends string>(audio: readonly string[], spoken: readonly L[], preferred: readonly L[], native: string): L | null {
	const tagged = audio.map((a) => spoken.find((l) => normalizeLanguage(a) === l)).filter((l): l is L => !!l);
	return preferred.find((l) => tagged.includes(l)) ?? tagged.find((l) => l !== native) ?? tagged[0] ?? null;
}

/** The fullest track in `language` (the viewer's own, for translations), or null. */
export function defaultSubtitles(tracks: readonly TrackChoice[], language: string): number | null {
	return best(tracks.filter((t) => trackLanguage(t) === language), (t) => {
		const name = words(t.name);
		const full = /\b(full|dialogue|dialog)\b/.test(name) && !/\b(no|non) dialogue\b/.test(name);
		const partial = t.isForced || (!full && (/\b(signs?|songs?|forced)\b/.test(name) || /\bs\s*[&+/]\s*s\b/i.test(t.name)));
		return (full ? 20 : 0) - (partial ? 100 : 0) + (t.isDefault ? 3 : 0) - (/\b(sdh|cc|hearing impaired)\b/.test(name) ? 1 : 0);
	});
}

/** Partial translations are never a source transcript, regardless of the language tag. */
export function isPartialSubtitle(track: Pick<TrackChoice, 'name' | 'isForced' | 'commentary' | 'description'>): boolean {
	const name = words(track.name ?? '');
	return !!(track.isForced || track.commentary || track.description ||
		/\b(signs?|songs?|forced|karaoke|lyrics?|typesetting|partial|foreign|op|ed|opening|ending|commentary|description)\b|\bs s\b|\b(?:no|non) dialogue\b/.test(name));
}

/** Whether `language` is probably a dub, where subtitles in it are most likely a translation of the original and not
 * what's said. `originals`: the work's original languages, if known. Otherwise a file with several languages could be either. */
export function likelyDub(language: string, originals: readonly string[], audio: readonly string[]): boolean {
	if (originals.length) return !isOriginalLanguage(language, originals);
	return new Set(audio.map(normalizeLanguage).filter(code => code && !['und', 'mul', 'zxx', 'mis'].includes(code))).size > 1;
}

/** Conservative spoken-language defaults: plain language labels only, and no guessing between candidates. */
export function defaultSpokenSubtitles(tracks: readonly TrackChoice[], language: string): number | null {
	// '', 'jpn', 'Japanese' or '日本語', but not 'Japanese (Signs)' or 'Japanese 2'.
	const plain = (t: TrackChoice) => { const name = words(t.name ?? ''); return !name || !name.includes(' ') && languageFromName(name) === language; };
	const candidates = tracks.filter(t => t.supported && !isPartialSubtitle(t) && trackLanguage(t) === language && plain(t));
	return candidates.length === 1 ? candidates[0].number : null;
}

export function trackLabel(track: TrackChoice): string {
	return t('watch.track.label', { language: languageName(trackLanguage(track)), name: track.name || t('watch.track.number', { n: track.number }), forced: track.isForced ? 'yes' : 'no' });
}
