<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { api } from '../../../../convex/_generated/api';
	import type { Id } from '../../../../convex/_generated/dataModel';
	import { entryNo, fmtN } from '#lib/format.ts';
	import Attribution from '#lib/library/Attribution.svelte';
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
		<div class="kicker"><a href="/listings">Library</a> / {work.kind === 'series' ? 'Series' : work.kind === 'episode' ? 'Episode' : 'Film'}</div>
		<h1>{work.title}</h1>
		{#if work.titleSrc && work.titleSrc !== work.title}<p class="sub jp">{work.titleSrc}</p>{/if}
		{#if work.year}<p class="sub">{work.year}</p>{/if}
	</div>
	<div class="row">
		<div class="measure">
			{#if work.kind === 'episode' && work.seriesId}<p><a href="/library/{work.seriesId}">View series</a> · Season {work.seasonNumber}, episode {work.episodeNumber}</p>{/if}
			{#if work.overview}<p>{work.overview}</p>{/if}
			<dl class="facts">
				{#if work.genres.length}<dt>Genres</dt><dd>{work.genres.join(', ')}</dd>{/if}
				{#if work.countries.length}<dt>Countries</dt><dd>{work.countries.join(', ')}</dd>{/if}
				<dt>Learnsubs</dt><dd>{work.entryCount} {work.entryCount === 1 ? 'version' : 'versions'} · {work.languages.map((lang) => lang.toUpperCase()).join(', ')}</dd>
			</dl>
		</div>
		{#if work.posterPath}<img class="poster" src={`https://image.tmdb.org/t/p/w500${work.posterPath}`} alt={`Poster for ${work.title}`} width="180" loading="lazy" />{/if}
	</div>
	{#if work.kind === 'series'}
		{#each work.seasons as season (season.seasonNumber)}
			<section class="section">
				<h3>{season.seasonNumber === 0 ? 'Specials' : `Season ${season.seasonNumber}`}</h3>
				<div class="tablewrap"><table class="list"><thead><tr><th>Episode</th><th>Title</th><th>Languages</th><th class="num">Versions</th></tr></thead>
					<tbody>{#each season.episodes as episode (episode.id)}<tr><td class="mono">{episode.episodeNumber}</td><td><a href={episode.href}>{episode.title}</a></td><td>{episode.languages.map((lang) => lang.toUpperCase()).join(', ')}</td><td class="num">{episode.entryCount}</td></tr>{/each}</tbody>
				</table></div>
			</section>
		{/each}
	{:else}
		<section class="section">
			<h3>Available versions</h3>
			<p class="dim small">Choose the edition for your copy to check playback compatibility.</p>
			<div class="tablewrap"><table class="list"><thead><tr><th>No.</th><th>Edition</th><th>Language</th><th class="num">Minutes</th><th class="num">Words</th></tr></thead>
				<tbody>{#each work.entries as entry (entry._id)}<tr><td class="n">{entryNo(entry.no)}</td><td><a href="/entry/{entry.no}">{entry.edition}</a></td><td>{entry.lang.toUpperCase()}</td><td class="num">{entry.minutes}</td><td class="num">{fmtN(entry.words)}</td></tr>{/each}</tbody>
			</table></div>
		</section>
	{/if}
	<Attribution />
{/if}
<style>.poster { width:180px; height:auto; max-height:300px; object-fit:contain; justify-self:start; }</style>
