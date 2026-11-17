<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { api } from '../../convex/_generated/api';
	import { TOPUP_OTHER, cardFee, usd } from '#lib/money.ts';
	import type { TopUpChoice } from '#lib/top-up.ts';
	import { t } from '#lib/i18n/index.svelte.ts';

	// Shown with a button whose action credit doesn't cover: the top-up its press makes first (top-up.ts), what it needs
	// (`need`, µUSD) or another amount typed in dollars, TOPUP_OTHER at first. `choice` is null while the amount typed
	// is less than `need`, or this deployment takes no cards (then nothing shows).
	let { need, choice = $bindable(null) }: { need: number; choice?: TopUpChoice | null } = $props();
	const me = useQuery(api.economy.me, {});
	const id = $props.id();
	let other = $state(false), dollars = $state((TOPUP_OTHER / 1e6).toFixed(2));
	$effect.pre(() => { if (!other) dollars = (Math.max(need, TOPUP_OTHER) / 1e6).toFixed(2); });
	const typed = $derived(Math.round(Number(dollars) * 100) * 10_000);
	const amount = $derived(other ? typed : need);
	const valid = $derived(Number.isSafeInteger(amount) && amount >= need);
	$effect.pre(() => { choice = me.data?.cards && valid ? { amount, card: !!me.data.card } : null; });
</script>

{#if me.data?.cards}
	<div class="short small" role="group" aria-labelledby="{id}-label">
		<span id="{id}-label">{t('make.get.creditLow')}</span>
		<label><input type="radio" name={id} checked={!other} onchange={() => (other = false)} /> {usd(need)}</label>
		<label><input type="radio" name={id} checked={other} onchange={() => (other = true)} />
			<input type="number" min={need / 1e6} step="0.01" aria-label={t('site.you.amount')} class:needs={other && !valid} bind:value={dollars} onfocus={() => (other = true)} /></label>
		{#if valid}<span class="dim">{t('site.you.cardFee', { amount: usd(amount), fee: usd(cardFee(amount)) })}</span>{/if}
	</div>
{/if}

<style>
	.short { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; background: var(--soft); padding: 10px 12px; }
	.short label { display: inline-flex; align-items: center; gap: 6px; }
	.short input[type=number] { width: 6.5em; font: 14px var(--sans); background: var(--bg); color: var(--ink); border: 0; padding: 5px 7px; }
</style>
