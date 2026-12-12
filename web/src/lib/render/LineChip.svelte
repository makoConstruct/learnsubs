<script lang="ts" generics="Size extends number">
	// One subtitle line's controls, in one chip: what the caller puts in it (the line's name, as a checkbox's
	// label where the line can be hidden, or a button), then its size, stepped through `sizes` with − and + or picked
	// from the list between them. A chip whose checkbox is off is drawn hatched and dim.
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
	.chip { --fill: color-mix(in srgb, var(--ink) 9%, var(--bg)); --fill-hover: color-mix(in srgb, var(--ink) 16%, var(--bg)); display: inline-flex; align-items: stretch; gap: var(--line); height: 36px; font-size: 14px; white-space: nowrap; min-width: 0; max-width: 100%; }
	/* Off, a line is a place nothing is shown in. A checkbox whose state its component sets itself says it in `data-state`
	   ("on", or another word: HanScript.svelte's, which shows what is drawn), and that is what the look follows: Chromium
	   doesn't match :checked on an indeterminate box, and clearing `indeterminate` from script doesn't restyle a :has()
	   over it, so a box checked while indeterminate, styled, then cleared (the Chinese switch, mixed, as a swap of
	   translations leaves every line traditional) kept this look while on. */
	.chip:has(> :global(label) :global(input:not([data-state]):not(:checked))),
	.chip:has(> :global(label) :global(input[data-state]:not([data-state="on"]))) { --fill: transparent; color: var(--dim); }
	.chip:has(> :global(label) :global(input:not([data-state]):not(:checked))) > :global(label),
	.chip:has(> :global(label) :global(input[data-state]:not([data-state="on"]))) > :global(label) { background: repeating-linear-gradient(135deg, transparent 0 6px, var(--soft) 6px 12px); }
	/* The parts a caller puts in: each a name with its icon, filled, and parted from the one before by a line of the page. */
	.chip > :global(*) { display: inline-flex; align-items: center; gap: 8px; padding: 0 10px 0 9px; font: inherit; font-weight: 500; color: inherit; background: var(--fill); border: 0; border-radius: 0; margin: 0; }
	/* In a row narrower than the chip, its names give way and are cut short: the steps and the swap keep their width. */
	.chip > :global(*) { min-width: 0; overflow: hidden; }
	.chip > :global(button:not([aria-pressed])), .chip > .step { flex-shrink: 0; }
	.chip > :global(label), .chip > :global(button) { cursor: pointer; }
	.chip > :global(label:hover), .chip > :global(button:hover:not(:disabled)) { background: var(--fill-hover); }
	/* The checkbox is the whole name, unseen: the chip's fill and colour say whether it is on. */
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
	/* Its list is drawn by the page where the browser allows (app.css), the chip's chevron standing for the browser's. */
	@supports (appearance: base-select) {
		.chip > :global(label) :global(select), .step select { appearance: base-select; }
		.chip > :global(label) :global(select)::picker-icon, .step select::picker-icon { display: none; }
	}
	/* A place nothing is shown in. */
	.chip > :global(button[aria-pressed="false"]) { color: var(--dim); background: repeating-linear-gradient(135deg, transparent 0 6px, var(--soft) 6px 12px); }
	.chip > .step { gap: 0; padding: 0; font: 12px var(--sans); font-variant-numeric: tabular-nums; }
	.step button { width: 26px; height: 100%; padding: 0; font: 15px var(--sans); color: var(--dim); background: none; border: 0; cursor: pointer; }
	.step button:hover:not(:disabled) { color: var(--ink); background: var(--fill-hover); }
	.step button:disabled { opacity: .35; cursor: default; }
	.step select { appearance: none; height: 100%; min-width: 40px; padding: 0 2px; font: inherit; color: inherit; background: none; border: 0; text-align: center; text-align-last: center; cursor: pointer; }
</style>
