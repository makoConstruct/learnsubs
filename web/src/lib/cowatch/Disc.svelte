<script lang="ts">
	// Someone's mark (look.ts): a disc, most of it in their hue, the coloured part pointing `angle` degrees counterclockwise
	// from rightwards; the sliver behind it in its shade (shadeColor).
	let { hue, angle, sat = 0, shift = 0, size = 12 }: { hue: number; angle: number; sat?: number; shift?: number; size?: number } = $props();
</script>

<svg class="disc" width={size} height={size} viewBox="-1 -1 2 2" aria-hidden="true">
	<circle class="mark-shade" r="1" style:fill={shadeColor(hue, sat, shift)} />
	<g transform="rotate({-angle})"><circle class="mark-coloured" r="1" style:fill={hueColor(hue)} /></g>
</svg>

<script module lang="ts">
	/** A hue at the lightness and chroma everyone's colour has (app.css --mark-*): OKLCH, so every hue looks equally light
	 *  and strong. For a style, not an attribute: attributes don't take var(). */
	export const hueColor = (hue: number) => `oklch(var(--mark-lightness) var(--mark-chroma) ${hue})`;
	/** The sliver's colour: dimmed ink (the text colour around it, at --mark-ink) at strength 0, and at 100 the mark's hue
	 *  shifted `shift` degrees, a touch darker than the coloured part so the two stay apart. */
	export const shadeColor = (hue: number, sat: number, shift: number) =>
		`color-mix(in oklch, oklch(var(--mark-shade-lightness) var(--mark-shade-chroma) ${hue + shift}) ${sat}%, color-mix(in srgb, currentColor var(--mark-ink), transparent))`;
</script>

<style>
	.disc { display: inline-block; flex-shrink: 0; vertical-align: -0.1em; }
</style>
