<script lang="ts">
	import { withMedia } from '#lib/library/metadata.ts';
	import { onDestroy, untrack } from 'svelte';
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
	import { baseName, openVideo, recallSubs, recallVideo, rememberSubs, rememberVideo, saveAs, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fileKey, fingerprint } from '#lib/fingerprint.ts';
	import { CURRENT_VERSION, defaultTranslation, upgradeTimings } from '#lib/learnsub/versions.ts';
	import { languageName } from '#lib/languages.ts';
	import { learningLanguage, nativeLanguage } from '#lib/native-language.svelte.ts';
	import { loadLearnsub } from '#lib/sealed.ts';
	import { keyId, unwrapKey } from '#lib/media/key-envelope.ts';
	import { probeMedia } from '#lib/media/probe.ts';
	import { fingerprintAudio } from '#lib/media/fingerprint-audio.ts';
	import MatchCandidates from '#lib/media/MatchCandidates.svelte';
	import { embeddedAudio, type AudioChoice } from '#lib/render/embedded-audio.ts';
	import { defaultAudio, trackLabel } from '#lib/render/track-choice.ts';
	import { embeddedSubtitles, type EmbeddedSubtitle } from '#lib/subs/embedded.ts';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { goto } from '$app/navigation';
	import CowatchView from '#lib/cowatch/CowatchView.svelte';
	import About from '#lib/cowatch/About.svelte';
	import Identity from '#lib/cowatch/Identity.svelte';
	import { cowatch, identity, Session } from '#lib/cowatch/session.svelte.ts';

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
	const compatibility = useQuery(api.compatibility.status, {});
	let matchedAudioTrack = $state<number | undefined>(undefined);
	let fileMatch = $state<'exact' | 'compatible' | null>(null);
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
	const fail = (what: string, err: unknown) => (error = `${what}: ${err instanceof Error ? err.message : err}`);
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
				if (choices.length && !choices.some((t) => t.supported)) throw new Error('None of the embedded audio tracks can be decoded in this browser.');
				probed = f;
			} catch (err) { if (!cancelled) fail("Couldn't open the video", err); }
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
			.catch((err: unknown) => { if (!cancelled) subtitleError = `Couldn't read embedded subtitles: ${err instanceof Error ? err.message : String(err)}`; })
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
				let key = e.sealed ? await fileKey(f!) : null;
				const access = fp ? await client.query(api.compatibility.fileAccess, { entryId: e._id, fp, ...(key && { keyId: await keyId(key) }) }) : null;
				if (access?.wrappedKey && key) key = await unwrapKey(access.wrappedKey, key, `file:${e._id}:${fp}`);
				// Asked for once, not subscribed to: the signed URL changes on every query run.
				const url = await client.query(api.entries.timingsUrl, { id: e._id, version: CURRENT_VERSION })
					?? await client.query(api.entries.timingsUrl, { id: e._id, version: 1 });
				if (!url) throw new Error('this entry has no timings');
				const t = await loadLearnsub(url, key, { generated: e.generated, audioTrack: e.audioTrack });
				if (!cancelled) {
					timings = { ...t, ...(access?.audioTrack !== undefined && { audioTrack: access.audioTrack }),
						subtitleOffsetSeconds: access?.subtitleOffsetSeconds ?? 0 };
					matchedAudioTrack = access?.audioTrack; fileMatch = access?.status ?? null; entryKey = key;
				}
			} catch (err) {
				if (!cancelled) fail("Couldn't open the learnsub", err);
			}
		})();
		return () => { cancelled = true; };
	});

	// An archive entry with no translation in the viewer's language can have a gloss in it added.
	const missingLanguage = $derived(entry.data?.sealed && entry.data.formatVersion === CURRENT_VERSION && entryKey && timings
		&& !timings.translations.some((t) => t.language === nativeLanguage.code) ? nativeLanguage.code : null);
	let adding = $state(false), addError = $state('');
	async function addGloss() {
		const e = entry.data, fp = picked.fp, f = picked.file;
		if (!e || !fp || !f || !entryKey || !missingLanguage) return;
		adding = true; addError = '';
		try {
			const jobId = await client.mutation(api.jobs.addTranslation, { entryId: e._id, fp, size: f.size, key: entryKey, target: missingLanguage });
			await goto(`/job/${jobId}`);
		} catch (err) {
			addError = (err as Error & { data?: string }).data ?? (err as Error).message;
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
			const reference = await fingerprintAudio(f, track, undefined, p => { if (!active.signal.aborted) registrationProgress = Math.round(p * 100); }, active.signal);
			const key = await fileKey(f);
			if (active.signal.aborted) return;
			await client.action(api.compatibility.registerEntry, { entryId: e._id, fp, key, profile, reference });
			if (!active.signal.aborted) registrationMessage = 'Reference registered. No audio was uploaded or saved.';
		} catch (err) { if (!active.signal.aborted) registrationMessage = err instanceof Error ? err.message : String(err); }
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
				if (!urls?.timings) throw new Error('this job has no result for this video');
				const t = upgradeTimings(await (await fetch(urls.timings)).json(), { generated, audioTrack });
				if (stale) return;
				timings = t;
				if (urls.src_srt) {
					const text = await (await fetch(urls.src_srt)).text();
					if (stale) return;
					subs = [...subs.filter((s) => s.name !== 'transcript.srt'), { name: 'transcript.srt', cues: parseSubtitles(text, 'transcript.srt') }];
				}
			} catch (err) {
				if (!stale) fail("Couldn't load the job's result", err);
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
		}).catch((err) => fail("Couldn't open the last video", err));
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
			fail(`Couldn't open ${h.name}`, err);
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
		} catch (err) { if (picked.file === f) fail(`Couldn't read ${f.name}`, err); }
	}
	async function chooseTimings(f: File) {
		try {
			const t = upgradeTimings(JSON.parse(await f.text()));
			timings = t;
			error = '';
		} catch (err) {
			fail(f.name, err);
		}
	}
	async function chooseSubs(fs: File[]) {
		const chosen = await Promise.all(fs.slice(0, 3).map(async (f) => ({ name: f.name, cues: parseSubtitles(await f.text(), f.name) })));
		chosenSubs = true;
		subs = chosen;
		if (picked.fp) rememberSubs(picked.fp, chosen);
	}
	const pct = (m: { found: number; total: number }) => `${fmtN(m.found)} of ${fmtN(m.total)}`;
	async function downloadTimings(): Promise<void> {
		if (!timings) return;
		const savedOffset = (selectedAudio ?? undefined) === timings.audioTrack && Number.isFinite(timings.subtitleOffsetSeconds)
			? timings.subtitleOffsetSeconds : 0;
		const data = { ...withTexts(timings, subs.map(s => s.cues)), ...(player ? player.subtitleTiming() :
			{ ...(selectedAudio !== null && selectedAudio !== undefined && { audioTrack: selectedAudio }), subtitleOffsetSeconds: savedOffset }) };
		const url = URL.createObjectURL(new Blob([JSON.stringify(withMedia(data, entry.data?.media ?? job.data?.media), null, 2)], { type: 'application/json' }));
		try { await saveAs(url, `${baseName(picked.file?.name ?? 'learnsub')}.timings.json`, picked.handle); }
		catch (err) { fail("Couldn't save the timings", err); }
		finally { URL.revokeObjectURL(url); }
	}

	// Watching together: start a new session with this film on. A session this tab was already in is left first.
	let player: Player | undefined = $state();
	let sharing = $state(false), shareBusy = $state(false), shareError = $state('');
	const title = $derived(entry.data?.title ?? picked.file?.name ?? 'A film');
	async function share() {
		if (!player || (plain && embeddedReading)) return;
		shareBusy = true;
		shareError = '';
		try {
			const at = player.playback();
			if (!at.duration) throw new Error('Wait for the video to load before starting the session.');
			await cowatch.session?.leave();
			const s = (cowatch.session = await Session.start(client));
			const f = picked.file!;
			await s.putOn(f, picked.fp ?? (await fingerprint(f)), plain
				? { kind: 'plain', title, ...(selectedAudio !== null && { audioTrack: selectedAudio }), subtitles: embedded }
				: { learnsub: { ...ready!.learnsub, ...player.subtitleTiming() }, lang: timings!.lang, title }, at);
			goto(`/watch?cowatch=${s.token}`);
			await navigator.clipboard.writeText(s.url).catch(() => {});
		} catch (err) {
			shareError = `Couldn't put the film on: ${(err as Error & { data?: string }).data ?? (err as Error).message}`;
		} finally {
			shareBusy = false;
		}
	}
</script>

{#if guest}
	<CowatchView token={guest} />
{:else}

<div class="mast measure">
	<div class="kicker">Player{#if entry.data} / <a href="/entry/{entry.data.no}">Entry {entryNo(entry.data.no)}</a>{/if}</div>
	<h1>{entry.data?.title ?? 'Watch a video'}</h1>
	<p class="intro">{no !== null || jobId ? "Your video stays on your computer. Use the original file or a registered compatible copy to open this learnsub." : 'A learnsub is optional—choose just a video to watch or share.'}</p>
</div>

{#if error}<p class="error">{error}</p>{/if}
{#if error && entry.data && picked.file && picked.fp && probed === picked.file}
	<MatchCandidates file={picked.file} fp={picked.fp} lang={entry.data.lang} track={selectedAudio ?? 0} entryId={entry.data._id} onmatch={() => { accessRevision++; }} />
{/if}

{#if picked.file && probed === picked.file && (ready || plain)}
	{#if ready}
		<p class="dim mono small">{picked.file.name} · spoken cues {pct(ready.match.src)} · translation cues {pct(ready.match.tr)}</p>
	{/if}
		<div class="source-options">
			{#if audio.length}<label>Audio <select aria-label="Audio track" value={selectedAudio} onchange={(e) => audioTrack = Number(e.currentTarget.value)} disabled={shareBusy}>{#each audio as track (track.number)}<option value={track.number} disabled={!track.supported}>{trackLabel(track)} · {track.codec} · {track.channels} ch{!track.supported ? ' · unsupported' : ''}</option>{/each}</select></label>{/if}
			<button class="linkbtn" disabled={shareBusy} onclick={changeVideo}>Change video</button>
		</div>
	<Player bind:this={player} file={picked.file} learnsub={ready?.learnsub ?? null} lang={timings?.lang ?? ''} handle={picked.handle}
		subtitles={plain ? embedded : []} subtitleKey={picked.fp ?? undefined} audioTrack={selectedAudio ?? undefined} downloadBackup={downloadTimings}>
		{#snippet actions()}
			{#if !sharing}<button class="btn alt" disabled={shareBusy || (plain && embeddedReading)} onclick={() => (identity.chosen ? share() : (sharing = true))}>Watch together</button>{/if}
		{/snippet}
	</Player>
	{#if plain && embeddedReading}<p class="small dim" role="status">Reading embedded subtitles… {progress}%</p>{/if}
	{#if plain && subtitleError}<p class="error small" role="alert">{subtitleError}</p>{/if}
	{#if shareError}<p class="error">{shareError}</p>{/if}
	{#if sharing}
		<section class="measure" style="margin-top:28px">
			<h3>Watch together</h3>
			<p class="small dim">Anyone with the session’s link can watch this with you, the film streaming from your browser to theirs. You decide who else can play, pause and seek.</p>
			<About />
			<Identity action="Start the session" busy={shareBusy || (plain && embeddedReading)} onsubmit={share} />
		</section>
	{/if}
	{#if plain}
		<div class="measure optional-learnsub"><DropZone accept=".json,application/json" onfiles={(fs) => chooseTimings(fs[0])}><b>Choose a learnsub (optional)</b><span>a .timings.json file written by the pipeline</span></DropZone></div>
	{/if}
{:else}
	<section class="measure" style="display:grid;gap:20px">
		{#if !picked.file && remembered}
			<div class="actions">
				<button class="btn" type="button" onclick={reopen}>Open {remembered.name} <span class="arr">→</span></button>
				<button class="btn alt" type="button" onclick={changeVideo}>Choose another video</button>
			</div>
		{:else if !picked.file}
			<DropZone accept="video/*,.mkv,.mp4,.webm,.m4v,.mov" picker={VIDEO_TYPES} onfiles={(fs, h) => chooseVideo(fs[0], h)}>
				<b>Choose the video</b><span>{job.data ? job.data.fileName : 'or drop it here'}</span>
			</DropZone>
		{:else}
			<p>Video: <span class="mono small">{picked.file.name}</span> · <button class="linkbtn" onclick={changeVideo}>change</button></p>
		{/if}

		{#if no === null && !jobId && !timings}
			<DropZone accept=".json,application/json" onfiles={(fs) => chooseTimings(fs[0])}>
				<b>Choose a learnsub (optional)</b><span>a .timings.json file written by the pipeline</span>
			</DropZone>
		{:else if !timings && !error && (picked.file || !entry.data?.sealed)}
			<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> Loading the timings…</p>
		{/if}

		{#if reading}
			<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> Reading the subtitles in your video…</p>
		{:else if timings && !hasTexts(timings)}
			<DropZone accept=".srt,.ass,.ssa,.vtt" multiple onfiles={chooseSubs}>
				<b>Choose your subtitle files</b>
				<span>the {languageName(timings.lang)} and translation tracks it was made from, .srt, .ass or .vtt{subs.length ? '. The ones in your video don’t match this learnsub' : ''}</span>
			</DropZone>
			{#if built && !ready}
				<p class="error">None of the cues in {subs.map((s) => s.name).join(' and ')} match this learnsub. They need to be the subtitles it was made from.</p>
			{:else if subs.length}
				<p class="dim small">{subs.map((s) => s.name).join(', ')}</p>
			{/if}
		{/if}
		{#if probing}<p class="small dim" role="status">Reading embedded tracks…</p>{/if}
	</section>
{/if}
{#if timings && !(picked.file && probed === picked.file && ready)}
	<div style="margin-top:20px"><DownloadMenu backup={downloadTimings} /></div>
{/if}
{#if ready && missingLanguage}
	<section class="measure add-gloss">
		<p>This learnsub has no {languageName(missingLanguage)} translation yet.
			<button type="button" class="btn alt small" disabled={adding} onclick={addGloss}>Add a {languageName(missingLanguage)} gloss</button></p>
		<p class="small dim">A gloss is a very literal translation of each spoken line, written by an AI and lit word by word like the others. It’s added to this learnsub for everyone with the film.</p>
		{#if addError}<p class="error small" role="alert">{addError}</p>{/if}
	</section>
{/if}
{#if ready && entry.data?.sealed && fileMatch === 'exact' && compatibility.data?.retention}
	<details class="measure" style="margin-top:24px">
		<summary>Register this original copy for future reuse</summary>
		<p class="small dim">This reads short audio samples in your browser and saves only fingerprints plus an encrypted copy of the learnsub key. Audio is not uploaded.</p>
		<button type="button" class="btn alt small" disabled={registering} onclick={registerOriginal}>{registering ? `Reading audio… ${registrationProgress}%` : 'Register reference'}</button>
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
	:global(main:has(video-player.theater) .source-options) { display: none; }
</style>
