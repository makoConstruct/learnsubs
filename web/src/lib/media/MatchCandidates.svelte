<script lang="ts">
	import { untrack } from 'svelte';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import { nativeLanguage } from '#lib/native-language.svelte.ts';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import { t } from '../i18n/index.svelte';
	import { errorText } from '../errors';
	import { entryNo } from '../format';
	import { fileKey } from '../fingerprint';
	import { checkAudio } from './archive-match';
	import { compatMessage, type CompatReason } from './compatibility';
 import type { SpokenLanguage } from '../languages';
	import ReportButton from '../report/ReportButton.svelte';
	import { provide } from '../report/context.svelte';
	// `check`: whether to compare the file with the candidates, once its inputs are known and again whenever they change.
	// `assessing`: a check's question is with the server, which records a match before answering. `getLink`: the page isn't
	// /get, so where to make one is linked. A title's page, which lists the recordings itself and compares a file with all
	// of them at once, leaves `lang` out (every recording of the title), gives each candidate its own track of the file
	// (`tracks`, by entry: one not in it isn't compared, and `track` is then unused) and takes no list (`list` false:
	// only what is being done and what was found).
	let { file, fp, lang, track, tracks, workId, entryId, check = true, list = true, assessing = $bindable(false), getLink = false, onmatch }: {
		file: File; fp: string; lang?: SpokenLanguage; track: number; tracks?: ReadonlyMap<string, number>; workId?: Id<'works'>; entryId?: Id<'entries'>;
		check?: boolean; list?: boolean; assessing?: boolean; getLink?: boolean; onmatch: (no: number) => void;
	} = $props();
	const client = useConvexClient();
	const candidates = useQuery(api.compatibility.candidates, () => ({ workId, entryId, lang, display: nativeLanguage.code }));
	const status = useQuery(api.compatibility.status, {});
	let busy = $state(false), progress = $state(0), message = $state(''), reason = $state<CompatReason | null>(null);
	const checks = $derived(check && status.data?.automaticReuse ? (candidates.data ?? []).filter((c) => c.windows?.length && (!tracks || tracks.has(c.entryId))) : []);
	// A live query's new array with the same candidates isn't a reason to read the audio again.
	const checksKey = $derived(JSON.stringify(checks.map((c) => [c.entryId, c.windows, tracks?.get(c.entryId)])));
	$effect(() => {
		const source = file, fingerprint = fp, number = track; lang; workId; entryId; checksKey;
		const list = untrack(() => checks), operation = new AbortController();
		busy = false; message = ''; reason = null;
		if (list.length) void run(source, fingerprint, number, list, operation.signal);
		return () => { operation.abort(); assessing = false; };
	});
	provide('match', () => candidates.data?.length ? { data: { workId, entryId, lang, track, automaticReuse: status.data?.automaticReuse, busy, message, reason,
		candidates: candidates.data.map((c) => ({ entryId: c.entryId, no: c.no, title: c.title, windows: c.windows?.length ?? 0 })) } } : undefined);
	async function run(source: File, fingerprint: string, number: number, list: typeof checks, signal: AbortSignal) {
		busy = true; progress = 0;
		try {
			const match = await checkAudio({ client, file: source, fp: fingerprint, key: await fileKey(source), signal,
				onProgress: (p) => { if (!signal.aborted) progress = p; } }, list.map((c) => ({ entryId: c.entryId, no: c.no, lang: c.lang, profile: c.profile, windows: c.windows!, track: tracks?.get(c.entryId) ?? number })), {
				onAsking: () => { assessing = true; },
				onOutcome: (outcome) => {
					reason = outcome instanceof Error ? null : outcome.reason;
					message = outcome instanceof Error ? errorText(outcome) : t(`compat.${compatMessage(outcome.reason)}`);
					if (outcome instanceof Error || outcome.status !== 'compatible') assessing = false;
				}
			});
			if (match) onmatch(match.no);
		} catch (error) { if (!signal.aborted) { message = errorText(error); reason = null; } }
		finally { if (!signal.aborted) { busy = false; assessing = false; } }
	}
</script>

{#if !list}
	{#if busy}<p class="small" role="status">{t('site.match.checking', { progress })}</p>{/if}
	{#if message}<p class="small" role="status">{message} <ReportButton label="wrongMatch" category="match" detail={message} /></p>{/if}
{:else if candidates.data?.length}
	<div class="notice measure" style="margin:20px 0">
		<h3>{t('site.match.heading')}</h3>
		{#each candidates.data as candidate (candidate.entryId)}
			<p class="small"><a href="/entry/{candidate.no}">{candidate.title} · {entryNo(candidate.no)}</a>{#if candidate.titles}<OtherTitles metadata={{ titles: candidate.titles }} shown={candidate.title} />{/if}</p>
		{/each}
		{#if !status.data?.automaticReuse}<p class="small dim">{t('site.match.needOriginals')}{#if getLink} <a href="/get">{t('nav.get')}</a>{/if}</p>{/if}
		{#if busy}<p class="small" role="status">{t('site.match.checking', { progress })}</p>{/if}
		{#if message}<p class="small" role="status">{message}</p>{/if}
		<ReportButton label="wrongMatch" category="match" detail={message || undefined} />
	</div>
{/if}
