<script lang="ts">
	import PointingHand from '#lib/PointingHand.svelte';
	import { useConvexClient } from 'convex-svelte';
	import Disc from './Disc.svelte';
	import { t, tAround } from '../i18n/index.svelte';
	import { ANGLES, identity, keepIdentity, randomHue } from './session.svelte';

	// Name and colour for the chat, kept on the account this browser is signed in to, else in this browser, and used in
	// every session it joins.
	let { action, busy = false, onsubmit }: { action: string; busy?: boolean; onsubmit: () => void } = $props();
	const client = useConvexClient();
	const nudge = $derived(tAround('cowatch.identity.nudge', 'name'));
	let keeping = $state(false);
	async function submit(e: SubmitEvent) {
		e.preventDefault();
		identity.name = identity.name.trim();
		keeping = true;
		try { await keepIdentity(client); } finally { keeping = false; }
		onsubmit();
	}
</script>

<form class="identity" onsubmit={submit}>
	<label class="field">
		<span class="mono small dim">{t('cowatch.identity.name')}</span>
		<input bind:value={identity.name} maxlength="40" placeholder={identity.generated} autocomplete="nickname" />
	</label>
	{#if !identity.name.trim()}<p class="nudge small">{nudge[0]}<b>{identity.generated}</b>{nudge[1]}</p>{/if}
	<div class="field">
		<span class="mono small dim">{t('cowatch.identity.mark')}</span>
		<div class="mark">
			<Disc hue={identity.hue} angle={identity.angle} size={44} />
			<div class="controls">
				<label class="hue">
					<span class="sr-only">{t('cowatch.identity.colour')}</span>
					<input type="range" min="0" max="359" bind:value={identity.hue} />
				</label>
				<div class="dirs" role="radiogroup" aria-label={t('cowatch.identity.facing')}>
					{#each ANGLES as a (a.angle)}
						<button type="button" role="radio" aria-checked={identity.angle === a.angle} aria-label={t(`cowatch.angle.${a.angle}`)} title={t(`cowatch.angle.${a.angle}`)} onclick={() => (identity.angle = a.angle)}>
							<Disc hue={identity.hue} angle={a.angle} size={18} />
						</button>
					{/each}
					<button type="button" class="linkbtn small" onclick={() => (identity.hue = randomHue())}>{t('cowatch.identity.another')}</button>
				</div>
			</div>
		</div>
	</div>
	<div class="actions"><button class="btn" disabled={busy || keeping}>{action} <PointingHand /></button></div>
</form>

<style>
	.identity { display: grid; gap: 14px; max-width: 700px; }
	.field { display: grid; gap: 4px; }
	.field input:not([type=range]) { font: 17px var(--sans); padding: 10px 12px; border: var(--line) solid var(--ink); background: var(--bg); color: var(--ink); max-width: 22em; }
	.nudge { border-inline-start: var(--line) solid var(--caution); padding-inline-start: 12px; margin: 0; }
	.mark { display: flex; align-items: center; gap: 16px; }
	.controls { display: grid; gap: 8px; }
	.hue input { width: min(22em, 60vw); height: 12px; appearance: none; border-radius: 6px; cursor: pointer;
		background: linear-gradient(to right in oklch, oklch(0.72 0.12 0), oklch(0.72 0.12 60), oklch(0.72 0.12 120), oklch(0.72 0.12 180), oklch(0.72 0.12 240), oklch(0.72 0.12 300), oklch(0.72 0.12 359)); }
	.hue input::-webkit-slider-thumb { appearance: none; width: 18px; height: 18px; border-radius: 50%; background: var(--bg); border: var(--line) solid var(--ink); }
	.hue input::-moz-range-thumb { width: 14px; height: 14px; border-radius: 50%; background: var(--bg); border: var(--line) solid var(--ink); }
	.dirs { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
	.dirs button[role=radio] { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: var(--line) solid transparent; border-radius: 50%; background: none; color: var(--ink); cursor: pointer; }
	.dirs button[aria-checked=true] { border-color: var(--ink); }
	.dirs .linkbtn { margin-inline-start: 10px; }
	.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
