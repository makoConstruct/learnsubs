<script lang="ts">
	import { onDestroy } from 'svelte';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import { t } from '../i18n/index.svelte';
	import { errorText } from '../errors';
	import { fileKey } from '../fingerprint';
	import { probeMedia } from './probe';
	import { fingerprintAudio } from './fingerprint-audio';
 import type { SpokenLanguage } from '../languages';
	import ReportButton from '../report/ReportButton.svelte';
	import { provide } from '../report/context.svelte';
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
	provide('match', () => candidates.data?.length ? { data: { workId, entryId, lang, track, automaticReuse: status.data?.automaticReuse, busy, message,
		candidates: candidates.data.map((c) => ({ entryId: c.entryId, no: c.no, title: c.title, edition: c.edition, windows: c.windows?.length ?? 0 })) } } : undefined);
	async function check(id: Id<'entries'>, windows: { start: number; duration: number }[]) {
		abort?.abort(); const operation = abort = new AbortController();
		const source = file, number = track, fingerprint = fp;
		busy = true; progress = 0; message = '';
		try {
			const profile = await probeMedia(source, number);
			const reference = await fingerprintAudio(source, profile, windows, p => { if (!operation.signal.aborted) progress = Math.round(p * 100); }, operation.signal);
			const key = await fileKey(source);
			if (operation.signal.aborted) return;
			const outcome = await client.action(api.compatibility.assess, { entryId: id, fp: fingerprint, size: source.size, key, profile, reference });
			if (operation.signal.aborted) return;
			message = outcome.reason;
			if (outcome.status === 'compatible' && outcome.entryNo !== undefined) onmatch(outcome.entryNo);
		} catch (error) { if (!operation.signal.aborted) message = errorText(error); }
		finally { if (!operation.signal.aborted) busy = false; }
	}
</script>

{#if candidates.data?.length}
	<div class="notice measure" style="margin:20px 0">
		<h3>{t('site.match.heading')}</h3>
		{#each candidates.data as candidate (candidate.entryId)}
			<p class="small"><a href="/entry/{candidate.no}">{candidate.title} · {candidate.edition}</a>
				{#if status.data?.automaticReuse && candidate.windows?.length}<button class="btn small alt" type="button" disabled={busy} onclick={() => check(candidate.entryId, candidate.windows!)}>{t('site.match.check')}</button>{/if}
			</p>
		{/each}
		{#if !status.data?.automaticReuse}<p class="small dim">{t('site.match.needOriginals')}</p>{/if}
		{#if busy}<p class="small" role="status">{t('site.match.checking', { progress })}</p>{/if}
		{#if message}<p class="small" role="status">{message}</p>{/if}
		<ReportButton label="wrongMatch" category="match" detail={message || undefined} />
	</div>
{/if}
