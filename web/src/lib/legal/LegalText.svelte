<script lang="ts">
	import { blocks, type Inline } from './markdown.ts';

	// The legal texts (the terms, the credits) are written in English and only the English counts, so they aren't in
	// the catalogues: the page is English, left to right, whatever language the rest of the site is in.
	let { source }: { source: string } = $props();
	const [head, ...body] = $derived(blocks(source));
	const title = $derived(head.kind === 'ul' ? '' : head.text.map((part) => part.text).join(''));
</script>

<svelte:head><title>{title}</title></svelte:head>

{#snippet run(parts: Inline[])}{#each parts as part}{#if part.href}<a href={part.href}>{part.text}</a>{:else if part.bold}<strong>{part.text}</strong>{:else if part.code}<code>{part.text}</code>{:else}{part.text}{/if}{/each}{/snippet}

<div class="legal" lang="en" dir="ltr">
	<div class="mast measure">
		<h1>{title}</h1>
	</div>
	<div class="measure">
		{#each body as block}
			{#if block.kind === 'ul'}
				<ul>{#each block.items as item}<li>{@render run(item)}</li>{/each}</ul>
			{:else if block.kind === 'p'}
				<p>{@render run(block.text)}</p>
			{:else if block.kind === 'h3'}
				<h3>{@render run(block.text)}</h3>
			{:else}
				<h2>{@render run(block.text)}</h2>
			{/if}
		{/each}
	</div>
</div>

<style>
	h2 { margin-top: 30px; }
	h3 { margin: 22px 0 8px; }
	ul { margin: 0 0 14px; padding-inline-start: 1.2em; }
	li { margin-bottom: 8px; overflow-wrap: anywhere; }
	code { font-size: 0.92em; overflow-wrap: anywhere; }
</style>
