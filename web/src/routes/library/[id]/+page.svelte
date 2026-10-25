<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { api } from '../../../../convex/_generated/api';
	import type { Id } from '../../../../convex/_generated/dataModel';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { displayTitles, entityLabel, inLanguage } from '#lib/library/metadata.ts';
	import { languageName } from '#lib/languages.ts';
	import { nativeLanguage } from '#lib/native-language.svelte.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	const names = (langs: string[]) => langs.map(languageName).join(', ');
	import { picked } from '#lib/picked.svelte.ts';
	const result = useQuery(api.library.work, () => ({ id: page.params.id as Id<'works'>, display: nativeLanguage.code }));
	let work = $derived(result.data);
</script>
<svelte:head><title>{t('site.work.pageTitle', { title: work?.title ?? t('site.work.titleFallback') })}</title></svelte:head>
{#if result.error}
	<div class="mast measure"><h1>{t('site.work.unavailable')}</h1><p class="error intro" role="alert">{t('site.work.loadError')}</p><p><a href="/listings">{t('site.work.browse')}</a></p></div>
{:else if result.isLoading}
	<div class="mast"><p class="dim">{t('site.work.loading')}</p></div>
{:else if !work}
	<div class="mast measure"><h1>{t('site.notFound')}</h1><p class="intro">{t('site.work.notFound')}</p><p><a href="/listings">{t('site.work.browse')}</a></p></div>
{:else}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">{t('site.work.library')}</a> / {t(`site.work.kind.${work.kind}`)}</div>
		<h1 dir="auto">{work.title}</h1>
		{#if work.metadata}{@const titles = displayTitles(work.metadata, nativeLanguage.code)}{#if titles.romanized}<p class="sub">{titles.romanized}</p>{/if}{#if titles.localized}<p class="sub" dir="auto">{titles.localized}</p>{/if}{:else}<p class="small dim">{t('site.unverified')}</p>{/if}
	</div>
	<div class="row">
		<div class="measure">
			{#if work.kind === 'episode' && work.seriesId}<p><a href="/library/{work.seriesId}">{t('site.work.viewSeries')}</a> · {t('site.work.seasonEpisode', { season: work.seasonNumber ?? 0, episode: work.episodeNumber ?? 0 })}</p>{/if}
			<dl class="facts">
				<dt>{t('site.work.learnsubs')}</dt><dd>{t('site.work.versions', { n: work.entryCount })} · {names(work.languages)}</dd>
				{#if work.metadata}
					{#if work.metadata.years.length}<dt>{t('site.work.year')}</dt><dd>{work.metadata.years.join(', ')}</dd>{/if}
					{#if work.metadata.countries.length}<dt>{t('site.work.origin')}</dt><dd>{work.metadata.countries.map(c => entityLabel(c, nativeLanguage.code)).join(', ')}</dd>{/if}
					{#if work.metadata.genres.length}<dt>{t('site.work.genres')}</dt><dd>{work.metadata.genres.map(c => entityLabel(c, nativeLanguage.code)).join(', ')}</dd>{/if}
					{#if work.metadata.animated}<dt>{t('site.work.format')}</dt><dd>{t('site.animation')}</dd>{/if}
				{/if}
			</dl>
			{#if work.metadata}<p>{inLanguage(work.metadata.descriptions, nativeLanguage.code)?.text ?? work.metadata.descriptions[0]?.text ?? ''}</p>{#if work.metadata.qid}<a class="small" href={`https://www.wikidata.org/wiki/${work.metadata.qid}`} target="_blank" rel="noopener">{t('site.work.wikidata')}</a>{/if}{/if}
		</div>
	</div>
	{#if work.kind === 'series'}
		<div class="actions section"><a class="btn" href={`/get?series=${work.id}`} onclick={() => Object.assign(picked, { file: null, handle: null, fp: null, subs: [] })}>{t('site.work.addLearnsub')}</a></div>
		{#each work.seasons as season (season.seasonNumber)}
			<section class="section">
				<h3>{season.seasonNumber === 0 ? t('site.work.specials') : t('site.work.season', { n: season.seasonNumber })}</h3>
				<div class="tablewrap"><table class="list"><thead><tr><th>{t('site.work.colEpisode')}</th><th>{t('site.listings.colTitle')}</th><th>{t('site.listings.colLangs')}</th><th class="num">{t('site.listings.colVersions')}</th></tr></thead>
					<tbody>{#each season.episodes as episode (episode.id)}<tr><td class="mono">{episode.episodeNumber}</td><td><a href={episode.href}>{episode.title}</a></td><td>{names(episode.languages)}</td><td class="num">{episode.entryCount}</td></tr>{/each}</tbody>
				</table></div>
			</section>
		{/each}
	{:else}
		<section class="section">
			<h3>{t('site.work.available')}</h3>
			<p class="dim small">{t('site.work.availableHelp')}</p>
			<div class="tablewrap"><table class="list"><thead><tr><th>{t('site.work.colNo')}</th><th>{t('site.work.colEdition')}</th><th>{t('site.work.colLang')}</th><th class="num">{t('site.work.colMinutes')}</th><th class="num">{t('site.work.colWords')}</th></tr></thead>
				<tbody>{#each work.entries as entry (entry._id)}<tr><td class="n">{entryNo(entry.no)}</td><td><a href="/entry/{entry.no}">{entry.edition}</a></td><td>{languageName(entry.lang)}</td><td class="num">{entry.minutes}</td><td class="num">{fmtN(entry.words)}</td></tr>{/each}</tbody>
			</table></div>
		</section>
	{/if}
{/if}
