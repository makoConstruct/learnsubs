<script lang="ts">
	import { onDestroy } from 'svelte';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import { fileKey } from '../fingerprint';
	import { probeMedia } from './probe';
	import { fingerprintAudio } from './fingerprint-audio';
 import type { SpokenLanguage } from '../languages';
	let { file, fp, lang, track, workId, entryId, onmatch }: {
		file: File; fp: string; lang: SpokenLanguage; track: number; workId?: Id<'works'>; entryId?: Id<'entries'>; onmatch: (no: number) => void;
	} = $props();
	const client = useConvexClient();
	const candidates = useQuery(api.compatibility.candidates, () => ({ workId, entryId, lang }));
	const status = useQuery(api.compatibility.status, {});
	let busy = $state(false), progress = $state(0), message = $state('');
	let abort: AbortController | undefined;
	$effect(() => { file; track; lang; workId; entryId; abort?.abort(); busy = false; message = ''; });
	onDestroy(() => abort?.abort());
	async function check(id: Id<'entries'>, windows: { start: number; duration: number }[]) {
		abort?.abort(); const operation = abort = new AbortController();
		const source = file, number = track, fingerprint = fp;
		busy = true; progress = 0; message = '';
		try {
			const profile = await probeMedia(source, number);
			const reference = await fingerprintAudio(source, number, windows, p => { if (!operation.signal.aborted) progress = Math.round(p * 100); }, operation.signal);
			const key = await fileKey(source);
			if (operation.signal.aborted) return;
			const outcome = await client.action(api.compatibility.assess, { entryId: id, fp: fingerprint, size: source.size, key, profile, reference });
			if (operation.signal.aborted) return;
			message = outcome.reason;
			if (outcome.status === 'compatible' && outcome.entryNo !== undefined) onmatch(outcome.entryNo);
		} catch (error) { if (!operation.signal.aborted) message = error instanceof Error ? error.message : String(error); }
		finally { if (!operation.signal.aborted) busy = false; }
	}
</script>

{#if candidates.data?.length}
	<div class="notice measure" style="margin:20px 0">
		<h3>Existing learnsubs for this title</h3>
		{#each candidates.data as candidate (candidate.entryId)}
			<p class="small"><a href="/entry/{candidate.no}">{candidate.title} · {candidate.edition}</a>
				{#if status.data?.automaticReuse && candidate.windows?.length}<button class="btn small alt" type="button" disabled={busy} onclick={() => check(candidate.entryId, candidate.windows!)}>Check this copy</button>{/if}
			</p>
		{/each}
		{#if !status.data?.automaticReuse}<p class="small dim">These versions need their original files. You can make a new learnsub for your copy.</p>{/if}
		{#if busy}<p class="small" role="status">Checking audio in your browser… {progress}%</p>{/if}
		{#if message}<p class="small" role="status">{message}</p>{/if}
	</div>
{/if}
