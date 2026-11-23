<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { api } from '../../../convex/_generated/api';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { originalLanguagesOf, pageHref } from '#lib/library/library.ts';
	import LanguageName from '#lib/library/LanguageName.svelte';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import LevelMark from '#lib/learnsub/LevelMark.svelte';
	import { versionLabel } from '#lib/learnsub/version-label.ts';
	import { languageName } from '#lib/languages.ts';
	import { nativeLanguage } from '#lib/native-language.svelte.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { errorText } from '#lib/errors.ts';

	// Every version made, newest first, unfiltered: the page the home page's recent additions lead to.
	const after = $derived(Number(page.url.searchParams.getAll('after').at(-1)));
	const history = useQuery(api.library.history, () => ({ ...(Number.isFinite(after) ? { after } : {}), display: nativeLanguage.code }));
	/** Under the title: the spoken-language title and that it's unresolved, or that its identity is unverified; the year. */
	const notes = (e: { title: string; titleSrc?: string; year?: number; media?: { verification: string } }) => [...!e.media
		? [e.titleSrc === e.title ? undefined : e.titleSrc, t('site.entry.unresolved')]
		: e.media.verification === 'unverified' ? [t('site.unverified')] : [], e.year].filter(Boolean).join(' · ');
</script>

<svelte:head><title>{t('site.home.recent')}</title></svelte:head>
<div class="mast"><h3>{t('site.home.recent')}</h3></div>

<section class="section" aria-live="polite">
	{#if history.error}
		<p class="error" role="alert">{t('site.listings.loadError', { message: errorText(history.error) })}</p>
		<a href="/recent">{t('site.listings.first')}</a>
	{:else if history.isLoading}<p class="dim">{t('site.listings.loading')}</p>
	{:else if history.data?.items.length}
		<div class="tablewrap"><table class="list">
			<thead><tr><th>{t('site.work.colNo')}</th><th>{t('site.listings.colTitle')}</th><th>{t('site.listings.colKind')}</th><th>{t('site.entry.spoken')}</th><th></th><th>{t('make.job.translation')}</th><th class="num">{t('site.work.colMinutes')}</th><th class="num">{t('site.work.colWords')}</th></tr></thead>
			<tbody>{#each history.data.items as version (version._id)}{@const e = version.entry}<tr>
				<td class="n"><a href="/entry/{e.no}">{entryNo(e.no)}</a></td>
				<td><a href="/entry/{e.no}" dir="auto">{e.title}</a>{#if e.media}<OtherTitles metadata={e.media} shown={e.title} language={version.titleLanguage} />{/if}
					{#if notes(e)}<div class="small dim" dir="auto">{notes(e)}</div>{/if}
				</td>
				<td class="dim">{e.media ? t(`site.work.kind.${e.media.kind}`) : ''}</td>
				<td><LanguageName code={e.lang} originals={originalLanguagesOf(e.media?.titles)} /></td>
				<td class="version"><LevelMark level={version.level} />{versionLabel(version)}</td>
				<td>{version.translations.map((x) => t('translation.label', { kind: x.kind, language: languageName(x.language, x.region) })).join(', ')}</td>
				<td class="num">{e.minutes}</td><td class="num">{fmtN(version.words)}</td>
			</tr>{/each}</tbody>
		</table></div>
	{/if}
</section>
<nav class="actions pagination" aria-label={t('site.listings.pages')}>
	{#if page.url.searchParams.has('after')}<a class="btn alt small" href={pageHref(page.url.searchParams, null, '/recent')}>{t('site.listings.prev')}</a>{/if}
	{#if history.data?.nextCursor}<a class="btn alt small" href={pageHref(page.url.searchParams, String(history.data.nextCursor), '/recent')}>{t('site.listings.next')}</a>{/if}
</nav>
<style>
	.pagination { margin-top:24px; }
	.version { white-space:nowrap; }
</style>
