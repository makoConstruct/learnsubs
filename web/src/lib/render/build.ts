import { displayPlan as plan } from './pagination';
/** Rebuilding a learnsub from the viewer's own subtitles, shared by the player and the job page. */
import { mkvSubtitles, mkvSubtitleTracks } from '../subs/mkv';
import type { KeptSubs } from '../saveas';
import { toAss } from './ass';
import { DEFAULT_THEME, type Theme } from './learnsub';

import { rebuild, type Timings } from './timings';

/** Every text subtitle track inside an MKV/WebM video (none for other containers). The rebuild takes the ones
 * that match. */
export async function videoSubs(f: File): Promise<KeptSubs> {
	if (!/\.(mkv|webm)$/i.test(f.name)) return [];
	const tracks = (await mkvSubtitleTracks(f)).filter((t) => t.codec.startsWith('S_TEXT/'));
	const got = await mkvSubtitles(f, tracks.map((t) => t.number));
	return tracks.map((t) => ({ name: `track ${t.number} (${t.language})`, cues: got.get(t.number)?.cues ?? [] }));
}

/** The learnsub as an animated .ass file, and how many cues of each side were found in `subs`. */
export function learnsubAss(t: Timings, subs: KeptSubs, th: Theme = DEFAULT_THEME, selection?: number) {
	const { learnsub, match } = rebuild(t, subs.map((s) => s.cues), selection);
	const trLang = learnsub.translations.find((tr) => tr.units === learnsub.units)?.language;
	return { ass: toAss(plan(learnsub.units, th, trLang), th, t.lang, t.subtitleOffsetSeconds ?? 0, trLang), match };
}
