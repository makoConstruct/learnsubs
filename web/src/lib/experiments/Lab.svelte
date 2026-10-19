<script lang="ts">
	import { DEFAULT_THEME } from '../render/learnsub';
	import { rebuild } from '../render/timings';
	import { plan } from '../render/plan';
	import Subtitles from '../render/Subtitles.svelte';
	import { defaultTranslation, type Timings, type TranslationKind } from '../learnsub/versions';
	import { audioTracks, type AudioTrack } from '../extract/audio';
	import { DEFAULT_LIMITS, paginate, lineCount } from './pagination';
	import { DEFAULT_RENDERING, loadTimings, readExperiment, type Experiment } from './session';
	import LabVideo from './LabVideo.svelte';

	let timings = $state.raw<Timings | null>(null), inputName = $state(''), digest = $state('');
	let file = $state<File | null>(null), tracks = $state<AudioTrack[]>([]), audioTrack = $state<number | undefined>();
	let selection = $state<TranslationKind>('english'), limits = $state({ ...DEFAULT_LIMITS }), rendering = $state({ ...DEFAULT_RENDERING });
	let time = $state(0), duration = $state(0), rate = $state(1), offset = $state<number | undefined>(0), notes = $state('');
	let selectedGroup = $state(0), order = $state('height'), preview = $state('pages'), error = $state(''), loading = $state(false);
	let videoPlayer = $state<LabVideo>();
	let loadId = 0, videoId = 0;
	const theme = $derived({ ...DEFAULT_THEME, show_src: rendering.showSource, show_romaji: rendering.romaji,
		show_furigana: rendering.furigana, max_en_chars: rendering.enChars, max_src_chars: rendering.srcChars });
	const learnsub = $derived(timings ? rebuild(timings, [], selection).learnsub : null);
	const units = $derived(learnsub?.units ?? []);
	const refs = $derived(timings?.translations[selection]?.units ?? []);
	const result = $derived.by(() => {
		try {
			if ([rendering.enChars, rendering.srcChars].some(n => !Number.isInteger(n) || n < 1 || n > 500)) throw new Error('Line widths must be whole numbers from 1 to 500.');
			const pages = paginate(units, theme, limits, refs.map(u => u.src.map(w => w[0])));
			return { original: plan(units, theme), pages, error: '' };
		} catch (e) { return { original: [], pages: [], error: e instanceof Error ? e.message : String(e) }; }
	});
	const blocks = $derived(result.pages.map(p => p.block));
	const subtitleTime = $derived(time + (Number.isFinite(offset) ? offset! : 0));
	const extent = $derived(Math.max(duration, ...units.map(u => u.end - (offset || 0)), 1));
	const rows = $derived(result.original.map(b => ({ block: b, pages: result.pages.filter(p => p.groupId === b.unit.id) }))
		.sort((a, b) => order === 'height' ? b.block.height - a.block.height : order === 'duration' ? (b.block.t1 - b.block.t0) - (a.block.t1 - a.block.t0) : a.block.t0 - b.block.t0));
	const selected = $derived(result.original.find(b => b.unit.id === selectedGroup));
	const selectedPages = $derived(result.pages.filter(p => p.groupId === selectedGroup));
	const stamp = (seconds: number) => `${Math.floor(Math.max(0, seconds) / 60)}:${(Math.max(0, seconds) % 60).toFixed(2).padStart(5, '0')}`;
	const cueIds = (side: 'src' | 'en') => [...new Set(refs[selectedGroup]?.[side].map(w => w[0] + 1) ?? [])].join(', ') || 'none';
	function seek(seconds: number) {
		time = Math.max(0, Math.min(seconds, duration || extent));
		videoPlayer?.seek(time);
	}
	function inspect(id: number) {
		selectedGroup = id;
		const group = result.original.find(b => b.unit.id === id);
		if (group) seek(group.t0 - (offset || 0) + 0.001);
	}
	async function openTimings(file?: File) {
		if (!file) return;
		const id = ++loadId; loading = true; error = '';
		try {
			const bytes = await file.arrayBuffer(), parsed = loadTimings(new TextDecoder().decode(bytes));
			const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
			if (id !== loadId) return;
			timings = parsed; digest = hash; inputName = file.name; selection = defaultTranslation(parsed);
			offset = parsed.subtitleOffsetSeconds ?? 0; audioTrack = parsed.audioTrack; selectedGroup = 0; seek(0);
		} catch (e) { if (id === loadId) error = e instanceof Error ? e.message : String(e); }
		finally { if (id === loadId) loading = false; }
	}
	async function openVideo(selected?: File) {
		if (!selected) return;
		const id = ++videoId; error = ''; tracks = [];
		try {
			const found = await audioTracks(selected);
			if (id !== videoId) return;
			tracks = found; time = 0; duration = 0; file = selected;
			const preferred = timings?.audioTrack;
			audioTrack = found.some(t => t.number === preferred) ? preferred : found[0]?.number;
			if (preferred !== undefined && audioTrack !== preferred) error = 'This file lacks the audio track recorded in the timings. Check the selected language and file sync.';
		} catch (e) { if (id === videoId) error = e instanceof Error ? e.message : String(e); }
	}
	function save() {
		if (!timings || result.error || !Number.isFinite(offset)) return;
		const experiment: Experiment = { format: 'learnsubs-pagination-experiment', version: 1, algorithm: 1,
			input: { name: inputName, sha256: digest }, translation: selection, limits, rendering, offset: offset!, time, rate, audioTrack, notes };
		const url = URL.createObjectURL(new Blob([JSON.stringify(experiment, null, 2)], { type: 'application/json' }));
		const a = document.createElement('a'); a.href = url; a.download = inputName.replace(/\.json$/i, '') + '.experiment.json'; a.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	async function restore(file?: File) {
		if (!file || !timings) return;
		error = '';
		try {
			const saved = readExperiment(await file.text(), digest);
			if (!timings.translations[saved.translation]) throw new Error('Translation unavailable in this file.');
			if (saved.audioTrack !== undefined && tracks.length && !tracks.some(t => t.number === saved.audioTrack)) throw new Error('The video lacks the audio track saved in this experiment.');
			limits = saved.limits; rendering = saved.rendering; selection = saved.translation; offset = saved.offset; notes = saved.notes;
			audioTrack = saved.audioTrack; rate = saved.rate; seek(saved.time);
		} catch (e) { error = e instanceof Error ? e.message : String(e); }
	}
</script>

<main>
	<header>
		<p class="kicker">LEARNSUBS / LOCAL EXPERIMENT</p>
		<h1>Subtitle pagination lab</h1>
		<p class="intro">Compare display pages while keeping the original word timings and semantic links.</p>
		<p class="dim">Files stay in this browser. No API key, upload, or library changes. Video is optional.</p>
	</header>
	<section class="files" aria-label="Local files">
		<label>Timings file <input type="file" accept=".json,application/json" onchange={e => openTimings(e.currentTarget.files?.[0])} /></label>
		<label>Video file <input type="file" accept="video/*,.mkv,.mp4,.webm" onchange={e => openVideo(e.currentTarget.files?.[0])} /></label>
	</section>
	{#if loading}<p role="status">Reading timings…</p>{/if}
	{#if error || result.error}<p role="alert" class="error">{error || result.error}</p>{/if}
	{#if !timings}
		<p class="measure">Open a full <strong>Backup for Learnsubs</strong> (.timings.json) downloaded from the player. The lab needs the subtitle text as well as timings. Then open the matching local video, or scrub the subtitle preview by itself.</p>
	{:else}
		<div class="workspace">
			<aside aria-label="Experiment controls">
				<h2>Page targets</h2>
				<label>Duration target (seconds) <input type="number" min="0.5" step="0.5" bind:value={limits.maxSeconds} /></label>
				<label>Height target (% of picture) <input type="number" min="1" max="100" step="1" value={limits.maxHeight / 7.2} oninput={e => limits.maxHeight = e.currentTarget.valueAsNumber * 7.2} /></label>
				<label>Line target <input type="number" min="1" step="1" bind:value={limits.maxLines} /></label>
				<label>Boundary preference <select bind:value={limits.boundary}><option value="natural">Cue, punctuation or speech gap</option><option value="word">Latest fitting word boundary</option></select></label>
				<p class="dim small">Targets can be exceeded when there is no safe split. Reducing line width can make a page taller.</p>
				<h2>Rendering</h2>
				<label>Translation <select bind:value={selection} onchange={() => selectedGroup = 0}>{#each Object.keys(timings.translations) as kind}<option value={kind}>{kind === 'gloss' ? 'Gloss' : 'English'}</option>{/each}</select></label>
				<label>English / romaji characters per line <input type="number" min="1" max="500" bind:value={rendering.enChars} /></label>
				<label>Source characters per line <input type="number" min="1" max="500" bind:value={rendering.srcChars} /></label>
				<label class="check"><input type="checkbox" bind:checked={rendering.showSource} /> Source words</label>
				<label class="check"><input type="checkbox" bind:checked={rendering.romaji} /> Romaji, when available</label>
				<label class="check"><input type="checkbox" bind:checked={rendering.furigana} /> Furigana, when available</label>
				<button class="btn alt small" onclick={() => { limits = { ...DEFAULT_LIMITS }; rendering = { ...DEFAULT_RENDERING }; }}>Reset targets and rendering</button>
			</aside>
			<section class="preview" aria-label="Preview and comparison">
				<div class="actions preview-controls">
					<label>Preview <select bind:value={preview}><option value="pages">Experimental pages</option><option value="original">Original groups</option></select></label>
					<label>File sync (seconds) <input type="number" step="0.05" bind:value={offset} /></label>
					{#if tracks.length}<label>Audio track <select bind:value={audioTrack}>{#each tracks as t}<option value={t.number}>{t.number}: {t.language || 'unknown'} · {t.codec}</option>{/each}</select></label>{/if}
				</div>
				{#if file}
					<LabVideo bind:this={videoPlayer} {file} {audioTrack} bind:time bind:duration bind:rate><Subtitles blocks={preview === 'pages' ? blocks : result.original} time={subtitleTime} {theme} /></LabVideo>
				{:else}<div class="picture" data-testid="video-preview"><Subtitles blocks={preview === 'pages' ? blocks : result.original} time={subtitleTime} {theme} /></div>{/if}
				<div class="scrubber">
					<label>Playback position <input type="range" min="0" max={extent} step="0.01" value={time} oninput={e => seek(e.currentTarget.valueAsNumber)} /></label>
					<label>Time (seconds) <input type="number" min="0" step="0.1" value={time.toFixed(2)} onchange={e => { if (Number.isFinite(e.currentTarget.valueAsNumber)) seek(e.currentTarget.valueAsNumber); }} /></label>
				</div>
				<p class="dim mono small">Video {stamp(time)} · subtitle {stamp(subtitleTime)} · positive file sync shows subtitles earlier.</p>
				<div class="comparison">
					<div><h3>Original · same moment</h3><div class="picture" data-testid="original-comparison"><Subtitles blocks={result.original} time={subtitleTime} {theme} /></div></div>
					<div><h3>Experiment · same moment</h3><div class="picture"><Subtitles {blocks} time={subtitleTime} {theme} /></div></div>
				</div>
			</section>
		</div>
		<section class="diagnostics">
			<h2>Groups and pages</h2>
			<p data-testid="summary">{result.original.length} {result.original.length === 1 ? 'group' : 'groups'} → {result.pages.length} pages · {result.pages.filter(p => p.warnings.length).length} pages flagged · {result.pages.filter(p => p.repeatedTranslationWords).length} pages with repeated translation words</p>
			<p class="measure dim small">A group is the stored semantic context. Pages change only which words are visible. English words linked across a split appear on both pages; their highlighting still uses the complete group. Heights use the renderer’s 720-pixel reference canvas and exclude stacking between simultaneous groups.</p>
			<div class="diagnostic-grid">
				<div>
					<label>Sort groups <select bind:value={order}><option value="height">Tallest first</option><option value="duration">Longest first</option><option value="time">Timeline order</option></select></label>
					<!-- svelte-ignore a11y_no_noninteractive_tabindex Keyboard users must be able to scroll the group list. -->
					<div class="table-scroll" tabindex="0" role="region" aria-label="Subtitle groups">
						<table><thead><tr><th>Group / start</th><th>Seconds</th><th>Height</th><th>Pages</th></tr></thead><tbody>
							{#each rows as row (row.block.unit.id)}<tr class:chosen={selectedGroup === row.block.unit.id}>
								<td><button class="linkbtn" aria-label={`Inspect group ${row.block.unit.id + 1}`} onclick={() => inspect(row.block.unit.id)}>{row.block.unit.id + 1} · {stamp(row.block.t0)}</button></td>
								<td>{(row.block.t1 - row.block.t0).toFixed(1)}</td><td>{(row.block.height / 7.2).toFixed(0)}%</td><td>{row.pages.length}</td>
							</tr>{/each}
						</tbody></table>
					</div>
				</div>
				{#if selected}<div data-testid="group-details">
					<h3>Group {selectedGroup + 1} · {stamp(selected.t0)}–{stamp(selected.t1)}</h3>
					<p class="small">Source cues: {cueIds('src')}<br />Translation cues: {cueIds('en')}</p>
					<p class="source-text">{selected.unit.src_words.map(w => w.surface).join(' ')}</p>
					<p>{selected.unit.en_words.map(w => w.surface).join(' ')}</p>
					<p class="dim small">Cue numbers are 1-based. The exported file does not record whether overlap grouping or a later semantic merge joined them.</p>
					<ol class="pages">{#each selectedPages as p, i}<li>
						<button class="linkbtn" aria-label={`Go to page ${i + 1}`} onclick={() => seek(p.block.t0 - (offset || 0))}>{stamp(p.block.t0)}–{stamp(p.block.t1)}</button>
						<span>{lineCount(p.block)} lines · {(p.block.height / 7.2).toFixed(0)}% height · {p.ending}</span>
						{#if p.repeatedTranslationWords}<span>{p.repeatedTranslationWords} translation words also shown on another page</span>{/if}
						{#if p.warnings.length}<span class="error">{p.warnings.join(' · ')}</span>{/if}
					</li>{/each}</ol>
				</div>{/if}
			</div>
		</section>
		<section class="save">
			<h2>Keep this experiment</h2>
			<label>Notes <textarea rows="3" bind:value={notes} placeholder="What changed? Which scene worked better?"></textarea></label>
			<div class="actions"><button class="btn" disabled={loading || !!result.error || !Number.isFinite(offset)} onclick={save}>Save experiment</button>
				<label>Load experiment <input type="file" accept=".json,application/json" onchange={e => restore(e.currentTarget.files?.[0])} /></label></div>
			<p class="dim small">Saves targets, rendering, translation, audio track, speed, file sync, position and notes, tied to this timings file by SHA-256. Reopen the same timings and video, then load the experiment. Subtitle contents and video are not included.</p>
		</section>
	{/if}
</main>

<style>
	main { max-width: 1440px; margin: auto; padding: 32px 24px 64px; }
	header { margin-bottom: 28px; }
	h1 { font-size: clamp(28px, 4vw, 46px); }
	.files { display: flex; flex-wrap: wrap; gap: 24px; padding-block: 20px; border-block: 3px solid var(--rule); margin-bottom: 28px; }
	label { display: flex; flex-direction: column; gap: 5px; font-size: 14px; min-width: 0; }
	input, select, textarea { font: inherit; color: var(--ink); background: var(--bg); max-width: 100%; border: 2px solid var(--rule); padding: 6px; border-radius: 0; }
	input[type=file] { border: 0; padding: 0; }
	.workspace { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 32px; }
	aside { display: flex; flex-direction: column; gap: 12px; }
	aside h2:not(:first-child) { margin-top: 16px; }
	aside h2 { margin-bottom: 0; }
	.check { flex-direction: row; align-items: center; }
	.preview-controls { margin-bottom: 14px; align-items: end; }
	.preview-controls input { width: 110px; }
	.preview-controls select { max-width: 240px; }
	.picture { position: relative; container-type: size; aspect-ratio: 16 / 9; background: #111; }
	.scrubber { display: grid; grid-template-columns: minmax(0, 1fr) 110px; gap: 16px; margin-block: 12px; }
	.scrubber input[type=range] { width: 100%; padding: 0; }
	.comparison { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 24px; }
	.comparison > div { min-width: 0; }
	.diagnostics, .save { margin-top: 40px; padding-top: 24px; border-top: 3px solid var(--rule); }
	.diagnostic-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 32px; }
	.table-scroll { margin-top: 12px; max-height: 480px; overflow: auto; }
	table { width: 100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
	th { position: sticky; top: 0; background: var(--bg); text-align: left; }
	td, th { padding: 10px 6px; border-bottom: 3px solid var(--soft); }
	.chosen { background: var(--soft); }
	.source-text { font-family: var(--jp); }
	.pages { padding-left: 22px; max-height: 360px; overflow: auto; }
	.pages li { margin-block: 12px; }
	.pages span { display: block; font-size: 13px; color: var(--dim); }
	.error, .pages span.error { color: var(--warn); }
	.save { max-width: 800px; }
	.save .actions { margin-block: 16px; }
	@media (max-width: 900px) { .workspace { grid-template-columns: 1fr; } aside { display: grid; grid-template-columns: 1fr 1fr; } aside h2, aside p { grid-column: 1 / -1; } }
	@media (max-width: 600px) { main { padding: 20px 16px; } .diagnostic-grid, .comparison { grid-template-columns: 1fr; } aside { grid-template-columns: 1fr; } }
</style>
