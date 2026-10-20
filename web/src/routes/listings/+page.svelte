<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { api } from '../../../convex/_generated/api';
	import { fmtN } from '#lib/format.ts';
	import { browseArgs, pageHref } from '#lib/library/library.ts';
	import { displayTitles, entityLabel } from '#lib/library/metadata.ts';
	import { languageName } from '#lib/languages.ts';
	import { learningLanguage, nativeLanguage } from '#lib/native-language.svelte.ts';

	const totals = useQuery(api.entries.totals, {});
	const facets = useQuery(api.library.facets, {});
	let args = $derived(browseArgs(page.url.searchParams, learningLanguage.code));
	const results = useQuery(api.library.browse, () => args);
	const labels: Record<string, string> = { movie: 'Films', other: 'Other video', series: 'Series', episode: 'Episodes', unresolved: 'Unidentified' };
	function filter(event: SubmitEvent) {
		event.preventDefault();
		const params = new URLSearchParams();
		for (const [key, value] of new FormData(event.currentTarget as HTMLFormElement)) if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
		if (!params.has('lang') && learningLanguage.code) params.set('lang', 'all'); // not the default: all of them
		goto(`/listings${params.size ? `?${params}` : ''}`, { reset: false });
	}
</script>

<svelte:head><title>Library · The learnsubs Archive</title></svelte:head>
<div class="mast">
	<div class="kicker">Library</div>
	<h1>The archive</h1>
	<p class="sub">{totals.data ? fmtN(totals.data.count) : '…'} learnsubs, grouped by film and series</p>
</div>
<div class="row">
	<form role="search" onsubmit={filter}>
		<div class="search"><input name="q" type="search" value={args.q ?? ''} placeholder="Search by title…" autocomplete="off" maxlength="200" aria-label="Search the archive" /><button class="btn small" type="submit">Search</button></div>
		<div class="filters">
			<label>Learnsub language<select name="lang" value={args.lang ?? ''}><option value="">All languages</option>{#each facets.data?.languages ?? [] as lang}<option value={lang}>{languageName(lang)}</option>{/each}</select></label>
			<label>Genre<select name="genre" value={args.genre ?? ''}><option value="">All genres</option>{#each facets.data?.genres ?? [] as genre}<option value={genre.id}>{entityLabel(genre, nativeLanguage.code)}</option>{/each}</select></label>
		</div>
		<div class="actions"><button class="btn small" type="submit">Apply filters</button><a class="small" href="/listings">Clear filters</a></div>
	</form>
	<p class="aside">Browse available learnsubs. A film appears once with all its versions; a series leads to its available seasons and episodes. Older entries may still be unidentified.</p>
</div>

<section class="section" aria-live="polite">
	{#if results.error || facets.error}
		<p class="error" role="alert">The library could not be loaded. {results.error?.message ?? facets.error?.message}</p>
		<a href="/listings">Return to the first page</a>
	{:else if results.isLoading}<p class="dim">Loading the library…</p>
	{:else if results.data?.items.length}
		<div class="tablewrap"><table class="list">
			<thead><tr><th>Title</th><th>Kind</th><th>Languages</th><th class="num">Versions</th></tr></thead>
			<tbody>{#each results.data.items as item (item.id)}<tr>
				<td><a href={item.href} dir="auto">{item.title}</a>
					{#if item.metadata}{@const names = displayTitles(item.metadata, nativeLanguage.code)}{#if names.romanized}<div class="small">{names.romanized}</div>{/if}<div class="small dim"><span dir="auto">{names.localized ?? ''}</span>{item.metadata.years.length ? ` · ${item.metadata.years[0]}` : ''}{item.metadata.countries.length ? ` · ${item.metadata.countries.map(c => entityLabel(c, nativeLanguage.code)).join(', ')}` : ''}{item.metadata.animated ? ' · Animation' : ''}</div>
					{:else}<div class="small dim">Unverified identity</div>{/if}
				</td>
				<td class="dim">{labels[item.kind]}</td>
				<td>{item.languages.map(languageName).join(', ')}</td><td class="num">{item.entryCount}</td>
			</tr>{/each}</tbody>
		</table></div>
	{:else}
		<p class="intro">No titles match these filters.</p>
		<p class="dim">Try fewer filters, or add a learnsub for your own film or episode.</p>
		<a class="btn" href="/get">Make one <span class="arr">→</span></a>
	{/if}
</section>
<nav class="actions pagination" aria-label="Library pages">
	{#if page.url.searchParams.has('after')}<a class="btn alt small" href={pageHref(page.url.searchParams, null)}>← Previous</a>{/if}
	{#if results.data?.nextCursor}<a class="btn alt small" href={pageHref(page.url.searchParams, results.data.nextCursor)}>Next →</a>{/if}
</nav>
<style>
	.filters { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; margin:20px 0; }
	.filters label { font-size:13px; color:var(--dim); }
	select { display:block; width:100%; margin-top:4px; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
	.pagination { margin-top:24px; }
	@media(max-width:550px) { .filters { grid-template-columns:repeat(2,minmax(0,1fr)); } }
</style>
