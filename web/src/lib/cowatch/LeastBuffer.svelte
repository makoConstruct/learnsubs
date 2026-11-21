<script lang="ts">
	import type { Session } from './session.svelte';
	import { leastBuffer, type Telemetry } from './telemetry';
	import { filmRef } from './room/wire';
	import { i18n } from '../i18n/index.svelte';

	// By the play button, in a mesh session: the fewest seconds of film any peer on it holds, orange until that's as much as
	// they should hold (Session.bufferGoal), and while a peer's isn't known. Each peer's count is at most a card old
	// (cards.ts). Measured every second.
	let { session }: { session: Session } = $props();
	let snap = $state<Telemetry | null>(null);
	$effect(() => {
		const take = () => { snap = session.telemetry(); };
		take();
		const timer = setInterval(take, 1000);
		return () => clearInterval(timer);
	});
	const peers = $derived(session.room?.peers.filter((p) => session.film && p.film === filmRef(session.film.id)).map((p) => p._id) ?? []);
	const least = $derived(snap ? leastBuffer(snap, peers, session.me) : undefined);
	const number = $derived(new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 0 }));
</script>

<span class="least" class:met={least !== undefined && least >= session.bufferGoal} aria-hidden="true">{least === undefined ? '—' : number.format(Math.floor(least))} s</span>

<style>
	.least { flex-shrink: 0; padding: 0 6px; font: 12px var(--sans); font-variant-numeric: tabular-nums; color: #ff8c00; }
	.met { color: #1f9d55; }
</style>
