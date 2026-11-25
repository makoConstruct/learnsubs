<script lang="ts">
	import PointingHand from '#lib/PointingHand.svelte';
	import { onDestroy } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import Disc, { hueColor, shadeColor } from './Disc.svelte';
	import Knob from './Knob.svelte';
	import { t, tAround } from '../i18n/index.svelte';
	import { INFO, SHIFT } from '../../../convex/cowatchRules';
	import { facing, randomMark, unfacing } from './look';
	import { identity, keepIdentity } from './session.svelte';

	// Name, mark and bio for the chat, kept on the account this browser is signed in to, else in this browser, and used in
	// every session it joins. With an `action` (joining, starting), its button keeps them and does it; without, they're kept
	// as they change, half a second after the last change (and on leaving), and `onkept` is told.
	let { action, busy = false, onsubmit, onkept }: { action?: string; busy?: boolean; onsubmit?: () => void; onkept?: () => void } = $props();
	const client = useConvexClient();
	const shown = () => JSON.stringify([identity.name.trim(), identity.hue, identity.angle, identity.sat, identity.shift, identity.info.trim()]);
	let last = shown(), pending: ReturnType<typeof setTimeout> | undefined;
	async function keep() {
		pending = undefined;
		last = shown();
		await keepIdentity(client);
		onkept?.();
	}
	$effect(() => {
		if (action || shown() === last) return;
		clearTimeout(pending);
		pending = setTimeout(keep, 500);
	});
	onDestroy(() => { if (pending) { clearTimeout(pending); void keep(); } });
	const nudge = $derived(tAround('cowatch.identity.nudge', 'name'));
	let keeping = $state(false);
	// A drag turns the mark as far as the pointer turns round its centre, and an arrow key turns it a degree (to a compass
	// direction with Page Up and Down).
	const hold = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mark-hold')) || 0;
	const pointer = (e: PointerEvent) => {
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		return (Math.atan2(r.top + r.height / 2 - e.clientY, e.clientX - r.left - r.width / 2) * 180) / Math.PI;
	};
	let from = 0; // the pointer direction that faces the mark as it is, less the pointer's at the grab
	function aim(e: PointerEvent) {
		identity.angle = facing(from + pointer(e), hold());
	}
	function grab(e: PointerEvent) {
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		from = unfacing(identity.angle, hold()) - pointer(e);
	}
	function turn(e: KeyboardEvent) {
		const a = identity.angle, by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
		if (by) identity.angle = (((Math.round(a) + by) % 360) + 360) % 360; // past the compass directions' hold
		else if (e.key === 'PageUp') identity.angle = facing(Math.floor(a / 45) * 45 + 45, 0);
		else if (e.key === 'PageDown') identity.angle = facing(Math.ceil(a / 45) * 45 - 45, 0);
		else return;
		e.preventDefault();
	}
	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (!action) return;
		identity.name = identity.name.trim();
		keeping = true;
		try { await keepIdentity(client); } finally { keeping = false; }
		onsubmit?.();
	}
</script>

<form class="identity" onsubmit={submit}>
	<label class="field">
		<span class="small dim">{t('cowatch.identity.name')}</span>
		<input bind:value={identity.name} maxlength="40" placeholder={identity.generated} autocomplete="nickname" />
	</label>
	{#if !identity.name.trim()}<p class="nudge small">{nudge[0]}<b>{identity.generated}</b>{nudge[1]}</p>{/if}
	<div class="field">
		<span class="small dim">{t('cowatch.identity.mark')}</span>
		<div class="mark">
			<div class="aim" role="slider" tabindex="0" aria-label={t('cowatch.identity.facing')} aria-valuemin={0} aria-valuemax={359.9} aria-valuenow={identity.angle}
				onpointerdown={grab} onpointermove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && aim(e)} onkeydown={turn}>
				<Disc hue={identity.hue} angle={identity.angle} sat={identity.sat} shift={identity.shift} />
			</div>
			<div class="controls">
				<div class="knobs">
					<Knob bind:value={identity.hue} min={0} max={359} cyclic gearing="--knob-hue-gearing" label={t('cowatch.identity.colour')}
						colour={hueColor(identity.hue)} stops={[0, 60, 120, 180, 240, 300, 359].map(hueColor)} />
					<Knob bind:value={identity.sat} min={0} max={100} label={t('cowatch.identity.strength')}
						colour={shadeColor(identity.hue, identity.sat, identity.shift)} stops={[0, 100].map((v) => shadeColor(identity.hue, v, identity.shift))} />
					<Knob bind:value={identity.shift} min={-SHIFT} max={SHIFT} label={t('cowatch.identity.shade')}
						colour={shadeColor(identity.hue, 100, identity.shift)} stops={[-SHIFT, 0, SHIFT].map((v) => shadeColor(identity.hue, 100, v))} />
				</div>
				<button type="button" class="linkbtn small" onclick={() => Object.assign(identity, randomMark())}>{t('cowatch.identity.randomize')}</button>
			</div>
		</div>
	</div>
	<label class="field">
		<span class="small dim">{t('cowatch.identity.info')}</span>
		<textarea bind:value={identity.info} maxlength={INFO} rows="3"></textarea>
	</label>
	{#if action}<div class="actions"><button class="btn" disabled={busy || keeping}>{action} <PointingHand /></button></div>{/if}
</form>

<style>
	.identity { display: grid; gap: 14px; max-width: 700px; }
	.field { display: grid; gap: 4px; }
	.field input:not([type=range]), .field textarea { font: 17px var(--sans); padding: 10px 12px; border: var(--line) solid var(--rule); background: var(--bg); color: var(--ink); max-width: 22em; }
	.field textarea { width: 100%; box-sizing: border-box; resize: vertical; }
	.nudge { border-inline-start: var(--line) solid var(--caution); padding-inline-start: 12px; margin: 0; }
	/* The mark, its knobs and randomize in a row, centred on each other. */
	.mark, .controls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--knob-face-gap); }
	.knobs { display: flex; gap: var(--knob-gap); }
	.aim :global(.disc) { width: var(--mark-edit-size); height: var(--mark-edit-size); }
	.aim { display: grid; border-radius: 50%; cursor: grab; touch-action: none; user-select: none; }
	.aim:active { cursor: grabbing; }
</style>
