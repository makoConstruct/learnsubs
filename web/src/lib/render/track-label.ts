import { languageName } from '../languages';
import { t } from '../i18n/index.svelte';
import { trackLanguage, type TrackChoice } from './track-choice';

/** A track's name in the viewer's language, for the subtitle and audio pickers. Apart from track-choice.ts, which is
 * also run outside Vite (scripts/choose-tracks.ts), where the site's catalogues can't be loaded. */
export function trackLabel(track: TrackChoice): string {
	return t('watch.track.label', { language: languageName(trackLanguage(track)), name: track.name || t('watch.track.number', { n: track.number }), forced: track.isForced ? 'yes' : 'no' });
}
