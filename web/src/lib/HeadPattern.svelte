<script lang="ts">
	// The header's backdrop: each language's own name for itself, cut to its first letters, as outlines
	// (scripts/head-pattern.ts draws them), so it looks the same whatever fonts the viewer has. The SVG is a mask over
	// --head-pattern-color, repeated; --head-pattern-scale sizes it.
	import pattern from './head-pattern.svg?url';
</script>

<div class="head-pattern" aria-hidden="true" style:--pattern="url({pattern})"></div>

<style>
	.head-pattern {
		position: absolute; inset: 0; pointer-events: none; background: var(--head-pattern-color);
		mask: var(--pattern) top center / calc(832px * var(--head-pattern-scale)) /* the SVG's width */ auto repeat;
	}
</style>
