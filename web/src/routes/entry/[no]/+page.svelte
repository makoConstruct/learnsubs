<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { api } from '../../../../convex/_generated/api';
	import DropZone from '#lib/DropZone.svelte';
	import { picked } from '#lib/picked.svelte.ts';
	import { rememberVideo, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fingerprint } from '#lib/fingerprint.ts';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { displayTitles } from '#lib/library/metadata.ts';
	import { languageName } from '#lib/languages.ts';
	import { translationLabel } from '#lib/learnsub/versions.ts';
	import { nativeLanguage } from '#lib/native-language.svelte.ts';

	let no = $derived(Number(page.params.no));
	const entry = useQuery(api.entries.byNo, () => ({ no }));
	let e = $derived(entry.data);

	let error = $state('');
	async function choose(f: File, handle: FileSystemFileHandle | null = null) {
		error = '';
		Object.assign(picked, { file: f, handle, fp: null }); // never the last video's fingerprint
		rememberVideo(handle);
		try {
			const fp = await fingerprint(f);
			if (picked.file !== f) return;
			picked.fp = fp;
			goto(`/watch?entry=${no}`);
		} catch (err) {
			if (picked.file === f) error = `Couldn't read ${f.name}: ${err instanceof Error ? err.message : String(err)}`;
		}
	}
</script>

<svelte:head><title>{e ? `${e.title} · The learnsubs Archive` : 'Entry · The learnsubs Archive'}</title></svelte:head>

{#if entry.isLoading}
	<div class="mast measure"><p class="dim">Loading…</p></div>
{:else if !e}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">Listings</a> / Entry</div>
		<h1>Not found</h1>
		<p class="intro">There is no entry with that number.</p>
		<p><a href="/listings">Search the listings</a></p>
	</div>
{:else}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">Listings</a> / Entry {entryNo(e.no)}</div>
		<h1 dir="auto">{e.title}</h1>
		{#if e.media}{@const names = displayTitles(e.media, nativeLanguage.code)}
			{#if names.romanized}<p class="sub">{names.romanized}</p>{/if}
			{#if names.localized}<p class="sub" dir="auto">{names.localized}</p>{/if}
		{/if}
		{#if e.titleSrc || e.year}<p class="sub" lang={e.lang} dir="auto">{[e.titleSrc, e.year].filter(Boolean).join(' · ')}</p>{/if}
	</div>

	<dl class="facts">
		<dt>Entry</dt><dd>{entryNo(e.no)}</dd>
		<dt>Library</dt><dd>{#if e.workId}<a href="/library/{e.workId}">View title and available versions</a>{:else}<span class="dim">Unresolved title</span>{/if}</dd>
		<dt>Edition</dt><dd>{e.edition}</dd>
		<dt>Running time</dt><dd>{e.minutes} min</dd>
		<dt>Spoken language</dt><dd>{languageName(e.lang)}</dd>
		<dt>Subtitle cues</dt><dd>{fmtN(e.srcCues)} spoken · {#if e.translations}{e.translations.map(t => `${fmtN(t.cues)} ${translationLabel(t)}`).join(' · ')}{:else}{fmtN(e.enCues)} English{/if}</dd>
		<dt>Words timed</dt><dd>{fmtN(e.words)}</dd>
		{#if e.generated?.includes('src')}<dt>Transcript</dt><dd>Speech recognition (the film had no {languageName(e.lang)} subtitles)</dd>{/if}
		<dt>Added</dt><dd>{new Date(e._creationTime).toISOString().slice(0, 10)}</dd>
	</dl>

	<section class="section row">
		<div>
			<h2>Put your copy of this film here</h2>
			<p>It must be this edition, <strong>{e.edition}</strong>, or another with the same timing.</p>
			<p>The archive holds timing, not films. You need to have your own copy of the film to reconstruct the learnsub here.</p>
			<DropZone accept="video/*,.mkv,.mp4" picker={VIDEO_TYPES} onfiles={(fs, h) => choose(fs[0], h)}>
				<b>Choose your copy of the film</b>
				<span>or drop it here · .mkv, .mp4</span>
			</DropZone>
			{#if error}<p class="error" role="alert">{error}</p>{/if}
		</div>
	</section>
{/if}
