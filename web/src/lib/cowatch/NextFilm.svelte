<script lang="ts">
	import { useConvexClient } from 'convex-svelte';
	import { untrack, type Snippet } from 'svelte';
	import DropZone from '../DropZone.svelte';
	import { errorText } from '../errors';
	import { fingerprint } from '../fingerprint';
	import { t } from '../i18n/index.svelte';
	import { findArchiveMatch } from '../media/archive-match';
	import { nativeLanguage } from '../native-language.svelte';
	import { VIDEO_TYPES } from '../saveas';
	import { isVideoFile, learnsubFilm, plainFilm, sameFilm, type NextFilm } from './next-film';
	import type { Session } from './session.svelte';

	// For a controller, the video area takes another film, dropped on it or chosen under it: played as it is, or with
	// the learnsub in the archive that matches it. The film that's on plays on until the new one is put on. `children`
	// is the video area, given what to show over it (the player's overlay).
	let { session, children }: { session: Session; children: Snippet<[Snippet]> } = $props();
	const client = useConvexClient();
	let picked = $state<{ file: File; fp: string } | null>(null), over = $state(false), error = $state('');
	let search = $state<AbortController | null>(null), progress = $state(0), noMatch = $state(false), busy = $state(false);
	let picks = 0, gone = false;
	// Gone with the session view: nothing it started goes on.
	$effect(() => () => { gone = true; search?.abort(); });

	function close() {
		search?.abort();
		search = null;
		picked = null;
		error = '';
		over = false;
	}
	$effect(() => { if (!session.canControl) untrack(close); });

	async function pick(file: File | undefined) {
		if (!file || !isVideoFile(file) || busy) return; // one film goes on at a time
		search?.abort();
		const n = ++picks;
		let fp: string;
		try { fp = await fingerprint(file); }
		catch (e) {
			if (n === picks && !busy && session.canControl) { close(); error = t('watch.fail.putOn', { reason: errorText(e) }); }
			return;
		}
		if (n !== picks || busy || !session.canControl) return;
		close();
		if (!sameFilm(session.film, fp, session.me!)) { picked = { file, fp }; noMatch = false; }
	}
	// Anyone's tab keeps a file dropped on the video area from opening in it; only a controller's takes it.
	const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
	function dragover(e: DragEvent) {
		if (!files(e)) return;
		e.preventDefault();
		over = session.canControl;
	}
	function drop(e: DragEvent) {
		if (!files(e)) return;
		e.preventDefault();
		over = false;
		if (session.canControl) pick(e.dataTransfer?.files[0]);
	}

	async function putOn({ file, fp }: { file: File; fp: string }, next: () => Promise<NextFilm>) {
		busy = true;
		error = '';
		try {
			const { meta, duration } = await next();
			if (gone) return;
			await session.putOn(file, fp, meta, { duration, paused: true, pos: 0, rate: 1 });
			if (picked?.file === file) close();
		} catch (e) {
			if (picked?.file === file) error = t('watch.fail.putOn', { reason: errorText(e) });
		} finally { busy = false; }
	}
	async function find(p: { file: File; fp: string }) {
		const c = (search = new AbortController());
		progress = 0;
		error = '';
		try {
			const match = await findArchiveMatch(client, p.file, p.fp, { signal: c.signal, onProgress: (n) => (progress = n) });
			if (c.signal.aborted) return;
			search = null;
			if (match) await putOn(p, () => learnsubFilm(client, p.file, p.fp, match, nativeLanguage.code));
			else noMatch = true;
		} catch (e) {
			if (!c.signal.aborted) error = t('watch.fail.putOn', { reason: errorText(e) });
		} finally { if (search === c) search = null; }
	}
	function play(p: { file: File; fp: string }) {
		search?.abort();
		search = null;
		putOn(p, () => plainFilm(p.file));
	}
</script>

{#snippet prompt()}
	{#if over}<div class="dragging" aria-hidden="true"></div>{/if}
	{#if picked}
		{@const p = picked}
		<div class="prompt notice" aria-busy={busy}>
			<p class="status mono small name">{#if busy}<span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>{/if}{p.file.name}</p>
			<!-- No audio is checked until the exact-copy and title lookups are done. -->
			{#if search}<p class="status small" role="status">{#if progress > 0}{t('site.match.checking', { progress })}{:else}<span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>{/if}</p>
			{:else if noMatch}<p class="small">{t('cowatch.view.noMatch')}</p>{/if}
			{#if error}<p class="error small">{error}</p>{/if}
			<div class="actions">
				<button class="btn small" type="button" disabled={busy} onclick={() => play(p)}>{t('cowatch.view.playFile')} <span class="arr">→</span></button>
				{#if !noMatch}<button class="btn alt small" type="button" disabled={busy || !!search} onclick={() => find(p)}>{t('site.listings.searchLabel')}</button>{/if}
				<button class="linkbtn small" type="button" disabled={busy} onclick={close}>{t('site.picker.cancel')}</button>
			</div>
		</div>
	{/if}
{/snippet}

<!-- The same element whoever has control, so a change of control doesn't rebuild the player. -->
<!-- svelte-ignore a11y_no_static_element_interactions: a drop target; the Choose button under it does the same -->
<div ondragover={dragover} ondragleave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) over = false; }} ondrop={drop}>
	{@render children(prompt)}
</div>
{#if session.canControl}
	{#if error && !picked}<p class="error">{error}</p>{/if}
	<div class="choose"><DropZone inline accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs) => pick(fs[0])}>{t('cowatch.view.choose')}</DropZone></div>
{/if}

<style>
	.dragging { position: absolute; inset: 0; z-index: 2; border: var(--line) dashed #f5f5f5; background: #ffffff1f; pointer-events: none; }
	.prompt { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); z-index: 2; box-sizing: border-box; width: max-content;
		max-width: calc(100% - 24px); max-height: calc(100% - 16px); overflow: auto; padding: 14px 16px; background: var(--bg); color: var(--ink); display: grid; gap: 10px; }
	.prompt p { margin: 0; }
	.prompt .linkbtn:disabled { color: var(--dim); cursor: not-allowed; }
	.name { overflow-wrap: anywhere; gap: 10px; font-weight: normal; }
	.choose { margin-top: 12px; }
</style>
