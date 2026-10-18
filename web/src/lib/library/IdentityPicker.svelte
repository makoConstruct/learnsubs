<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { ConvexError } from 'convex/values';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import { createRequestGate } from './library';

	let { initialTitle, initialKind = 'movie', initialSeasonNumber, initialEpisodeNumber, onselect }: {
		initialTitle: string;
		initialKind?: 'movie' | 'series';
		initialSeasonNumber?: number;
		initialEpisodeNumber?: number;
		onselect: (selection: { workId: Id<'works'>; title: string } | null) => void;
	} = $props();
	const client = useConvexClient(), gate = createRequestGate();
	let title = $state(''), kind = $state<'movie' | 'series'>('movie');
	let seasonNumber = $state<number | undefined>(), episodeNumber = $state<number | undefined>();
	let existingId = $state<Id<'works'> | undefined>();
	let busy = $state(false), confirmed = $state(false), error = $state('');
	const suggestions = useQuery(api.identity.suggest, () => title.trim() ? { title: title.trim(), kind } : 'skip');
	let valid = $derived(!!title.trim() && (kind === 'movie' || (
		Number.isSafeInteger(seasonNumber) && seasonNumber! >= 0 && Number.isSafeInteger(episodeNumber) && episodeNumber! >= 1
	)));
	function invalidate() {
		gate.invalidate(); busy = false; confirmed = false; error = ''; onselect(null);
	}
	function editTitle() { existingId = undefined; invalidate(); }
	function changeKind(value: 'movie' | 'series') { kind = value; existingId = undefined; invalidate(); }
	$effect(() => {
		const hint = { title: initialTitle, kind: initialKind, season: initialSeasonNumber, episode: initialEpisodeNumber };
		untrack(() => { title = hint.title; kind = hint.kind; seasonNumber = hint.season; episodeNumber = hint.episode; editTitle(); });
	});
	onDestroy(() => gate.invalidate());
	async function confirm() {
		if (!valid || busy) return;
		const args = { title: title.trim(), kind, ...(existingId ? { existingId } : {}), ...(kind === 'series' ? { seasonNumber, episodeNumber } : {}) };
		invalidate(); busy = true;
		await gate.run(() => client.mutation(api.identity.confirm, args), (selection) => {
			confirmed = true; onselect(selection);
		}, (e) => {
			error = e instanceof ConvexError && typeof e.data === 'string' ? e.data : 'The title could not be confirmed. Please try again.';
		}, () => { busy = false; });
	}
</script>

<div class="identity measure">
	<h3>Identify the film or episode</h3>
	<p class="small dim">Check the title and episode details before confirming. Filename hints may need correcting.</p>
	<div class="actions small" style="margin-bottom:12px">
		<label><input type="radio" name="identity-kind" checked={kind === 'movie'} onchange={() => changeKind('movie')} /> Film</label>
		<label><input type="radio" name="identity-kind" checked={kind === 'series'} onchange={() => changeKind('series')} /> TV / anime episode</label>
	</div>
	<label class="field small">{kind === 'movie' ? 'Film title' : 'Series title'}
		<input type="text" maxlength="200" bind:value={title} oninput={editTitle} />
	</label>
	{#if suggestions.data?.length}
		<p class="small dim" style="margin-top:12px">Already in the library:</p>
		<ul class="candidates">
			{#each suggestions.data as suggestion (suggestion.id)}
				<li>
					<button class="linkbtn" type="button" aria-pressed={existingId === suggestion.id} onclick={() => { invalidate(); title = suggestion.title; existingId = suggestion.id; }}>Use {suggestion.title}</button>
					{#if suggestion.examples}
						{#each suggestion.examples as example (example.no)}<div class="small dim">#{example.no} · {example.edition}</div>{/each}
						{#if !suggestion.examples.length}<div class="small dim">No archived versions yet.</div>{/if}
						<a class="small" href={`/library/${suggestion.id}`} target="_blank" rel="noopener">View versions</a>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
	{#if kind === 'series'}
		<div class="actions" style="margin-top:12px">
			<label class="field small">Season <input type="number" min="0" step="1" bind:value={seasonNumber} oninput={invalidate} /></label>
			<label class="field small">Episode <input type="number" min="1" step="1" bind:value={episodeNumber} oninput={invalidate} /></label>
		</div>
		<p class="small dim">Use season 0 for specials.</p>
	{/if}
	<div aria-live="polite" style="margin-top:16px">
		{#if error}<p class="error small" role="alert">{error}</p>{/if}
		{#if confirmed}<p class="small" role="status">Title confirmed.</p>
		{:else}<button class="btn small" type="button" disabled={!valid || busy} onclick={confirm}>{busy ? 'Confirming…' : kind === 'movie' ? 'Confirm film' : 'Confirm episode'}</button>{/if}
	</div>
</div>
<style>
	.field { display:grid; gap:4px; }
	input[type=text], input[type=number] { font:inherit; color:var(--ink); background:var(--bg); padding:6px 8px; border:var(--line) solid var(--rule); max-width:100%; }
	input[type=number] { width:7em; }
	.candidates { list-style:none; padding:0; margin:8px 0; display:grid; gap:8px; }
	.candidates li { overflow-wrap:anywhere; }
	.linkbtn[aria-pressed=true] { font-weight:600; text-decoration-color:var(--ink); }
</style>
