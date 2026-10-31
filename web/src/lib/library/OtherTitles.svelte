<script lang="ts">
	import { nativeLanguage } from '#lib/native-language.svelte.ts';
	import { otherTitles, type WorkMetadata } from './metadata';

	/** A title's romanization and the viewer's translation, beside it or (`block`) under a heading. */
	let { metadata, shown, language, block = false }: { metadata: Pick<WorkMetadata, 'titles'>; shown?: string; language?: string; block?: boolean } = $props();
	const others = $derived(otherTitles(metadata, language ?? nativeLanguage.code, shown));
</script>

{#each others as other (other)}
	{#if block}<p class="sub" dir="auto">{other}</p>{:else}<span class="dim">{' · '}<bdi>{other}</bdi></span>{/if}
{/each}
