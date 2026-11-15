<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import NewRun from './NewRun.svelte';
	import StageRail from './StageRail.svelte';
	import Inspector from './Inspector.svelte';
	import Timeline from './Timeline.svelte';
	import type { View } from './view';
	import { SERVER, listRuns, loadStage, stageKey, startRun, usd, watch, type Manifest, type RunEntry, type Selection, type Stage, type StageFile } from './bundle';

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
		view = undefined; item = null; cursor = 0;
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
			target: o.target, trLanguage: o.trLanguage, native: o.native, learning: o.learning, originals: o.originals,
			...(o.align === 'local' && { localAlign: true }), ...(o.relay && { relay: true, cap: o.capUsd }),
			...(clip && { from: clip[0] / 1000, to: clip[1] / 1000 }), ...selection.overrides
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
		{/if}
		<span class="end">
			{#if manifest}<button type="button" disabled={!!cannotAgain} title={cannotAgain ?? 'the same film, tracks and options, under the same name'} onclick={runAgain}>run again</button>{/if}
			<button type="button" aria-pressed={making} onclick={() => (making = !making)}>new run</button>
		</span>
	</header>
	<div class="errors">{#each [runsError, readError && `reading ${shown?.run}: ${readError}`, manifest?.launch?.error ?? entry?.error, againError,
		...Object.entries(unread).map(([f, e]) => `couldn’t read ${f}: ${e}`)].filter(Boolean) as e, i (i)}<p class="error">{e}</p>{/each}</div>

	<div class="body">
		<aside>
			{#if manifest}<StageRail stages={manifest.stages} {selected} onselect={(k) => { selected = k; picked = true; }} />{/if}
		</aside>
		<section class="main" class:split={!making && !!manifest}>
			{#if making}
				<NewRun onstarted={started} />
			{:else if manifest}
				<Timeline stages={loaded} variants={manifest.variants} duration={manifest.film.duration_ms} {focus}
					audio={manifest.audio && shown ? `${SERVER}/runs/${encodeURIComponent(shown.run)}/audio` : null}
					bind:view bind:selected={item} bind:cursor bind:boundaries />
				<Inspector stages={loaded} ref={item} stage={currentFile} onselect={(ref) => (item = ref)} />
			{/if}
		</section>
	</div>
</div>

<style>
	/* The debugger is a tool: the whole window, the system font, no site header or footer. */
	:global(body:has(.debugger) .site-head), :global(body:has(.debugger) .site-foot) { display: none; }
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
	.body { display: grid; grid-template-columns: 330px minmax(0, 1fr); min-height: 0; }
	aside { border-right: 1px solid var(--rule); display: flex; flex-direction: column; min-height: 0; padding: 6px 4px 0; }
	.main { overflow: auto; padding: 8px 12px; min-width: 0; }
	.main.split { display: grid; grid-template-rows: minmax(0, 1fr) minmax(120px, 32%); overflow: hidden; padding: 0; }
	.main.split > :global(.inspector) { border-top: 1px solid var(--rule); }
	.dim { color: var(--dim); font-weight: normal; }
</style>
