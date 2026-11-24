<script lang="ts">
	import type { Snippet } from 'svelte';
	import LevelMark from './LevelMark.svelte';
	import { spokenName } from '../languages';
	import { t } from '../i18n/index.svelte';

	/** Says that the viewer's video has subtitles in the family's spoken language (`language`) that a better version could
	 * be made from (better-version.ts), with the mark of a version made from them; `onmake` opens the form that makes one.
	 * With `children` (what the video can add a version from, on /get's Found view) they stand in the button's place. */
	let { language, onmake, children }: { language: string; onmake?: () => void; children?: Snippet } = $props();
</script>

<div class="better-version measure">
	<p><LevelMark level={3} />{t('make.get.betterVersion', { language: spokenName(language, 'short') })}</p>
	{#if children}{@render children()}{:else}<button type="button" class="btn" onclick={onmake}>{t('make.get.makeFromSubtitles')}</button>{/if}
</div>

<style>
	/* Set apart by a fill, not an outline (app.css). */
	.better-version { padding: 20px 22px; background: var(--soft); }
	.better-version p { margin: 0 0 16px; }
</style>
