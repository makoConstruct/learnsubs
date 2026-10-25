<script lang="ts">
	import { tick } from 'svelte';
	import { withMedia } from '#lib/library/metadata.ts';
	// A job, live: its stages and log as the pipeline reports them, then the result.
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { api } from '../../../../convex/_generated/api';
	import type { Id } from '../../../../convex/_generated/dataModel';
	import DropZone from '#lib/DropZone.svelte';
	import Stages from '#lib/Stages.svelte';
	import { learnsubAss, videoSubs } from '#lib/render/build.ts';
	import { DEFAULT_THEME } from '#lib/render/learnsub.ts';
	import DownloadMenu from '#lib/DownloadMenu.svelte';
	import { hasTexts, withTexts, type Timings } from '#lib/render/timings.ts';
	import { CURRENT_VERSION, defaultTranslation, upgradeTimings } from '#lib/learnsub/versions.ts';
	import { languageName, readingAids as aidsOf, readingTheme } from '#lib/languages.ts';
	import { learningLanguage, nativeLanguage } from '#lib/native-language.svelte.ts';
	import { loadLearnsub } from '#lib/sealed.ts';
	import { fileKey, fingerprint } from '#lib/fingerprint.ts';
	import { parseSubtitles } from '#lib/subs/parse.ts';
	import { entryNo } from '#lib/format.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { errorText } from '#lib/errors.ts';
	import { picked, readings } from '#lib/picked.svelte.ts';
	import { baseName, openVideo, recallKey, recallSubs, recallVideo, rememberKey, saveAs, VIDEO_TYPES, type KeptSubs } from '#lib/saveas.ts';
	import ReportButton from '#lib/report/ReportButton.svelte';
	import { provide, watchErrors } from '#lib/report/context.svelte.ts';
	import { record } from '#lib/report/log.ts';

	let jobId = $derived(page.params.id as Id<'jobs'>);
	const job = useQuery(api.jobs.get, () => ({ jobId }));
	const log = useQuery(api.jobs.log, () => ({ jobId }));
	let logElement = $state<HTMLDivElement>();
	$effect.pre(() => {
		// Check the old layout before new lines arrive, so reading earlier output stays undisturbed.
		log.data?.at(-1);
		const follow = !logElement || logElement.scrollHeight - logElement.clientHeight - logElement.scrollTop < 24;
		if (follow) void tick().then(() => {
			if (logElement) logElement.scrollTop = logElement.scrollHeight;
		});
	});
	const entry = useQuery(api.entries.byId, () => (job.data?.entryId ? { id: job.data.entryId } : 'skip'));
	let j = $derived(job.data);
	let now = $state(Date.now());
	$effect(() => {
		const t = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(t);
	});
	const elapsed = (a: number, b: number) => {
		const s = Math.max(0, Math.round((b - a) / 1000));
		return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
	};
	// Outputs are named after the video and, in Chromium, saved beside it: from this visit's pick, or the one kept
	// from before a reload.
	let video: FileSystemFileHandle | null = $state(null);
	$effect(() => {
		const name = j?.fileName;
		if (!name) return;
		if (picked.handle && picked.file?.name === name) video = picked.handle;
		else recallVideo(name).then((h) => (video = h));
	});
	let saveError = $state('');
	const save = (url: string, name: string) =>
		saveAs(url, name, video).then(() => (saveError = ''), (e) => (saveError = t('make.job.saveError', { name, reason: (e as Error).message })));

	// The learnsub itself, made here as soon as the job is done. Its entry is sealed with the video's key, which this
	// browser kept when the job started, or which is made again from the video. Jobs from before sealing whose text
	// was generated have unsealed timings and our transcript instead, given to whoever has the video (its fingerprint
	// shows it), plus the viewer's translation subtitles (kept here, or read again from the video).
	const client = useConvexClient();
	let timings = $state<Timings | null>(null);
	let transcript: KeptSubs = $state([]);
	let subs: KeptSubs = $state([]);
	let key = $state<string | null>(null);
	let fp = $state<string | null>(null); // the video's, once it's been shown to be this job's
	let reading = $state(false);
	let loadError = $state('');
	let loadedFor = '';
	$effect(() => {
		if (!key) recallKey(`job:${jobId}`).then((k) => k && !key && (key = k));
	});
	let sealed = $derived(!!entry.data?.sealed);
	let unarchived = $derived(j?.status === 'done' && !j.entryId);
	let needKey = $derived((sealed && !key) || (unarchived && !fp));
	$effect(() => {
		if (j?.status !== 'done' || (j.entryId && !entry.data) || (sealed && !key) || (unarchived && !fp)) return;
		const want = `${jobId}:${j.entryId ?? ''}`;
		if (loadedFor === want) return;
		loadedFor = want;
		const entryId = j.entryId;
		(async () => {
			try {
				// Asked for once, not subscribed to: signed URLs change on every query run.
				if (entryId) {
					const url = await client.query(api.entries.timingsUrl, { id: entryId, version: CURRENT_VERSION })
						?? await client.query(api.entries.timingsUrl, { id: entryId, version: 1 });
					if (!url) throw new Error(t('make.job.noEntryTimings'));
					timings = await loadLearnsub(url, key, { generated: entry.data?.generated, audioTrack: j?.audioTrack });
					return;
				}
				const urls = await client.query(api.jobs.outputUrls, { jobId, fp: fp! });
				if (!urls?.timings) throw new Error(t('make.job.noJobTimings'));
				const upgraded = upgradeTimings(await (await fetch(urls.timings)).json(), { generated: j?.generated, audioTrack: j?.audioTrack });
				if (urls.src_srt)
					transcript = [{ name: 'transcript.srt', cues: parseSubtitles(await (await fetch(urls.src_srt)).text(), 'transcript.srt') }];
				timings = upgraded;
			} catch (err) {
				loadError = t('make.job.loadError', { reason: errorText(err) });
			}
		})();
	});
	$effect(() => {
		if (!fp || subs.length) return;
		recallSubs(fp).then((kept) => kept?.length && !subs.length && (subs = kept));
	});
	let selection = $state(0);
	$effect(() => { if (timings) selection = defaultTranslation(timings, nativeLanguage.code); });
	const exportSelection = $derived(timings && !timings.translations[selection] ? defaultTranslation(timings, nativeLanguage.code) : selection);
	// Reading aids are offered for the language the viewer is learning (set on /you).
	const readingAids = $derived(!!timings && timings.lang === learningLanguage.code && !!aidsOf(timings.lang));
	const built = $derived(
		timings ? learnsubAss(timings, [...subs, ...transcript], { ...DEFAULT_THEME, ...readingTheme(timings.lang, readingAids ? readings : null) }, exportSelection) : null
	);
	const hasReadings = $derived.by(() => {
		const read = timings?.translations[exportSelection]?.units.flatMap((u) => u.read ?? []) ?? [];
		return { above: read.some((r) => r?.[0]), line: read.some((r) => r?.[1]) };
	});
	const ready = $derived(built && built.match.src.found > 0 && built.match.tr.found > 0 ? built : null);
	const complete = $derived(timings && withTexts(timings, [...subs, ...transcript].map(s => s.cues)));
	const missingTexts = $derived(!!complete && !hasTexts(complete));

	// What's missing from this browser (the key, or the subtitles) is read from the video when it's still open to us.
	let scannedFor: File | FileSystemFileHandle | null = null;
	$effect(() => {
		if (!(needKey || (timings && (!ready || missingTexts))) || reading) return;
		const from = picked.file && picked.file.name === j?.fileName ? picked.file : video;
		if (!from || scannedFor === from) return;
		scannedFor = from;
		(async () => {
			const f = from instanceof File ? from : await openVideo(from).catch(() => null);
			if (f) await addVideo(f);
		})();
	});
	async function addVideo(f: File) {
		reading = true;
		try {
			const print = await fingerprint(f);
			if (!(await client.query(api.jobs.isFile, { jobId, fp: print }))) throw new Error(t('make.job.notThisFile'));
			fp = print;
			key = await fileKey(f);
			rememberKey(`job:${jobId}`, key);
			if (!sealed) subs = [...subs, ...(await videoSubs(f))];
		} catch (err) {
			loadError = t('make.job.useError', { name: f.name, reason: errorText(err) });
		} finally {
			reading = false;
		}
	}
	async function chooseFiles(fs: File[]) {
		const isSubs = (f: File) => /\.(srt|ass|ssa|vtt)$/i.test(f.name);
		subs = [...subs, ...(await Promise.all(fs.filter(isSubs).map(async (f) => ({ name: f.name, cues: parseSubtitles(await f.text(), f.name) }))))];
		for (const f of fs.filter((f) => !isSubs(f))) await addVideo(f);
	}

	function saveLearnsub() {
		const url = URL.createObjectURL(new Blob([ready!.ass], { type: 'text/x-ssa' }));
		save(url, `${baseName(j!.fileName)}.ass`).finally(() => URL.revokeObjectURL(url));
	}
	function saveTimings() {
		if (!timings || !j) return;
		const data = { ...withTexts(timings, [...subs, ...transcript].map(s => s.cues)), ...(timings.audioTrack === undefined && j.audioTrack !== undefined && { audioTrack: j.audioTrack }) };
		const url = URL.createObjectURL(new Blob([JSON.stringify(withMedia(data, entry.data?.media ?? j?.media), null, 2)], { type: 'application/json' }));
		save(url, `${baseName(j.fileName)}.timings.json`).finally(() => URL.revokeObjectURL(url));
	}
	// Problem reports: the server adds the job's log and its kept subtitles (convex/reports.ts).
	$effect(() => { if (j) record('note', `job: ${j.status}`); });
	watchErrors('job', () => [j?.error, loadError, saveError]);
	provide('job', () => j ? {
		jobId,
		entryNo: entry.data?.no,
		data: { status: j.status, error: j.error, stages: j.stages.map(({ id, state, done, total }) => ({ id, state, done, total })),
			fileName: j.fileName, lang: j.lang, target: j.target, audioTrack: j.audioTrack, hasKey: !!key, fileShown: !!fp, sealed,
			timings: timings ? { version: timings.version, translations: timings.translations.length } : null, ready: !!ready, missingTexts, loadError, saveError }
	} : undefined);
	const stamp = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
</script>

<svelte:head><title>{t('make.job.title')}</title></svelte:head>

{#if job.isLoading}
	<div class="mast measure"><p class="dim">{t('make.job.loading')}</p></div>
{:else if !j}
	<div class="mast measure"><h1>{t('make.job.none')}</h1></div>
{:else}
	<div class="mast measure">
		<div class="kicker">{t('make.job.kicker', { file: j.fileName })}</div>
		<h1>
			{#if j.baseEntry && j.target}{#if j.status === 'done'}{t('make.job.glossReady', { language: languageName(j.target) })}{:else if j.status === 'failed'}{t('make.job.failed')}{:else}{t('make.job.addingGloss', { language: languageName(j.target) })}{/if}
			{:else if j.status === 'done'}{t('make.job.ready')}{:else if j.status === 'failed'}{t('make.job.failed')}{:else}{t('make.job.making')}{/if}
		</h1>
		<p class="intro">
			{#if j.status === 'done' && entry.data && j.baseEntry}{t('make.job.addedGloss', { no: entryNo(entry.data.no) })}
			{:else if j.status === 'done' && entry.data}{t('make.job.added', { no: entryNo(entry.data.no) })}
			{:else if j.status === 'done'}{t('make.job.old')}
			{:else if j.status === 'failed'}{j.error} <ReportButton category="job" detail={j.error} />
			{:else if j.baseEntry}{t('make.job.progressGloss')}
			{:else}{t('make.job.progress')}{/if}
		</p>
	</div>

	{#if j.status === 'done'}
		<div class="actions">
			<a class="btn" href={entry.data ? `/watch?entry=${entry.data.no}` : `/watch?job=${jobId}`}>{t('make.job.watch')} <span class="arr">→</span></a>
			<DownloadMenu subtitles={ready ? saveLearnsub : undefined} backup={timings ? saveTimings : undefined}
				readingsLang={readingAids ? timings!.lang : ''} {hasReadings}>
				{#snippet exportOptions()}
					{#if timings && timings.translations.length > 1}
						<label>{t('make.job.translation')} <select bind:value={selection}>{#each timings.translations as x, i (i)}<option value={i}>{t('translation.label', { language: languageName(x.language), kind: x.kind })}</option>{/each}</select></label>
					{/if}
				{/snippet}
			</DownloadMenu>
		</div>
		{#if reading}
			<p class="status measure"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> {t('make.job.readingSubs')}</p>
		{:else if needKey}
			<section class="measure" style="margin-top:20px">
				<DropZone accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs) => addVideo(fs[0])}>
					<b>{t('make.job.chooseVideo')}</b>
					<span>{t('make.job.locked', { file: j.fileName })}</span>
				</DropZone>
			</section>
		{:else if timings && (!ready || missingTexts)}
			<section class="measure" style="margin-top:20px">
				<DropZone accept="video/*,.mkv,.mp4,.webm,.srt,.ass,.ssa,.vtt" multiple onfiles={chooseFiles}>
					<b>{t('make.job.chooseVideoOrSubs')}</b>
					<span>{transcript.length ? t('make.job.orTranslationSubs', { file: j.fileName }) : t('make.job.orBothSubs', { file: j.fileName })}</span>
				</DropZone>
			</section>
		{/if}
		{#if loadError || saveError}<p class="measure dim">{loadError || saveError} <ReportButton detail={loadError || saveError} /></p>{/if}
	{/if}

	<dl class="facts section" style="margin-bottom:36px">
		<dt>{t('make.job.elapsed')}</dt><dd>{j.startedAt ? elapsed(j.startedAt, j.finishedAt ?? now) : '–'}</dd>
		<dt>{t('make.job.status')}</dt><dd>{t(`make.job.status.${j.status}`)}</dd>
	</dl>
	<div class="row">
		<div>
			<h3>
				{t('make.job.stages')}
				{#if j.status === 'queued' || j.status === 'running'}<span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>{/if}
			</h3>
			<Stages stages={j.stages} />
		</div>
		<div class="aside">
			<h3>{t('make.job.log')}</h3>
			<div class="log">
			<!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable output needs keyboard focus.) -->
			<div class="cli" bind:this={logElement} tabindex="0" role="region" aria-label={t('make.job.logLabel')}>
				{#each log.data ?? [] as l (l._id)}
					<div class="ln {l.kind}"><span class="t">{stamp(l.t)}</span><span class="x" dir="auto">{l.text}</span></div>
				{/each}
			</div></div>
		</div>
	</div>
{/if}
