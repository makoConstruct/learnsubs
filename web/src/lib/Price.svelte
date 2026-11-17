<script lang="ts">
	import CoinIcon from '#lib/CoinIcon.svelte';
	import { usd } from '#lib/money.ts';
	// What pressing the button it's in charges (µUSD): an estimate's range, or one amount.
	let { low, high }: { low?: number; high: number } = $props();
</script>

<span class="price"><CoinIcon />{low !== undefined && low !== high ? `${usd(low)}–${usd(high)}` : usd(high)}</span>

<style>
	.price { display: inline-flex; align-items: center; gap: 5px; font-variant-numeric: tabular-nums; }
</style>
