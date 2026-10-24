<script lang="ts">
	import { goto } from '$app/navigation';
	import About from './About.svelte';
	import Disc from './Disc.svelte';
	import Identity from './Identity.svelte';
	import ConnectionDiagnostics from './ConnectionDiagnostics.svelte';
	import { identity, type Session } from './session.svelte';
	import { t } from '../i18n/index.svelte';

	// Under the player: the session's link, and what you can do in it. Who's here is in the chat.
	let { session }: { session: Session } = $props();
	let copied = $state(false), editing = $state(false);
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
	<ConnectionDiagnostics {session} />
	<p class="dim small">{session.relayConfigured ? t('cowatch.bar.noteRelay') : t('cowatch.bar.noteDirect')}</p>
</section>

<style>
	.cowatch { margin-top: 28px; }
	.link { display: flex; gap: 10px; margin-bottom: 14px; }
	.link input { flex: 1; min-width: 0; padding: 8px 10px; border: var(--line) solid var(--soft); background: var(--bg); color: var(--ink); }
	.actions { margin-bottom: 14px; }
</style>
