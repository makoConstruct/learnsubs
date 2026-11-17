<script lang="ts">
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../convex/_generated/api';
	import { MIN_TOPUP, cardFee, usd } from '#lib/money.ts';
	import { errorText } from '#lib/errors.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import CardDeclined from '#lib/CardDeclined.svelte';
	import Price from '#lib/Price.svelte';

	// Adding credit by card (convex/stripe.ts) on /you, typed in dollars, with the card fee shown before paying: charged to
	// the saved card at once, or without one on Stripe's Checkout page, which saves the card and comes back here (/you
	// claims it). An action credit doesn't cover tops up as it's pressed instead (ShortCredit.svelte).
	const client = useConvexClient();
	const me = useQuery(api.economy.me, {});
	let dollars = $state((MIN_TOPUP / 1e6).toFixed(2)), busy = $state(false), error = $state(''), declined = $state(false);
	const amount = $derived(Math.round(Number(dollars) * 100) * 10_000);
	const valid = $derived(Number.isFinite(amount) && amount >= MIN_TOPUP);
	let key = crypto.randomUUID();
	async function pay() {
		if (!valid || busy) return;
		error = ''; declined = false; busy = true;
		try {
			if (me.data?.card) {
				await client.action(api.stripe.charge, { amount, key });
				key = crypto.randomUUID();
			} else {
				location.href = await client.action(api.stripe.checkout, { amount, back: '/you' });
			}
		} catch (e) {
			declined = (e as { data?: { code?: unknown } }).data?.code === 'make.cardDeclined';
			error = errorText(e);
		}
		busy = false;
	}
</script>

{#if me.data?.cards}
	<form class="topup" onsubmit={(e) => { e.preventDefault(); pay(); }}>
		<input type="number" min={MIN_TOPUP / 1e6} step="0.01" placeholder={t('site.you.amount')} aria-label={t('site.you.amount')} required bind:value={dollars} oninput={() => (key = crypto.randomUUID())} />
		<button class="btn small" disabled={busy || !valid}>{t('site.you.addCredit')}{#if valid}<Price high={amount + cardFee(amount)} />{/if}</button>
		{#if valid}<span class="dim small">{t('site.you.cardFee', { amount: usd(amount), fee: usd(cardFee(amount)) })}</span>{/if}
	</form>
	{#if declined}<p class="error small" role="alert"><CardDeclined /></p>
	{:else if error}<p class="error small" role="alert">{error}</p>{/if}
{/if}

<style>
	.topup { display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; }
	.topup input { width:7em; font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
</style>
