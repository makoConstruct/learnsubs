<script lang="ts">
	// Where a subtitle line sits, drawn instead of said. `above`, `spoken` and `below` light one bar of the block at the
	// picture's foot: the reading over the words, the words, the romanized line under them. `lower` and `upper` are a
	// translation's place in the whole picture: under that block, or at the picture's top. `signs` is the picture as an
	// outline with a lit card in its top corner, where signs show.
	let { name }: { name: 'above' | 'spoken' | 'below' | 'lower' | 'upper' | 'signs' } = $props();
</script>

<svg viewBox="0 0 18 16" aria-hidden="true" focusable="false">
	{#if name === 'signs'}
		<rect class="outline" x="0.75" y="0.75" width="16.5" height="14.5" rx="2" fill="none" stroke-width="1.5" />
		<rect class="lit" x="3" y="3" width="7.5" height="2" rx="1" />
		<rect class="lit" x="3" y="6.2" width="5" height="2" rx="1" />
	{:else if name === 'lower' || name === 'upper'}
		<rect class="lit" x="1" y={name === 'upper' ? 0 : 12.5} width="16" height="3.5" rx="1" />
	{:else}
		<rect class:lit={name === 'above'} x="4.5" y="1.5" width="9" height="2" rx="1" />
		<rect class:lit={name === 'spoken'} x="0" y="5.5" width="18" height="4" rx="1" />
		<rect class:lit={name === 'below'} x="2" y="11.5" width="14" height="3" rx="1" />
	{/if}
</svg>

<style>
	svg { display: block; width: 18px; height: 16px; flex-shrink: 0; }
	rect { fill: color-mix(in srgb, currentColor 30%, transparent); }
	.lit { fill: currentColor; }
	.outline { fill: none; stroke: color-mix(in srgb, currentColor 30%, transparent); }
</style>
