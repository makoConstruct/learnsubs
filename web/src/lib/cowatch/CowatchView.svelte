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
	$effect(() => {
		if (!reopening || !session?.film) return;
		recallVideo(session.film.name).then(async (h) => {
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
		<p class="measure">Nothing’s on yet. {#if s.canControl}Open a film in the <a href="/watch">Player</a> and put it on for everyone: you stay in the session while you look.{:else}It starts when someone with control puts a film on.{/if}</p>
	{:else if reopening}
		<section class="measure" style="display:grid;gap:16px">
			<p>You put this film on. Open <span class="mono small">{s.film.name}</span> again to keep it going for everyone.</p>
			{#if remembered}
				<div class="actions"><button class="btn" type="button" onclick={async () => { const f = await openVideo(remembered!, true).catch(() => null); if (f) reopen(f); }}>Open {remembered.name} <span class="arr">→</span></button></div>
			{/if}
			<DropZone accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs) => reopen(fs[0])}><b>Choose the video</b><span>{s.film.name}</span></DropZone>
		</section>
	{:else if s.link === 'unreachable'}
		<div class="notice measure">
			<h2>Couldn’t connect to anyone in this session</h2>
			<p>The film goes directly between browsers, with no relay server in between, and yours couldn’t make a direct connection to any of the others. It usually happens because:</p>
			<ul>
				<li>a network on one side doesn’t allow direct connections, as on most mobile data and many office, university and hotel networks (a “strict” or “symmetric” NAT);</li>
				<li>a firewall blocks UDP traffic;</li>
				<li>a VPN, or a browser setting or extension that limits WebRTC, is in the way.</li>
			</ul>
			<p>You can still chat. Try another network (a home connection, or a phone’s hotspot) or switch off the VPN, then try again.</p>
			<div class="actions"><button class="btn" type="button" onclick={() => s.retry()}>Try again <span class="arr">→</span></button></div>
		</div>
	{:else if !(s.local || (s.meta && s.src))}
		<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
			{s.sourceAway ? 'Whoever put this film on has left. Waiting for them to come back…' : s.link === 'connected' ? 'Getting the learnsub…' : 'Connecting to the others…'}</p>
	{/if}

	{#if s.film && (s.local?.id === s.film.id || (!s.isSource && s.meta && s.src && s.link !== 'unreachable'))}
		{#key s.film.id}
			{@const meta = s.local?.meta ?? s.meta!}
			<Player file={s.local?.file ?? null} src={s.local ? undefined : s.src!} learnsub={meta.learnsub} lang={meta.lang} sync={s}>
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
	.notice ul { margin: 0 0 14px; padding-left: 1.2em; }
	.notice li { margin-bottom: 6px; }
	.lone-chat { display: flex; height: 360px; max-width: 700px; margin-top: 28px; background: #101317; border-radius: 8px; }
</style>
