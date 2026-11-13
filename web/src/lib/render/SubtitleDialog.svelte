<script lang="ts">
	import type { EmbeddedSubtitle } from '../subs/embedded';
	import { trackLabel } from './track-choice';
	import { t } from '../i18n/index.svelte';
	let { tracks, selected, visible, offset = $bindable(), onselect, onopen, onreport }: {
		tracks: readonly EmbeddedSubtitle[]; selected: number | null; visible: boolean;
		/** seconds the subtitles are shown later than their own times: the film's file may not be the one they were timed to */
		offset?: number;
		onselect: (track: number | null) => void; onopen: (open: boolean) => void; onreport?: () => void;
	} = $props();
	let dialog: HTMLDialogElement;
	export function open(): void { dialog.showModal(); onopen(true); }
</script>

<dialog bind:this={dialog} aria-label={t('watch.subtitles')} onclose={() => onopen(false)} onkeydown={(e) => e.stopPropagation()}>
	<div class="heading"><h2>{t('watch.subtitles')}</h2><button class="linkbtn" type="button" aria-label={t('watch.subtitles.close')} onclick={() => dialog.close()}>{t('watch.subtitles.closeButton')}</button></div>
	<div class="tracks">
		<label><input type="radio" name="subtitle" checked={!visible} onchange={() => onselect(null)} /> {t('watch.subtitles.off')}</label>
		{#each tracks as track (track.number)}
			<label class:unsupported={!track.supported}>
				<input type="radio" name="subtitle" checked={visible && selected === track.number} disabled={!track.supported} onchange={() => onselect(track.number)} />
				<span>{trackLabel(track)}{#if !track.supported}<small>{track.reason ?? t('watch.subtitles.unsupported')}</small>{:else if /ASS|SSA/i.test(track.codec)}<small>{t('watch.subtitles.assNote')}</small>{/if}</span>
			</label>
		{/each}
		{#if !tracks.length}<p class="dim small">{t('watch.subtitles.none')}</p>{/if}
	</div>
	{#if tracks.length}<label class="offset">{t('watch.player.timingOffset')} <input type="number" step="0.05" bind:value={offset} /> {t('watch.player.seconds')}</label>{/if}
	{#if onreport}<button class="linkbtn small report" type="button" onclick={() => { dialog.close(); onreport(); }}>{t('report.tracks')}</button>{/if}
</dialog>

<style>
	dialog { width: min(520px, calc(100vw - 32px)); max-height: min(80dvh, 700px); padding: 20px; border: var(--line) solid var(--rule); border-radius: 8px; background: var(--bg); color: var(--ink); cursor: auto; }
	dialog::backdrop { background: oklch(0.1 0 0 / .7); }
	.heading { display: flex; align-items: center; justify-content: space-between; gap: 20px; margin-bottom: 16px; }
	h2 { margin: 0; }
	.tracks { display: grid; gap: 8px; }
	label { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 12px; padding: 10px 0; cursor: pointer; overflow-wrap: anywhere; }
	input { margin-top: 6px; }
	small { display: block; color: var(--dim); margin-top: 4px; }
	.unsupported { color: var(--dim); cursor: default; }
	.offset { display: flex; align-items: center; gap: 8px; margin-top: 8px; padding-top: 16px; border-top: var(--line) solid var(--soft); cursor: default; }
	.offset input { width: 6em; margin: 0; font: 13px var(--mono); padding: 4px 6px; border: var(--line) solid var(--soft); background: var(--bg); color: var(--ink); }
	.report { margin-top: 12px; color: var(--dim); }
</style>
