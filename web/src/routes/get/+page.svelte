<script lang="ts">
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { ConvexError } from 'convex/values';
	import { goto } from '$app/navigation';
	import { api } from '../../../convex/_generated/api';
	import DropZone from '#lib/DropZone.svelte';
	import Stages, { type StageRow } from '#lib/Stages.svelte';
	import Readings from '#lib/Readings.svelte';
	import { picked } from '#lib/picked.svelte.ts';
	import { rememberKey, rememberVideo, VIDEO_TYPES } from '#lib/saveas.ts';
	import { fileKey, fingerprint } from '#lib/fingerprint.ts';
	import { guessTitle } from '#lib/guess.ts';
	import { entryNo, fmtN } from '#lib/format.ts';
	import { audioTracks, extractAudio, type AudioTrack } from '#lib/extract/audio.ts';
	import { mkvSubtitles, mkvSubtitleTracks, type MkvSubTrack } from '#lib/subs/mkv.ts';

	type Lang = 'ja' | 'fr';
	const LANGS: Record<Lang, { name: string; codes: string[] }> = {
		ja: { name: 'Japanese', codes: ['ja', 'jpn'] },
		fr: { name: 'French', codes: ['fr', 'fre', 'fra'] }
	};
	const isLang = (code: string, l: Lang | 'en') => (l === 'en' ? ['en', 'eng'] : LANGS[l].codes).includes(code.toLowerCase().split('-')[0]);
	const TEXT_CODECS = ['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA'];

	/** A subtitle source: a track inside the video, a file the visitor added, or none. */
	type SubSource = { kind: 'track'; number: number } | { kind: 'file'; file: File } | { kind: 'none' };

	const client = useConvexClient();
	const open = useQuery(api.settings.open, {}); // switches set from /console
	const match = useQuery(api.entries.byFile, () => (picked.fp ? { fp: picked.fp } : 'skip'));

	let probing = $state(false);
	let audio: AudioTrack[] = $state([]);
	let subTracks: MkvSubTrack[] = $state([]);
	let lang: Lang = $state('ja');
	let audioTrack = $state(0);
	let srcSubs: SubSource = $state({ kind: 'none' });
	let enSubs: SubSource = $state({ kind: 'none' });
	let wantGloss = $state(false); // a gloss in place of the English subtitles
	let title = $state('');
	let year = $state('');
	let error = $state('');
	let making = $state(false);
	let extract: StageRow = $state({ id: 'extract', name: 'Extract', where: 'browser', done: 0, total: 1, unit: '', state: 'active' });

	let view = $derived(
		!picked.file ? 'choose' : making ? 'making' : !picked.fp || match.isLoading || probing ? 'lookup' : match.data ? 'found' : 'new'
	);
	let textTracks = $derived(subTracks.filter((t) => TEXT_CODECS.includes(t.codec)));
	let minutes = $derived(Math.round((audio[0]?.seconds ?? 0) / 60));
	let gloss = $derived(wantGloss || enSubs.kind === 'none'); // without English subtitles there must be one

	async function choose(f: File, handle: FileSystemFileHandle | null = null) {
		Object.assign(picked, { file: f, handle, fp: null, subs: [] });
		rememberVideo(handle);
		error = '';
		probing = true;
		try {
			const g = guessTitle(f.name);
			title = g.title;
			year = g.year ? String(g.year) : '';
			[picked.fp, audio, subTracks] = await Promise.all([
				fingerprint(f),
				audioTracks(f).catch(() => []),
				/\.(mkv|webm|mka)$/i.test(f.name) ? mkvSubtitleTracks(f).catch(() => []) : Promise.resolve([])
			]);
			lang = (Object.keys(LANGS) as Lang[]).find((l) => audio.some((a) => isLang(a.language, l))) ?? 'ja';
			pickDefaults();
		} finally {
			probing = false;
		}
	}
	function pickDefaults() {
		audioTrack = (audio.find((a) => isLang(a.language, lang)) ?? audio[0])?.number ?? 0;
		const t = (l: Lang | 'en') => textTracks.find((s) => isLang(s.language, l) && !s.isForced) ?? textTracks.find((s) => isLang(s.language, l));
		const src = t(lang), en = t('en');
		srcSubs = src ? { kind: 'track', number: src.number } : { kind: 'none' };
		enSubs = en ? { kind: 'track', number: en.number } : { kind: 'none' };
	}

	const trackLabel = (t: MkvSubTrack) => `#${t.number} · ${t.language}${t.name ? ` · ${t.name}` : ''}${t.isForced ? ' · forced' : ''}`;
	const subValue = (s: SubSource) => (s.kind === 'track' ? `t${s.number}` : s.kind === 'file' ? 'file' : 'none');
	const setSub = (side: 'src' | 'en', v: string) => {
		const s: SubSource = v.startsWith('t') ? { kind: 'track', number: +v.slice(1) } : { kind: 'none' };
		if (side === 'src') srcSubs = s;
		else enSubs = s;
	};
	const setSubFile = (side: 'src' | 'en', file: File) => {
		if (side === 'src') srcSubs = { kind: 'file', file };
		else enSubs = { kind: 'file', file };
	};

	function put(url: string, body: Blob, onProgress: (f: number) => void) {
		return new Promise<void>((resolve, reject) => {
			const x = new XMLHttpRequest();
			x.open('PUT', url);
			x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
			x.onload = () => (x.status < 300 ? resolve() : reject(new Error(`upload failed: ${x.status}`)));
			x.onerror = () => reject(new Error('upload failed'));
			x.send(body);
		});
	}

	async function make() {
		const file = picked.file!;
		const selectedAudioTrack = audioTrack;
		error = '';
		if (open.data && !open.data.jobs) return void (error = 'Making learnsubs is switched off for now.');
		if (open.data && !open.data.transcribe && srcSubs.kind === 'none')
			return void (error = 'Transcribing audio is switched off for now. Add subtitles in the spoken language to make this one.');
		making = true;
		const step = (name: string, done: number, total: number, unit: string) => Object.assign(extract, { name, done, total, unit });
		try {
			const key = await fileKey(file);
			rememberKey(picked.fp!, key); // for the job page, when it's opened again without the video
			const jobId = await client.mutation(api.jobs.create, {
				fp: picked.fp!, size: file.size, fileName: file.name, lang, title: title.trim() || file.name,
				year: year ? Number(year) : undefined, minutes, key, audioTrack: selectedAudioTrack
			});

			// Subtitles: tracks inside the video are read in one pass over the file.
			const sources = { src: srcSubs, en: gloss ? { kind: 'none' as const } : enSubs };
			const numbers = Object.values(sources).flatMap((s) => (s.kind === 'track' ? [s.number] : []));
			const fromMkv = numbers.length
				? await mkvSubtitles(file, numbers, (f) => step('Reading subtitles', Math.round(f * 100), 100, '%'))
				: new Map();
			const subs: Partial<Record<'src' | 'en', { text: string }>> = {};
			for (const side of ['src', 'en'] as const) {
				const s = sources[side];
				if (s.kind === 'track') {
					subs[side] = { text: fromMkv.get(s.number)!.file };
				} else if (s.kind === 'file') {
					subs[side] = { text: await s.file.text() };
				}
			}
			const ogg = await extractAudio(file, selectedAudioTrack, (f) => step('Extracting audio', Math.round(f * minutes), minutes, 'minutes'));
			const uploads: [string, Blob][] = [
				['audio', ogg],
				...Object.entries(subs).map(([side, s]) => [`${side}_subs`, new Blob([s!.text], { type: 'text/plain' })] as [string, Blob])
			];
			const total = uploads.reduce((a, [, b]) => a + b.size, 0) / 1e6;
			let sent = 0;
			for (const [role, blob] of uploads) {
				const { url } = await client.mutation(api.jobs.uploadUrl, { jobId, role: role as 'audio' | 'src_subs' | 'en_subs' });
				await put(url, blob, (f) => step('Uploading', +(sent + (f * blob.size) / 1e6).toFixed(1), +total.toFixed(1), 'MB'));
				sent += blob.size / 1e6;
			}
			await client.mutation(api.jobs.start, { jobId });
			goto(`/job/${jobId}`);
		} catch (err) {
			making = false;
			error = err instanceof ConvexError ? String(err.data) : err instanceof Error ? err.message : String(err);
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

{#if error}<p class="error">{error}</p>{/if}

{#if view === 'choose'}
	<section class="measure">
		<DropZone accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES} onfiles={(fs, h) => choose(fs[0], h)}>
			<b>Choose a film</b>
			<span>or drop it here · it needs Japanese or French audio; subtitles, inside the file or as .srt files, make it better</span>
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
	<div class="actions section"><a class="btn" href="/watch?entry={match.data.no}">Watch it <span class="arr">→</span></a></div>
{:else if view === 'new'}
	<form class="facts form" onsubmit={(e) => { e.preventDefault(); make(); }}>
		<span class="dt">Your file</span><span class="dd">{picked.file?.name} · {minutes} min</span>
		<label class="dt" for="title">Title</label>
		<span class="dd"><input id="title" bind:value={title} /> <input aria-label="Year" bind:value={year} placeholder="Year" size="5" /></span>
		<label class="dt" for="lang">Spoken language</label>
		<span class="dd">
			<select id="lang" bind:value={lang} onchange={pickDefaults}>
				{#each Object.entries(LANGS) as [code, l] (code)}<option value={code}>{l.name}</option>{/each}
			</select>
		</span>
		<label class="dt" for="audio">Audio</label>
		<span class="dd">
			{#if audio.length}
				<select id="audio" bind:value={audioTrack}>
					{#each audio as a (a.number)}<option value={a.number}>#{a.number} · {a.language} · {a.channels} ch</option>{/each}
				</select>
			{:else}<span class="error">This browser can't read the audio in this file.</span>{/if}
		</span>
		{#each [['src', `${LANGS[lang].name} subtitles`], ['en', 'English subtitles']] as const as [side, label] (side)}
			{@const cur = side === 'src' ? srcSubs : enSubs}
			<label class="dt" for="subs-{side}">{label}</label>
			<span class="dd">
				{#if cur.kind === 'file'}
					{cur.file.name} · <button type="button" class="linkbtn" onclick={() => setSub(side, 'none')}>remove</button>
				{:else}
					<select id="subs-{side}" value={subValue(cur)} onchange={(e) => setSub(side, e.currentTarget.value)}>
						{#each textTracks as t (t.number)}<option value="t{t.number}">{trackLabel(t)}</option>{/each}
						<option value="none">{side === 'src' ? 'None: transcribe the audio' : 'None'}</option>
					</select>
					<DropZone inline accept=".srt,.ass,.ssa,.vtt" onfiles={(fs) => setSubFile(side, fs[0])}>add a file or drop it here</DropZone>
				{/if}
				{#if side === 'src' && srcSubs.kind === 'none' && open.data && !open.data.transcribe}
					<span class="error small" style="display:block">Transcribing audio is switched off for now, so subtitles in the spoken language are needed.</span>
				{:else if side === 'src' && srcSubs.kind === 'none'}
					<span class="caution small">
						<i aria-hidden="true">!</i> If no native captions are provided, we'll have to transcribe some from the audio track, which may introduce errors.</span>
				{/if}
			</span>
		{/each}
		<span class="dt">Gloss</span>
		<span class="dd">
			<label><input type="checkbox" checked={gloss} disabled={enSubs.kind === 'none'} onchange={(e) => (wantGloss = e.currentTarget.checked)} />
				Generate gloss subtitles: a very direct translation of the {LANGS[lang].name} lines{enSubs.kind === 'none' ? '' : ', in place of the English subtitles'}</label>
			{#if enSubs.kind === 'none'}
				<span class="caution small"><i aria-hidden="true">!</i> No English subtitles have been provided, so we must generate a gloss.</span>
			{/if}
		</span>
		{#if lang === 'ja'}
			<span class="dt">Readings</span>
			<span class="dd">
				<span class="checks"><Readings /></span>
				<span class="dim small" style="display:block">Furigana over the kanji, and the Japanese line again in romaji, on screen and in the subtitle file you save. You can change this later.</span>
			</span>
		{/if}
		{#if subTracks.length > textTracks.length}
			<span class="dt"></span><span class="dd dim small">{subTracks.length - textTracks.length} image subtitle track(s) (PGS/VobSub) can't be read.</span>
		{/if}
		<span class="dt"></span>
		<span class="dd">
			{#if open.data?.jobs === false}<p class="error" style="margin-top:12px">Making learnsubs is switched off for now.</p>{/if}
			<div class="notice" style="margin-top:12px">
				<h2>What will be sent</h2>
				<p>The {LANGS[lang].name} audio and the text of the subtitle tracks go to the archive's servers so the words can be timed and paired. The video itself stays on your computer.</p>
				<p>When the job finishes, the audio and the files sent are deleted. The learnsub is kept: the timings and the text of each subtitle line, locked with a key that only a copy of this video file can make. We don't keep the key.</p>
			</div>
			<div class="actions" style="margin-top:20px">
				<button class="btn" type="submit" disabled={!audio.length || open.data?.jobs === false}>Make the learnsub <span class="arr">→</span></button>
				<button class="btn alt" type="button" onclick={() => Object.assign(picked, { file: null, handle: null, fp: null })}>Choose another file</button>
			</div>
		</span>
	</form>
{:else if view === 'making'}
	<section class="section measure"><Stages stages={[extract]} /></section>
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
	.form input:not([hidden]),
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
	.caution[title] {
		cursor: help;
	}
	.checks {
		display: inline-flex;
		gap: 16px;
	}
	.form #title {
		width: min(28em, 100%);
	}
</style>
