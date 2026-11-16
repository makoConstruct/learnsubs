<script lang="ts">
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../convex/_generated/api';
	import { MIN_TOPUP, cardFee, usd } from '#lib/money.ts';
	import { errorText } from '#lib/errors.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import CardDeclined from '#lib/CardDeclined.svelte';

	// Adding credit by card (convex/stripe.ts), typed in dollars, with the card fee shown before paying: charged to the
	// saved card at once, or without one on Stripe's Checkout page, which saves the card and comes back to `back`
	// (/you claims it). `newTab` opens Checkout beside this page, so what was chosen here stays (/get); this page's
	// balance updates once it's paid. `need` (µUSD) fills the amount in.
	let { need, back = '/you', newTab = false }: { need?: number; back?: string; newTab?: boolean } = $props();
	const client = useConvexClient();
	const me = useQuery(api.economy.me, {});
	let dollars = $state((MIN_TOPUP / 1e6).toFixed(2)), busy = $state(false), error = $state(''), declined = $state(false);
	$effect.pre(() => { dollars = (Math.max(need ?? MIN_TOPUP, MIN_TOPUP) / 1e6).toFixed(2); });
	const amount = $derived(Math.round(Number(dollars) * 100) * 10_000);
	const valid = $derived(Number.isFinite(amount) && amount >= MIN_TOPUP);
	let key = crypto.randomUUID();
	async function pay() {
		if (!valid || busy) return;
		error = ''; declined = false; busy = true;
		const tab = !me.data?.card && newTab ? window.open('', '_blank') : null;
		try {
			if (me.data?.card) {
				await client.action(api.stripe.charge, { amount, key });
				key = crypto.randomUUID();
			} else {
				const url = await client.action(api.stripe.checkout, { amount, back });
				if (tab) tab.location.href = url; else location.href = url;
			}
		} catch (e) {
			tab?.close();
			declined = (e as { data?: { code?: unknown } }).data?.code === 'make.cardDeclined';
			error = errorText(e);
		}
		busy = false;
	}
</script>

{#if me.data?.cards}
	<form class="topup" onsubmit={(e) => { e.preventDefault(); pay(); }}>
		<input type="number" min={MIN_TOPUP / 1e6} step="0.01" placeholder={t('site.you.amount')} aria-label={t('site.you.amount')} required bind:value={dollars} oninput={() => (key = crypto.randomUUID())} />
		<button class="btn small" disabled={busy || !valid}>{t('site.you.addCredit')}</button>
		{#if valid}<span class="dim small">{t('site.you.cardFee', { amount: usd(amount), fee: usd(cardFee(amount)) })}</span>{/if}
	</form>
	{#if declined}<p class="error small" role="alert"><CardDeclined /></p>
	{:else if error}<p class="error small" role="alert">{error}</p>{/if}
{/if}

<style>
	.topup { display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; }
	.topup input { width:7em; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
</style>
