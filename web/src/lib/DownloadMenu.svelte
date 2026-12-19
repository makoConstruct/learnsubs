<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import Readings from './Readings.svelte';
	import { t } from './i18n/index.svelte.ts';
	import DownloadIcon from './DownloadIcon.svelte';

	let { subtitles, items, all, readingsLang = '', hasReadings, exportOptions, onopen, icon = false }: {
		subtitles?: () => void;
		/** in place of `subtitles`, a button for each file it can save (off without `run`, while it can't yet) */
		items?: { label: string; run?: () => void }[];
		/** every translation, one file each, where there's more than one */
		all?: () => void;
		/** the spoken language, when its reading aids are offered */
		readingsLang?: string; hasReadings?: { above: boolean; below: boolean };
		exportOptions?: Snippet;
		/** the menu was opened */
		onopen?: () => void;
		/** only its icon, as in a table's row: the menu is then placed over the page, under it, as the row's box scrolls
		 * and would clip it */
		icon?: boolean;
	} = $props();
	let open = $state(false);
	let root: HTMLDetailsElement;
	let choices: HTMLDivElement;
	let left = $state(0), top = $state(0);
	const fixed = $derived(icon);
	function position() {
		if (!open || !root || !choices) return;
		const at = root.getBoundingClientRect(), width = choices.offsetWidth, height = choices.offsetHeight;
		if (!fixed) { left = Math.min(0, window.innerWidth - 16 - at.left - width); return; }
		// Below its button, or above it where there's no room below: nothing scrolls it into view.
		top = at.bottom + 6 + height <= window.innerHeight - 8 || at.top - 6 - height < 8 ? at.bottom + 6 : at.top - 6 - height;
		left = Math.max(16, Math.min(getComputedStyle(root).direction === 'rtl' ? at.right - width : at.left, window.innerWidth - 16 - width));
	}
	$effect(() => { if (open) { onopen?.(); void tick().then(position); } });
	// What it holds can change while it's open (a learnsub opened once it's wanted), and so its width.
	$effect(() => { void subtitles; void items; void all; void readingsLang; if (open) void tick().then(position); });
	$effect(() => {
		if (!open || !fixed) return;
		addEventListener('scroll', position, true);
		return () => removeEventListener('scroll', position, true);
	});
</script>

<svelte:window onresize={position}
	onclick={(e) => { if (open && !root.contains(e.target as Node)) open = false; }}
	onkeydown={(e) => { if (open && e.key === 'Escape') { open = false; root.querySelector('summary')?.focus(); } }} />

<details class="downloads" bind:open bind:this={root}>
	{#if icon}<summary class="icon" aria-label={t('site.download')} title={t('site.download')}><DownloadIcon /></summary>
	{:else}<summary class="btn alt"><DownloadIcon />{t('site.download')} <span aria-hidden="true">▾</span></summary>{/if}
	<div class="choices" class:fixed bind:this={choices} style:left="{left}px" style:top={fixed ? `${top}px` : undefined}>
		<div class="ass-export">
			{@render exportOptions?.()}
			{#if readingsLang}
				<div class="readings"><span class="dim small">{t('site.downloadAss')}</span> <Readings lang={readingsLang} has={hasReadings} /></div>
			{/if}
			{#if items}
				{#each items as item, i (i)}<button type="button" class="linkbtn" disabled={!item.run} onclick={() => { item.run?.(); open = false; }}>{item.label}</button>{/each}
			{:else}
				<button type="button" class="linkbtn" disabled={!subtitles} onclick={() => { subtitles?.(); open = false; }}>{t('site.downloadSubs')}</button>
			{/if}
			{#if all}<button type="button" class="linkbtn" onclick={() => { all(); open = false; }}>{t('site.downloadAll')}</button>{/if}
		</div>
	</div>
</details>

<style>
	.downloads { position: relative; }
	summary { list-style: none; }
	summary::-webkit-details-marker { display: none; }
	summary.icon { display: inline-flex; padding: 4px; margin: -4px 0; font-size: 16px; color: var(--dim); cursor: pointer; }
	summary.icon:hover, .downloads[open] > summary.icon { color: var(--ink); }
	.choices { position: absolute; z-index: 5; top: calc(100% + 6px); inset-inline-start: 0; width: max-content; max-width: min(340px, calc(100vw - 64px)); padding: 16px; display: grid; gap: 16px; border: var(--line) solid var(--rule); background: var(--bg); box-shadow: 0 4px 16px #0003; }
	.choices.fixed { position: fixed; inset-inline-start: auto; }
	.ass-export { display: grid; gap: 12px; }
	.readings { display: flex; flex-wrap: wrap; gap: 8px 14px; font-size: 14px; }
	button { text-align: start; }
	button:disabled { color: var(--dim); cursor: not-allowed; }
</style>
