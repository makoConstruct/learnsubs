type Choosable = { _id: string; kind: 'transcript' | 'subtitles'; createdAt: number; translations: { language: string }[] };

/** The source a viewer opens on, first that applies: their earlier choice, one with a translation in their language,
 * provided subtitles over a transcript, the newest. `sources` isn't empty. `original`: whether the family is in the work's
 * original language. Elsewhere it may be a dub, where provided subtitles are most likely a translation, so they get no preference. */
export function defaultSource(sources: Choosable[], viewer: string, remembered: string | null, original: boolean): string {
	if (sources.some((s) => s._id === remembered)) return remembered!;
	const narrow = (from: Choosable[], rule: (s: Choosable) => boolean) => from.some(rule) ? from.filter(rule) : from;
	const forViewer = narrow(sources, (s) => s.translations.some((x) => x.language === viewer));
	const fitting = original ? narrow(forViewer, (s) => s.kind === 'subtitles') : forViewer;
	return fitting.reduce((newest, s) => (s.createdAt > newest.createdAt ? s : newest))._id;
}

/** The player's offset for a member showing a source: a source keeps the times it was made with, from a member that may
 * differ from the anchor. */
export const sourceOffset = (member: number, source: number) => member - source;

/** The viewer's choice for a family, kept in this browser. */
export const rememberedSource = (entryId: string): string | null => {
	try { return localStorage.getItem(`learnsub-source:${entryId}`); } catch { return null; /* private window */ }
};
export const rememberSource = (entryId: string, sourceId: string) => {
	try { localStorage.setItem(`learnsub-source:${entryId}`, sourceId); } catch { /* private window */ }
};
export const forgetSource = (entryId: string) => {
	try { localStorage.removeItem(`learnsub-source:${entryId}`); } catch { /* private window */ }
};
