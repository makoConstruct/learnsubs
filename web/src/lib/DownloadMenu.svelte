<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import Readings from './Readings.svelte';
	import { t } from './i18n/index.svelte.ts';

	let { subtitles, all, readingsLang = '', hasReadings, exportOptions }: {
		subtitles?: () => void;
		/** every translation, one file each, where there's more than one */
		all?: () => void;
		/** the spoken language, when its reading aids are offered */
		readingsLang?: string; hasReadings?: { above: boolean; below: boolean };
		exportOptions?: Snippet;
	} = $props();
	let open = $state(false);
	let root: HTMLDetailsElement;
	let choices: HTMLDivElement;
	let left = $state(0);
	function position() {
		if (open && root && choices) left = Math.min(0, window.innerWidth - 16 - root.getBoundingClientRect().left - choices.offsetWidth);
	}
	$effect(() => { if (open) void tick().then(position); });
</script>

<svelte:window onresize={position}
	onclick={(e) => { if (open && !root.contains(e.target as Node)) open = false; }}
	onkeydown={(e) => { if (open && e.key === 'Escape') { open = false; root.querySelector('summary')?.focus(); } }} />

<details class="downloads" bind:open bind:this={root}>
	<summary class="btn alt">{t('site.download')} <span aria-hidden="true">▾</span></summary>
	<div class="choices" bind:this={choices} style:left="{left}px">
		<div class="ass-export">
			{@render exportOptions?.()}
			{#if readingsLang}
				<div class="readings"><span class="dim small">{t('site.downloadAss')}</span> <Readings lang={readingsLang} has={hasReadings} /></div>
			{/if}
			<button type="button" class="linkbtn" disabled={!subtitles} onclick={() => { subtitles?.(); open = false; }}>{t('site.downloadSubs')}</button>
			{#if all}<button type="button" class="linkbtn" onclick={() => { all(); open = false; }}>{t('site.downloadAll')}</button>{/if}
		</div>
	</div>
</details>

<style>
	.downloads { position: relative; }
	summary { list-style: none; }
	summary::-webkit-details-marker { display: none; }
	.choices { position: absolute; z-index: 5; top: calc(100% + 6px); inset-inline-start: 0; width: max-content; max-width: min(340px, calc(100vw - 64px)); padding: 16px; display: grid; gap: 16px; border: var(--line) solid var(--rule); background: var(--bg); box-shadow: 0 4px 16px #0003; }
	.ass-export { display: grid; gap: 12px; }
	.readings { display: flex; flex-wrap: wrap; gap: 8px 14px; font-size: 14px; }
	button { text-align: start; }
	button:disabled { color: var(--dim); cursor: not-allowed; }
</style>
