<script lang="ts">
	import { stageKey, usd, type Check, type Shareable, type Stage } from './bundle';
	import { num, seconds } from './format';

	// The run's stages, grouped by variant and translation in the manifest's order, each with its state, time and
	// spend; under them the selected stage's error, log and checks. A value marked as shared is the job's for all its
	// translations at once (or a split of it), and a dimmed log line was given to this translation by where it came. The
	// hybrid stage's data (its stage file's) names the function it ran, its module's file and SHA-256; what the function
	// printed is in its log, marked as printed.
	let { stages, selected, data, onselect }: {
		stages: Stage[]; selected: string | null; data?: Record<string, unknown>; onselect: (key: string | null) => void;
	} = $props();

	const MARK: Record<Stage['state'], string> = { done: '✓', active: '●', pending: '○', failed: '✗', skipped: '–' };
	const groups = $derived(stages.reduce<{ label: string; translation: boolean; stages: Stage[] }[]>((out, s) => {
		const label = s.variant ? [s.variant, s.translation].filter(Boolean).join(' · ') : 'run';
		if (out.at(-1)?.label === label) out.at(-1)!.stages.push(s);
		else out.push({ label, translation: !!s.translation, stages: [s] });
		return out;
	}, []));
	const current = $derived(stages.find((s) => stageKey(s) === selected));
	const start = $derived(Math.min(...stages.map((s) => s.started ?? Infinity)));

	const extra = (c: Check) => Object.entries(c).filter(([k]) => !['name', 'value', 'op', 'threshold', 'pass'].includes(k)).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' ');
	const shared = (s: Stage, ...fields: Shareable[]) => fields.some((f) => s.shared.includes(f));
</script>

<nav class="stages" aria-label="stages">
	{#each groups as g, i (i)}
		<div class="group" class:tr={g.translation}>
			<div class="label">{g.label}</div>
			{#each g.stages as s (stageKey(s))}
				{@const key = stageKey(s)}
				<button type="button" class="stage {s.state}" aria-pressed={key === selected} onclick={() => onselect(key === selected ? null : key)}>
					<span class="mark">{MARK[s.state]}</span>
					<span class="id">{s.id}</span>
					{#if s.state === 'active' && s.total}<span class="n" class:shared={shared(s, 'done', 'total')}>{s.done}/{s.total}</span>{/if}
					<span class="t" class:shared={shared(s, 'started', 'ended')}>{s.started !== null && s.ended !== null ? seconds(s.ended - s.started) : ''}</span>
					<span class="usd" class:shared={shared(s, 'usd')}>{s.usd ? usd(s.usd) : ''}</span>
				</button>
			{/each}
		</div>
	{/each}
	<p class="legend"><span class="shared">underlined</span>: the job's, shared by its translations</p>
</nav>

{#if current}
	<section class="detail" aria-label="stage {stageKey(current)}">
		<h2>{stageKey(current)} <span class="state {current.state}">{current.state}</span></h2>
		{#if current.error || current.code}<p class="error">{current.error ?? ''}{#if current.code} <code>{current.code}</code>{/if}</p>{/if}
		{#if current.shared.length}<p class="note">shared: {current.shared.join(', ')}</p>{/if}
		{#if current.id === 'hybrid' && data?.function}
			<dl class="code">
				<dt>function</dt><dd><code>{data.function}</code></dd>
				{#if data.file}<dt>file</dt><dd><code>{data.file}</code></dd>{/if}
				{#if data.sha256}<dt>sha256</dt><dd><code title={String(data.sha256)}>{String(data.sha256).slice(0, 16)}…</code></dd>{/if}
			</dl>
		{/if}
		{#if current.checks.length}
			<table class="checks">
				<tbody>
					{#each current.checks as c, i (i)}
						<tr class:fail={!c.pass}><td>{c.pass ? '✓' : '✗'}</td><td>{c.name}</td><td class="v">{num(c.value)} {c.op} {num(c.threshold)}</td><td class="x">{extra(c)}</td></tr>
					{/each}
				</tbody>
			</table>
		{/if}
		{#if current.log.length}
			<ol class="lines">
				{#each current.log as l, i (i)}
					<li class={l.kind} class:inferred={l.inferred} title={l.inferred ? 'names no translation: given to this one by where it came in the job' : l.kind === 'stderr' ? 'printed by the function (its stderr)' : undefined}>
						<span class="at">{l.at !== null && isFinite(start) ? `+${((l.at - start) / 1000).toFixed(1)}` : ''}</span>{#if l.kind === 'stderr'}<span class="printed"> ›</span>{/if} {l.text}
					</li>
				{/each}
			</ol>
		{:else if !current.checks.length && !current.error}
			<p class="note">no log</p>
		{/if}
	</section>
{/if}

<style>
	/* The list scrolls on its own, so the selected stage's log stays in view under it. */
	.stages { flex: 0 1 auto; overflow-y: auto; min-height: 100px; }
	.detail { flex: 0 0 auto; max-height: 55%; overflow-y: auto; }
	.group { margin-bottom: 4px; }
	.group.tr { margin-left: 12px; }
	.label { color: var(--dim); font-size: 11px; text-transform: uppercase; letter-spacing: .04em; padding: 0 6px; }
	.stage { display: grid; grid-template-columns: 14px 1fr auto 40px 58px; gap: 6px; width: 100%; align-items: baseline; text-align: left; font: inherit; color: inherit; background: none; border: 0; padding: 1px 6px; cursor: pointer; border-radius: 3px; }
	.stage:hover { background: var(--soft); }
	.stage[aria-pressed='true'] { background: var(--rule); }
	.t, .usd, .n { text-align: right; font-variant-numeric: tabular-nums; color: var(--dim); }
	.failed .mark, .failed .id, .state.failed, .error, .fail { color: var(--warn); }
	.active .mark, .state.active { color: var(--going); }
	.done .mark { color: var(--ok); }
	.pending, .skipped { color: var(--dim); }
	.shared { text-decoration: underline dotted; text-underline-offset: 2px; }
	.legend, .note { color: var(--dim); font-size: 11px; margin: 4px 6px; }
	.detail { border-top: 1px solid var(--rule); padding: 6px; }
	h2 { font-size: 13px; margin: 0 0 4px; }
	.state { font-weight: normal; color: var(--dim); }
	.error { margin: 4px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
	.checks { border-collapse: collapse; margin: 4px 0; }
	.checks td { padding: 0 6px 0 0; vertical-align: baseline; }
	.checks .v { font-variant-numeric: tabular-nums; white-space: nowrap; }
	.checks .x { color: var(--dim); font-size: 11px; }
	.lines { list-style: none; margin: 4px 0; padding: 0; }
	.lines li { padding: 1px 0; overflow-wrap: anywhere; }
	.lines .at { color: var(--dim); font-variant-numeric: tabular-nums; }
	.lines .inferred { opacity: .55; font-style: italic; }
	.lines .warn, .lines .error { color: var(--warn); }
	.lines .stderr { font: 11px/1.35 ui-monospace, monospace; white-space: pre-wrap; }
	.lines .printed { color: var(--dim); }
	.code { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 0 8px; margin: 4px 0; font-size: 12px; }
	.code dt { color: var(--dim); }
	.code dd { margin: 0; overflow-wrap: anywhere; }
</style>
