<script lang="ts">
	import { goto } from '$app/navigation';
	import Disc from './Disc.svelte';
	import Identity from './Identity.svelte';
	import ConnectionDiagnostics from './ConnectionDiagnostics.svelte';
	import { identity, type Session } from './session.svelte';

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
	<h3>Watching together</h3>
	<div class="link">
		<input class="mono small" readonly value={session.url} onfocus={(e) => e.currentTarget.select()} aria-label="Session link" />
		<button class="btn small alt" type="button" onclick={copy}>{copied ? 'Copied' : 'Copy link'}</button>
	</div>
	<p class="actions small">
		{#if session.canControl}<a href="/watch">Put another film on</a>{/if}
		<button class="linkbtn" type="button" onclick={() => (editing = !editing)}><Disc hue={identity.hue} angle={identity.angle} /> Change your name or mark</button>
		<button class="linkbtn" type="button" onclick={leave}>Leave the session</button>
	</p>
	{#if editing}<Identity action="Save" onsubmit={() => { editing = false; session.rename(); }} />{/if}
	<ConnectionDiagnostics {session} />
	<p class="dim small">Films go between browsers, each passing them on to at most four more. Everyone’s browser fetches the whole film as fast as it can. {session.relayConfigured ? 'A TURN relay can carry the encrypted film when a direct connection is unavailable.' : 'Connections are direct; no TURN relay is configured.'} Chat, signalling and playback state use the server.</p>
</section>

<style>
	.cowatch { margin-top: 28px; }
	.link { display: flex; gap: 10px; margin-bottom: 14px; }
	.link input { flex: 1; min-width: 0; padding: 8px 10px; border: var(--line) solid var(--soft); background: var(--bg); color: var(--ink); }
	.actions { margin-bottom: 14px; }
</style>
