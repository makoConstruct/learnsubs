<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { api } from '../../../convex/_generated/api';
	import { entryNo, fmtN } from '#lib/format.ts';

	let q = $state(page.url.searchParams.get('q') ?? '');
	const totals = useQuery(api.entries.totals, {});
	const results = useQuery(api.entries.search, () => ({ q }));
	const recent = useQuery(api.entries.recent, {});
	let rows = $derived(q.trim() ? (results.data ?? []) : (recent.data ?? []));
	$effect(() => {
		goto(q.trim() ? `?q=${encodeURIComponent(q.trim())}` : page.url.pathname, { shallow: true, replace: true });
	});
</script>

<div class="mast">
	<div class="kicker">Listings</div>
	<div class="count">{totals.data ? fmtN(totals.data.count) : '…'}</div>
	<p class="sub" style="color:var(--ink)">learnsubs in the archive</p>
</div>

<div class="row">
	<form class="search" role="search" onsubmit={(e) => e.preventDefault()}>
		<!-- svelte-ignore a11y_autofocus -->
		<input type="search" bind:value={q} placeholder="Spirited Away, 千と千尋, 1988…" autocomplete="off" aria-label="Search the archive" autofocus />
	</form>
	<p class="aside">Search by English or original title, or year. Each entry is named against one edition of a film, so some films appear more than once.</p>
</div>

{#if rows.length}
	<section class="section" aria-live="polite">
		<h3>{q.trim() ? (rows.length === 1 ? '1 entry' : `${rows.length} entries`) : 'Recently added'}</h3>
		<div class="tablewrap">
			<table class="list">
				<thead><tr><th>No.</th><th>Title</th><th>Year</th><th>Edition</th><th class="num">Words</th><th class="num">Added</th></tr></thead>
				<tbody>
					{#each rows as e (e._id)}
						<tr>
							<td class="n">{entryNo(e.no)}</td>
							<td><a href="/entry/{e.no}">{e.title}</a>{#if e.titleSrc}<span class="ja">{e.titleSrc}</span>{/if}</td>
							<td>{e.year ?? ''}</td>
							<td class="dim">{e.edition}</td>
							<td class="num">{fmtN(e.words)}</td>
							<td class="num dim mono" style="font-size:13px">{new Date(e._creationTime).toISOString().slice(0, 10)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>
{:else if q.trim() && !results.isLoading}
	<section class="section measure">
		<p class="intro">Nothing in the archive matches “{q}”.</p>
		<p class="dim">If you have the film, you can make the first learnsub for it, and it will be kept here for the next person.</p>
		<a class="btn" href="/get">Make one <span class="arr">→</span></a>
	</section>
{/if}
