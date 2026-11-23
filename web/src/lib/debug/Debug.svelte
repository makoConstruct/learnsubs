<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import NewRun from './NewRun.svelte';
	import StageRail from './StageRail.svelte';
	import Inspector from './Inspector.svelte';
	import Timeline from './Timeline.svelte';
	import Matching from './Matching.svelte';
	import Pages from './Pages.svelte';
	import Compare from './Compare.svelte';
	import { DISAGREEMENTS, MINOR, compareLineOf } from './compare';
	import type { View } from './view';
	import { matchingById, matchingFor, translationOf, type triedTrack, type PagesAnswer } from './matching';
	import { SERVER, listRuns, loadStage, resolve, stageKey, startRun, usd, watch, type Manifest, type RunEntry, type Selection, type Stage, type StageFile } from './bundle';

	// The learnsub debugger (only under `npm run debug`): the runs `python -m learnsubs.debug serve` keeps, one run's
	// stages and their files, and a form for a new run. It owns the run shown, its stage files and the selection.
	let runs = $state<RunEntry[]>([]), runsError = $state('');
	// The run shown; `k` starts its watch again when the same run is started again.
	let shown = $state<{ run: string; k: number } | null>(null);
	let manifest = $state<Manifest | null>(null), files = $state.raw<Record<string, StageFile>>({}), readError = $state('');
	let selected = $state<string | null>(null), making = $state(false);
	// Stage files that couldn't be read, by file: said under the header. `picked`: the user chose (or cleared) the
	// selected stage, so a failed or active one is no longer selected for them.
	let unread = $state<Record<string, string>>({}), picked = false;
	// The timeline's: what part of the run it shows, the selected item's reference, the cursor (ms) and its boundary lanes.
	let view = $state.raw<View>(), item = $state<string | null>(null), cursor = $state(0), boundaries = $state(true);
	let timeline = $state<ReturnType<typeof Timeline>>();
	// Under the timeline, a panel of tabs: the selected item, its merged unit's word matching, that unit's pages, and in a
	// run whose sources were compared the source bench. `unit`: the matching shown; `tried`: a translation's pages made
	// again with other limits (a lane on the timeline); `line`: the subtitle line the bench shows.
	let tab = $state<'item' | 'matching' | 'pages' | 'compare'>('item'), unit = $state<string | null>(null), line = $state<number | null>(null);
	let tried = $state.raw<{ prefix: string; track: ReturnType<typeof triedTrack>; answer: PagesAnswer } | null>(null);

	const entry = $derived(runs.find((r) => r.run === manifest?.run));
	const spent = $derived(manifest ? manifest.stages.reduce((sum, s) => sum + s.usd, 0) : 0);

	async function refreshRuns() {
		try { runs = await listRuns(); runsError = ''; } catch (e) { runsError = `the debugger's server doesn't answer (${e instanceof Error ? e.message : e}): npm run debug starts it`; }
	}
	function show(run: string) {
		shown = { run, k: (shown?.k ?? 0) + 1 };
		making = false;
		const url = new URL(page.url.href);
		url.searchParams.set('run', run);
		void goto(url, { shallow: true, replace: true });
	}

	onMount(() => {
		// The server may still be starting: ask until it answers.
		let timer: ReturnType<typeof setTimeout>, gone = false;
		const first = async () => {
			await refreshRuns();
			if (gone) return;
			if (runsError) return void (timer = setTimeout(first, 1000));
			const asked = page.url.searchParams.get('run');
			if (asked) show(asked);
			else if (runs[0]) show(runs[0].run);
			else making = true;
		};
		void first();
		return () => { gone = true; clearTimeout(timer); };
	});

	// The shown run's manifest, read again each second while it runs, and the stage files that changed with it: all of
	// them for a new bundle, else those whose entry changed or that are still being written.
	$effect(() => {
		if (!shown) return;
		const run = shown.run, abort = new AbortController();
		manifest = null; files = {}; unread = {}; selected = null; picked = false; readError = '';
		view = undefined; item = null; cursor = 0; unit = null; tried = null; tab = 'item'; line = null;
		const changed = (before: Manifest | null, s: Stage) =>
			JSON.stringify(before?.stages.find((b) => stageKey(b) === stageKey(s))) !== JSON.stringify(s);
		const stop = watch(run, async (m) => {
			const before = manifest, same = before?.n === m.n;
			const want = m.stages.filter((s) => s.file && (!same || !(s.file in files) || s.state === 'active' || changed(before, s)));
			const read = await Promise.all(want.map((s) => loadStage(run, m.n, s.file!, abort.signal)
				.then((f) => ({ file: s.file!, f }), (e: unknown) => ({ file: s.file!, error: e instanceof Error ? e.message : String(e) }))));
			if (abort.signal.aborted) return;
			const named = (f: string) => m.stages.some((s) => s.file === f);
			const kept = same ? Object.fromEntries(Object.entries(files).filter(([f]) => named(f))) : {};
			files = { ...kept, ...Object.fromEntries(read.flatMap((r) => ('f' in r ? [[r.file, r.f]] : []))) };
			unread = Object.fromEntries([...Object.entries(same ? unread : {}).filter(([f]) => named(f) && !(f in files)),
				...read.flatMap((r) => ('error' in r ? [[r.file, r.error]] : []))]);
			manifest = m; readError = '';
			if (before?.state !== m.state && m.state !== 'running') void refreshRuns();
			// A failed stage first, else the one going, until the user picks one.
			if (!picked) selected = [...m.stages.filter((s) => s.state === 'failed'), ...m.stages.filter((s) => s.state === 'active')].map(stageKey)[0] ?? selected;
		}, (e) => { readError = e instanceof Error ? e.message : String(e); });
		return () => { stop(); abort.abort(); };
	});

	// The run again, under its name: its film, the tracks it chose and the decisions it was given (the select stage's
	// `chosen` and `overrides`), and the options it recorded (the server keeps inputs and paid answers). A run with no
	// recorded choice isn't run again: the site might choose other tracks.
	let againError = $state('');
	const selectFile = $derived(manifest?.stages.find((s) => s.id === 'select')?.file ?? null);
	const selection = $derived(selectFile ? (files[selectFile]?.data as Selection | undefined) : undefined);
	const cannotAgain = $derived(!manifest ? 'no run' : !manifest.film.path ? 'the run records no film'
		: manifest.state === 'running' ? 'the run is going'
		: !selectFile ? 'this run records no choice of tracks (it was made before the launcher): start it as a new run'
		: !selection?.chosen ? 'its choice of tracks hasn’t been read' : null);
	async function runAgain() {
		if (!manifest || !selection || cannotAgain) return;
		const o = manifest.options, clip = manifest.film.clip, { chosen } = selection;
		const body: Record<string, unknown> = Object.fromEntries(Object.entries({
			target: o.target, targetRegion: o.targetRegion, trLanguage: o.trLanguage, native: o.native, learning: o.learning, originals: o.originals, stated: o.stated, madeIn: o.madeIn,
			...(o.align === 'local' && { localAlign: true }), ...(o.relay && { relay: true, cap: o.capUsd }),
			...(clip && { from: clip[0] / 1000, to: clip[1] / 1000 }), hybrid: o.hybrid, ...selection.overrides
		}).filter(([, v]) => v !== null && v !== undefined));
		Object.assign(body, { film: manifest.film.path, run: manifest.run, audioTrack: chosen.audioTrack, srcSubs: chosen.srcSubs,
			trSubs: chosen.trSubs, source: chosen.source });
		againError = '';
		try { show((await startRun(body)).run); void refreshRuns(); } catch (e) { againError = e instanceof Error ? e.message : String(e); }
	}
	const started = (run: string) => { show(run); void refreshRuns(); };
	const current = $derived(manifest?.stages.find((s) => stageKey(s) === selected));
	const currentFile = $derived(current?.file ? files[current.file] : undefined);
	const loaded = $derived(manifest ? manifest.stages.flatMap((s) => (s.file && files[s.file] ? [files[s.file]] : [])) : []);
	const focus = $derived(selected ? { key: selected, tracks: currentFile?.tracks.map((t) => t.id) ?? [] } : null);
	// The stage files with the tried pages as one more, on the timeline in their translation's group.
	const withTried = $derived.by(() => {
		if (!tried) return loaded;
		const prefix = tried.prefix, cut = prefix.lastIndexOf('.');
		return [...loaded, { stage: 'pages (tried)', variant: prefix.slice(0, cut), translation: prefix.slice(cut + 1) as StageFile['translation'],
			tracks: [tried.track], matchings: [], data: {} }];
	});
	const matching = $derived(unit ? matchingById(loaded, unit) : undefined);
	const compared = $derived(manifest?.stages.some((s) => s.id === 'compare' && s.state === 'done' && s.file && files[s.file]) ?? false);

	// An item selected (on the timeline, or in a panel): a disagreement opens the source bench at its line; while the
	// bench is open a source's word or line stays in it (at the line it is compared with, if any); a page opens its
	// unit's pages, a unit, a merged unit or a word its merged unit's matching (a source word in both translations'
	// units: the one shown, if it is one), anything else the item.
	$effect(() => {
		const ref = item;
		untrack(() => {
			if (!ref) return;
			const bench = ['subtitles.src.', 'transcript.src.', 'hybrid.src.'].some((p) => ref.startsWith(p));
			if (compared && ([DISAGREEMENTS, MINOR].some((t) => ref.startsWith(t + '/')) || (tab === 'compare' && bench))) {
				// A word heard outside every line has no line: the bench says so in place of the line it showed.
				const at = compareLineOf(loaded, ref);
				tab = 'compare';
				if (at !== undefined) line = at;
				return;
			}
			const found = matchingFor(withTried, ref, unit ? translationOf(unit) : null);
			if (found) { unit = found.matching.id; tab = found.page ? 'pages' : 'matching'; } else tab = 'item';
		});
	});
	/** A word, unit or page chosen in a panel: selected on the timeline, the cursor at its start (to be heard). */
	function pick(ref: string) {
		item = ref;
		const found = resolve(withTried, ref);
		if (found) cursor = found.t0;
	}

	// The panel's height, dragged at its top edge and kept: 45% of the window until then.
	const SPLIT_KEY = 'learnsubs.debug.panel', RAIL_KEY = 'learnsubs.debug.stages';
	let panel = $state(340), mainEl = $state<HTMLElement>();
	// The stages (their times, spend, logs and checks) are the run's record, not what is being looked at: behind a
	// button of the header that says how they stand, shown when the user opens them (kept), and for a run that is
	// going or has a stage that failed.
	let rail = $state<boolean | null>(null);
	onMount(() => {
		panel = Math.round(Math.max(260, window.innerHeight * 0.45));
		try {
			const kept = Number(localStorage.getItem(SPLIT_KEY)); if (kept > 0) panel = kept;
			const open = localStorage.getItem(RAIL_KEY); if (open !== null) rail = open === '1';
		} catch { /* none kept */ }
	});
	const counted = $derived.by(() => {
		const ran = (manifest?.stages ?? []).filter((s) => s.state !== 'skipped');
		return { failed: ran.filter((s) => s.state === 'failed'), going: ran.find((s) => s.state === 'active'), done: ran.filter((s) => s.state === 'done').length, of: ran.length };
	});
	const railOpen = $derived(rail ?? (counted.failed.length > 0 || manifest?.state === 'running'));
	function toggleRail() {
		rail = !railOpen;
		try { localStorage.setItem(RAIL_KEY, rail ? '1' : '0'); } catch { /* not kept */ }
	}
	function resize(e: PointerEvent) {
		if (e.button !== 0 || !mainEl) return;
		const handle = e.currentTarget as HTMLElement, bottom = mainEl.getBoundingClientRect().bottom, most = mainEl.clientHeight - 120;
		handle.setPointerCapture(e.pointerId);
		const move = (m: PointerEvent) => { panel = Math.round(Math.max(80, Math.min(most, bottom - m.clientY))); };
		const done = () => {
			handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', done); handle.removeEventListener('pointercancel', done);
			try { localStorage.setItem(SPLIT_KEY, String(panel)); } catch { /* not kept */ }
		};
		handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', done); handle.addEventListener('pointercancel', done);
	}
</script>

<div class="debugger">
	<header>
		<select aria-label="run" value={shown?.run ?? ''} onchange={(e) => show(e.currentTarget.value)}>
			{#if !shown}<option value="">runs</option>{/if}
			{#if shown && !runs.some((r) => r.run === shown?.run)}<option value={shown.run}>{shown.run}</option>{/if}
			{#each runs as r (r.run)}<option value={r.run}>{r.run} · {r.state}</option>{/each}
		</select>
		{#if manifest}
			{@const m = manifest}
			<span title={m.film.path ?? ''}>{m.film.path?.split('/').at(-1) ?? 'no film'}{#if m.film.clip} · {m.film.clip[0] / 1000}–{m.film.clip[1] / 1000} s{/if}</span>
			<b>{m.options.lang ?? '?'} → {m.options.target ?? '?'}</b>
			{#if m.options.trLanguage && m.options.trLanguage !== m.options.target}<span>tr {m.options.trLanguage}</span>{/if}
			<span>{m.options.source}</span>
			<code title={m.git.commit ?? ''}>{m.git.commit?.slice(0, 7) ?? 'no commit'}{m.git.dirty ? ' (dirty)' : ''}</code>
			<span>{usd(spent)}</span>
			{#if m.options.relay}<span title={m.options.expires ? `grant expires ${m.options.expires}` : ''}>relayed, cap ${m.options.capUsd ?? '?'}</span>{/if}
			<span class="state {m.state}">job {m.n} {m.state}</span>
			<button type="button" class="stagesToggle" class:failed={counted.failed.length > 0} aria-pressed={railOpen} onclick={toggleRail}
				title="the run's stages: their times, spend, logs and checks">stages
				{#if counted.failed.length}✗ {counted.failed[0].id} failed{:else if counted.going}● {counted.going.id}{:else}✓ {counted.done}/{counted.of}{/if}</button>
		{/if}
		<span class="end">
			{#if manifest}<button type="button" disabled={!!cannotAgain} title={cannotAgain ?? 'the same film, tracks and options, under the same name'} onclick={runAgain}>run again</button>{/if}
			<button type="button" aria-pressed={making} onclick={() => (making = !making)}>new run</button>
		</span>
	</header>
	<div class="errors">{#each [runsError, readError && `reading ${shown?.run}: ${readError}`, manifest?.launch?.error ?? entry?.error, againError,
		...Object.entries(unread).map(([f, e]) => `couldn’t read ${f}: ${e}`)].filter(Boolean) as e, i (i)}<p class="error">{e}</p>{/each}</div>

	<div class="body" class:rail={railOpen && !!manifest}>
		{#if railOpen && manifest}
			<aside>
				<StageRail stages={manifest.stages} {selected} data={currentFile?.data} onselect={(k) => { selected = k; picked = true; }} />
			</aside>
		{/if}
		<section class="main" class:split={!making && !!manifest} bind:this={mainEl} style:--panel="{panel}px">
			{#if making}
				<NewRun onstarted={started} />
			{:else if manifest}
				<Timeline stages={withTried} variants={manifest.variants} duration={manifest.film.duration_ms} {focus}
					audio={manifest.audio && shown ? `${SERVER}/runs/${encodeURIComponent(shown.run)}/audio` : null}
					bind:view bind:selected={item} bind:cursor bind:boundaries bind:this={timeline} />
				<div class="handle" role="separator" aria-orientation="horizontal" aria-label="panel height" onpointerdown={resize}></div>
				<div class="panel">
					<div class="tabs" role="tablist">
						{#each [['item', 'item'], ['matching', 'matching'], ['pages', 'pages'], ...(compared ? [['compare', 'compare']] : [])] as [k, name] (k)}
							<button type="button" role="tab" aria-selected={tab === k} disabled={(k === 'matching' || k === 'pages') && !matching} onclick={() => (tab = k as typeof tab)}>{name}</button>
						{/each}
						{#if matching && (tab === 'matching' || tab === 'pages')}<span class="dim">{matching.id}</span>{/if}
					</div>
					{#if tab === 'compare' && compared}
						<Compare stages={loaded} selected={item} bind:line onpick={pick} onplay={(ms) => timeline?.playFrom(ms)} />
					{:else if tab === 'matching' && matching}
						<Matching stages={loaded} {matching} selected={item} onpick={pick} />
					{:else if tab === 'pages' && matching && shown}
						<Pages run={shown.run} n={manifest.n} stages={withTried} {matching} page={item} bind:tried onpick={pick} />
					{:else}
						<Inspector stages={withTried} ref={item} stage={currentFile} onselect={pick} />
					{/if}
				</div>
			{/if}
		</section>
	</div>
</div>

<style>
	/* The debugger is a tool: the whole window, the system font, no site header or footer. */
	:global(body:has(.debugger) .head-reach), :global(body:has(.debugger) .site-head), :global(body:has(.debugger) .site-foot) { display: none; }
	:global(main.wrap:has(.debugger)) { max-width: none; padding: 0; }
	.debugger {
		--ok: #2e7d32; --going: #1f5fbf;
		display: grid; grid-template-rows: auto auto 1fr; height: 100dvh; font: 13px/1.4 system-ui, sans-serif;
	}
	@media (prefers-color-scheme: dark) { :global(:root:not([data-theme='light'])) .debugger { --ok: #7bc47f; --going: #8fb0ff; } }
	:global(:root[data-theme='dark']) .debugger { --ok: #7bc47f; --going: #8fb0ff; }
	header { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; padding: 6px 10px; border-bottom: 1px solid var(--rule); }
	header select, header button { font: inherit; }
	header select { max-width: 280px; }
	header > span:not(.end) { max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.end { margin-left: auto; display: flex; gap: 6px; }
	.state.running { color: var(--going); }
	.state.failed, .error { color: var(--warn); }
	.error { margin: 0; padding: 2px 10px; white-space: pre-wrap; overflow-wrap: anywhere; }
	.body { display: grid; grid-template-columns: minmax(0, 1fr); min-height: 0; }
	.body.rail { grid-template-columns: 300px minmax(0, 1fr); }
	.stagesToggle { color: var(--dim); background: none; border: 1px solid var(--rule); border-radius: 3px; padding: 0 8px; cursor: pointer; }
	.stagesToggle[aria-pressed='true'] { color: var(--ink); background: var(--soft); }
	.stagesToggle.failed { color: var(--warn); }
	aside { border-right: 1px solid var(--rule); display: flex; flex-direction: column; min-height: 0; padding: 6px 4px 0; }
	.main { overflow: auto; padding: 8px 12px; min-width: 0; }
	.main.split { display: grid; grid-template-rows: minmax(120px, 1fr) 5px min(var(--panel), max(120px, 100% - 240px)); grid-template-columns: minmax(0, 1fr); overflow: hidden; padding: 0; }
	.handle { cursor: row-resize; border-top: 1px solid var(--rule); background: var(--bg); touch-action: none; }
	.handle:hover { background: var(--soft); }
	.panel { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; }
	.tabs { display: flex; align-items: center; gap: 2px; padding: 2px 10px 0; border-bottom: 1px solid var(--rule); }
	.tabs button { font: inherit; padding: 2px 10px; border: 1px solid transparent; border-bottom: 0; background: none; color: var(--dim); cursor: pointer; }
	.tabs button[aria-selected='true'] { color: var(--ink); border-color: var(--rule); background: var(--bg); margin-bottom: -1px; }
	.tabs button:disabled { opacity: 0.4; cursor: default; }
	.tabs .dim { margin-left: 10px; font-size: 12px; }
	.dim { color: var(--dim); font-weight: normal; }
</style>
