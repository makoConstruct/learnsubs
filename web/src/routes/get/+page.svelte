<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { ConvexError } from 'convex/values';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import IdentityPicker from '#lib/library/IdentityPicker.svelte';
	import MatchCandidates from '#lib/media/MatchCandidates.svelte';
	import { mediaTitles, probeMedia, videoDuration } from '#lib/media/probe.ts';
	import type { IdentityDraft } from '#lib/library/metadata.ts';
	import { prepareSeriesFile } from '#lib/library/series-creation.ts';
	import { fingerprintAudio } from '#lib/media/fingerprint-audio.ts';
	import DropZone from '#lib/DropZone.svelte';
	import Stages, { type StageRow } from '#lib/Stages.svelte';
	import { picked } from '#lib/picked.svelte.ts';
	import { rememberKey, rememberVideo, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fileKey, fingerprint } from '#lib/fingerprint.ts';
	import { keyId } from '#lib/media/key-envelope.ts';
	import { guessTitle, guessTitleText } from '#lib/guess.ts';
	import { defaultSpokenSubtitles, defaultSubtitles, isPartialSubtitle, trackLanguage } from '#lib/render/track-choice.ts';
	import { SPOKEN, isSpoken, isTranslationLanguage, languageList, languageName, normalizeLanguage, type SpokenLanguage } from '#lib/languages.ts';
	import { learningLanguage, nativeLanguage } from '#lib/native-language.svelte.ts';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { audioTracks, extractAudio, type AudioTrack } from '#lib/extract/audio.ts';
	import { mkvSubtitles, mkvSubtitleTracks, type MkvSubTrack } from '#lib/subs/mkv.ts';
	import { CURRENT_VERSION } from '#lib/learnsub/versions.ts';
	import { account } from '#lib/auth.svelte.ts';
	import { usd } from '#lib/money.ts';

	const isLang = (code: string, l: string) => normalizeLanguage(code) === l;
	const spokenNames = languageList(SPOKEN, 'disjunction');
	const spokenOptions = [...SPOKEN].sort((a, b) => languageName(a).localeCompare(languageName(b)));
	const TEXT_CODECS = ['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA'];

	/** A subtitle source: a track inside the video, a file the visitor added, or none. */
	type SubSource = { kind: 'track'; number: number } | { kind: 'file'; file: File } | { kind: 'none' };

	const client = useConvexClient();
	const seriesId = $derived(page.url.searchParams.get('series'));
	const seriesResult = useQuery(api.library.work, () => seriesId ? { id: seriesId as Id<'works'> } : 'skip');
	const series = $derived(seriesResult.data?.kind === 'series' ? seriesResult.data : null);
	let seriesReviewed = $state(false);
	const open = useQuery(api.settings.open, {}); // switches set from /console
	const pipelineFormatVersion = $derived(open.data?.pipelineFormatVersion ?? 1);
	let fileKeyId = $state<string | null>(null); // which compatible-copy matches are this file's (key-envelope.ts)
	const match = useQuery(api.entries.byFile, () => (picked.fp ? { fp: picked.fp, ...(fileKeyId && { keyId: fileKeyId }) } : 'skip'));
	const compatibility = useQuery(api.compatibility.status, {});
	// With the economy on (/console), making a learnsub costs its quote and a priced entry needs unlocking.
	const economy = $derived(!!open.data?.economy);
	const me = useQuery(api.economy.me, () => (economy && account.signedIn ? {} : 'skip'));
	const access = useQuery(api.economy.access, () => (economy && match.data ? { entryId: match.data._id } : 'skip'));
	let unlocking = $state(false);
	async function unlock(entryId: Id<'entries'>) {
		unlocking = true; error = '';
		try { await client.mutation(api.economy.unlock, { entryId }); }
		catch (err) { error = err instanceof ConvexError ? String(err.data) : (err as Error).message; }
		finally { unlocking = false; }
	}
	let selectedWork = $state<{ draft: IdentityDraft; workId?: Id<'works'>; title: string } | null>(null);
	let guessedYear = $state<number | undefined>(), measuredDuration = $state<number | undefined>();
	let guessedTitle = $state(''), taggedTitles = $state<string[]>([]), referenceWarning = $state('');
	let guessedSeason = $state<number | undefined>(), guessedEpisode = $state<number | undefined>();
	let operation: AbortController | undefined;
	$effect(() => { seriesId; seriesReviewed = false; selectedWork = null; });
	onDestroy(() => operation?.abort());
	onMount(() => { if (picked.file) void choose(picked.file, picked.handle); });

	let probing = $state(false);
	let audio: AudioTrack[] = $state([]);
	let subTracks: MkvSubTrack[] = $state([]);
	let lang: SpokenLanguage | null = $state(null);
	let audioTrack = $state(0);
	let srcSubs: SubSource = $state({ kind: 'none' });
	let trSubs: SubSource = $state({ kind: 'none' }); // a translation, usually in the viewer's own language
	let error = $state('');
	let making = $state(false);
	const extractStart = (): StageRow => ({ id: 'extract', name: 'Extract', where: 'browser', done: 0, total: 1, unit: '', state: 'active' });
	let extract: StageRow = $state(extractStart());

	let view = $derived(
		!picked.file ? 'choose' : making ? 'making' : !picked.fp || match.isLoading || probing || seriesId && seriesResult.isLoading ? 'lookup' : match.data ? 'found' : 'new'
	);
	const seriesCheck = $derived(series && picked.file && !probing ? prepareSeriesFile(series, { filename: picked.file.name, durationSeconds: measuredDuration, audio }) : null);
	const seriesReady = $derived(!seriesId || !!(series && seriesCheck && !seriesCheck.blocking && (!seriesCheck.warnings.length || seriesReviewed)));
	let textTracks = $derived(subTracks.filter((t) => TEXT_CODECS.includes(t.codec)));
	let minutes = $derived(Math.round((audio.find(t => t.number === audioTrack)?.seconds ?? 0) / 60));
	const quote = useQuery(api.economy.quoteFor, () => (economy && minutes > 0 ? { minutes, transcribe: srcSubs.kind === 'none' } : 'skip'));
	const cannotPay = $derived(economy && (!account.signedIn || !!(me.data && quote.data && me.data.balance < quote.data.price)));

	// Apply the context once both asynchronous reads are ready, then preserve user choices.
	let defaultsFor: { file: File; seriesId: string } | undefined;
	$effect(() => {
		const context = series, file = picked.file;
		if (!context || !file || probing || !picked.fp) return;
		untrack(() => {
			if (defaultsFor?.file === file && defaultsFor.seriesId === context.id) return;
			defaultsFor = { file, seriesId: context.id };
			lang = spokenDefault(context.languages.filter(isSpoken));
			pickDefaults();
		});
	});

	async function choose(f: File, handle: FileSystemFileHandle | null = null) {
		operation?.abort(); defaultsFor = undefined; selectedWork = null; seriesReviewed = false; referenceWarning = ''; measuredDuration = undefined;
		Object.assign(picked, { file: f, handle, fp: null });
		rememberVideo(handle);
		error = '';
		probing = true;
		try {
			const g = guessTitle(f.name);
			guessedTitle = g.found ? g.title : ''; taggedTitles = [];
			guessedYear = g.year;
			guessedSeason = g.seasonNumber; guessedEpisode = g.episodeNumber;
			const [fp, id, foundAudio, foundSubs, duration, tags] = await Promise.all([
				fingerprint(f),
				fileKey(f).then(keyId),
				audioTracks(f).catch(() => []),
				/\.(mkv|webm|mka)$/i.test(f.name) ? mkvSubtitleTracks(f).catch(() => []) : Promise.resolve([]),
				videoDuration(f).catch(() => undefined),
				mediaTitles(f).catch(() => [])
			]);
			if (picked.file !== f) return;
			picked.fp = fp; fileKeyId = id; audio = foundAudio; subTracks = foundSubs;
			measuredDuration = duration;
			// Container title tags, cleaned like a filename; one stands in for the title when the filename has none.
			taggedTitles = [...new Set(tags.map(t => guessTitleText(t).title).filter(t => t && t !== guessedTitle))];
			if (!guessedTitle && taggedTitles.length) guessedTitle = taggedTitles.shift()!;
			lang = spokenDefault();
			pickDefaults();
		} catch (err) {
			if (picked.file === f) error = err instanceof Error ? err.message : String(err);
		} finally {
			if (picked.file === f) probing = false;
		}
	}
	/** What the audio tracks say is spoken (a series' languages first, then the language the viewer is learning, then
	 * the tracks' own order); else, when they don't say, the language the viewer is learning; else nothing, and the
	 * viewer chooses. */
	function spokenDefault(preferred: SpokenLanguage[] = []): SpokenLanguage | null {
		const first = [...preferred, ...(isSpoken(learningLanguage.code) ? [learningLanguage.code] : [])];
		const tagged = first.find(l => audio.some(a => isLang(a.language, l))) ?? audio.map(a => SPOKEN.find(l => isLang(a.language, l))).find(l => l);
		if (tagged) return tagged;
		const untagged = !audio.some(a => !['', 'und', 'mul', 'zxx', 'mis'].includes(normalizeLanguage(a.language)));
		return untagged && isSpoken(learningLanguage.code) ? learningLanguage.code : null;
	}
	function pickDefaults() {
		audioTrack = (lang && audio.find((a) => isLang(a.language, lang!)) || audio[0])?.number ?? 0;
		const tracks = textTracks.map(t => ({ ...t, supported: true }));
		const src = lang && defaultSpokenSubtitles(tracks, lang), tr = defaultSubtitles(tracks, nativeLanguage.code);
		srcSubs = src != null ? { kind: 'track', number: src } : { kind: 'none' };
		trSubs = tr !== null ? { kind: 'track', number: tr } : { kind: 'none' };
	}
	/** The translation subtitles' language: the track's tag where it names one we can gloss in, else the viewer's. */
	const trLanguage = $derived.by(() => {
		const s = trSubs;
		const t = s.kind === 'track' ? textTracks.find(t => t.number === s.number) : undefined;
		const tagged = t && trackLanguage({ language: t.language, name: t.name ?? '' });
		return tagged && isTranslationLanguage(tagged) ? tagged : nativeLanguage.code;
	});

	const trackLabel = (t: MkvSubTrack) => `#${t.number} · ${t.language}${t.name ? ` · ${t.name}` : ''}${t.isForced ? ' · forced' : ''}`;
	const subValue = (s: SubSource) => (s.kind === 'track' ? `t${s.number}` : s.kind === 'file' ? 'file' : 'none');
	const setSub = (side: 'src' | 'tr', v: string) => {
		const s: SubSource = v.startsWith('t') ? { kind: 'track', number: +v.slice(1) } : { kind: 'none' };
		if (side === 'src' && s.kind === 'track' && textTracks.some(t => t.number === s.number && isPartialSubtitle(t))) return;
		if (side === 'src') srcSubs = s;
		else trSubs = s;
	};
	const setSubFile = (side: 'src' | 'tr', file: File) => {
		if (side === 'src') srcSubs = { kind: 'file', file };
		else trSubs = { kind: 'file', file };
	};

	function put(url: string, body: Blob, onProgress: (f: number) => void, signal: AbortSignal) {
		return new Promise<void>((resolve, reject) => {
			if (signal.aborted) return reject(new DOMException('Upload cancelled.', 'AbortError'));
			const x = new XMLHttpRequest();
			const abort = () => x.abort();
			const finish = (error?: Error) => { signal.removeEventListener('abort', abort); error ? reject(error) : resolve(); };
			signal.addEventListener('abort', abort, { once: true });
			x.open('PUT', url);
			x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
			x.onload = () => finish(x.status >= 200 && x.status < 300 ? undefined : new Error(`upload failed: ${x.status}`));
			x.onerror = () => finish(new Error('upload failed'));
			x.onabort = () => finish(new DOMException('Upload cancelled.', 'AbortError'));
			x.send(body);
		});
	}

	async function make() {
		if (!seriesReady || pipelineFormatVersion < CURRENT_VERSION) return;
		if (!lang) return void (error = 'Choose the spoken language.');
		if (!selectedWork) return void (error = 'Choose a library or Wikidata match, or select Continue without a match.');
		const file = picked.file!, fp = picked.fp!;
		const selectedAudioTrack = audioTrack;
		const selectedLang = lang;
		const selectedTitle = selectedWork.title;
		const identity = structuredClone($state.snapshot(selectedWork.draft)), durationMinutes = minutes;
		const sources = { src: srcSubs, tr: trSubs };
		const target = nativeLanguage.code, translationLanguage = trLanguage;
		operation?.abort(); const active = operation = new AbortController();
		error = '';
		if (open.data && !open.data.jobs) return void (error = 'Making learnsubs is switched off for now.');
		if (open.data && !open.data.transcribe && srcSubs.kind === 'none')
			return void (error = 'Transcribing audio is switched off for now. Add subtitles in the spoken language to make this one.');
		making = true;
		extract = extractStart(); // a retry starts its progress afresh
		let jobId: Id<'jobs'> | undefined, key: string | undefined, started = false;
		const cancel = async () => {
			if (jobId && key && !started) await client.mutation(api.jobs.cancelUpload, { jobId, key }).catch(() => {}); // server expiry covers a lost connection
		};
		const abort = () => { void cancel(); };
		active.signal.addEventListener('abort', abort, { once: true });
		const step = (name: string, done: number, total: number, unit: string) => { if (!active.signal.aborted) Object.assign(extract, { name, done, total, unit }); };
		try {
			key = await fileKey(file);
			if (active.signal.aborted) return;
			jobId = await client.mutation(api.jobs.create, {
				fp, size: file.size, fileName: file.name, lang: selectedLang, title: selectedTitle,
				minutes: durationMinutes, key, audioTrack: selectedAudioTrack, identity, generateGloss: true, formatVersion: CURRENT_VERSION,
				target, ...(trSubs.kind !== 'none' && { trLanguage: translationLanguage })
			});
			rememberKey(`job:${jobId}`, key); // for the job page, when it's opened again without the video
			if (active.signal.aborted) return;
			if (compatibility.data?.retention) {
				try {
					step('Reading audio reference', 0, 100, '%');
					const profile = await probeMedia(file, selectedAudioTrack);
					const reference = await fingerprintAudio(file, selectedAudioTrack, undefined, p => step('Reading audio reference', Math.round(p * 100), 100, '%'), active.signal);
					if (active.signal.aborted) return;
					await client.action(api.compatibility.registerJob, { jobId, key, profile, reference });
				} catch (err) {
					if (active.signal.aborted) return;
					referenceWarning = 'This copy could not be registered for reuse. Its own learnsub will still be created.';
				}
			}
			if (active.signal.aborted) return;

			// Subtitles: tracks inside the video are read in one pass over the file.
			const numbers = Object.values(sources).flatMap((s) => (s.kind === 'track' ? [s.number] : []));
			const fromMkv = numbers.length
				? await mkvSubtitles(file, numbers, (f) => step('Reading subtitles', Math.round(f * 100), 100, '%'), undefined, active.signal)
				: new Map();
			const subs: Partial<Record<'src' | 'tr', { text: string }>> = {};
			for (const side of ['src', 'tr'] as const) {
				const s = sources[side];
				if (s.kind === 'track') {
					subs[side] = { text: fromMkv.get(s.number)!.file };
				} else if (s.kind === 'file') {
					subs[side] = { text: await s.file.text() };
				}
			}
			if (active.signal.aborted) return;
			const ogg = await extractAudio(file, selectedAudioTrack, (f) => step('Extracting audio', Math.round(f * durationMinutes), durationMinutes, 'minutes'), active.signal);
			if (active.signal.aborted) return;
			const uploads: [string, Blob][] = [
				['audio', ogg],
				...Object.entries(subs).map(([side, s]) => [`${side}_subs`, new Blob([s!.text], { type: 'text/plain' })] as [string, Blob])
			];
			const total = uploads.reduce((a, [, b]) => a + b.size, 0) / 1e6;
			let sent = 0;
			for (const [role, blob] of uploads) {
				const { url } = await client.mutation(api.jobs.uploadUrl, { jobId, key, role: role as 'audio' | 'src_subs' | 'tr_subs' });
				await put(url, blob, (f) => step('Uploading', +(sent + (f * blob.size) / 1e6).toFixed(1), +total.toFixed(1), 'MB'), active.signal);
				sent += blob.size / 1e6;
			}
			await client.mutation(api.jobs.start, { jobId, key });
			started = true;
			if (!active.signal.aborted) goto(`/job/${jobId}`);
		} catch (err) {
			if (!active.signal.aborted) {
				making = false;
				error = err instanceof ConvexError ? String(err.data) : err instanceof Error ? err.message : String(err);
			}
		} finally {
			active.signal.removeEventListener('abort', abort);
			await cancel();
		}
	}
</script>

<div class="mast measure">
	<h1>{{ choose: 'Bring your film', lookup: 'Bring your film', found: 'Found in the archive', new: 'Not in the archive yet', making: 'Sending your film' }[view]}</h1>
	<p class="intro">
		{#if view === 'found'}Someone has already made a learnsub for this edition. Nothing needs to be extracted for processing.
		{:else if view === 'new'}Nobody has made a learnsub for this file yet. We can make one now, and it will be kept for everyone after you.
		{:else if view === 'making'}The audio and subtitles are being read from your file here, then extracted for processing. Keep this page open until that's done.
		{:else}Your file is read here in your browser. If the archive already has your edition, you can watch right away. If not, we make one.{/if}
	</p>
</div>

{#if seriesId && !seriesResult.isLoading}
	{#if series}<p class="measure"><strong>Adding to series:</strong> <a href={`/library/${series.id}`}>{series.title}</a> · <a href="/get">Choose a different title</a></p>
	{:else}<p class="error measure" role="alert">This series could not be loaded. <a href="/listings">Choose a series from the library</a> or <a href="/get">choose a different title</a>.</p>{/if}
{/if}

{#if error}<p class="error">{error}</p>{/if}

{#if view === 'choose'}
	<section class="measure">
		<DropZone accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs, h) => choose(fs[0], h)}>
			<b>{seriesId ? 'Choose an episode' : 'Choose a film'}</b>
			<span>or drop it here · it needs {spokenNames} audio; subtitles, inside the file or as .srt files, make it better</span>
		</DropZone>
	</section>
{:else if view === 'lookup'}
	<section class="measure">
		<p class="status"><span class="seg" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span> Reading the file and checking the archive…</p>
		<p class="dim mono small" style="margin-top:8px">{picked.file?.name}</p>
	</section>
{:else if view === 'found' && match.data}
	<dl class="facts">
		<dt>Your file</dt><dd>{picked.file?.name}</dd>
		<dt>Matched entry</dt><dd><a href="/entry/{match.data.no}">{entryNo(match.data.no)} · {match.data.title}</a></dd>
		<dt>Edition</dt><dd>{match.data.edition}</dd>
		<dt>Words timed</dt><dd>{fmtN(match.data.words)}</dd>
	</dl>
	{#if access.data && !access.data.canRead}
		<div class="actions section">
			{#if account.signedIn}
				<button class="btn" disabled={unlocking} onclick={() => unlock(match.data!._id)}>Unlock it for {usd(access.data.price ?? 0)} <span class="arr">→</span></button>
			{:else}<a class="btn" href="/you">Sign in to unlock it <span class="arr">→</span></a>{/if}
		</div>
		<p class="dim small measure">Everyone who unlocks it shares what it cost to make: each new unlock refunds part of what earlier ones paid, and once the share is small enough it becomes free.</p>
	{:else}
		<div class="actions section"><a class="btn" href="/watch?entry={match.data.no}">Watch it <span class="arr">→</span></a></div>
	{/if}
{:else if view === 'new'}
	{#if series && seriesCheck}
		{#if seriesCheck.blocking}<p class="error measure" role="alert">{seriesCheck.blocking}</p>
		{:else if seriesCheck.warnings.length && !seriesReviewed}
			<div class="notice measure"><h3>Check this file before using the series</h3>{#each seriesCheck.warnings as warning}<p>{warning}</p>{/each}<button type="button" class="btn small" onclick={() => { seriesReviewed = true; }}>Use this series anyway</button></div>
		{:else}<p class="small dim measure">Video and audio read. The series comes from your library selection; the filename supplies episode numbering. Check the details before creating.</p>{/if}
	{/if}
	{#if seriesReady}
	{#key picked.file}
		<IdentityPicker initialTitle={series?.title ?? guessedTitle} alternateTitles={series ? [] : taggedTitles} initialYear={series ? series.metadata?.years[0] : guessedYear} initialExistingId={series?.id as Id<'works'> | undefined} initialSeasonNumber={seriesCheck ? seriesCheck.seasonNumber : guessedSeason} initialEpisodeNumber={seriesCheck ? seriesCheck.episodeNumber : guessedEpisode} durationSeconds={measuredDuration} searchLanguage={lang ?? undefined} locale={nativeLanguage.code} onselect={(selection) => { selectedWork = selection; }} />
	{/key}
	{/if}
	{#if selectedWork?.workId && picked.file && picked.fp && lang}<MatchCandidates file={picked.file} fp={picked.fp} lang={lang} track={audioTrack} workId={selectedWork.workId} onmatch={(no) => goto(`/watch?entry=${no}`)} />{/if}
	<form class="facts form" onsubmit={(e) => { e.preventDefault(); make(); }}>
		<span class="dt">Your file</span><span class="dd">{picked.file?.name} · {minutes} min</span>
		<label class="dt" for="lang">Spoken language</label>
		<span class="dd">
			<select id="lang" bind:value={lang} onchange={pickDefaults}>
				{#if !lang}<option value={null}>Choose…</option>{/if}
				{#each spokenOptions as code (code)}<option value={code}>{languageName(code)}</option>{/each}
			</select>
			{#if !lang}<span class="caution small" style="display:block"><i aria-hidden="true">!</i> The audio doesn't say which language is spoken. Choose it.</span>{/if}
		</span>
		<label class="dt" for="audio">Audio</label>
		<span class="dd">
			{#if audio.length}
				<select id="audio" bind:value={audioTrack}>
					{#each audio as a (a.number)}<option value={a.number}>#{a.number} · {a.language} · {a.channels} ch</option>{/each}
				</select>
			{:else}<span class="error">This browser can't read the audio in this file.</span>{/if}
		</span>
		{#each [['src', lang ? `${languageName(lang)} subtitles` : 'Spoken-language subtitles'], ['tr', 'Translation subtitles']] as const as [side, label] (side)}
			{@const cur = side === 'src' ? srcSubs : trSubs}
			<label class="dt" for="subs-{side}">{label}</label>
			<span class="dd">
				{#if cur.kind === 'file'}
					{cur.file.name} · <button type="button" class="linkbtn" onclick={() => setSub(side, 'none')}>remove</button>
				{:else}
					<select id="subs-{side}" value={subValue(cur)} onchange={(e) => setSub(side, e.currentTarget.value)}>
						{#each textTracks as t (t.number)}<option value="t{t.number}" disabled={side === 'src' && isPartialSubtitle(t)}>{trackLabel(t)}{side === 'src' && isPartialSubtitle(t) ? ' · not a full dialogue track' : ''}</option>{/each}
						<option value="none">{side === 'src' ? 'None: transcribe the audio' : 'None'}</option>
					</select>
					<DropZone inline accept=".srt,.ass,.ssa,.vtt" onfiles={(fs) => setSubFile(side, fs[0])}>add a file or drop it here</DropZone>
				{/if}
				{#if side === 'src' && srcSubs.kind === 'none' && open.data && !open.data.transcribe}
					<span class="error small" style="display:block">Transcribing audio is switched off for now, so subtitles in the spoken language are needed.</span>
				{:else if side === 'src' && srcSubs.kind === 'none'}
					<span class="caution small">
						<i aria-hidden="true">!</i> No spoken-language track was selected automatically. Insert the subtitle file if available, or else we'll have to transcribe the audio, which may introduce errors.</span>
				{:else if side === 'tr' && trSubs.kind !== 'none'}
					<span class="dim small" style="display:block">Read as {languageName(trLanguage)}.</span>
				{/if}
			</span>
		{/each}
		{#if trSubs.kind === 'none' || trLanguage !== nativeLanguage.code}
			<span class="dt">Gloss</span>
			<span class="dd">Since no {languageName(nativeLanguage.code)} subtitles were provided, we'll generate a gloss (a very literal translation) in <a href="/you">{languageName(nativeLanguage.code)}</a>.</span>
		{/if}
		{#if subTracks.length > textTracks.length}
			<span class="dt"></span><span class="dd dim small">{subTracks.length - textTracks.length} image subtitle track(s) (PGS/VobSub) can't be read.</span>
		{/if}
		<span class="dt"></span>
		<span class="dd">
			{#if pipelineFormatVersion < CURRENT_VERSION}<p class="error" style="margin-top:12px">Processing is being updated to write glosses in your language. Please try again shortly.</p>{/if}
			{#if open.data?.jobs === false}<p class="error" style="margin-top:12px">Making learnsubs is switched off for now.</p>{/if}
			{#if economy && !account.signedIn}
				<p class="error" style="margin-top:12px"><a href="/you">Sign in</a> to make a learnsub.</p>
			{:else if economy && quote.data}
				<p style="margin-top:12px">Making it costs <strong>{usd(quote.data.price)}</strong>{#if me.data}; you have {usd(me.data.balance)}{/if}. If it fails, it’s refunded. Whoever unlocks it later shares the cost with you.</p>
				{#if cannotPay}<p class="error">You don’t have enough credit.</p>{/if}
			{/if}
			<div class="notice" style="margin-top:12px">
				<h2>What will be sent</h2>
				<p>The audio and the text of the subtitle tracks go to the archive's servers so the words can be timed and paired. The video itself stays on your computer.</p>
				<p>The file's name is published as the entry's edition, so others can tell which copy it was made from. Its fingerprint (a hash of its size and a few samples of it) was checked against the archive when you chose the file, and is kept with the entry so the same file finds it.</p>
				<p>When the job finishes, the audio and subtitle files sent are deleted. The learnsub is kept encrypted, including its timings and subtitle text.</p>
				<p>We keep a protected copy of its key for library upgrades.{#if compatibility.data?.retention} We also keep compact audio fingerprints to support compatible copies; these contain no playable audio.{/if}</p>
			</div>
			<div class="actions" style="margin-top:20px">
				<button class="btn" type="submit" disabled={!audio.length || open.data?.jobs === false || cannotPay || !selectedWork || !seriesReady || !lang || pipelineFormatVersion < CURRENT_VERSION}>Make the learnsub <span class="arr">→</span></button>
				<button class="btn alt" type="button" onclick={() => Object.assign(picked, { file: null, handle: null, fp: null })}>Choose another file</button>
			</div>
		</span>
	</form>
{:else if view === 'making'}
	<section class="section measure"><Stages stages={[extract]} /></section>
	{#if referenceWarning}<p class="small dim" role="status">{referenceWarning}</p>{/if}
{/if}

<style>
	.form {
		align-items: baseline;
		margin-top: 32px;
	}
	.form .dt {
		font: 500 12px/1.9 var(--mono);
		color: var(--dim);
	}
	.form .dd {
		overflow-wrap: anywhere;
	}
	.form select {
		font: inherit;
		padding: 6px 8px;
		border: var(--line) solid var(--soft);
		background: var(--bg);
		color: var(--ink);
		max-width: 100%;
	}
	.caution {
		display: block;
		color: var(--dim);
	}
	.caution i {
		display: inline-grid;
		place-items: center;
		width: 1.35em;
		height: 1.35em;
		margin-right: 4px;
		border-radius: 50%;
		background: var(--caution);
		color: #fff;
		font: 700 0.85em/1 var(--sans);
		font-style: normal;
		vertical-align: 0.05em;
	}
</style>
