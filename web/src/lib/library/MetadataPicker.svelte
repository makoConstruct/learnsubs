<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import { ConvexError } from 'convex/values';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import type { FunctionReturnType } from 'convex/server';
	import { createRequestGate } from './library';
	import Attribution from './Attribution.svelte';

	type Candidate = FunctionReturnType<typeof api.metadata.search>[number] & { seriesProviderId?: number; seasonNumber?: number; episodeNumber?: number };
	let { initialTitle, initialKind = 'movie', onselect, onunresolved }: {
		initialTitle: string;
		initialKind?: 'movie' | 'series';
		onselect: (selection: { workId: Id<'works'>; title: string; year?: number } | null) => void;
		onunresolved?: () => void;
	} = $props();
	const client = useConvexClient(), gate = createRequestGate();
	let q = $state(''), kind = $state<'movie' | 'series'>('movie');
	let results = $state<Candidate[]>([]), episodes = $state<Candidate[]>([]);
	let seasons = $state<FunctionReturnType<typeof api.metadata.seasons>>([]);
	let series = $state<Candidate | null>(null), chosen = $state<Candidate | null>(null);
	let season = $state<number | null>(null), busy = $state(false), searched = $state(false);
	let error = $state(''), confirmed = $state(false), unresolved = $state(false);
	function invalidate() {
		gate.invalidate(); busy = false; error = ''; confirmed = false; unresolved = false;
		onselect(null);
	}
	function reset() { invalidate(); results = []; seasons = []; episodes = []; series = null; chosen = null; season = null; searched = false; }
	$effect(() => { const title = initialTitle, hint = initialKind; untrack(() => { q = title; kind = hint; reset(); }); });
	onDestroy(() => gate.invalidate());
	function failed(e: unknown) {
		if (e instanceof ConvexError && typeof e.data === 'string') error = e.data;
		else {
			console.error('Metadata lookup failed', e);
			error = 'Metadata could not be loaded. Try again or continue without identifying this title.';
		}
	}
	async function search() {
		reset(); if (!q.trim()) return;
		busy = true;
		await gate.run(() => client.action(api.metadata.search, { q: q.trim(), kind }), (items) => { results = items; searched = true; }, failed, () => { busy = false; });
	}
	async function select(candidate: Candidate) {
		invalidate(); chosen = null; episodes = []; seasons = []; season = null; series = null;
		if (candidate.kind === 'movie') { chosen = candidate; return; }
		series = candidate; busy = true;
		await gate.run(() => client.action(api.metadata.seasons, { seriesProviderId: candidate.providerId }), (items) => { seasons = items; }, failed, () => { busy = false; });
	}
	async function selectSeason(value: string) {
		invalidate(); chosen = null; episodes = []; season = value === '' ? null : Number(value);
		if (!series || season === null) return;
		const seriesProviderId = series.providerId, seasonNumber = season;
		busy = true;
		await gate.run(() => client.action(api.metadata.episodes, { seriesProviderId, seasonNumber }), (items) => { episodes = items; }, failed, () => { busy = false; });
	}
	async function confirm() {
		if (!chosen || chosen.kind === 'series') return;
		const candidate = chosen;
		invalidate(); busy = true;
		await gate.run(() => client.action(api.metadata.resolve, {
			kind: candidate.kind, providerId: candidate.providerId,
			...(candidate.kind === 'episode' ? { seriesProviderId: candidate.seriesProviderId, seasonNumber: candidate.seasonNumber, episodeNumber: candidate.episodeNumber } : {})
		}), (workId) => { confirmed = true; onselect({ workId, title: candidate.title, year: candidate.year }); }, failed, () => { busy = false; });
	}
	function continueUnresolved() { reset(); unresolved = true; onunresolved?.(); }
</script>

<div class="metadata measure">
	<h3>Identify the film or episode</h3>
	<p class="small dim">Search TMDB and confirm the title. For a series, choose its season and episode.</p>
	<div class="actions small" style="margin-bottom:12px">
		<label><input type="radio" name="metadata-kind" value="movie" checked={kind === 'movie'} onchange={() => { kind = 'movie'; reset(); }} /> Film</label>
		<label><input type="radio" name="metadata-kind" value="series" checked={kind === 'series'} onchange={() => { kind = 'series'; reset(); }} /> TV / anime episode</label>
	</div>
	<div class="search">
		<input type="search" aria-label="Search TMDB" maxlength="200" bind:value={q} oninput={reset} onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } }} />
		<button type="button" class="btn small" onclick={search} disabled={!q.trim()}>Search</button>
	</div>
	<div aria-live="polite">
		{#if busy}<p class="dim small" style="margin-top:12px">Loading metadata…</p>{/if}
		{#if error}<p class="error small" role="alert" style="margin-top:12px">{error}</p>{/if}
		{#if searched && !results.length && !busy}<p class="dim small" style="margin-top:12px">No matching titles. Try another title or continue unresolved.</p>{/if}
		{#if results.length}
			<ul class="candidates">
				{#each results as result (`${result.kind}:${result.providerId}`)}
					<li><button class="linkbtn" type="button" onclick={() => select(result)} aria-pressed={chosen?.providerId === result.providerId || series?.providerId === result.providerId}>{result.title}{result.year ? ` (${result.year})` : ''}</button>{#if result.titleSrc && result.titleSrc !== result.title}<span class="dim small"> · {result.titleSrc}</span>{/if}</li>
				{/each}
			</ul>
		{/if}
		{#if series}
			<p class="small"><strong>{series.title}</strong></p>
			{#if seasons.length}<label class="small">Season <select aria-label="Season" value={season ?? ''} onchange={(e) => selectSeason(e.currentTarget.value)}><option value="">Choose a season</option>{#each seasons as s (s.seasonNumber)}<option value={s.seasonNumber}>{s.seasonNumber === 0 ? 'Specials' : `Season ${s.seasonNumber}`} · {s.title}</option>{/each}</select></label>{:else if !busy && !error}<p class="dim small">No seasons available.</p>{/if}
			{#if episodes.length}<ul class="candidates">{#each episodes as episode (episode.providerId)}<li><button class="linkbtn" type="button" aria-pressed={chosen?.providerId === episode.providerId} onclick={() => { invalidate(); chosen = episode; }}>Episode {episode.episodeNumber}: {episode.title}{episode.year ? ` (${episode.year})` : ''}</button></li>{/each}</ul>{:else if season !== null && !busy && !error}<p class="dim small">No episodes available in this season.</p>{/if}
		{/if}
		{#if chosen}
			<div class="notice" style="margin-top:16px">
				<p><strong>{chosen.title}</strong>{chosen.year ? ` (${chosen.year})` : ''}{#if series}<br /><span class="small">{series.title} · Season {chosen.seasonNumber}, episode {chosen.episodeNumber}</span>{/if}</p>
				{#if chosen.overview}<p class="small dim">{chosen.overview}</p>{/if}
				{#if confirmed}<p class="small" role="status">Title confirmed.</p>{:else}<button class="btn small" type="button" disabled={busy} onclick={confirm}>Confirm {chosen.kind === 'episode' ? 'episode' : 'film'}</button>{/if}
			</div>
		{/if}
		{#if unresolved}<p class="small" role="status" style="margin-top:12px">Continuing without an identified title.</p>{/if}
	</div>
	{#if onunresolved}<p class="small" style="margin-top:16px"><button class="linkbtn" type="button" onclick={continueUnresolved}>Continue without identifying this title</button></p>{/if}
	<Attribution />
</div>
<style>
	.candidates { list-style:none; padding:0; margin:16px 0; display:grid; gap:10px; max-height:360px; overflow:auto; }
	select { font:inherit; color:var(--ink); background:var(--bg); padding:6px; border:var(--line) solid var(--rule); max-width:100%; }
	.linkbtn[aria-pressed=true] { font-weight:600; text-decoration-color:var(--ink); }
</style>
