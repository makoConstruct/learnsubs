<script lang="ts">
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { onMount } from 'svelte';
	import { api } from '../../../convex/_generated/api';
	import DropZone from '../DropZone.svelte';
	import Player from '../render/Player.svelte';
	import { fingerprint } from '../fingerprint';
	import { openVideo, recallVideo, VIDEO_TYPES } from '../saveas';
	import { t, tAround } from '../i18n/index.svelte';
	import { errorText } from '../errors';
	import Chat from './Chat.svelte';
	import Identity from './Identity.svelte';
	import LeastBuffer from './LeastBuffer.svelte';
	import NextFilm from './NextFilm.svelte';
	import Overlay from './Overlay.svelte';
	import SessionBar from './SessionBar.svelte';
	import { mapView } from './map-open.svelte';
	import { cowatch, Session } from './session.svelte';
	import SwarmMap from './SwarmMap.svelte';
	import OtherTitles from '../library/OtherTitles.svelte';
	import ReportButton from '../report/ReportButton.svelte';
	import { provide, watchErrors } from '../report/context.svelte';
	import { record } from '../report/log';

	// A watching-together session's page (/watch?cowatch=TOKEN), the same for everyone in it. Someone new picks a
	// name; someone coming back (after a reload) is let straight in as themselves.
	let { token }: { token: string } = $props();
	const client = useConvexClient();
	const preview = useQuery(api.cowatch.room, () => ({ token }));
	const session = $derived(cowatch.session?.token === token ? cowatch.session : null);
	// The film's other titles are looked up here, not sent, so each viewer reads their own language's.
	const shownFilm = $derived(session?.film ?? preview.data?.film);
	const filmFiles = useQuery(api.entries.byFile, () => (session?.film?.fp ? { fp: session.film.fp } : 'skip'));
	const filmMedia = $derived(filmFiles.data?.find((row) => row.entry.title === shownFilm?.title)?.entry.media);
	let asking = $state(false), busy = $state(false), error = $state('');
	const fail = (e: unknown) => (error = errorText(e));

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
	const filmName = $derived(session?.film?.name ?? (session?.film && session.keptFile?.id === session.film.id ? session.keptFile.name : null));
	$effect(() => {
		if (!reopening || !filmName) return;
		recallVideo(filmName).then(async (h) => {
			if (!h) return;
			const f = await openVideo(h).catch(() => null);
			if (f) reopen(f);
			else remembered = h;
		});
	});
	// Problem reports: this peer's side of the session. Never the session's token or link, and not who else is in it
	// by name, or what they said.
	$effect(() => { if (session) record('note', `cowatch: ${session.link}${session.connectionFailure ? ` (${session.connectionFailure.stage})` : ''}`); });
	watchErrors('cowatch', () => [error, session?.error, session?.connectionFailure?.message]);
	provide('cowatch', () => {
		const s = session;
		if (!s) return { data: { joined: false, asking, busy, error, found: !!preview.data } };
		const room = s.room;
		return { data: {
			joined: true, me: s.me, isSource: s.isSource, link: s.link, connectionFailure: s.connectionFailure, relays: s.relayCount, mapping: s.mapping,
			connections: s.connectionReports.slice(-8), meta: s.meta?.kind ?? null, hasSrc: !!s.src, hasLocal: !!s.local, needsGesture: s.needsGesture,
			joining: s.joining, sourceAway: s.sourceAway, error: error || s.error, notice: s.notice,
			room: room && { film: room.film && { id: room.film.id, title: room.film.title, name: room.film.name, size: room.film.size, type: room.film.type,
				fp: room.film.fp, duration: room.film.duration, source: room.film.source }, paused: room.paused, pos: room.pos, rate: room.rate, epoch: room.epoch,
				// A tree's rows say where each peer gets the film and how much it has; a mesh peer has heard how much.
				mode: room.mode, peers: room.peers.map((p) => {
					const { _id, online, control, film, parent, unreachable, joining, lag, have, seed, persistent } = p;
					return room.mode === 'tree' ? { _id, online, control, film, parent, unreachable, joining, lag, have, seed, persistent }
						: { _id, online, control, film, unreachable, joining, lag, progress: s.progress(p) };
				}) }
		} };
	});
	async function reopen(f: File) {
		error = '';
		try { await session!.reopen(f, await fingerprint(f)); } catch (e) { fail(e); }
	}
</script>

<div class="mast measure">
	<div class="kicker">{t('cowatch.view.kicker')}</div>
	<h1>{shownFilm?.title ?? t('cowatch.title')}</h1>
	{#if filmMedia}<OtherTitles block metadata={filmMedia} shown={shownFilm?.title} />{/if}
</div>

{#if error}<p class="error">{error} <ReportButton category="together" detail={error} /></p>{/if}

{#if !session}
	{#if !preview.isLoading && !preview.data}
		<p>{t('cowatch.view.noSession')}</p>
	{:else if asking}
		{@const here = preview.data?.peers ?? []}
		<p class="intro measure">{#if here.length}{@const [before, after] = tAround('cowatch.view.introHere', 'names', { count: here.length })}{before}<b>{here.map((p) => p.name).join(', ')}</b>{after}{:else}{t('cowatch.view.introInvited')}{/if}</p>
		<Identity action={t('cowatch.view.join')} {busy} onsubmit={join} />
	{:else}
		<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> {t('cowatch.view.joining')}</p>
	{/if}
{:else}
	{@const s = session}
	{#if !s.film}
		<p class="measure">{t('cowatch.view.nothing')}</p>
	{:else if reopening}
		<section class="measure" style="display:grid;gap:16px">
			<p>{#if filmName}{@const [before, after] = tAround('cowatch.view.reopenNamed', 'file')}{before}<span class="mono small">{filmName}</span>{after}{:else}{t('cowatch.view.reopenUnnamed')}{/if}</p>
			{#if remembered}
				<div class="actions"><button class="btn" type="button" onclick={async () => { const f = await openVideo(remembered!, true).catch(() => null); if (f) reopen(f); }}>{t('cowatch.view.open', { name: remembered.name })} <span class="arr">→</span></button></div>
			{/if}
			<DropZone accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs) => reopen(fs[0])}><b>{t('cowatch.view.choose')}</b><span>{filmName ?? t('cowatch.view.drop')}</span></DropZone>
		</section>
	{:else if s.link === 'unreachable'}
		<div class="notice measure">
			<h2>{s.connectionFailure?.stage === 'transfer' ? t('cowatch.view.transferStopped') : t('cowatch.view.cantConnect')}</h2>
			<p role="alert">{s.connectionFailure?.message ?? t('cowatch.view.unfinished')}</p>
			{#if s.connectionFailure?.stage === 'ice'}
				<p>{t('cowatch.view.stageIce')}</p>
				{#if !s.relayBrought}<p>{t('cowatch.view.noRelay')}</p>{/if}
			{:else if s.connectionFailure?.stage === 'answer' || s.connectionFailure?.stage === 'signalling'}
				<p>{t('cowatch.view.stageAnswer')}</p>
			{:else if s.connectionFailure?.stage === 'welcome'}
				<p>{t('cowatch.view.stageWelcome')}</p>
			{:else if s.connectionFailure?.stage === 'transfer'}
				<p>{t('cowatch.view.stageTransfer')}</p>
			{:else if s.connectionFailure?.stage === 'setup'}
				<p>{t('cowatch.view.stageSetup')}</p>
			{:else}
				<p>{t('cowatch.view.stageChannel')}</p>
			{/if}
			<p>{t('cowatch.view.stillChat')}</p>
			<div class="actions"><button class="btn" type="button" onclick={() => s.retry()}>{t('cowatch.view.retry')} <span class="arr">→</span></button>
				<ReportButton category="together" detail={s.connectionFailure?.message} /></div>
		</div>
	{:else if !(s.local || (s.meta && s.src))}
		<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
			{s.sourceAway ? t('cowatch.view.sourceAway') : s.link === 'connected' ? t('cowatch.view.gettingMeta') : t('cowatch.view.connecting')}</p>
	{/if}

	{#if reopening}
		<div class="lone-chat"><Chat session={s} /></div>
	{:else}
		{@const playing = !!s.film && (s.local?.id === s.film.id || (!s.isSource && !!s.meta && !!s.src && s.link !== 'unreachable'))}
		<!-- One NextFilm either way, so a film picked, or being put on, outlasts the player giving way to the chat. -->
		<NextFilm session={s}>
			{#snippet children(prompt)}
				{#if playing}
					{@const film = s.film!}
					{#key film.id}
						{@const meta = s.local?.meta ?? s.meta!}
						<Player file={s.local?.file ?? null} src={s.local ? undefined : s.src!} learnsub={meta.kind === 'plain' ? null : meta.learnsub} lang={meta.kind === 'plain' ? '' : meta.lang}
							subtitles={meta.kind === 'plain' ? meta.subtitles : []} subtitleKey={film.fp ?? film.id} audioTrack={meta.kind === 'plain' ? meta.audioTrack : undefined} sync={s}>
							{#snippet side(over: boolean)}<Chat session={s} overlay={over} map={!over} />{/snippet}
							{#snippet overlay()}<Overlay session={s} />{@render prompt()}{/snippet}
							{#snippet beside()}{#if s.room?.mode === 'mesh'}<LeastBuffer session={s} />{/if}{/snippet}
						</Player>
					{/key}
				{:else}
					<div class="lone-chat"><Chat session={s} />{@render prompt()}</div>
				{/if}
			{/snippet}
		</NextFilm>
		{#if playing && mapView.open}<SwarmMap session={s} />{/if}
	{/if}
	<SessionBar session={s} />
{/if}

<style>

	.lone-chat { position: relative; display: flex; height: 360px; max-width: 700px; margin-top: 28px; background: #101317; border-radius: 8px; }
</style>
