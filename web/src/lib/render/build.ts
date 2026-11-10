import { displayPlan as plan } from './pagination';
import { toAss } from './ass';
import { sideScript } from './han-script';
import { DEFAULT_THEME, inScript, type Theme } from './learnsub';

import { rebuild, type Timings } from './timings';

/** The learnsub as an animated .ass file. `script`: the one a translation stored in two scripts is written in ('Latn'
 * for a viewer who reads Latin: picked.svelte.ts latinScript), as the player draws it; its stored script without one. */
export function learnsubAss(t: Timings, th: Theme = DEFAULT_THEME, selection?: number, script: string | null = null) {
	const { learnsub } = rebuild(t, selection);
	const trLang = learnsub.translations.find((tr) => tr.units === learnsub.units)?.language;
	const units = inScript(learnsub.units, script);
	const scripts = { src: sideScript(units, 'src_words', t.lang), tr: sideScript(units, 'tr_words', trLang) };
	return { ass: toAss(plan(units, th, trLang), th, t.lang, t.subtitleOffsetSeconds ?? 0, trLang, scripts) };
}
