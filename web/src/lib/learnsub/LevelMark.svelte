<script lang="ts">
	import type { Level } from '#lib/learnsub/level.ts';

	/** A version's level (level.ts) as three rising bars, the first `level` of them filled. Grey at every level: a low
	 * level is how good a version is to learn from, not a warning. The label beside it says what the version is. */
	let { level }: { level: Level } = $props();
</script>

<span class="level-mark" data-level={level} aria-hidden="true">{#each [1, 2, 3] as bar (bar)}<span class:filled={bar <= level}></span>{/each}</span>

<style>
	.level-mark { display: inline-flex; align-items: flex-end; gap: 3px; margin-inline-end: 0.6em; } /* the gap to its label, in place of a space: 8 px or so beside 14 px text, as in the approved mockup */
	/* Unfilled in --rule. A surface on which --rule can't be told from the fill or the background (the version panel's
	   rows, on --soft or filled) may set --level-unfilled to a neutral grey mixed from --ink and --bg: grey still, never a
	   colour, so that a filled bar, an unfilled bar and the background are three greys apart. */
	.level-mark > span { width: 5px; background: var(--level-unfilled, var(--rule)); }
	.level-mark > span:nth-child(1) { height: 6px; }
	.level-mark > span:nth-child(2) { height: 10px; }
	.level-mark > span:nth-child(3) { height: 15px; }
	.level-mark > .filled { background: currentColor; }
</style>
