import { validateV3, type Timings, type Translation } from './v3';
export type { Timings };
export type { TranslationKind, Translation, TimingUnit, CueTrack } from './v3';
export const CURRENT_VERSION = 3;
/** The job and pipeline format: a source layer with each line's shift, and a layer for each translation (layers.ts).
 * `Timings` stays CURRENT_VERSION in memory. */
export const LAYERS_VERSION = 5;
export function validateTimings(raw: unknown): asserts raw is Timings { validateV3(raw); }
/** Whether a learnsub has a translation to read: a source is published before its job's translations, and keeps none if
 * the job made none. One without is no learnsub to the player (the plain video), so check this before `rebuild`. */
export const hasTranslation = (t: Pick<Timings, 'translations'>) => t.translations.length > 0;
/** Code points of a track's text: what a job's estimate counts of it (subs/analyse.ts `chars`, job.dialogue_chars). */
export const textChars = (track: { texts?: readonly (string | null)[] }) => (track.texts ?? []).reduce((n, text) => n + [...(text ?? '')].length, 0);
/** Which translation a viewer reads: one in their language, of the kind they prefer (the maker's subtitles unless they
 * chose our gloss), in their `region`'s words (native-language.svelte.ts readerRegion: a Taiwan reader's gloss), or
 * without a region for a viewer who has none; the language first, then the kind, then the region; else the first. */
export function defaultTranslation(t: { translations: readonly Pick<Translation, 'kind' | 'language' | 'region'>[] }, viewer: string, kind: Translation['kind'] = 'subtitles', region?: string): number {
	const rank = (x: Pick<Translation, 'kind' | 'language' | 'region'>) =>
		(x.language === viewer ? 0 : 4) + (x.kind === kind ? 0 : 2) + ((x.region ?? undefined) === region ? 0 : 1);
	return t.translations.reduce((best, x, i) => rank(x) < rank(t.translations[best]) ? i : best, 0);
}
/** Which translation is shown above the `lower` one when both are: the other kind in its language (of those, the one in
 * the viewer's `region`'s words, as defaultTranslation ranks them: the Taiwan gloss for a Taiwan reader, the one without
 * a region for others; else the first), else the other kind, else the first other, else 0. */
export function upperTranslation(t: { translations: readonly Pick<Translation, 'kind' | 'language' | 'region'>[] }, lower: number, region?: string): number {
	const below = t.translations[lower];
	const others = t.translations.map((x, index) => ({ ...x, index })).filter((x) => x.index !== lower);
	const inLanguage = others.filter((x) => x.kind !== below?.kind && x.language === below?.language);
	return (inLanguage.find((x) => (x.region ?? undefined) === region) ?? inLanguage[0]
		?? others.find((x) => x.kind !== below?.kind) ?? others[0])?.index ?? 0;
}
/** The viewer's `region` where it changes which translation defaultTranslation or upperTranslation picks for them, of
 * either kind (a Taiwan reader's on a film with a mainland and a Taiwan gloss), else none, which picks the same. The
 * Player reads readerRegion() through this, so that a change of the region that changes no pick (the player's script
 * switch, which changes the script the viewer reads, on a film with one Chinese translation) gives the same value and
 * changes nothing that follows from it, and only a film where it picks has its translation chosen again. The watch page
 * gets the same effect another way: it derives the index defaultTranslation gives (firstTranslation), which changes only
 * where the region picks. The job page and a watching session's next film (cowatch/NextFilm.svelte) read readerRegion()
 * directly: neither has a switch that changes it while they are open. */
export function pickingRegion(t: { translations: readonly Pick<Translation, 'kind' | 'language' | 'region'>[] }, viewer: string, region: string | undefined): string | undefined {
	const picks = (r?: string) => [...(['subtitles', 'gloss'] as const).map((kind) => defaultTranslation(t, viewer, kind, r)), ...t.translations.map((_, i) => upperTranslation(t, i, r))].join();
	return region !== undefined && picks(region) !== picks() ? region : undefined;
}
/** Whether the viewer has both kinds in their language: our gloss and the maker's subtitles. Only then are two shown by default. */
export function hasBothKinds(t: { translations: readonly Pick<Translation, 'kind' | 'language'>[] }, viewer: string): boolean {
	const has = (kind: Translation['kind']) => t.translations.some((x) => x.kind === kind && x.language === viewer);
	return has('gloss') && has('subtitles');
}
