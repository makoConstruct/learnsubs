<script lang="ts">
	import { languageName, normalizeLanguage } from '#lib/languages.ts';
	import { t } from '#lib/i18n/index.svelte.ts';

	/** A spoken language: in bold when the work was made in it, marked a dub when the work's original is known and this
	 * isn't it, plain when nothing says. `originals`: library.ts originalLanguagesOf. */
	let { code, originals = [] }: { code: string; originals?: readonly string[] } = $props();
	const original = $derived(originals.includes(normalizeLanguage(code)));
</script>

{#if original}<strong>{languageName(code)}</strong>{:else if originals.length}{t('site.spoken.dub', { language: languageName(code) })}{:else}{languageName(code)}{/if}
