import { displayPlan as plan } from './pagination';
import { toAss } from './ass';
import { sideScript } from './han-script';
import { DEFAULT_THEME, inScript, type Theme } from './learnsub';

import { rebuild, type Timings } from './timings';

/** The learnsub as an animated .ass file. `read`: the scripts a line stored in more than one is written in, the first
 * it has (['Latn'] for a viewer who reads Latin: picked.svelte.ts latinScript), as the player draws it (learnsub.ts
 * inScript); each line in its stored script where it has none of them. */
export function learnsubAss(t: Timings, th: Theme = DEFAULT_THEME, selection?: number, read: readonly string[] = []) {
	const { learnsub } = rebuild(t, selection);
	const trLang = learnsub.translations.find((tr) => tr.units === learnsub.units)?.language;
	const units = inScript(learnsub.units, read);
	const scripts = { src: sideScript(units, 'src_words', t.lang), tr: sideScript(units, 'tr_words', trLang) };
	return { ass: toAss(plan(units, th, trLang), th, t.lang, t.subtitleOffsetSeconds ?? 0, trLang, scripts) };
}
