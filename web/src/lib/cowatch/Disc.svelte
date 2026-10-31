<script lang="ts">
	// Someone's mark: a disc, half in their hue and half in dimmed ink (the text colour around it, at 45%), the coloured half
	// pointing `angle` degrees counterclockwise from rightwards.
	let { hue, angle, size = 12 }: { hue: number; angle: number; size?: number } = $props();
</script>

<svg class="disc" width={size} height={size} viewBox="-1 -1 2 2" aria-hidden="true">
	<circle r="1" fill="currentColor" fill-opacity="0.45" />
	<path d="M0 -1A1 1 0 0 1 0 1Z" fill={hueColor(hue)} transform="rotate({-angle})" />
</svg>

<script module lang="ts">
	/** A hue at the lightness and chroma everyone's colour has: OKLCH, so every hue looks equally light and strong. 0.12 is
	 *  about the most chroma that stays inside sRGB at every hue at this lightness. */
	export const hueColor = (hue: number) => `oklch(0.72 0.12 ${hue})`;
</script>

<style>
	.disc { display: inline-block; flex-shrink: 0; vertical-align: -0.1em; }
</style>
