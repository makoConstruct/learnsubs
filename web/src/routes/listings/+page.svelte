<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { api } from '../../../convex/_generated/api';
	import { fmtN } from '#lib/format.ts';
	import { browseArgs, pageHref } from '#lib/library/library.ts';
	import Attribution from '#lib/library/Attribution.svelte';

	const totals = useQuery(api.entries.totals, {});
	const facets = useQuery(api.library.facets, {});
	let args = $derived(browseArgs(page.url.searchParams));
	const results = useQuery(api.library.browse, () => args);
	const labels: Record<string, string> = { movie: 'Films', series: 'Series', episode: 'Episodes', unresolved: 'Unresolved' };
	const languages: Record<string, string> = { ja: 'Japanese', fr: 'French' };
	function filter(event: SubmitEvent) {
		event.preventDefault();
		const params = new URLSearchParams();
		for (const [key, value] of new FormData(event.currentTarget as HTMLFormElement)) if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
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
		<div class="search"><input name="q" type="search" value={args.q ?? ''} placeholder="Title, original title, year…" autocomplete="off" maxlength="200" aria-label="Search the archive" /><button class="btn small" type="submit">Search</button></div>
		<div class="filters">
			<label>Kind<select name="kind" value={args.kind ?? ''}><option value="">All titles</option>{#each facets.data?.kinds ?? [] as kind}<option value={kind}>{labels[kind]}</option>{/each}</select></label>
			<label>Learnsub language<select name="lang" value={args.lang ?? ''}><option value="">All languages</option>{#each facets.data?.languages ?? [] as lang}<option value={lang}>{languages[lang] ?? lang.toUpperCase()}</option>{/each}</select></label>
			<label>Genre<select name="genre" value={args.genre ?? ''}><option value="">All genres</option>{#each facets.data?.genres ?? [] as genre}<option>{genre}</option>{/each}</select></label>
			<label>Country<select name="country" value={args.country ?? ''}><option value="">All countries</option>{#each facets.data?.countries ?? [] as country}<option>{country}</option>{/each}</select></label>
			<label>Year<select name="year" value={args.year ?? ''}><option value="">All years</option>{#each facets.data?.years ?? [] as year}<option>{year}</option>{/each}</select></label>
			<label>Decade<select name="decade" value={args.decade ?? ''}><option value="">All decades</option>{#each facets.data?.decades ?? [] as decade}<option value={decade}>{decade}s</option>{/each}</select></label>
		</div>
		<div class="actions"><button class="btn small" type="submit">Apply filters</button><a class="small" href="/listings">Clear filters</a></div>
	</form>
	<p class="aside">Browse available learnsubs. A film appears once with all its versions; a series leads to its available seasons and episodes. Older entries may still be unresolved.</p>
</div>

<section class="section" aria-live="polite">
	{#if results.error || facets.error}
		<p class="error" role="alert">The library could not be loaded. {results.error?.message ?? facets.error?.message}</p>
		<a href="/listings">Return to the first page</a>
	{:else if results.isLoading}<p class="dim">Loading the library…</p>
	{:else if results.data?.items.length}
		<div class="tablewrap"><table class="list">
			<thead><tr><th>Title</th><th>Kind</th><th>Year</th><th>Languages</th><th class="num">Versions</th></tr></thead>
			<tbody>{#each results.data.items as item (item.id)}<tr>
				<td><a href={item.href}>{item.title}</a>{#if item.titleSrc && item.titleSrc !== item.title}<span class="ja">{item.titleSrc}</span>{/if}</td>
				<td class="dim">{labels[item.kind]}</td><td>{item.year ?? ''}</td>
				<td>{item.languages.map((lang) => languages[lang] ?? lang.toUpperCase()).join(', ')}</td><td class="num">{item.entryCount}</td>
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
<Attribution />
<style>
	.filters { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:14px; margin:20px 0; }
	.filters label { font-size:13px; color:var(--dim); }
	select { display:block; width:100%; margin-top:4px; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
	.pagination { margin-top:24px; }
	@media(max-width:550px) { .filters { grid-template-columns:repeat(2,minmax(0,1fr)); } }
</style>
