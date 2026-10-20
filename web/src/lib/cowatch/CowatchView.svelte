<script lang="ts">
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { onMount } from 'svelte';
	import { api } from '../../../convex/_generated/api';
	import DropZone from '../DropZone.svelte';
	import Player from '../render/Player.svelte';
	import { fingerprint } from '../fingerprint';
	import { openVideo, recallVideo, VIDEO_TYPES } from '../saveas';
	import Chat from './Chat.svelte';
	import Identity from './Identity.svelte';
	import Overlay from './Overlay.svelte';
	import SessionBar from './SessionBar.svelte';
	import { cowatch, Session } from './session.svelte';

	// A watching-together session's page (/watch?cowatch=TOKEN), the same for everyone in it. Someone new picks a
	// name; someone coming back (after a reload) is let straight in as themselves.
	let { token }: { token: string } = $props();
	const client = useConvexClient();
	const preview = useQuery(api.cowatch.room, () => ({ token }));
	const session = $derived(cowatch.session?.token === token ? cowatch.session : null);
	let asking = $state(false), busy = $state(false), error = $state('');
	const fail = (e: unknown) => (error = (e as Error & { data?: string }).data ?? (e as Error).message);

	onMount(async () => {
		if (cowatch.session && cowatch.session.token !== token) await cowatch.session.leave();
		if (cowatch.session) return;
		busy = true;
		try {
			const s = await Session.open(client, token);
			if (s) cowatch.session = s;
			else asking = true;
		} catch (e) { fail(e); }
		finally { busy = false; }
	});
	async function join() {
		busy = true;
		error = '';
		try { cowatch.session = await Session.join(client, token); asking = false; }
		catch (e) { fail(e); }
		finally { busy = false; }
	}

	// Whoever put the film on, back after a reload, opens the same file again (in one click, where the browser kept it).
	let remembered: FileSystemFileHandle | null = $state(null);
	const reopening = $derived(!!session?.isSource && !session.local);
	// The file's name is kept in this browser, not in the room.
	const filmName = $derived(session?.film && session.keptFile?.id === session.film.id ? session.keptFile.name : null);
	$effect(() => {
		if (!reopening || !filmName) return;
		recallVideo(filmName).then(async (h) => {
			if (!h) return;
			const f = await openVideo(h).catch(() => null);
			if (f) reopen(f);
			else remembered = h;
		});
	});
	async function reopen(f: File) {
		error = '';
		try { await session!.reopen(f, await fingerprint(f)); } catch (e) { fail(e); }
	}
</script>

<div class="mast measure">
	<div class="kicker">Player / Watching together</div>
	<h1>{(session?.film ?? preview.data?.film)?.title ?? 'Watching together'}</h1>
</div>

{#if error}<p class="error">{error}</p>{/if}

{#if !session}
	{#if !preview.isLoading && !preview.data}
		<p>There’s no session at this address. Check the link, or ask for a new one.</p>
	{:else if asking}
		{@const here = preview.data?.peers ?? []}
		<p class="intro measure">{#if here.length}<b>{here.map((p) => p.name).join(', ')}</b> {here.length > 1 ? 'are' : 'is'} watching{:else}You’re invited to watch{/if} with a learnsub. The film comes straight from someone’s browser to yours, so there’s nothing to download first.</p>
		<Identity action="Join" {busy} onsubmit={join} />
	{:else}
		<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> Joining…</p>
	{/if}
{:else}
	{@const s = session}
	{#if !s.film}
		<p class="measure">Nothing’s on yet.</p>
	{:else if reopening}
		<section class="measure" style="display:grid;gap:16px">
			<p>You put this film on. Open {#if filmName}<span class="mono small">{filmName}</span>{:else}the same video{/if} again to keep it going for everyone.</p>
			{#if remembered}
				<div class="actions"><button class="btn" type="button" onclick={async () => { const f = await openVideo(remembered!, true).catch(() => null); if (f) reopen(f); }}>Open {remembered.name} <span class="arr">→</span></button></div>
			{/if}
			<DropZone accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs) => reopen(fs[0])}><b>Choose the video</b><span>{filmName ?? 'or drop it here'}</span></DropZone>
		</section>
	{:else if s.link === 'unreachable'}
		<div class="notice measure">
			<h2>{s.connectionFailure?.stage === 'transfer' ? 'Film transfer stopped' : 'Couldn’t connect to anyone in this session'}</h2>
			<p role="alert">{s.connectionFailure?.message ?? 'The connection did not finish. Open Connection diagnostics below for details.'}</p>
			{#if s.connectionFailure?.stage === 'ice'}
				<p>Signalling reached the peer, but no working network path was established. Check VPNs and UDP restrictions on both sides. In Brave, check that WebRTC IP handling policy is set to Default.</p>
				{#if !s.relayConfigured}<p>Neither negotiation direction reached an available supplier or peer bridge. No TURN relay is configured for network pairs that cannot connect directly.</p>{/if}
			{:else if s.connectionFailure?.stage === 'answer' || s.connectionFailure?.stage === 'signalling'}
				<p>The offer/answer exchange failed or timed out. Keep the host’s tab awake and retry. This does not establish a firewall problem.</p>
			{:else if s.connectionFailure?.stage === 'welcome'}
				<p>The data channel opened, but the film handshake did not finish. The peer may be full or still opening its film.</p>
			{:else if s.connectionFailure?.stage === 'transfer'}
				<p>The connection was established, but loading or transferring the film failed. Retry, or ask the host to reopen the film.</p>
			{:else if s.connectionFailure?.stage === 'setup'}
				<p>WebRTC or its server configuration could not be initialized. Check the browser and deployment configuration.</p>
			{:else}
				<p>The secure WebRTC data channel failed. Open Connection diagnostics to distinguish this from a network-path failure.</p>
			{/if}
			<p>You can still chat.</p>
			<div class="actions"><button class="btn" type="button" onclick={() => s.retry()}>Try again <span class="arr">→</span></button></div>
		</div>
	{:else if !(s.local || (s.meta && s.src))}
		<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
			{s.sourceAway ? 'Whoever put this film on has left. Waiting for them to come back…' : s.link === 'connected' ? 'Getting film metadata…' : 'Connecting to the others…'}</p>
	{/if}

	{#if s.film && (s.local?.id === s.film.id || (!s.isSource && s.meta && s.src && s.link !== 'unreachable'))}
		{#key s.film.id}
			{@const meta = s.local?.meta ?? s.meta!}
			<Player file={s.local?.file ?? null} src={s.local ? undefined : s.src!} learnsub={meta.kind === 'plain' ? null : meta.learnsub} lang={meta.kind === 'plain' ? '' : meta.lang}
				subtitles={meta.kind === 'plain' ? meta.subtitles : []} subtitleKey={s.film.id} audioTrack={meta.kind === 'plain' ? meta.audioTrack : undefined} sync={s}>
				{#snippet side(over: boolean)}<Chat session={s} overlay={over} />{/snippet}
				{#snippet overlay()}<Overlay session={s} />{/snippet}
			</Player>
		{/key}
	{:else}
		<div class="lone-chat"><Chat session={s} /></div>
	{/if}
	<SessionBar session={s} />
{/if}

<style>

	.lone-chat { display: flex; height: 360px; max-width: 700px; margin-top: 28px; background: #101317; border-radius: 8px; }
</style>
