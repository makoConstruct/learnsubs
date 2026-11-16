<script lang="ts">
	import PointingHand from '#lib/PointingHand.svelte';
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
	import { showHeadTitle } from '../head-title.svelte';

	// A watching-together session's page (/watch?cowatch=TOKEN), the same for everyone in it. Someone new picks a
	// name; someone coming back (after a reload) is let straight in as themselves.
	let { token }: { token: string } = $props();
	const client = useConvexClient();
	const session = $derived(cowatch.session?.token === token ? cowatch.session : null);
	const exists = useQuery(api.cowatch.exists, () => (session ? 'skip' : { token }));
	// The film's other titles are looked up here, not sent, so each viewer reads their own language's.
	const shownFilm = $derived(session?.film);
	// By the string: the room's film is a new object at each change of the room (every status), and new args subscribe again.
	const filmFp = $derived(session?.film?.fp);
	const filmFiles = useQuery(api.entries.byFile, () => (filmFp ? { fp: filmFp } : 'skip'));
	const filmMedia = $derived(filmFiles.data?.find((row) => row.entry.title === shownFilm?.title)?.entry.media);
	showHeadTitle(() => shownFilm && { text: shownFilm.title, media: filmMedia });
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
	// Its name is what this browser kept when it put the film on: the room doesn't have it.
	let remembered: FileSystemFileHandle | null = $state(null);
	let filmName: string | null = $state(null);
	const reopening = $derived(!!session?.isSource && !session.local);
	$effect(() => {
		if (!reopening) return;
		const kept = session!.keptName();
		kept.then((n) => { filmName = n; });
		recallVideo().then(async (h) => {
			if (!h) return;
			const f = await openVideo(h).catch(() => null);
			if (!f) { if (h.name === (await kept)) remembered = h; } // offered by name only when it's the film's
			else if ((await fingerprint(f).catch(() => null)) === session?.film?.fp) reopen(f); // the last video may be another film
		});
	});
	// Problem reports: this peer's side of the session. Never the session's token or link, and not who else is in it
	// by name, or what they said.
	$effect(() => { if (session) record('note', `cowatch: ${session.link}${session.connectionFailure ? ` (${session.connectionFailure.stage}: ${session.connectionFailure.code})` : ''}`); });
	watchErrors('cowatch', () => [error, session?.error]);
	provide('cowatch', () => {
		const s = session;
		if (!s) return { data: { joined: false, asking, busy, error, found: !!exists.data } };
		const room = s.room;
		return { data: {
			joined: true, me: s.me, isSource: s.isSource, link: s.link, connectionFailure: s.connectionFailure, relays: s.relayCount, mapping: s.mapping,
			connections: s.connectionReports.slice(-8), meta: s.meta?.kind ?? null, hasSrc: !!s.src, hasLocal: !!s.local, needsGesture: s.needsGesture,
			joining: s.joining, sourceAway: s.sourceAway, error: error || s.error, notice: s.notice,
			room: room && { film: room.film && { id: room.film.id, title: room.film.title, size: room.film.size, type: room.film.type,
				fp: room.film.fp, duration: room.film.duration, source: room.film.source }, paused: room.paused, pos: room.pos, rate: room.rate, epoch: room.epoch,
				peers: room.peers.map((p) => {
					const { _id, control, film, unreachable, joining, lag } = p;
					return { _id, control, film, unreachable, joining, lag, progress: s.progress(p) };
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
	{#if exists.data === false}
		<p>{t('cowatch.view.noSession')}</p>
	{:else if asking}
		<p class="intro measure">{t('cowatch.view.introInvited')}</p>
		<Identity action={t('cowatch.view.join')} {busy} onsubmit={join} />
	{:else}
		<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> {t('cowatch.view.joining')}</p>
	{/if}
{:else}
	{@const s = session}
	{#if !s.film && s.link === 'none'}
		<p class="measure">{t('cowatch.view.nothing')}</p>
	{:else if reopening}
		<section class="measure" style="display:grid;gap:16px">
			<p>{#if filmName}{@const [before, after] = tAround('cowatch.view.reopenNamed', 'file')}{before}<span class="mono small">{filmName}</span>{after}{:else}{t('cowatch.view.reopenUnnamed')}{/if}</p>
			{#if remembered}
				<div class="actions"><button class="btn" type="button" onclick={async () => { const f = await openVideo(remembered!, true).catch(() => null); if (f) reopen(f); }}>{t('cowatch.view.open', { name: remembered.name })} <PointingHand /></button></div>
			{/if}
			<DropZone accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs) => reopen(fs[0])}><b>{t('cowatch.view.choose')}</b><span>{filmName ?? t('cowatch.view.drop')}</span></DropZone>
		</section>
	{:else if s.link === 'unreachable'}
		<div class="notice measure">
			<h2>{s.connectionFailure?.stage === 'transfer' ? t('cowatch.view.transferStopped') : t('cowatch.view.cantConnect')}</h2>
			<!-- What failed is a code, in Connection diagnostics below and in a report: the viewer reads its stage's paragraph. -->
			{#if !s.connectionFailure}
				<p role="alert">{t('cowatch.view.unfinished')}</p>
			{:else if s.connectionFailure.stage === 'ice'}
				<p role="alert">{t('cowatch.view.stageIce')}</p>
				{#if !s.relayBrought}<p>{t('cowatch.view.noRelay')}</p>{/if}
			{:else if s.connectionFailure.stage === 'answer' || s.connectionFailure.stage === 'signalling'}
				<p role="alert">{t('cowatch.view.stageAnswer')}</p>
			{:else if s.connectionFailure.stage === 'welcome'}
				<p role="alert">{t('cowatch.view.stageWelcome')}</p>
			{:else if s.connectionFailure.stage === 'transfer'}
				<p role="alert">{t('cowatch.view.stageTransfer')}</p>
			{:else if s.connectionFailure.stage === 'setup'}
				<p role="alert">{t('cowatch.view.stageSetup')}</p>
			{:else}
				<p role="alert">{t('cowatch.view.stageChannel')}</p>
			{/if}
			<div class="actions"><button class="btn" type="button" onclick={() => s.retry()}>{t('cowatch.view.retry')} <PointingHand /></button>
				<ReportButton category="together" detail={s.connectionFailure ? `${s.connectionFailure.stage}: ${s.connectionFailure.code}` : undefined} /></div>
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
						<Player file={s.local?.file ?? null} src={s.local ? undefined : s.src!} name={film.title} learnsub={meta.kind === 'plain' ? null : meta.learnsub} lang={meta.kind === 'plain' ? '' : meta.lang}
							subtitles={meta.kind === 'plain' ? meta.subtitles : []} subtitleKey={film.fp} audioTrack={meta.kind === 'plain' ? meta.audioTrack : undefined} sync={s} held={s.local ? null : s.held}>
							{#snippet side(over: boolean)}<Chat session={s} overlay={over} map={!over} />{/snippet}
							{#snippet overlay()}<Overlay session={s} />{@render prompt()}{/snippet}
							{#snippet beside()}<LeastBuffer session={s} />{/snippet}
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

	.lone-chat { position: relative; display: flex; height: 360px; max-width: 700px; margin-top: 28px; background: #171210; border-radius: 8px; }
</style>
