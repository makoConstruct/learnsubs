<script lang="ts">
	import { normalizeLanguage, spokenName } from '#lib/languages.ts';
	import { t } from '#lib/i18n/index.svelte.ts';

	/** A spoken language, by its short name as one (languages.ts spokenName: 'Mandarin'), in all three forms alike, as it
	 * sits in a list or before "(dub)": in bold when the work was made in it, marked a dub when the work's original is
	 * known and this isn't it, plain when nothing says. `originals`: library.ts originalLanguagesOf. */
	let { code, originals = [] }: { code: string; originals?: readonly string[] } = $props();
	const original = $derived(originals.includes(normalizeLanguage(code)));
</script>

{#if original}<strong>{spokenName(code, 'short')}</strong>{:else if originals.length}{t('site.spoken.dub', { language: spokenName(code, 'short') })}{:else}{spokenName(code, 'short')}{/if}
