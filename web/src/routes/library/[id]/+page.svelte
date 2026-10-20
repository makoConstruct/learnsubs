<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { api } from '../../../../convex/_generated/api';
	import type { Id } from '../../../../convex/_generated/dataModel';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { displayTitles, entityLabel, inLanguage } from '#lib/library/metadata.ts';
	import { languageName } from '#lib/languages.ts';
	import { nativeLanguage } from '#lib/native-language.svelte.ts';
	const names = (langs: string[]) => langs.map(languageName).join(', ');
	import { picked } from '#lib/picked.svelte.ts';
	const result = useQuery(api.library.work, () => ({ id: page.params.id as Id<'works'> }));
	let work = $derived(result.data);
</script>
<svelte:head><title>{work?.title ?? 'Title'} · The learnsubs Archive</title></svelte:head>
{#if result.error}
	<div class="mast measure"><h1>Title unavailable</h1><p class="error intro" role="alert">The title could not be loaded.</p><p><a href="/listings">Browse the library</a></p></div>
{:else if result.isLoading}
	<div class="mast"><p class="dim">Loading title…</p></div>
{:else if !work}
	<div class="mast measure"><h1>Not found</h1><p class="intro">This title has no available learnsubs.</p><p><a href="/listings">Browse the library</a></p></div>
{:else}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">Library</a> / {work.kind === 'series' ? 'Series' : work.kind === 'episode' ? 'Episode' : work.kind === 'other' ? 'Other video' : 'Film'}</div>
		<h1 dir="auto">{work.title}</h1>
		{#if work.metadata}{@const titles = displayTitles(work.metadata, nativeLanguage.code)}{#if titles.romanized}<p class="sub">{titles.romanized}</p>{/if}{#if titles.localized}<p class="sub" dir="auto">{titles.localized}</p>{/if}{:else}<p class="small dim">Unverified identity</p>{/if}
	</div>
	<div class="row">
		<div class="measure">
			{#if work.kind === 'episode' && work.seriesId}<p><a href="/library/{work.seriesId}">View series</a> · Season {work.seasonNumber}, episode {work.episodeNumber}</p>{/if}
			<dl class="facts">
				<dt>Learnsubs</dt><dd>{work.entryCount} {work.entryCount === 1 ? 'version' : 'versions'} · {names(work.languages)}</dd>
				{#if work.metadata}
					{#if work.metadata.years.length}<dt>Year</dt><dd>{work.metadata.years.join(', ')}</dd>{/if}
					{#if work.metadata.countries.length}<dt>Origin</dt><dd>{work.metadata.countries.map(c => entityLabel(c, nativeLanguage.code)).join(', ')}</dd>{/if}
					{#if work.metadata.genres.length}<dt>Genres</dt><dd>{work.metadata.genres.map(c => entityLabel(c, nativeLanguage.code)).join(', ')}</dd>{/if}
					{#if work.metadata.animated}<dt>Format</dt><dd>Animation</dd>{/if}
				{/if}
			</dl>
			{#if work.metadata}<p>{inLanguage(work.metadata.descriptions, nativeLanguage.code)?.text ?? work.metadata.descriptions[0]?.text ?? ''}</p>{#if work.metadata.qid}<a class="small" href={`https://www.wikidata.org/wiki/${work.metadata.qid}`} target="_blank" rel="noopener">Metadata from Wikidata</a>{/if}{/if}
		</div>
	</div>
	{#if work.kind === 'series'}
		<div class="actions section"><a class="btn" href={`/get?series=${work.id}`} onclick={() => Object.assign(picked, { file: null, handle: null, fp: null, subs: [] })}>Add a learnsub for this series</a></div>
		{#each work.seasons as season (season.seasonNumber)}
			<section class="section">
				<h3>{season.seasonNumber === 0 ? 'Specials' : `Season ${season.seasonNumber}`}</h3>
				<div class="tablewrap"><table class="list"><thead><tr><th>Episode</th><th>Title</th><th>Languages</th><th class="num">Versions</th></tr></thead>
					<tbody>{#each season.episodes as episode (episode.id)}<tr><td class="mono">{episode.episodeNumber}</td><td><a href={episode.href}>{episode.title}</a></td><td>{names(episode.languages)}</td><td class="num">{episode.entryCount}</td></tr>{/each}</tbody>
				</table></div>
			</section>
		{/each}
	{:else}
		<section class="section">
			<h3>Available versions</h3>
			<p class="dim small">Choose the edition for your copy to check playback compatibility.</p>
			<div class="tablewrap"><table class="list"><thead><tr><th>No.</th><th>Edition</th><th>Language</th><th class="num">Minutes</th><th class="num">Words</th></tr></thead>
				<tbody>{#each work.entries as entry (entry._id)}<tr><td class="n">{entryNo(entry.no)}</td><td><a href="/entry/{entry.no}">{entry.edition}</a></td><td>{languageName(entry.lang)}</td><td class="num">{entry.minutes}</td><td class="num">{fmtN(entry.words)}</td></tr>{/each}</tbody>
			</table></div>
		</section>
	{/if}
{/if}
