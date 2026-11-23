<script lang="ts">
	import { useConvexClient } from 'convex-svelte';
	import type { Snippet } from 'svelte';
	import DropZone from '../DropZone.svelte';
	import { t } from '../i18n/index.svelte';
	import { nativeLanguage, readerRegion } from '../native-language.svelte';
	import VideoDrop, { type Dropped } from '../render/VideoDrop.svelte';
	import { VIDEO_TYPES } from '../saveas';
	import { learnsubFilm, plainFilm, sameFilm, type NextFilm } from './next-film';
	import type { Session } from './session.svelte';

	// For a controller, the page takes another film dropped anywhere on it (VideoDrop), or one chosen under the video. `children` is the video
	// area, given what to show over it (the player's overlay).
	let { session, children }: { session: Session; children: Snippet<[Snippet]> } = $props();
	const client = useConvexClient();

	async function putOn({ file, fp }: Dropped, next: NextFilm, signal: AbortSignal) {
		if (signal.aborted) return;
		await session.putOn(file, fp, next.meta, { duration: next.duration, paused: true, pos: 0, rate: 1 });
	}
</script>

<VideoDrop enabled={session.canControl} page same={(fp) => sameFilm(session.film, fp, session.me!)} {children}
	onplay={async (p, signal) => putOn(p, await plainFilm(p.file), signal)}
	onmatch={async (p, match, signal) => putOn(p, await learnsubFilm(client, p.file, p.fp, match, nativeLanguage.code, readerRegion()), signal)}>
	{#snippet choose(pick)}
		<div class="choose"><DropZone inline accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs) => pick(fs[0])}>{t('cowatch.view.choose')}</DropZone></div>
	{/snippet}
</VideoDrop>

<style>
	.choose { margin-top: 12px; }
</style>
