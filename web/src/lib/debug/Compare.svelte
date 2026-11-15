<script lang="ts">
	import { resolve, type StageFile } from './bundle';
	import { compareLineOf, dtColour, filterLines, lineRows, sortLines, summaryOf, type SortKey } from './compare';
	import CompareLine from './CompareLine.svelte';
	import { clock } from './view';

	// The source bench: the compare stage's summary (the disagreements first, then what isn't one: equal, spelling and
	// sounds, the notes, and the strict count), its subtitle lines as a table (sorted by any column, filtered to those
	// with a disagreement, with spelling or a sound, or whose equal words are far apart) and the selected line's compare
	// matching. Choosing a
	// line selects it on the timeline (onpick, with its subtitles.src.lines reference). A word heard outside every line,
	// selected, is said above the table with a way to hear it (onplay: the audio from a time, ms).
	let { stages, selected = null, line = $bindable(null), onpick, onplay }: {
		stages: StageFile[]; selected?: string | null; line?: number | null; onpick: (ref: string) => void; onplay: (ms: number) => void;
	} = $props();
	const outside = $derived(selected && compareLineOf(stages, selected) === null ? resolve(stages, selected) : undefined);

	const summary = $derived(summaryOf(stages));
	const rows = $derived(lineRows(stages));
	let sort = $state<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 't0', dir: 'asc' });
	let disagreeing = $state(false), minor = $state(false), farApart = $state(false), apart = $state<number | null>(300);
	const shown = $derived(sortLines(filterLines(rows, { disagreeing, minor, apart: farApart ? (apart ?? 0) : null }), sort.key, sort.dir));
	const current = $derived(rows.find((r) => r.line === line));
	const matching = $derived(current?.matching ? stages.flatMap((s) => s.matchings).find((m) => m.id === current.matching) : undefined);

	const COLUMNS: { key: SortKey; name: string; title: string }[] = [
		{ key: 't0', name: 'time', title: 'the line’s start, as shown' },
		{ key: 'text', name: 'text', title: 'the subtitle line' },
		{ key: 'heard_frac', name: 'heard', title: 'the share of the line’s key characters matched in sequence with the transcript (chance baseline above 0)' },
		{ key: 'equal', name: '=', title: 'equal pairs: one word, or a run of words cut differently' },
		{ key: 'different', name: '≠', title: 'pairs of different words, homophones among them' },
		{ key: 'only-written', name: 'w', title: 'words only written' },
		{ key: 'only-heard', name: 'h', title: 'words only heard, counted with this line' },
		{ key: 'spelling', name: '≈', title: 'spelling: the same word with a vowel held or cut, or a small っ or ー (not a disagreement)' },
		{ key: 'sound', name: 'snd', title: 'vocal sounds (cries, laughs, grunts) on one side, or spelled differently on both (not a disagreement)' },
		{ key: 'dt_ms', name: 'dt ms', title: 'the median dt (transcript start − subtitle start, ms) of the line’s equal pairs, as the bundle computed it (compare.py, from the sources’ seconds)' },
		{ key: 'maxDt', name: '|dt| max', title: 'the widest |dt| of the line’s equal pairs (ms), from the word items’ starts (it can differ by 1 ms from the bundle’s rounding)' }
	];
	const order = (key: SortKey) => (sort = { key, dir: sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc' });
	const choose = (n: number) => { line = n; onpick(`subtitles.src.lines/${n}`); };
	const signed = (dt: number | null) => (dt === null ? '—' : `${dt > 0 ? '+' : ''}${dt}`);
	const frac = (v: number | null) => (v === null ? '—' : v.toFixed(2));

	// The chosen line kept in sight in the table.
	let table = $state<HTMLElement>();
	$effect(() => { if (line !== null) table?.querySelector(`[data-line="${line}"]`)?.scrollIntoView({ block: 'nearest' }); });
</script>

<div class="compare">
	{#if summary}
		{@const s = summary}
		<p class="summary">
			<span class="loud" title="pairs of other words, paired by time where the two differ: a homophone (the same sound, other words) among them{s.notes ? ` (${s.notes.homophone})` : ''}">different <b>{s.different}</b></span>
			<span class="loud" title="subtitle words with no transcript word">only written <b>{s['only-written']}</b></span>
			<span class="loud" title="transcript words with no subtitle word, wherever they were heard">only heard <b>{s['only-heard']}</b></span>
			<span class="quiet" title="the same word, or a run of words cut differently ({s.notes?.split ?? 0} pairs), written alike or in another script ({s.notes?.script ?? 0} pairs)">equal <b>{s.equal}</b></span>
			{#if s.spelling !== undefined}<span class="quiet" title="the same word with a vowel held or cut, or a small っ or ー: not a disagreement">spelling <b>{s.spelling}</b></span>{/if}
			{#if s.sound !== undefined}<span class="quiet" title="vocal sounds (cries, laughs, grunts) on one side only, or spelled differently on both: not a disagreement">sound <b>{s.sound}</b></span>{/if}
			{#if s.strict}<span class="dim" title="the four kinds as words keyed by their surfaces and paired in order would count them, before spelling, sounds, numerals, width, splits and readings were told apart">strict = {s.strict.equal} ≠ {s.strict.different} w {s.strict['only-written']} h {s.strict['only-heard']}</span>{/if}
			<span title="of the pairs with no subtitle word, those heard too far from every subtitle line to be counted with one">heard outside every line <b>{s.only_heard_outside}</b></span>
			<span title="the share of the subtitle lines' key characters matched in sequence with the transcript's: all of an equal word's, and within a stretch that differs the characters a character-level match finds. Unrelated text in the same script also shares characters in order, so this has a chance baseline above 0, highest on short lines.">heard <b>{frac(s.heard_frac)}</b></span>
			<span title="the median and 90th percentile of |transcript start − subtitle start| over the equal pairs">|dt| median <b>{s.dt_abs_median_ms ?? '—'}</b> p90 <b>{s.dt_abs_p90_ms ?? '—'}</b> ms</span>
			<span class="dim">{s.written} written, {s.heard} heard words</span>
		</p>
	{/if}
	{#if outside}
		<p class="outside">heard outside every line: <b>{outside.text || outside.attrs.heard}</b> <span class="dim">{clock(outside.t0, 1)}</span>
			<button type="button" onclick={() => onplay(outside.t0)}>▶ play from here</button></p>
	{/if}
	<div class="body">
		<div class="lines">
			<div class="filters">
				<label><input type="checkbox" bind:checked={disagreeing} /> with a disagreement</label>
				<label class="quiet"><input type="checkbox" bind:checked={minor} /> with spelling or a sound</label>
				<label><input type="checkbox" bind:checked={farApart} /> equal words more than <input type="number" min="0" step="50" bind:value={apart} aria-label="ms apart" /> ms apart</label>
				<span class="dim">{shown.length} of {rows.length} lines</span>
			</div>
			<div class="scroll" bind:this={table}>
				<table>
					<thead><tr>{#each COLUMNS as c (c.key)}<th class:num={c.key !== 'text'} title={c.title} aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
						<button type="button" onclick={() => order(c.key)}>{c.name}{sort.key === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button></th>{/each}</tr></thead>
					<tbody>
						{#each shown as r (r.line)}
							<tr data-line={r.line} class:on={r.line === line} class:none={!r.matching} onclick={() => choose(r.line)} title={r.matching ? `line ${r.line}` : `line ${r.line}: no word to compare`}>
								<td class="num">{clock(r.t0)}</td><td class="text">{r.text}</td><td class="num">{frac(r.heard_frac)}</td>
								<td class="num">{r.equal}</td><td class="num" class:bad={r.different}>{r.different}</td><td class="num" class:bad={r['only-written']}>{r['only-written']}</td>
								<td class="num" class:bad={r['only-heard']}>{r['only-heard']}</td>
								<td class="num" class:minor={r.spelling}>{r.spelling}</td><td class="num" class:minor={r.sound}>{r.sound}</td>
								<td class="num" style:color={dtColour(r.dt_ms)}>{signed(r.dt_ms)}</td><td class="num" style:color={dtColour(r.maxDt)}>{r.maxDt ?? '—'}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
		{#if matching}
			<CompareLine {stages} {matching} {selected} {onpick} />
		{:else}
			<p class="dim pick">{current ? `Line ${current.line} has no word to compare.` : 'Choose a line for its words.'}</p>
		{/if}
	</div>
</div>

<style>
	/* The bench's colours: a pair's dt from near (0) to far (WARN_DT_MS), different words, words only written or heard,
	   and spelling and sounds (quiet: no disagreement). */
	.compare {
		--c-near: var(--dim); --c-dt: #d9730d; --c-differ: #c0392b; --c-written: #2f6fb3; --c-heard: #8e44ad;
		--c-minor: color-mix(in srgb, #3c8d82 70%, var(--dim));
		display: grid; grid-template-rows: auto auto minmax(0, 1fr); min-height: 0; height: 100%;
	}
	.outside { margin: 0; padding: 3px 12px; font-size: 12px; border-bottom: 1px solid var(--rule); color: var(--c-heard); }
	.outside b { color: var(--ink); }
	.outside button { font: inherit; margin-left: 8px; }
	@media (prefers-color-scheme: dark) { :global(:root:not([data-theme='light'])) .compare { --c-dt: #f0a040; --c-differ: #f08a80; --c-written: #7fb0e8; --c-heard: #c79be0; } }
	:global(:root[data-theme='dark']) .compare { --c-dt: #f0a040; --c-differ: #f08a80; --c-written: #7fb0e8; --c-heard: #c79be0; }
	.summary { display: flex; flex-wrap: wrap; gap: 2px 14px; margin: 0; padding: 4px 12px; border-bottom: 1px solid var(--rule); font-size: 12px; }
	.summary span[title] { cursor: help; }
	.summary .loud b { color: var(--c-differ); }
	.summary .quiet, .filters .quiet { color: var(--dim); }
	.summary .quiet b { color: var(--c-minor); font-weight: 600; }
	.dim { color: var(--dim); }
	.body { display: grid; grid-template-columns: minmax(360px, 44%) minmax(0, 1fr); min-height: 0; }
	.lines { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; border-right: 1px solid var(--rule); }
	.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; padding: 3px 8px; font-size: 12px; }
	.filters input[type='number'] { width: 5em; font: inherit; }
	.scroll { overflow: auto; min-height: 0; }
	table { border-collapse: collapse; width: 100%; font-size: 12px; font-variant-numeric: tabular-nums; }
	thead th { position: sticky; top: 0; background: var(--bg); border-bottom: 1px solid var(--rule); font-weight: normal; text-align: left; padding: 0; white-space: nowrap; }
	th button { font: inherit; background: none; border: 0; padding: 1px 4px; color: var(--dim); cursor: pointer; width: 100%; text-align: inherit; }
	th[aria-sort] button { color: var(--ink); }
	th.num, td.num { text-align: right; }
	td { padding: 1px 4px; white-space: nowrap; }
	td.text { max-width: 0; width: 100%; overflow: hidden; text-overflow: ellipsis; font-family: system-ui, var(--jp, sans-serif); }
	tbody tr { cursor: pointer; }
	tbody tr:hover { background: var(--soft); }
	tbody tr.on { background: var(--rule); }
	tr.none { color: var(--dim); }
	td.bad { color: var(--warn); }
	td.minor { color: var(--c-minor); }
	.pick { padding: 8px 12px; }
</style>
