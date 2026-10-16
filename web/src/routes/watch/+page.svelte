<script lang="ts">
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import DropZone from '#lib/DropZone.svelte';
	import Player from '#lib/render/Player.svelte';
	import { isTimings, rebuild, type Timings } from '#lib/render/timings.ts';
	import { parseSubtitles, type SubCue } from '#lib/subs/parse.ts';
	import { videoSubs } from '#lib/render/build.ts';
	import { picked } from '#lib/picked.svelte.ts';
	import { openVideo, recallSubs, recallVideo, rememberSubs, rememberVideo, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fileKey, fingerprint } from '#lib/fingerprint.ts';
	import { loadLearnsub } from '#lib/sealed.ts';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { goto } from '$app/navigation';
	import CowatchView from '#lib/cowatch/CowatchView.svelte';
	import Identity from '#lib/cowatch/Identity.svelte';
	import { cowatch, identity, Session } from '#lib/cowatch/session.svelte.ts';

	// ?entry=N plays an archive entry, sealed with the key of the video it was made from: it opens with the viewer's
	// copy and carries its own text. Without it, a timings file from disk (out/<name>.timings.json), whose text comes
	// from the viewer's own subtitle files. ?job=ID plays an unsealed job from before sealing (see jobs.archive).
	let no = $derived(page.url.searchParams.has('entry') ? Number(page.url.searchParams.get('entry')) : null);
	let jobId = $derived(page.url.searchParams.get('job') as Id<'jobs'> | null);
	// ?cowatch=TOKEN is a watching-together session's page (src/lib/cowatch/).
	const guest = $derived(page.url.searchParams.get('cowatch'));
	const entry = useQuery(api.entries.byNo, () => (no === null ? 'skip' : { no }));
	const job = useQuery(api.jobs.get, () => (jobId ? { jobId } : 'skip'));
	const client = useConvexClient();

	let timings = $state<Timings | null>(null);
	let subs: { name: string; cues: SubCue[] }[] = $state(picked.subs.slice()); // read when the job was made
	let error = $state('');
	const built = $derived(timings && (timings.texts || subs.length) ? rebuild(timings, subs.map((s) => s.cues)) : null);
	const ready = $derived(built && (built.match.src.found > 0 || built.match.en.found > 0) ? built : null);
	const fail = (what: string, err: unknown) => (error = `${what}: ${err instanceof Error ? err.message : err}`);

	$effect(() => {
		const e = entry.data, f = picked.file;
		if (!e || guest) return;
		timings = null;
		if (e.sealed && !f) return;
		error = '';
		(async () => {
			try {
				const key = e.sealed ? await fileKey(f!) : null;
				// Asked for once, not subscribed to: the signed URL changes on every query run.
				const url = await client.query(api.entries.timingsUrl, { id: e._id });
				if (!url) throw new Error('this entry has no timings');
				const t = await loadLearnsub(url, key);
				if (picked.file === f) timings = t;
			} catch (err) {
				fail("Couldn't open the learnsub", err);
			}
		})();
	});

	$effect(() => {
		if (!jobId) return;
		const id = jobId;
		(async () => {
			try {
				const urls = await client.query(api.jobs.outputUrls, { jobId: id });
				if (!urls?.timings) throw new Error('this job has no result');
				const t = await (await fetch(urls.timings)).json();
				if (!isTimings(t)) throw new Error('not a timings file');
				timings = t;
				if (urls.src_srt) {
					const text = await (await fetch(urls.src_srt)).text();
					subs = [...subs.filter((s) => s.name !== 'transcript.srt'), { name: 'transcript.srt', cues: parseSubtitles(text, 'transcript.srt') }];
				}
			} catch (err) {
				fail("Couldn't load the job's result", err);
			}
		})();
	});

	// Coming back after the tab was closed: the video's handle (Chromium) and the subtitles the job was made from
	// were kept in this browser. Reading the handle again may need one click to allow it.
	let remembered: FileSystemFileHandle | null = $state(null);
	$effect(() => {
		if (guest || picked.file || (jobId && !job.data)) return;
		const name = job.data?.fileName;
		recallVideo(name).then(async (h) => {
			if (!h || picked.file) return;
			const f = await openVideo(h).catch(() => null);
			if (f) chooseVideo(f, h);
			else remembered = h;
		});
	});
	async function reopen() {
		const h = remembered!;
		try {
			const f = await openVideo(h, true);
			if (f) chooseVideo(f, h);
		} catch (err) {
			remembered = null;
			fail(`Couldn't open ${h.name}`, err);
		}
	}

	let chosenSubs = false; // the viewer's own choice wins over kept subtitles
	$effect(() => {
		const fp = picked.fp ?? job.data?.fp;
		if (guest || !fp || chosenSubs) return;
		recallSubs(fp).then((kept) => {
			if (!kept?.length || chosenSubs) return;
			// Keep the job's transcript, which comes from the server, not from this browser.
			subs = [...kept, ...subs.filter((s) => s.name === 'transcript.srt')];
		});
	});

	// A video with text subtitle tracks inside: read them all, the rebuild takes the ones that match. A job's
	// transcript doesn't count as subtitles here: it has only the spoken side, the English is still in the video.
	let scanned: File | null = null;
	const own = $derived(subs.filter((s) => s.name !== 'transcript.srt'));
	$effect(() => {
		const f = picked.file;
		if (!f || !timings || timings.texts || own.length || scanned === f || !/\.(mkv|webm)$/i.test(f.name)) return;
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
		Object.assign(picked, { file: f, handle, fp: null });
		remembered = null;
		rememberVideo(handle);
		picked.fp = await fingerprint(f);
	}
	async function chooseTimings(f: File) {
		try {
			const t = JSON.parse(await f.text());
			if (!isTimings(t)) throw new Error('not a learnsub timings file (out/<name>.timings.json)');
			timings = t;
			error = '';
		} catch (err) {
			fail(f.name, err);
		}
	}
	async function chooseSubs(fs: File[]) {
		const chosen = await Promise.all(fs.slice(0, 2).map(async (f) => ({ name: f.name, cues: parseSubtitles(await f.text(), f.name) })));
		chosenSubs = true;
		subs = chosen;
		if (picked.fp) rememberSubs(picked.fp, chosen);
	}
	const pct = (m: { found: number; total: number }) => `${fmtN(m.found)} of ${fmtN(m.total)}`;

	// Watching together: start a session with this film on, or put it on in the session this tab is already in.
	let player: Player | undefined = $state();
	let sharing = $state(false), shareBusy = $state(false), shareError = $state('');
	const title = $derived(entry.data?.title ?? picked.file?.name ?? 'A film');
	async function putOn(s: Session) {
		const f = picked.file!;
		await s.putOn(f, picked.fp ?? (await fingerprint(f)), { learnsub: ready!.learnsub, lang: timings!.lang, title }, player!.playback());
		goto(`/watch?cowatch=${s.token}`);
	}
	async function share(start: boolean) {
		shareBusy = true;
		shareError = '';
		try {
			const s = start ? (cowatch.session = await Session.start(client)) : cowatch.session!;
			await putOn(s);
			if (start) await navigator.clipboard.writeText(s.url).catch(() => {});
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
	<h1>{entry.data?.title ?? 'Watch with a learnsub'}</h1>
	<p class="intro">Your video stays on your computer. The archive's learnsub is locked with a key only your copy of the film gives.</p>
</div>

{#if error}<p class="error">{error}</p>{/if}

{#if picked.file && ready}
	<p class="dim mono small">
		{picked.file.name} · spoken cues {pct(ready.match.src)} · English cues {pct(ready.match.en)}
	</p>
	<Player bind:this={player} file={picked.file} learnsub={ready.learnsub} lang={timings!.lang} handle={picked.handle} />
	{#if shareError}<p class="error">{shareError}</p>{/if}
	{#if cowatch.session}
		<section class="measure" style="margin-top:28px">
			<h3>Watching together</h3>
			<p class="small">You’re in a session{cowatch.session.film ? `, watching ${cowatch.session.film.title}` : ''}.</p>
			<div class="actions">
				{#if cowatch.session.canControl}<button class="btn small" disabled={shareBusy} onclick={() => share(false)}>Put this on for everyone <span class="arr">→</span></button>{/if}
				<a href="/watch?cowatch={cowatch.session.token}">Back to the session</a>
			</div>
		</section>
	{:else if sharing}
		<section class="measure" style="margin-top:28px">
			<h3>Watch together</h3>
			<p class="small dim">Anyone with the session’s link can watch this with you, the film streaming from your browser to theirs. You decide who else can play, pause, seek and put films on.</p>
			<Identity action="Start the session" busy={shareBusy} onsubmit={() => share(true)} />
		</section>
	{:else}
		<p style="margin-top:20px"><button class="btn alt small" disabled={shareBusy} onclick={() => (identity.chosen ? share(true) : (sharing = true))}>Watch together</button></p>
	{/if}
{:else}
	<section class="measure" style="display:grid;gap:20px">
		{#if !picked.file && remembered}
			<div class="actions">
				<button class="btn" type="button" onclick={reopen}>Open {remembered.name} <span class="arr">→</span></button>
				<button class="btn alt" type="button" onclick={() => (remembered = null)}>Choose another video</button>
			</div>
		{:else if !picked.file}
			<DropZone accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs, h) => chooseVideo(fs[0], h)}>
				<b>Choose the video</b><span>{job.data ? job.data.fileName : 'or drop it here'}</span>
			</DropZone>
		{:else}
			<p>Video: <span class="mono small">{picked.file.name}</span> · <button class="linkbtn" onclick={() => Object.assign(picked, { file: null, handle: null })}>change</button></p>
		{/if}

		{#if no === null && !jobId && !timings}
			<DropZone accept=".json,application/json" onfiles={(fs) => chooseTimings(fs[0])}>
				<b>Choose the learnsub</b><span>a .timings.json file written by the pipeline</span>
			</DropZone>
		{:else if !timings && !error && (picked.file || !entry.data?.sealed)}
			<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> Loading the timings…</p>
		{/if}

		{#if reading}
			<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> Reading the subtitles in your video…</p>
		{:else if timings && !timings.texts}
			<DropZone accept=".srt,.ass,.ssa,.vtt" multiple onfiles={chooseSubs}>
				<b>Choose your subtitle files</b>
				<span>the {timings?.lang === 'fr' ? 'French' : 'Japanese'} and the English track, .srt, .ass or .vtt, both at once{subs.length ? '. The ones in your video don’t match this learnsub' : ''}</span>
			</DropZone>
			{#if built && !ready}
				<p class="error">None of the cues in {subs.map((s) => s.name).join(' and ')} match this learnsub. They need to be the subtitles it was made from.</p>
			{:else if subs.length}
				<p class="dim small">{subs.map((s) => s.name).join(', ')}</p>
			{/if}
		{/if}
	</section>
{/if}
{/if}
