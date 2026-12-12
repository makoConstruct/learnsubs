<script lang="ts">
	// The header's backdrop: each language's own name for itself, cut to its first letters, as outlines
	// (scripts/head-pattern.ts draws them), so it looks the same whatever fonts the viewer has. The SVG is a mask over
	// --head-pattern-color, repeated; --head-pattern-scale sizes it. The tiles start at the bottom: a tile's edge falls
	// midway between two rows of names (each is centred in its cell), so the bottom row is never cut, whatever the height.
	import pattern from './head-pattern.svg?url';
</script>

<div class="head-pattern" aria-hidden="true" style:--pattern="url({pattern})"></div>

<style>
	.head-pattern {
		position: absolute; inset: 0; pointer-events: none; background: var(--head-pattern-color);
		mask: var(--pattern) center bottom / calc(832px * var(--head-pattern-scale)) /* the SVG's width */ auto repeat;
	}
</style>
