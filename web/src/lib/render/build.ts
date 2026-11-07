import { displayPlan as plan } from './pagination';
import { toAss } from './ass';
import { sideScript } from './han-script';
import { DEFAULT_THEME, type Theme } from './learnsub';

import { rebuild, type Timings } from './timings';

/** The learnsub as an animated .ass file. */
export function learnsubAss(t: Timings, th: Theme = DEFAULT_THEME, selection?: number) {
	const { learnsub } = rebuild(t, selection);
	const trLang = learnsub.translations.find((tr) => tr.units === learnsub.units)?.language;
	const scripts = { src: sideScript(learnsub.units, 'src_words', t.lang), tr: sideScript(learnsub.units, 'tr_words', trLang) };
	return { ass: toAss(plan(learnsub.units, th, trLang), th, t.lang, t.subtitleOffsetSeconds ?? 0, trLang, scripts) };
}
