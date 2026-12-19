import { readingAids, readingTheme } from './languages';
import { nativeLanguage, scriptsRead, spokenScriptsRead } from './native-language.svelte';
import { readingsFor } from './picked.svelte';
import { learnsubAss } from './render/build';
import { DEFAULT_THEME } from './render/learnsub';
import type { Timings } from './render/timings';

/** Translation `i` of a learnsub as the export menus save it: in the scripts the viewer reads, with the reading aids
 * they chose for its spoken language (readingsFor; off for their own). */
export function exportedAss(timings: Timings, i: number) {
	const aids = readingAids(timings.lang) ? readingsFor(timings.lang, nativeLanguage.code) : null;
	return learnsubAss(timings, { ...DEFAULT_THEME, ...readingTheme(timings.lang, aids) }, i, scriptsRead(), spokenScriptsRead()).ass;
}
