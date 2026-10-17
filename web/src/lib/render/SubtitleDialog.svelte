<script lang="ts">
	import type { EmbeddedSubtitle } from '../subs/embedded';
	import { trackLabel } from './track-choice';
	let { tracks, selected, visible, onselect, onopen }: {
		tracks: readonly EmbeddedSubtitle[]; selected: number | null; visible: boolean;
		onselect: (track: number | null) => void; onopen: (open: boolean) => void;
	} = $props();
	let dialog: HTMLDialogElement;
	export function open(): void { dialog.showModal(); onopen(true); }
</script>

<dialog bind:this={dialog} aria-label="Subtitles" onclose={() => onopen(false)} onkeydown={(e) => e.stopPropagation()}>
	<div class="heading"><h2>Subtitles</h2><button class="linkbtn" type="button" aria-label="Close subtitles" onclick={() => dialog.close()}>Close</button></div>
	<div class="tracks">
		<label><input type="radio" name="subtitle" checked={!visible} onchange={() => onselect(null)} /> Off</label>
		{#each tracks as track (track.number)}
			<label class:unsupported={!track.supported}>
				<input type="radio" name="subtitle" checked={visible && selected === track.number} disabled={!track.supported} onchange={() => onselect(track.number)} />
				<span>{trackLabel(track)}{#if !track.supported}<small>{track.reason ?? 'Unsupported subtitle format'}</small>{:else if /ASS|SSA/i.test(track.codec)}<small>Text and timing only; ASS styling is not rendered.</small>{/if}</span>
			</label>
		{/each}
		{#if !tracks.length}<p class="dim small">No embedded subtitles.</p>{/if}
	</div>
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
</style>
