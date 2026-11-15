/** The learnsub file (learnsubs/timings.py): timings and influences, with words referred to by position in their
 * subtitle cue. The archive's copy carries each cue's text and is sealed (sealed.ts); `rebuild` builds the units from
 * that text (rebuild.ts). */
import type { Learnsub } from './learnsub';
import type { Timings } from '../learnsub/versions';
import { t } from '../i18n/index.svelte';
import { NoSuchTranslation, rebuild as rebuildPure } from './rebuild';
export type { Timings } from '../learnsub/versions';

/** All callers normalize at the load boundary; rendering sees only the current format. */
export function rebuild(timings: Timings, selection?: number): { learnsub: Learnsub } {
	try {
		return rebuildPure(timings, selection);
	} catch (e) {
		if (e instanceof NoSuchTranslation) throw new Error(t('watch.error.noSuchTranslation'));
		throw e;
	}
}
