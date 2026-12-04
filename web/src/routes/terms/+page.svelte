<script lang="ts">
	import source from '#lib/legal/terms.md?raw';
	import { blocks, type Inline } from '#lib/legal/markdown.ts';

	// The terms are written in English and only the English counts, so they aren't in the catalogues: the page is
	// English, left to right, whatever language the rest of the site is in.
	const [head, ...body] = blocks(source);
	const title = head.kind === 'ul' ? '' : head.text.map((part) => part.text).join('');
</script>

<svelte:head><title>{title}</title></svelte:head>

{#snippet run(parts: Inline[])}{#each parts as part}{#if part.href}<a href={part.href}>{part.text}</a>{:else if part.bold}<strong>{part.text}</strong>{:else}{part.text}{/if}{/each}{/snippet}

<div class="terms" lang="en" dir="ltr">
	<div class="mast measure">
		<h1>{title}</h1>
	</div>
	<div class="measure">
		{#each body as block}
			{#if block.kind === 'ul'}
				<ul>{#each block.items as item}<li>{@render run(item)}</li>{/each}</ul>
			{:else if block.kind === 'p'}
				<p>{@render run(block.text)}</p>
			{:else}
				<h2>{@render run(block.text)}</h2>
			{/if}
		{/each}
	</div>
</div>

<style>
	h2 { margin-top: 30px; }
	ul { margin: 0 0 14px; padding-inline-start: 1.2em; }
	li { margin-bottom: 8px; }
</style>
