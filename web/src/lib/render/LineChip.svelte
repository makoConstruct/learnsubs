<script lang="ts" generics="Size extends number">
	// One subtitle line's controls, in one bordered chip: what the caller puts in it (the line's name, as a checkbox's
	// label where the line can be hidden, or a button), then its size, stepped through `sizes` with − and + or picked
	// from the list between them. A chip whose checkbox is off is drawn dashed and dim.
	import type { Snippet } from 'svelte';

	let { label, size = $bindable(), sizes, sizeLabel, children }: {
		/** names the chip where its parts don't: a group for assistive technology */
		label?: string; size?: Size; sizes?: readonly Size[];
		/** names the size for assistive technology: the list, and each step with the size it goes to */
		sizeLabel?: string; children: Snippet;
	} = $props();
	const at = $derived(sizes && size !== undefined ? sizes.indexOf(size) : -1);
	const smaller = $derived(sizes && at > 0 ? sizes[at - 1] : undefined), larger = $derived(sizes && at >= 0 && at < sizes.length - 1 ? sizes[at + 1] : undefined);
</script>

<span class="chip" role={label ? 'group' : undefined} aria-label={label}>
	{@render children()}
	{#if sizes}
		<span class="step">
			<button type="button" disabled={smaller === undefined} aria-label={`${sizeLabel}: ${smaller ?? size}%`} onclick={() => { if (smaller !== undefined) size = smaller; }}>−</button>
			<select aria-label={sizeLabel} bind:value={size}>{#each sizes as s (s)}<option value={s}>{s}%</option>{/each}</select>
			<button type="button" disabled={larger === undefined} aria-label={`${sizeLabel}: ${larger ?? size}%`} onclick={() => { if (larger !== undefined) size = larger; }}>+</button>
		</span>
	{/if}
</span>

<style>
	.chip { --edge: color-mix(in srgb, var(--ink) 28%, var(--bg)); display: inline-flex; align-items: stretch; height: 36px; border: 1.5px solid var(--edge); border-radius: 7px; font-size: 14px; white-space: nowrap; min-width: 0; max-width: 100%; }
	.chip:has(> :global(label) :global(input:not(:checked))) { border-style: dashed; color: var(--dim); }
	/* The parts a caller puts in: each a name with its icon, divided from the one before. */
	.chip > :global(*) { display: inline-flex; align-items: center; gap: 8px; padding: 0 10px 0 9px; font: inherit; font-weight: 500; color: inherit; background: none; border: 0; margin: 0; }
	/* In a row narrower than the chip, its names give way and are cut short: the steps and the swap keep their width. */
	.chip > :global(*) { min-width: 0; overflow: hidden; }
	.chip > :global(button:not([aria-pressed])), .chip > .step { flex-shrink: 0; }
	.chip > :global(* + *) { border-inline-start: 1.5px solid var(--edge); }
	.chip > :global(:first-child) { border-start-start-radius: 5px; border-end-start-radius: 5px; }
	.chip > :global(:last-child) { border-start-end-radius: 5px; border-end-end-radius: 5px; }
	.chip > :global(label), .chip > :global(button) { cursor: pointer; }
	.chip > :global(label:hover), .chip > :global(button:hover:not(:disabled)) { background: var(--soft); }
	/* The checkbox is the whole name, unseen: the chip's border and colour say whether it is on. */
	.chip > :global(label) { position: relative; }
	.chip > :global(label) :global(input) { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: inherit; }
	.chip > :global(label:has(input:focus-visible)), .chip > :global(button:focus-visible), .step :focus-visible { outline: 2px solid var(--ink); outline-offset: -2px; }
	.chip > :global(label:has(input:disabled)) { cursor: not-allowed; }
	/* A name picked from a list: the list is drawn as the name, with a chevron after it. */
	.chip > :global(label:has(select)) { padding-inline-end: 0; cursor: default; }
	.chip > :global(label) :global(select) { appearance: none; flex: 0 1 auto; height: 100%; min-width: 0; max-width: 24em; padding: 0 28px 0 0; font: inherit; color: inherit; background: none; border: 0; text-overflow: ellipsis; cursor: pointer; }
	.chip > :global(label) :global(select:disabled) { color: var(--dim); cursor: not-allowed; }
	.chip > :global(label) :global(select ~ svg) { position: absolute; inset-inline-end: 9px; width: 12px; height: 12px; pointer-events: none; color: var(--dim); }
	.chip > :global(label) > :global(svg:first-child) { width: 18px; height: 18px; }
	.chip > :global(label:has(select:focus-visible)) { outline: 2px solid var(--ink); outline-offset: -2px; }
	/* A place nothing is shown in. */
	.chip > :global(button[aria-pressed="false"]) { color: var(--dim); background: repeating-linear-gradient(135deg, transparent 0 6px, var(--soft) 6px 12px); }
	.chip > .step { gap: 0; padding: 0; font: 12px var(--sans); font-variant-numeric: tabular-nums; }
	.step button { width: 26px; height: 100%; padding: 0; font: 15px var(--sans); color: var(--dim); background: none; border: 0; cursor: pointer; }
	.step button:last-child { border-start-end-radius: 5px; border-end-end-radius: 5px; }
	.step button:hover:not(:disabled) { color: var(--ink); background: var(--soft); }
	.step button:disabled { opacity: .35; cursor: default; }
	.step select { appearance: none; height: 100%; min-width: 40px; padding: 0 2px; font: inherit; color: inherit; background: none; border: 0; text-align: center; text-align-last: center; cursor: pointer; }
</style>
