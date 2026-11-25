import { displayPlan as plan } from './pagination';
import { toAss } from './ass';
import { sideScript } from './han-script';
import { DEFAULT_THEME, inScript, type Theme } from './learnsub';

import { rebuild, type Timings } from './timings';

/** The learnsub as an animated .ass file. `read`: the scripts a translation line stored in more than one is written in,
 * the first it has (['Latn'] for a viewer who reads Latin: picked.svelte.ts latinScript; native-language.svelte.ts
 * scriptsRead), and `spoken` those the spoken line is (spokenScriptsRead), as the player draws them (learnsub.ts
 * inScript), so a saved file matches the screen; each line in its stored script where it has none of them. */
export function learnsubAss(t: Timings, th: Theme = DEFAULT_THEME, selection?: number, read: readonly string[] = [], spoken: readonly string[] = read) {
	const { learnsub } = rebuild(t, selection);
	const shown = learnsub.translations.find((tr) => tr.units === learnsub.units), trLang = shown?.language;
	const units = inScript(learnsub.units, read, spoken);
	// Each side's style names the font of the script it is written in, as the player's lines are drawn (han-script.ts).
	const scripts = { src: sideScript(units, 'src_words', t.lang, learnsub.sourceScript, spoken), tr: sideScript(units, 'tr_words', trLang, shown?.script, read) };
	return { ass: toAss(plan(units, th, trLang), th, t.lang, t.subtitleOffsetSeconds ?? 0, trLang, scripts) };
}
