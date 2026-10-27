<script lang="ts">
	import { goto } from '$app/navigation';
	import { useQuery } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import { account } from '../auth.svelte';
	import About from './About.svelte';
	import Disc from './Disc.svelte';
	import Identity from './Identity.svelte';
	import ConnectionDiagnostics from './ConnectionDiagnostics.svelte';
	import { identity, type Session } from './session.svelte';
	import { t } from '../i18n/index.svelte';

	// Under the player: the session's link, and what you can do in it. Who's here is in the chat.
	let { session }: { session: Session } = $props();
	let copied = $state(false), editing = $state(false), bringing = $state(false);
	// A controller signed in with a relay saved can bring it; whoever brings one can always stop.
	const saved = useQuery(api.relays.mine, () => (account.signedIn ? {} : 'skip'));
	const brings = $derived(!!session.mine?.relay);
	const canBring = $derived(brings || (account.signedIn && session.canControl && !!saved.data));
	const bringers = $derived(session.room?.peers.filter((p) => p.control && p.relay) ?? []);
	async function bring(box: HTMLInputElement) {
		bringing = true;
		await session.bring(box.checked);
		bringing = false;
		box.checked = !!session.mine?.relay; // as the room has it, if that failed
	}
	async function copy() {
		try { await navigator.clipboard.writeText(session.url); copied = true; setTimeout(() => (copied = false), 2000); } catch { /* select it by hand */ }
	}
	async function leave() {
		await session.leave();
		goto('/watch');
	}
</script>

<section class="cowatch measure">
	<h3>{t('cowatch.title')}</h3>
	<About />
	<div class="link">
		<input class="mono small" readonly value={session.url} onfocus={(e) => e.currentTarget.select()} aria-label={t('cowatch.bar.link')} />
		<button class="btn small alt" type="button" onclick={copy}>{copied ? t('cowatch.bar.copied') : t('cowatch.bar.copy')}</button>
	</div>
	<p class="actions small">
		<button class="linkbtn" type="button" onclick={() => (editing = !editing)}><Disc hue={identity.hue} angle={identity.angle} /> {t('cowatch.bar.change')}</button>
		<button class="linkbtn" type="button" onclick={leave}>{t('cowatch.bar.leave')}</button>
	</p>
	{#if editing}<Identity action={t('cowatch.bar.save')} onsubmit={() => { editing = false; session.rename(); }} />{/if}
	{#if canBring}
		<p class="small"><label><input type="checkbox" checked={brings} disabled={bringing} onchange={(e) => bring(e.currentTarget)} /> {t('cowatch.bar.bring')}</label>
			<span class="dim">{t('cowatch.bar.bringHint')}</span></p>
	{/if}
	{#each bringers as p (p._id)}<p class="small">{t('cowatch.bar.relayFrom', { name: p.name })}</p>{/each}
	<ConnectionDiagnostics {session} />
	<p class="dim small">{session.relayBrought ? t('cowatch.bar.noteRelay') : t('cowatch.bar.noteDirect')}</p>
</section>

<style>
	.cowatch { margin-top: 28px; }
	.link { display: flex; gap: 10px; margin-bottom: 14px; }
	.link input { flex: 1; min-width: 0; padding: 8px 10px; border: var(--line) solid var(--soft); background: var(--bg); color: var(--ink); }
	.actions { margin-bottom: 14px; }
</style>
