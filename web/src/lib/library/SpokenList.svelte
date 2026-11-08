<script lang="ts">
	import LanguageName from './LanguageName.svelte';
	import { originalFirst } from './library';

	/** Spoken languages, the work's original first. */
	let { codes, originals = [] }: { codes: readonly string[]; originals?: readonly string[] } = $props();
	const ordered = $derived(originalFirst(codes, (code) => code, originals));
</script>

{#each ordered as code, i (code)}{#if i}{', '}{/if}<LanguageName {code} {originals} />{/each}
