<script lang="ts">
	import { tick } from 'svelte';
	// A job, live: its stages and log as the pipeline reports them, then the result.
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { page } from '$app/state';
	import { api } from '../../../../convex/_generated/api';
	import type { Id } from '../../../../convex/_generated/dataModel';
	import DropZone from '#lib/DropZone.svelte';
	import Stages from '#lib/Stages.svelte';
	import { learnsubAss } from '#lib/render/build.ts';
	import { DEFAULT_THEME } from '#lib/render/learnsub.ts';
	import DownloadMenu from '#lib/DownloadMenu.svelte';
	import type { Timings } from '#lib/render/timings.ts';
	import { defaultTranslation, hasTranslation } from '#lib/learnsub/versions.ts';
	import { languageName, readingAids as aidsOf, readingTheme } from '#lib/languages.ts';
	import { nativeLanguage, readerRegion, scriptsRead, spokenScriptsRead } from '#lib/native-language.svelte.ts';
	import { familyAccess, openLayers } from '#lib/learnsub/open-entry.ts';
	import { chosenAt, rememberSource } from '#lib/learnsub/source-choice.ts';
	import { fileKey, fingerprint } from '#lib/fingerprint.ts';
	import { entryNo } from '#lib/format.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { errorText } from '#lib/errors.ts';
	import { picked, readingsFor } from '#lib/picked.svelte.ts';
	import { openVideo, recallJobVideo, recallKey, rememberJobVideo, rememberKey, saveAll, saveAs, VIDEO_TYPES } from '#lib/saveas.ts';
	import { downloadName, failure, jobKickerTail, skippedReason, translationTags } from '#lib/job-labels.ts';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import { titleHref } from '#lib/library/library.ts';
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
	// The title's page: the entry's title once there is one (the archive may re-identify it), else the one it was made for.
	const workId = $derived(entry.data?.workId ?? job.data?.workId);
	let j = $derived(job.data);
	const layers = useQuery(api.entries.layers, () => (job.data?.status === 'done' && job.data.entryId ? { entryId: job.data.entryId } : 'skip'));
	let now = $state(Date.now());
	$effect(() => {
		const t = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(t);
	});
	const elapsed = (a: number, b: number) => {
		const s = Math.max(0, Math.round((b - a) / 1000));
		return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
	};
	// Outputs are named after the video the job was started from and, in Chromium, saved beside it, when this browser
	// kept its handle (saveas.ts rememberJobVideo); else after the job's title.
	let video: FileSystemFileHandle | null = $state(null);
	$effect(() => {
		const id = jobId;
		video = null;
		recallJobVideo(id).then((h) => { if (id === jobId) video = h; });
	});
	let saveError = $state('');
	const save = (url: string, name: string) =>
		saveAs(url, name, video).then(() => (saveError = ''), (e) => (saveError = t('make.job.saveError', { name, reason: (e as Error).message })));

	// The learnsub itself, made here as soon as the job is done. Its entry is sealed with the family key, which this
	// browser kept when the job started, or which comes again from the video.
	const client = useConvexClient();
	let timings = $state<Timings | null>(null);
	let key = $state<string | null>(null);
	let fp = $state<string | null>(null); // the video's, once it's been shown to be this job's
	let reading = $state(false);
	let loadError = $state('');
	let loadedFor = '';
	$effect(() => {
		if (!key) recallKey(`job:${jobId}`).then((k) => k && !key && (key = k));
	});
	let needKey = $derived(!!entry.data && !key);
	$effect(() => {
		const entryId = j?.entryId, e = entry.data, k = key;
		if (j?.status !== 'done' || !entryId || !e || !k) return;
		const want = `${jobId}:${entryId}`;
		if (loadedFor === want) return;
		loadedFor = want;
		(async () => {
			try {
				({ timings } = await openLayers(client, e, k, j.sourceId, j.memberOffsetSeconds));
			} catch (err) {
				loadError = t('make.job.loadError', { reason: errorText(err) });
			}
		})();
	});
	let selection = $state(0);
	const region = $derived(readerRegion());
	$effect(() => { if (timings) selection = defaultTranslation(timings, nativeLanguage.code, undefined, region); });
	const exportSelection = $derived(timings && !timings.translations[selection] ? defaultTranslation(timings, nativeLanguage.code, undefined, region) : selection);
	// Reading aids are offered for any spoken language that has them; they start off for the viewer's own (readingsFor).
	const readingAids = $derived(!!timings && !!aidsOf(timings.lang));
	const exportTheme = $derived(timings && { ...DEFAULT_THEME, ...readingTheme(timings.lang, readingAids ? readingsFor(timings.lang, nativeLanguage.code) : null) });
	const built = $derived(timings && exportTheme && hasTranslation(timings) ? learnsubAss(timings, exportTheme, exportSelection, scriptsRead(), spokenScriptsRead()) : null);
	const tags = $derived(timings ? translationTags(timings.translations) : []);
	const hasReadings = $derived.by(() => {
		const read = timings?.translations[exportSelection]?.units.flatMap((u) => u.read ?? []) ?? [];
		return { above: read.some((r) => r?.[0]), below: read.some((r) => r?.[1]) };
	});

	// A key missing from this browser is read from the video when it's still open to us: the one kept for this job, else
	// this visit's pick once its fingerprint is shown to be the job's.
	const scanned = new Set<File | FileSystemFileHandle>();
	$effect(() => {
		if (!needKey || reading) return;
		const v = video, f = picked.file, print = picked.fp;
		(async () => {
			if (v && !scanned.has(v)) {
				scanned.add(v);
				const file = await openVideo(v).catch(() => null);
				if (file) return addVideo(file);
			}
			if (f && print && !scanned.has(f)) {
				scanned.add(f);
				if (await client.query(api.jobs.isFile, { jobId, fp: print }).catch(() => false)) await addVideo(f);
			}
		})();
	});
	// A video dropped or picked with its handle: once shown to be the job's, outputs are named after it and saved beside it.
	async function addVideo(f: File, h?: FileSystemFileHandle | null) {
		reading = true;
		try {
			const print = await fingerprint(f);
			if (!(await client.query(api.jobs.isFile, { jobId, fp: print }))) throw new Error(t('make.job.notThisFile'));
			fp = print;
			if (h) { scanned.add(h); video = h; rememberJobVideo(jobId, h).catch(() => {}); }
			// A job that adds to an entry seals with the family's key, which a compatible copy holds wrapped (familyAccess). A
			// new entry's job seals with its video's own key, which becomes its family's: there is nothing to ask while it runs or
			// once it fails, though it has its entry from when its source is published. A done job opens through its family,
			// as it always has.
			key = j?.entryId && (j.kind !== 'entry' || j.status === 'done') ? (await familyAccess(client, j.entryId, f, print)).key : await fileKey(f);
			rememberKey(`job:${jobId}`, key);
		} catch (err) {
			loadError = t('make.job.useError', { name: f.name, reason: errorText(err) });
		} finally {
			reading = false;
		}
	}

	function saveLearnsub() {
		const url = URL.createObjectURL(new Blob([built!.ass], { type: 'text/x-ssa' }));
		save(url, downloadName(video?.name ?? null, j!.title, tags[exportSelection])).finally(() => URL.revokeObjectURL(url));
	}
	function saveAllLearnsubs() {
		const tm = timings!, th = exportTheme!;
		saveAll(() => tm.translations.map((_, i) => ({ name: downloadName(video?.name ?? null, j!.title, tags[i]), text: learnsubAss(tm, th, i, scriptsRead(), spokenScriptsRead()).ass })), video)
			.then(() => (saveError = ''), (e) => (saveError = t('make.job.saveError', { name: downloadName(video?.name ?? null, j!.title), reason: (e as Error).message })));
	}
	// Problem reports: the server adds the job's log and its kept subtitles (convex/reports.ts).
	$effect(() => { if (j) record('note', `job: ${j.status}`); });
	watchErrors('job', () => [j?.error, loadError, saveError]);
	provide('job', () => j ? {
		jobId,
		entryNo: entry.data?.no,
		data: { status: j.status, error: j.error, errorCode: j.errorCode, stages: j.stages.map(({ id, state, done, total }) => ({ id, state, done, total })),
			lang: j.lang, target: j.target, audioTrack: j.audioTrack, hasKey: !!key, fileShown: !!fp,
			timings: timings ? { version: timings.version, translations: timings.translations.length } : null, ready: !!built, loadError, saveError }
	} : undefined);
	const skipped = $derived(skippedReason(j?.skippedCode));
	const stamp = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
</script>

<svelte:head><title>{t('make.job.title')}</title></svelte:head>

{#if job.isLoading}
	<div class="mast measure"><p class="dim">{t('make.job.loading')}</p></div>
{:else if !j}
	<div class="mast measure"><h1>{t('make.job.none')}</h1></div>
{:else if j.status === 'done' && (!j.entryId || entry.data === null)}<!-- done without an entry: it was taken out of the archive -->
	<div class="mast measure"><h1>{t('make.job.removed')}</h1></div>
{:else}
	<div class="mast measure">
		<div class="kicker">{#if workId}<a href={titleHref(workId, entry.data?.no)}><bdi>{j.title}</bdi></a>{:else}<bdi>{j.title}</bdi>{/if}{#if j.media}<OtherTitles metadata={j.media} shown={j.title} />{/if}{jobKickerTail(j, (season, episode) => t('site.work.seasonEpisode', { season, episode }))}</div>
		<h1>
			{#if j.kind === 'gloss' && j.target}{#if j.status === 'done'}{t('make.job.glossReady', { language: languageName(j.target, j.targetRegion) })}{:else if j.status === 'failed'}{t('make.job.failed')}{:else}{t('make.job.addingGloss', { language: languageName(j.target, j.targetRegion) })}{/if}
			{:else if j.kind === 'subtitles' && j.target}{#if j.status === 'done'}{t('make.job.subtitlesReady', { language: languageName(j.target) })}{:else if j.status === 'failed'}{t('make.job.failed')}{:else}{t('make.job.addingSubtitles', { language: languageName(j.target) })}{/if}
			{:else if j.status === 'done'}{t('make.job.ready')}{:else if j.status === 'failed'}{t('make.job.failed')}{:else}{t('make.job.making')}{/if}
		</h1>
		<p class="intro">
			{#if j.status === 'done' && entry.data && (j.kind === 'gloss' || j.kind === 'subtitles')}{t('make.job.addedGloss', { no: entryNo(entry.data.no) })}
			{:else if j.status === 'done' && entry.data && j.kind === 'source'}{t('make.job.addedSource', { no: entryNo(entry.data.no) })}
			{:else if j.status === 'done' && entry.data}{t('make.job.added', { no: entryNo(entry.data.no) })}
			{:else if j.status === 'done'}<!-- its entry is loading -->
			{:else if j.status === 'failed'}{t(`job.fail.${failure(j.errorCode)}`)} <ReportButton category="job" detail={j.error} /><!-- the English detail goes with a report -->
			{:else if j.status === 'uploading'}{t('make.job.waitingUpload')}
			{:else if j.kind === 'subtitles'}{t('make.job.subtitlesProgress')}
			{:else if j.kind === 'gloss'}{t('make.job.progressGloss')}
			{:else}{t('make.job.progress')}{/if}
		</p>
		{#if j.status === 'done' && skipped}<p class="intro">{t(`job.fail.${skipped}`)}</p>{/if}<!-- why the subtitles it was given aren't in it -->
	</div>

	{#if j.status === 'failed'}
		<div class="actions">
			{#if entry.data}<a class="btn alt" href={`/entry/${entry.data.no}`}>{t('watch.entry', { no: entryNo(entry.data.no) })}</a>{/if}
			<a class="btn" href="/get">{t('nav.get')}</a>
		</div>
	{/if}
	{#if j.status === 'done'}
		<div class="actions">
			{#if entry.data}<a class="btn" href={`/watch?entry=${entry.data.no}`} onclick={() => { if (j.sourceId && layers.data && layers.data.sources.length > 1) rememberSource(j.entryId!, j.sourceId, chosenAt(layers.data.sources)); }}>{t('make.job.watch')}</a>{/if}
			<DownloadMenu subtitles={built ? saveLearnsub : undefined} all={built && timings!.translations.length > 1 ? saveAllLearnsubs : undefined}
				readingsLang={readingAids ? timings!.lang : ''} {hasReadings}>
				{#snippet exportOptions()}
					{#if timings && timings.translations.length > 1}
						<label>{t('make.job.translation')} <select bind:value={selection}>{#each timings.translations as x, i (i)}<option value={i}>{t('translation.label', { language: languageName(x.language, x.region), kind: x.kind })}</option>{/each}</select></label>
					{/if}
				{/snippet}
			</DownloadMenu>
		</div>
		{#if reading}
			<p class="status measure" role="status" aria-label={t('make.job.loading')}><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span></p>
		{:else if needKey}
			<section class="measure" style="margin-top:20px">
				<DropZone accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs, h) => addVideo(fs[0], h)}>
					<b>{t('make.job.chooseVideo')}</b>
					<span>{t('make.job.locked')}</span>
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
