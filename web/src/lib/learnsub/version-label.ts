import { i18n, t } from '../i18n/index.svelte';
import { displayLocales } from '../languages';

/** A version's (a source's) label wherever versions are listed: what it was made from and when, then whether the viewer
 * made it. */
export const versionLabel = (source: { kind: 'transcript' | 'subtitles'; createdAt: number; mine: boolean }) => {
	const date = (i18n.tag, new Date(source.createdAt).toLocaleDateString(displayLocales(), { day: 'numeric', month: 'short', year: 'numeric' }));
	const label = t(source.kind === 'subtitles' ? 'watch.source.supplied' : 'watch.source.transcribed', { date });
	return source.mine ? `${label} · ${t('watch.source.mine')}` : label;
};
