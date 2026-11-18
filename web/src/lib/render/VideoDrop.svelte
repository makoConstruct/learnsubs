<script lang="ts" module>
	export type Dropped = { file: File; fp: string; handle: FileSystemFileHandle | null };
</script>

<script lang="ts">
	import PointingHand from '#lib/PointingHand.svelte';
	import { useConvexClient } from 'convex-svelte';
	import { untrack, type Snippet } from 'svelte';
	import { errorText } from '../errors';
	import { fingerprint } from '../fingerprint';
	import { t } from '../i18n/index.svelte';
	import { exactCopy, findArchiveMatch, sameTitleSameAudio, type ArchiveMatch } from '../media/archive-match';
	import { isVideoFile } from '../cowatch/next-film';

	// The video area takes another film, dropped on it or given to `choose`'s pick: played as it is, or with the learnsub
	// in the archive that matches it. The film that's on plays on until `onplay` or `onmatch` has put the new one on;
	// `signal` aborts once this is gone. `children` is the video area, given what to show over it (the player's overlay).
	// `page`: the whole page takes the drop, not only the video area (a session's view, where nothing else does).
	// `auto`: nobody is asked. The film is looked up at once by its fingerprint alone: with an exact copy's learnsub it goes
	// on with that, and without one as it is (`onplay`'s `missed`), and the view says none matched (`offer`'s `missed`),
	// leaving the slower search, by its titles and audio, to a click. Without `auto` nothing about the file is sent until
	// the viewer asks: a session's controller chooses what everyone gets.
	let { enabled = true, page = false, auto = false, same = () => false, onplay, onmatch, choose, children }: {
		enabled?: boolean; page?: boolean; auto?: boolean; same?: (fp: string) => boolean;
		onplay: (p: Dropped, signal: AbortSignal, missed: boolean) => Promise<void>;
		onmatch: (p: Dropped, match: ArchiveMatch, signal: AbortSignal) => Promise<void>;
		choose?: Snippet<[(file: File | undefined, handle?: FileSystemFileHandle | null) => void]>;
		children: Snippet<[Snippet]>;
	} = $props();
	const client = useConvexClient();
	let picked = $state<Dropped | null>(null), over = $state(false), error = $state('');
	let search = $state<AbortController | null>(null), progress = $state(0), noMatch = $state(false), busy = $state(false);
	// With `auto`: `on`, the film in the prompt is the one playing; `searched`, the slower search has been made for it.
	let on = $state(false), searched = $state(false);
	let picks = 0;
	const gone = new AbortController();
	// Gone with the view: nothing it started goes on.
	$effect(() => () => { gone.abort(); search?.abort(); });

	function close() {
		search?.abort();
		search = null;
		picked = null;
		error = '';
		over = false;
	}
	$effect(() => { if (!enabled) untrack(close); });

	async function pick(file: File | undefined, handle: FileSystemFileHandle | null = null) {
		if (!file || !isVideoFile(file) || busy) return; // one film goes on at a time
		search?.abort();
		const n = ++picks;
		let fp: string;
		try { fp = await fingerprint(file); }
		catch (e) {
			if (n === picks && !busy && enabled) { close(); error = t('watch.fail.putOn', { reason: errorText(e) }); }
			return;
		}
		if (n !== picks || busy || !enabled) return;
		close();
		if (same(fp)) return;
		const p = (picked = { file, fp, handle });
		noMatch = on = searched = false;
		if (auto) void lookUp(p);
	}
	/** The same prompt for a film that's already on, as the first one chosen on a plain player is. `missed`: it was looked
	 * up as it went on, and has no exact copy in the archive. */
	export function offer(p: Dropped, missed = false) {
		if (busy || !enabled) return;
		search?.abort();
		close();
		picked = p;
		noMatch = missed; searched = false; on = auto;
		if (auto && !missed) void lookUp(p);
	}
	// The tab keeps a file dropped on the video area from opening in it, enabled or not. dragenter is cancelled too: where it
	// isn't (crossing into a line of text), the browser may hand the drop to the page's body, which opens the file.
	const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
	function dragover(e: DragEvent) {
		if (!files(e)) return;
		e.preventDefault();
		over = enabled;
	}
	function drop(e: DragEvent) {
		if (!files(e)) return;
		e.preventDefault();
		over = false;
		if (!enabled) return;
		const file = e.dataTransfer?.files[0], item = e.dataTransfer?.items[0];
		// Must be asked for during the drop event, before awaiting anything (as DropZone does).
		const h = item?.kind === 'file' ? item.getAsFileSystemHandle?.() : undefined;
		if (!h) return void pick(file);
		h.then((h) => (h?.kind === 'file' ? h as FileSystemFileHandle : null), () => null).then((h) => pick(file, h));
	}

	async function putOn(p: Dropped, go: () => Promise<void>) {
		busy = true;
		error = '';
		try {
			await go();
			if (picked?.file === p.file) close();
		} catch (e) {
			if (picked?.file === p.file) error = t('watch.fail.putOn', { reason: errorText(e) });
		} finally { busy = false; }
	}
	/** Looks for the film's learnsub and puts it on with one found; false when there is none. */
	async function seek(p: Dropped, strategies?: Parameters<typeof findArchiveMatch>[4]) {
		const c = (search = new AbortController());
		progress = 0;
		error = '';
		try {
			const match = await findArchiveMatch(client, p.file, p.fp, { signal: c.signal, onProgress: (n) => (progress = n) }, strategies);
			if (c.signal.aborted) return true;
			search = null;
			if (match) await putOn(p, () => onmatch(p, match, gone.signal));
			return !!match;
		} catch (e) {
			if (!c.signal.aborted) error = t('watch.fail.putOn', { reason: errorText(e) });
			return true; // not known: what failed is said, and the buttons stay
		} finally { if (search === c) search = null; }
	}
	/** The viewer's search: every way there is, or with `auto` what the look-up left. */
	async function find(p: Dropped) {
		const found = await seek(p, auto ? [sameTitleSameAudio] : undefined);
		if (picked?.file !== p.file) return; // by its file: `picked` is the state's own copy of what it was given
		searched = !error;
		if (!found) noMatch = true;
	}
	/** `auto`'s look-up, of the exact copy alone. A film that isn't on yet goes on as it is when there is none. */
	async function lookUp(p: Dropped) {
		if (await seek(p, [exactCopy]) || picked?.file !== p.file) return;
		if (on) noMatch = true;
		else await putOn(p, () => onplay(p, gone.signal, true));
	}
	function play(p: Dropped) {
		search?.abort();
		search = null;
		putOn(p, () => onplay(p, gone.signal, false));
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
			{:else if noMatch}<p class="small">{t('cowatch.view.noMatch')}{#if !page}{' '}<a href="/get">{t('nav.get')}</a>{/if}</p>{/if}
			{#if error}<p class="error small">{error}</p>{/if}
			<div class="actions">
				{#if !on}<button class="btn small" type="button" disabled={busy} onclick={() => play(p)}>{t('cowatch.view.playFile')} <PointingHand /></button>{/if}
				{#if auto ? !searched : !noMatch}<button class="btn alt small" type="button" disabled={busy || !!search} onclick={() => find(p)}>{t('site.listings.searchLabel')}</button>{/if}
				<button class="linkbtn small" type="button" disabled={busy} onclick={close}>{t(on ? 'watch.subtitles.closeButton' : 'site.picker.cancel')}</button>
			</div>
		</div>
	{/if}
{/snippet}

<svelte:window ondragenter={(e) => { if (page) dragover(e); }} ondragover={(e) => { if (page) dragover(e); }} ondrop={(e) => { if (page) drop(e); }}
	ondragleave={(e) => { if (page && !e.relatedTarget) over = false; }} />
<!-- The same element whether it's enabled or not, so a change of control doesn't rebuild the player. -->
<!-- svelte-ignore a11y_no_static_element_interactions: a drop target; the page's own file choosers do the same -->
<div ondragenter={(e) => { if (!page) dragover(e); }} ondragover={(e) => { if (!page) dragover(e); }} ondragleave={(e) => { if (!page && !e.currentTarget.contains(e.relatedTarget as Node | null)) over = false; }}
	ondrop={(e) => { if (!page) drop(e); }}>
	{@render children(prompt)}
</div>
{#if enabled}
	{#if error && !picked}<p class="error">{error}</p>{/if}
	{@render choose?.(pick)}
{/if}

<style>
	.dragging { position: absolute; inset: 0; z-index: 2; border: var(--line) dashed #f5f5f5; background: #ffffff1f; pointer-events: none; }
	.prompt { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); z-index: 2; box-sizing: border-box; width: max-content;
		max-width: calc(100% - 24px); max-height: calc(100% - 16px); overflow: auto; padding: 14px 16px; background: var(--bg); color: var(--ink); display: grid; gap: 10px; }
	.prompt p { margin: 0; }
	.prompt .linkbtn:disabled { color: var(--dim); cursor: not-allowed; }
	.name { overflow-wrap: anywhere; gap: 10px; font-weight: normal; }
</style>
