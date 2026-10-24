<script lang="ts">
	import { useConvexClient } from 'convex-svelte';
	import type { FunctionReturnType } from 'convex/server';
	import { api, type internal } from '../../../convex/_generated/api';
	import type { Doc } from '../../../convex/_generated/dataModel';
	import { adminCall, adminQuery } from '#lib/admin.svelte.ts';
	import { entryNo } from '#lib/format.ts';
	import IdentityPicker from './IdentityPicker.svelte';
	import { isLatinReading, type IdentityDraft } from './metadata';
	import ProviderRomanization from './ProviderRomanization.svelte';

	// The library tools of the local console: admin calls go through #lib/admin.svelte.ts, entry lookups are public.
	const client = useConvexClient();
	let cursors = $state<string[]>([]);
	const unresolved = adminQuery<FunctionReturnType<typeof internal.library.unresolved>>('library.unresolved', () => ({ cursor: cursors.at(-1), limit: 12 }));
	let no = $state(''), target = $state<Doc<'entries'> | null>(null);
	let selection = $state<{ draft: IdentityDraft; title: string } | null>(null);
	const current = adminQuery<FunctionReturnType<typeof internal.library.entryIdentity>>('library.entryIdentity', () => target ? { entryId: target._id } : 'skip');
	let error = $state(''), message = $state(''), busy = $state(false), generation = 0;
	function choose(entry: Doc<'entries'>) { generation++; target = entry; selection = null; error = ''; message = ''; busy = false; }
	async function lookup() {
		const number = Number(no);
		if (!Number.isSafeInteger(number) || number < 1) { error = 'Enter a valid entry number.'; return; }
		const request = ++generation; busy = true; target = null; selection = null; error = ''; message = '';
		try { const entry = await client.query(api.entries.byNo, { no: number }); if (request === generation) { if (entry) target = entry; else error = 'No entry has that number.'; } }
		catch (e) { if (request === generation) error = e instanceof Error ? e.message : 'Entry could not be loaded.'; }
		finally { if (request === generation) busy = false; }
	}
	async function link(enrich = false) {
		if (!target || !selection) return;
		const request = ++generation, entryId = target._id, draft = selection.draft;
		const number = target.no, title = selection.title;
		busy = true; error = ''; message = '';
		try {
			await adminCall('library.applyIdentity', { entryId, draft, enrich });
			if (request === generation) { message = `Entry ${entryNo(number)} linked to ${title}.`; target = null; selection = null; cursors = []; }
			unresolved.refresh();
		} catch (e) { if (request === generation) error = e instanceof Error ? e.message : 'Entry could not be linked.'; }
		finally { if (request === generation) busy = false; }
	}
</script>
<section class="section">
	<h2>Library identity</h2>
	<p class="dim small measure">Review unverified entries or correct an existing identity. Attaching metadata updates the existing work; linking moves only this entry. Playback URLs stay the same.</p>
	<div class="actions">
		<label class="small">Entry number <input class="number" type="number" min="1" step="1" bind:value={no} aria-label="Entry number to correct" oninput={() => { generation++; target = null; selection = null; busy = false; }} /></label>
		<button type="button" class="btn small" onclick={lookup} disabled={busy || !no}>Find entry</button>
	</div>
	{#if error}<p class="error small" role="alert">{error}</p>{/if}
	{#if message}<p class="small" role="status">{message}</p>{/if}
	{#if target}
		<div class="notice measure" style="margin-top:24px">
			<p>Entry <a href="/entry/{target.no}">{entryNo(target.no)}</a> · <strong>{target.title}</strong> · {target.edition}</p>
			{#key target._id}{#each current.data?.metadata?.titles.filter(t => t.native && !isLatinReading(t.text)) ?? [] as title}
				<ProviderRomanization onsaved={current.refresh} entryId={target._id} {title} aliases={current.data?.metadata?.aliases ?? []} />
			{/each}{/key}
			{#if current.data}{#key target._id}<IdentityPicker initialTitle={current.data.title} initialKind={current.data.kind} initialYear={target.year} initialSeasonNumber={current.data.seasonNumber} initialEpisodeNumber={current.data.episodeNumber} searchLanguage={target.lang} onselect={(value) => { selection = value; }} />{/key}{/if}
			<div class="actions" style="margin-top:20px">
				{#if current.data?.rootId}<button class="btn small" type="button" onclick={() => link(true)} disabled={!selection?.draft.qid || busy}>Attach metadata to this identity</button>{/if}
				<button class="btn alt small" type="button" onclick={() => link(false)} disabled={!selection || busy}>{busy ? 'Saving…' : 'Link this entry'}</button>
			</div>
		</div>
	{/if}
	<h3 style="margin-top:32px">Unverified entries</h3>
	{#if unresolved.error}<p class="error small" role="alert">{unresolved.error.message}</p>
	{:else if !unresolved.data}<p class="dim small">Loading unresolved entries…</p>
	{:else if unresolved.data?.items.length}
		<div class="tablewrap"><table class="list"><thead><tr><th>No.</th><th>Title</th><th>Edition</th><th>Identity</th></tr></thead>
			<tbody>{#each unresolved.data.items as entry (entry.id)}<tr><td class="n">{entryNo(entry.no)}</td><td><a href="/entry/{entry.no}">{entry.title}</a></td><td class="dim">{entry.edition}</td><td><button type="button" class="linkbtn" onclick={() => choose(entry)}>Identify</button></td></tr>{/each}</tbody>
		</table></div>
	{:else}<p class="dim small">No unresolved entries on this page.</p>{/if}
	<nav class="actions" style="margin-top:20px" aria-label="Unresolved entry pages">
		{#if cursors.length}<button class="btn alt small" type="button" onclick={() => { cursors = cursors.slice(0, -1); }}>← Previous</button>{/if}
		{#if unresolved.data?.nextCursor}<button class="btn alt small" type="button" onclick={() => { cursors = [...cursors, unresolved.data!.nextCursor!]; }}>Next →</button>{/if}
	</nav>
</section>
<style>.number { width:8em; font:inherit; color:var(--ink); background:var(--bg); border:var(--line) solid var(--rule); padding:6px; margin-left:8px; }</style>
