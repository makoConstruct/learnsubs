<script lang="ts">
	// The header's backdrop: each language's own name for itself, cut to its first letters, as outlines
	// (scripts/head-pattern.ts draws them), so it looks the same whatever fonts the viewer has. The SVG is a mask over
	// --head-pattern-color, repeated; --head-pattern-scale sizes it.
	// `from` is the edge the tiles start at: the reach above the header (app.css) ends where the header's pattern begins.
	import pattern from './head-pattern.svg?url';

	let { from = 'top' }: { from?: 'top' | 'bottom' } = $props();
</script>

<div class="head-pattern" aria-hidden="true" style:--pattern="url({pattern})" style:--from={from}></div>

<style>
	.head-pattern {
		position: absolute; inset: 0; pointer-events: none; background: var(--head-pattern-color);
		mask: var(--pattern) center var(--from) / calc(832px * var(--head-pattern-scale)) /* the SVG's width */ auto repeat;
	}
</style>
