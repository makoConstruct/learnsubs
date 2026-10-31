<script lang="ts">
	import { withMedia } from '#lib/library/metadata.ts';
	import { onDestroy, onMount, untrack } from 'svelte';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import DropZone from '#lib/DropZone.svelte';
	import Player from '#lib/render/Player.svelte';
	import DownloadMenu from '#lib/DownloadMenu.svelte';
	import { hasTexts, withTexts, rebuild, type Timings } from '#lib/render/timings.ts';
	import { parseSubtitles, type SubCue } from '#lib/subs/parse.ts';
	import { videoSubs } from '#lib/render/build.ts';
	import { picked } from '#lib/picked.svelte.ts';
	import { baseName, openVideo, recallSubs, recallVideo, rememberKey, rememberSubs, rememberVideo, saveAs, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fileKey, fingerprint } from '#lib/fingerprint.ts';
	import { CURRENT_VERSION, defaultTranslation, upgradeTimings } from '#lib/learnsub/versions.ts';
	import { languageName } from '#lib/languages.ts';
	import { displayLocaleNow } from '#lib/languages.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { errorText } from '#lib/errors.ts';
	import { learningLanguage, nativeLanguage } from '#lib/native-language.svelte.ts';
	import { openEntry } from '#lib/learnsub/open-entry.ts';
	import { probeMedia } from '#lib/media/probe.ts';
	import { fingerprintAudio } from '#lib/media/fingerprint-audio.ts';
	import MatchCandidates from '#lib/media/MatchCandidates.svelte';
	import SameLanguage from '#lib/SameLanguage.svelte';
	import { embeddedAudio, type AudioChoice } from '#lib/render/embedded-audio.ts';
	import { defaultAudio, trackLabel } from '#lib/render/track-choice.ts';
	import { embeddedSubtitles, type EmbeddedSubtitle } from '#lib/subs/embedded.ts';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { goto } from '$app/navigation';
	import CowatchView from '#lib/cowatch/CowatchView.svelte';
	import About from '#lib/cowatch/About.svelte';
	import Identity from '#lib/cowatch/Identity.svelte';
	import { cowatch, identity, loadIdentity, Session } from '#lib/cowatch/session.svelte.ts';
	import ReportButton from '#lib/report/ReportButton.svelte';
	import { provide, watchErrors } from '#lib/report/context.svelte.ts';

	// ?entry=N plays an archive entry, sealed with the key of the video it was made from: it opens with the viewer's
	// copy and carries its own text. Without it, a timings file from disk (out/<name>.timings.json), whose text comes
	// from the viewer's own subtitle files. ?job=ID plays an unsealed job from before sealing, once its video is chosen (jobs.outputUrls).
	let no = $derived(page.url.searchParams.has('entry') ? Number(page.url.searchParams.get('entry')) : null);
	let jobId = $derived(page.url.searchParams.get('job') as Id<'jobs'> | null);
	// ?cowatch=TOKEN is a watching-together session's page (src/lib/cowatch/).
	const guest = $derived(page.url.searchParams.get('cowatch'));
	const entry = useQuery(api.entries.byNo, () => (no === null ? 'skip' : { no }));
	const job = useQuery(api.jobs.get, () => (jobId ? { jobId } : 'skip'));
	const client = useConvexClient();
	onMount(() => { if (!guest) void loadIdentity(client); }); // for "Watch together": whether to ask how they look
	const compatibility = useQuery(api.compatibility.status, {});
	let matchedAudioTrack = $state<number | undefined>(undefined);
	let fileMatch = $state<'exact' | 'compatible' | null>(null);
	// Whether the entry already has its reference (one made with it, or registered from here): a second registration
	// would be ignored (compatibility.storeEntry), so the offer to register is only for entries without one.
	const entryReference = useQuery(api.compatibility.candidates, () =>
		entry.data?.sealed && fileMatch === 'exact' && compatibility.data?.retention ? { entryId: entry.data._id } : 'skip');
	const registered = $derived(entryReference.data?.[0]?.registered ?? true);
	let accessRevision = $state(0);
	let registering = $state(false), registrationProgress = $state(0), registrationMessage = $state('');
	let registration: AbortController | undefined;
	onDestroy(() => registration?.abort());

	let timings = $state<Timings | null>(null);
	// The key that opened the entry's learnsub: a gloss added to it (jobs.addTranslation) is sealed with the same one.
	let entryKey = $state<string | null>(null);
	let subs: { name: string; cues: SubCue[] }[] = $state([]);
	let error = $state('');
	const built = $derived(timings && (hasTexts(timings) || subs.length) ? rebuild(timings, subs.map((s) => s.cues), defaultTranslation(timings, nativeLanguage.code)) : null);
	const ready = $derived(built && (built.match.src.found > 0 || built.match.tr.found > 0) ? built : null);
	const fail = (message: (reason: string) => string, err: unknown) => (error = message(errorText(err)));
	const plain = $derived(no === null && !jobId && !timings);
	let probed = $state<File | null>(null), probing = $state(false);
	let audio = $state<readonly AudioChoice[]>([]), audioTrack = $state<number | null>(null);
	let embedded = $state<readonly EmbeddedSubtitle[]>([]), embeddedReading = $state(false), progress = $state(0);
	let subtitleError = $state('');
	const selectedAudio = $derived(audioTrack ?? matchedAudioTrack ?? timings?.audioTrack ?? entry.data?.audioTrack ?? job.data?.audioTrack
		?? defaultAudio(audio, timings?.lang ?? entry.data?.lang ?? job.data?.lang ?? learningLanguage.code));
	$effect(() => {
		const f = picked.file;
		if (guest || !f) return;
		let cancelled = false;
		probed = null; probing = true; audio = []; audioTrack = null;
		void (async () => {
			try {
				const choices = await embeddedAudio(f);
				if (cancelled) return;
				audio = choices;
				if (choices.length && !choices.some((c) => c.supported)) throw new Error(t('watch.error.noDecodableAudio'));
				probed = f;
			} catch (err) { if (!cancelled) fail((reason) => t('watch.fail.openVideo', { reason }), err); }
			finally { if (!cancelled) probing = false; }
		})();
		return () => { cancelled = true; };
	});
	$effect(() => {
		const f = picked.file;
		if (guest || !plain || !f || probed !== f) return;
		let cancelled = false;
		embedded = []; embeddedReading = true; progress = 0; subtitleError = '';
		void embeddedSubtitles(f, (n) => {
			if (cancelled) throw new DOMException('Video replaced.', 'AbortError');
			progress = Math.floor(n * 100);
		}).then((tracks) => { if (!cancelled) embedded = tracks; })
			.catch((err: unknown) => { if (!cancelled) subtitleError = t('watch.fail.embeddedSubtitles', { reason: errorText(err) }); })
			.finally(() => { if (!cancelled) embeddedReading = false; });
		return () => { cancelled = true; };
	});

	// Only what the timings come from: a patch to anything else in the entry (its media, its counts) must not reload
	// them, which unmounts the Player.
	const timingsSource = $derived.by(() => {
		const e = entry.data;
		return e ? JSON.stringify([e._id, e.sealed, e.timingsKey, e.formatVersion, e.generated, e.audioTrack]) : null;
	});
	$effect(() => {
		const f = picked.file, fp = picked.fp;
		accessRevision;
		if (!timingsSource || guest) return;
		const e = untrack(() => entry.data)!;
		timings = null; matchedAudioTrack = undefined; fileMatch = null; entryKey = null;
		registration?.abort(); registering = false; registrationMessage = '';
		if (e.sealed && (!f || !fp)) return;
		error = '';
		let cancelled = false;
		(async () => {
			try {
				const opened = await openEntry(client, e, f, fp);
				if (!cancelled) ({ timings, matchedAudioTrack, fileMatch, key: entryKey } = opened);
			} catch (err) {
				if (!cancelled) fail((reason) => t('watch.fail.openLearnsub', { reason }), err);
			}
		})();
		return () => { cancelled = true; };
	});

	// An archive entry with no translation in the viewer's language can have a gloss in it added.
	const missingLanguage = $derived(entry.data?.sealed && entry.data.formatVersion === CURRENT_VERSION && entryKey && timings
		&& !timings.translations.some((tr) => tr.language === nativeLanguage.code) ? nativeLanguage.code : null);
	let adding = $state(false), addError = $state(''), sameAsked = $state(false);
	async function addGloss() {
		const e = entry.data, fp = picked.fp, f = picked.file;
		if (!e || !fp || !f || !entryKey || !missingLanguage) return;
		adding = true; addError = '';
		try {
			// No price is shown here yet, so an addition is free-only (upTo 0): a paid one is refused (make.costChanged).
			const jobId = await client.mutation(api.jobs.addTranslation, { entryId: e._id, fp, size: f.size, key: entryKey, target: missingLanguage, upTo: 0 });
			await rememberKey(`job:${jobId}`, entryKey); // the job page opens the result without asking for the video
			await goto(`/job/${jobId}`);
		} catch (err) {
			addError = errorText(err);
		} finally {
			adding = false;
		}
	}

	async function registerOriginal() {
		const e = entry.data, f = picked.file, fp = picked.fp, track = selectedAudio;
		if (!e || !f || !fp || track === null) return;
		registration?.abort(); const active = registration = new AbortController();
		registering = true; registrationProgress = 0; registrationMessage = '';
		try {
			const profile = await probeMedia(f, track);
			const reference = await fingerprintAudio(f, profile, undefined, p => { if (!active.signal.aborted) registrationProgress = Math.round(p * 100); }, active.signal);
			const key = await fileKey(f);
			if (active.signal.aborted) return;
			await client.action(api.compatibility.registerEntry, { entryId: e._id, fp, key, profile, reference });
			if (!active.signal.aborted) registrationMessage = t('watch.register.done');
		} catch (err) { if (!active.signal.aborted) registrationMessage = errorText(err); }
		finally { if (!active.signal.aborted) registering = false; }
	}

	$effect(() => {
		const fp = picked.fp, j = job.data;
		// Wait for the job itself: its generated tracks and audio track decide how the result is read.
		if (!jobId || !fp || !j) return;
		const id = jobId, { generated, audioTrack } = j;
		let stale = false;
		(async () => {
			try {
				const urls = await client.query(api.jobs.outputUrls, { jobId: id, fp });
				if (!urls?.timings) throw new Error(t('watch.error.noJobResult'));
				const upgraded = upgradeTimings(await (await fetch(urls.timings)).json(), { generated, audioTrack });
				if (stale) return;
				timings = upgraded;
				if (urls.src_srt) {
					const text = await (await fetch(urls.src_srt)).text();
					if (stale) return;
					subs = [...subs.filter((s) => s.name !== 'transcript.srt'), { name: 'transcript.srt', cues: parseSubtitles(text, 'transcript.srt') }];
				}
			} catch (err) {
				if (!stale) fail((reason) => t('watch.fail.jobResult', { reason }), err);
			}
		})();
		return () => { stale = true; };
	});

	// Coming back after the tab was closed: the video's handle (Chromium) and the subtitles the job was made from
	// were kept in this browser. Reading the handle again may need one click to allow it.
	let remembered: FileSystemFileHandle | null = $state(null);
	let letGo = false; // after "change", the viewer is choosing: don't bring the last video back
	$effect(() => {
		if (guest || picked.file || letGo || (jobId && !job.data)) return;
		const name = job.data?.fileName;
		recallVideo(name).then(async (h) => {
			if (!h || picked.file || letGo) return;
			const f = await openVideo(h).catch(() => null);
			if (picked.file || letGo) return;
			if (f) await chooseVideo(f, h);
			else remembered = h;
		}).catch((err) => fail((reason) => t('watch.fail.openLastVideo', { reason }), err));
	});
	function changeVideo() {
		letGo = true;
		remembered = null;
		// A downloaded correction belongs to the file it was opened with.
		if (timings) timings = { ...timings, subtitleOffsetSeconds: 0 };
		Object.assign(picked, { file: null, handle: null, fp: null });
	}
	async function reopen() {
		const h = remembered!;
		try {
			const f = await openVideo(h, true);
			if (f) await chooseVideo(f, h);
		} catch (err) {
			remembered = null;
			fail((reason) => t('watch.fail.openFile', { reason, name: h.name }), err);
		}
	}

	let chosenSubs = false; // the viewer's own choice wins over kept subtitles
	$effect(() => {
		const fp = picked.fp;
		if (guest || !fp || chosenSubs) return;
		recallSubs(fp).then((kept) => {
			if (!kept?.length || chosenSubs) return;
			// Keep the job's transcript, which comes from the server, not from this browser.
			subs = [...kept, ...subs.filter((s) => s.name === 'transcript.srt')];
		});
	});

	// A video with text subtitle tracks inside: read them all, the rebuild takes the ones that match. A job's
	// transcript doesn't count as subtitles here: it has only the spoken side, the translation is still in the video.
	let scanned: File | null = null;
	const own = $derived(subs.filter((s) => s.name !== 'transcript.srt'));
	$effect(() => {
		const f = picked.file;
		if (!f || !timings || hasTexts(timings) || own.length || scanned === f || !/\.(mkv|webm)$/i.test(f.name)) return;
		scanned = f;
		reading = true;
		(async () => {
			try {
				const tracks = await videoSubs(f);
				if (!own.length) subs = [...tracks, ...subs.filter((s) => s.name === 'transcript.srt')];
			} catch {
				// not readable: the viewer can still choose subtitle files
			} finally {
				reading = false;
			}
		})();
	});
	let reading = $state(false);

	async function chooseVideo(f: File, handle: FileSystemFileHandle | null = null) {
		error = '';
		Object.assign(picked, { file: f, handle, fp: null });
		remembered = null;
		rememberVideo(handle);
		try {
			const fp = await fingerprint(f);
			if (picked.file === f) picked.fp = fp;
		} catch (err) { if (picked.file === f) fail((reason) => t('watch.fail.readFile', { reason, name: f.name }), err); }
	}
	async function chooseTimings(f: File) {
		try {
			timings = upgradeTimings(JSON.parse(await f.text()));
			error = '';
		} catch (err) {
			fail((reason) => t('watch.fail.fileProblem', { reason, name: f.name }), err);
		}
	}
	async function chooseSubs(fs: File[]) {
		const chosen = await Promise.all(fs.slice(0, 3).map(async (f) => ({ name: f.name, cues: parseSubtitles(await f.text(), f.name) })));
		chosenSubs = true;
		subs = chosen;
		if (picked.fp) rememberSubs(picked.fp, chosen);
	}
	const pct = (m: { found: number; total: number }) => t('watch.cueCount', { found: fmtN(m.found), total: fmtN(m.total) });
	const names = (files: { name: string }[]) => new Intl.ListFormat(displayLocaleNow(), { style: 'long', type: 'conjunction' }).format(files.map((s) => s.name));
	async function downloadTimings(): Promise<void> {
		if (!timings) return;
		const savedOffset = (selectedAudio ?? undefined) === timings.audioTrack && Number.isFinite(timings.subtitleOffsetSeconds)
			? timings.subtitleOffsetSeconds : 0;
		const data = { ...withTexts(timings, subs.map(s => s.cues)), ...(player ? player.subtitleTiming() :
			{ ...(selectedAudio !== null && selectedAudio !== undefined && { audioTrack: selectedAudio }), subtitleOffsetSeconds: savedOffset }) };
		const url = URL.createObjectURL(new Blob([JSON.stringify(withMedia(data, entry.data?.media ?? job.data?.media), null, 2)], { type: 'application/json' }));
		try { await saveAs(url, `${baseName(picked.file?.name ?? 'learnsub')}.timings.json`, picked.handle); }
		catch (err) { fail((reason) => t('watch.fail.saveTimings', { reason }), err); }
		finally { URL.revokeObjectURL(url); }
	}

	// Watching together: start a new session with this film on. A session this tab was already in is left first.
	// `sharing`: which of the two buttons was pressed (the film goes down a tree, or through a mesh), while the visitor
	// chooses a name first.
	let player: Player | undefined = $state();
	let sharing = $state<'tree' | 'mesh' | null>(null), shareBusy = $state(false), shareError = $state('');
	const title = $derived(entry.data?.title ?? picked.file?.name ?? t('watch.defaultTitle'));

	// Problem reports (the player adds its own, and a cowatch session its own).
	watchErrors('watch', () => [error, subtitleError, addError, shareError, registrationMessage]);
	provide('watch', () => guest ? undefined : {
		jobId: jobId ?? undefined, entryNo: entry.data?.no,
		data: {
			mode: no !== null ? 'entry' : jobId ? 'job' : timings ? 'timings file' : 'plain', file: picked.file, fp: picked.fp, probing,
			audio: audio.map(({ number, codec, channels, supported, language }) => ({ number, codec, channels, supported, language })),
			selectedAudio, matchedAudioTrack, fileMatch, sealed: entry.data?.sealed,
			timings: timings && { version: timings.version, lang: timings.lang, audioTrack: timings.audioTrack, subtitleOffsetSeconds: timings.subtitleOffsetSeconds,
				translations: timings.translations.map((x) => ({ language: x.language, kind: x.kind })), hasTexts: hasTexts(timings) },
			subs: subs.map((x) => ({ name: x.name, cues: x.cues.length })), match: built?.match,
			embedded: embedded.map(({ cues, ...track }) => ({ ...track, cues: cues.length })), embeddedReading,
			error, subtitleError, addError, shareError, registrationMessage
		}
	});
	async function share(mode: 'tree' | 'mesh') {
		if (!player || (plain && embeddedReading)) return;
		shareBusy = true;
		shareError = '';
		try {
			const at = player.playback();
			if (!at.duration) throw new Error(t('watch.error.waitForVideo'));
			await cowatch.session?.leave();
			const s = (cowatch.session = await Session.start(client, mode));
			const f = picked.file!;
			await s.putOn(f, picked.fp ?? (await fingerprint(f)), plain
				? { kind: 'plain', title, ...(selectedAudio !== null && { audioTrack: selectedAudio }), subtitles: embedded }
				: { learnsub: { ...ready!.learnsub, ...player.subtitleTiming() }, lang: timings!.lang, title }, at);
			goto(`/watch?cowatch=${s.token}`);
			await navigator.clipboard.writeText(s.url).catch(() => {});
		} catch (err) {
			shareError = t('watch.fail.putOn', { reason: errorText(err) });
		} finally {
			shareBusy = false;
		}
	}
</script>

{#if guest}
	<CowatchView token={guest} />
{:else if no !== null && !entry.isLoading && !entry.data}
	<div class="mast measure">
		<div class="kicker"><a href="/listings">{t('nav.listings')}</a> / {t('site.entry.kicker')}</div>
		<h1>{t('site.notFound')}</h1>
		<p class="intro">{t('site.entry.notFound')}</p>
		<p><a href="/listings">{t('site.entry.search')}</a></p>
	</div>
{:else if no === null && jobId && !job.isLoading && !job.data}
	<div class="mast measure"><h1>{t('make.job.none')}</h1></div>
{:else}

<div class="mast measure">
	<div class="kicker">{t('watch.player')}{#if entry.data} / <a href="/entry/{entry.data.no}">{t('watch.entry', { no: entryNo(entry.data.no) })}</a>{/if}</div>
	<h1>{entry.data?.title ?? t('watch.watchAVideo')}</h1>
	<p class="intro">{no !== null || jobId ? t('watch.intro.opening') : t('watch.intro.plain')}</p>
</div>

{#if error}<p class="error">{error} <ReportButton category="playback" detail={error} /></p>{/if}
{#if error && entry.data && picked.file && picked.fp && probed === picked.file}
	<MatchCandidates file={picked.file} fp={picked.fp} lang={entry.data.lang} track={selectedAudio ?? 0} entryId={entry.data._id} onmatch={() => { accessRevision++; }} />
{/if}

{#if picked.file && probed === picked.file && (ready || plain)}
	<Player bind:this={player} file={picked.file} learnsub={ready?.learnsub ?? null} lang={timings?.lang ?? ''} handle={picked.handle}
		subtitles={plain ? embedded : []} subtitleKey={picked.fp ?? undefined} audioTrack={selectedAudio ?? undefined} downloadBackup={downloadTimings}>
		{#snippet actions()}
			{#if !sharing}
				<button class="btn alt" disabled={shareBusy || (plain && embeddedReading)} onclick={() => (identity.chosen ? share('tree') : (sharing = 'tree'))}>{t('watch.watchTogether')}</button>
				<button class="btn alt" disabled={shareBusy || (plain && embeddedReading)} onclick={() => (identity.chosen ? share('mesh') : (sharing = 'mesh'))}>{t('watch.watchTogetherMesh')}</button>
			{/if}
		{/snippet}
	</Player>
	<div class="source-options">
		{#if audio.length}<label>{t('watch.audio')} <select aria-label={t('watch.audioTrack')} value={selectedAudio} onchange={(e) => audioTrack = Number(e.currentTarget.value)} disabled={shareBusy}>{#each audio as track (track.number)}<option value={track.number} disabled={!track.supported}>{t('watch.audioOption', { label: trackLabel(track), codec: track.codec, channels: track.channels, unsupported: track.supported ? 'no' : 'yes' })}</option>{/each}</select></label>{/if}
		<button class="linkbtn" disabled={shareBusy} onclick={changeVideo}>{t('watch.changeVideo')}</button>
		<ReportButton label="tracks" category="tracks" />
	</div>
	{#if ready}
		<p class="dim mono small">{t('watch.cueSummary', { name: picked.file.name, spoken: pct(ready.match.src), translation: pct(ready.match.tr) })}</p>
	{/if}
	{#if plain && embeddedReading}<p class="small dim" role="status">{t('watch.readingEmbeddedSubtitles', { progress })}</p>{/if}
	{#if plain && subtitleError}<p class="error small" role="alert">{subtitleError} <ReportButton category="tracks" detail={subtitleError} /></p>{/if}
	{#if shareError}<p class="error">{shareError} <ReportButton category="together" detail={shareError} /></p>{/if}
	{#if sharing}
		{@const mode = sharing}
		<section class="measure" style="margin-top:28px">
			<h3>{mode === 'mesh' ? t('watch.watchTogetherMesh') : t('watch.watchTogether')}</h3>
			<p class="small dim">{mode === 'mesh' ? t('watch.together.explainMesh') : t('watch.together.explain')}</p>
			<About />
			<Identity action={t('watch.together.start')} busy={shareBusy || (plain && embeddedReading)} onsubmit={() => share(mode)} />
		</section>
	{/if}
	{#if plain}
		<div class="measure optional-learnsub"><DropZone accept=".json,application/json" onfiles={(fs) => chooseTimings(fs[0])}><b>{t('watch.learnsub.choose')}</b><span>{t('watch.learnsub.chooseHint')}</span></DropZone></div>
	{/if}
{:else}
	<section class="measure" style="display:grid;gap:20px">
		{#if !picked.file && remembered}
			<div class="actions">
				<button class="btn" type="button" onclick={reopen}>{t('watch.openRemembered', { name: remembered.name })} <span class="arr">→</span></button>
				<button class="btn alt" type="button" onclick={changeVideo}>{t('watch.chooseAnotherVideo')}</button>
			</div>
		{:else if !picked.file}
			<DropZone accept="video/*,.mkv,.mp4,.webm,.m4v,.mov" picker={VIDEO_TYPES} onfiles={(fs, h) => chooseVideo(fs[0], h)}>
				<b>{t('watch.chooseVideo')}</b><span>{job.data ? job.data.fileName : t('watch.orDrop')}</span>
			</DropZone>
		{:else}
			<p>{t('watch.videoLabel')} <span class="mono small">{picked.file.name}</span> · <button class="linkbtn" onclick={changeVideo}>{t('watch.change')}</button></p>
		{/if}

		{#if no === null && !jobId && !timings}
			<DropZone accept=".json,application/json" onfiles={(fs) => chooseTimings(fs[0])}>
				<b>{t('watch.learnsub.choose')}</b><span>{t('watch.learnsub.chooseHint')}</span>
			</DropZone>
		{:else if !timings && !error && (picked.file || !entry.data?.sealed)}
			<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> {t('watch.loadingTimings')}</p>
		{/if}

		{#if reading}
			<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> {t('watch.readingVideoSubtitles')}</p>
		{:else if timings && !hasTexts(timings)}
			<DropZone accept=".srt,.ass,.ssa,.vtt" multiple onfiles={chooseSubs}>
				<b>{t('watch.subs.choose')}</b>
				<span>{t('watch.subs.hint', { language: languageName(timings.lang), mismatch: subs.length ? 'yes' : 'no' })}</span>
			</DropZone>
			{#if built && !ready}
				<p class="error">{t('watch.subs.noMatch', { names: names(subs) })} <ReportButton category="tracks" detail={t('watch.subs.noMatch', { names: names(subs) })} /></p>
			{:else if subs.length}
				<p class="dim small">{subs.map((s) => s.name).join(', ')}</p>
			{/if}
		{/if}
		{#if probing}<p class="small dim" role="status">{t('watch.readingEmbeddedTracks')}</p>{/if}
	</section>
{/if}
{#if timings && !(picked.file && probed === picked.file && ready)}
	<div style="margin-top:20px"><DownloadMenu backup={downloadTimings} /></div>
{/if}
{#if ready && missingLanguage}
	<section class="measure add-gloss">
		<p>{t('watch.gloss.missing', { language: languageName(missingLanguage) })}
			<button type="button" class="btn alt small" disabled={adding} onclick={() => (missingLanguage === entry.data?.lang ? (sameAsked = true) : addGloss())}>{t('watch.gloss.add', { language: languageName(missingLanguage) })}</button></p>
		<p class="small dim">{t('watch.gloss.explain')}</p>
		{#if sameAsked}<SameLanguage language={missingLanguage} onconfirm={addGloss} />{/if}
		{#if addError}<p class="error small" role="alert">{addError}</p>{/if}
	</section>
{/if}
{#if ready && entry.data?.sealed && fileMatch === 'exact' && compatibility.data?.retention && (!registered || registering || registrationMessage)}
	<details class="measure" style="margin-top:24px">
		<summary>{t('watch.register.summary')}</summary>
		<p class="small dim">{t('watch.register.explain')}</p>
		<button type="button" class="btn alt small" disabled={registering} onclick={registerOriginal}>{registering ? t('watch.register.reading', { progress: registrationProgress }) : t('watch.register.button')}</button>
		{#if registrationMessage}<p class="small" role="status">{registrationMessage}</p>{/if}
	</details>
{/if}
{/if}

<style>
	.source-options { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; margin-top: 16px; }
	.source-options label { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; min-width: 0; }
	select { max-width: min(600px, calc(100vw - 48px)); }
	.optional-learnsub { margin-top: 20px; }
	.add-gloss { margin-top: 24px; }
</style>
