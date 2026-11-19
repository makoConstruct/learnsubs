<script lang="ts">
	import type { FunctionReturnType } from 'convex/server';
	import type { Id } from '../../../convex/_generated/dataModel';
	import type { internal } from '../../../convex/_generated/api';
	import { adminCall, adminQuery } from '#lib/admin.svelte.ts';

	// Problem reports from the site (convex/reports.ts): newest first, open or resolved, and one at a time in full.
	let resolved = $state(false), selected = $state<Id<'reports'> | null>(null), note = $state('');
	const list = adminQuery<FunctionReturnType<typeof internal.reports.list>>('reports.list', () => ({ resolved }));
	// Polled at its budgeted interval, as the list is; its file links are signed, and change on every poll.
	const shown = adminQuery<FunctionReturnType<typeof internal.reports.get>>('reports.get', () => (selected ? { id: selected } : 'skip'));
	const when = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
	const fail = (e: unknown) => (note = e instanceof Error ? e.message : String(e));
	async function act(fn: 'reports.resolve' | 'reports.remove', args: object) {
		note = '';
		try { await adminCall(fn, args); } catch (e) { fail(e); }
		if (fn === 'reports.remove') selected = null;
		list.refresh(); shown.refresh();
	}
	const json = (v: unknown) => JSON.stringify(v, null, 2);
	type Snapshot = { stages?: { id: string; state: string; done: number; total: number }[]; log?: { t: number; stage: string; kind: string; text: string }[] };
</script>

<section class="section">
	<h3>Problem reports</h3>
	<p class="small">
		<button class="linkbtn" aria-pressed={!resolved} onclick={() => { resolved = false; selected = null; }}>Open</button>
		<button class="linkbtn" style="margin-left:10px" aria-pressed={resolved} onclick={() => { resolved = true; selected = null; }}>Resolved</button>
	</p>
	{#if list.error}<p class="error small">{list.error.message}</p>{/if}
	{#if note}<p class="error small" role="status">{note}</p>{/if}
	<div class="tablewrap"><table class="list">
		<thead><tr><th>When</th><th>About</th><th>What happened</th><th>Page</th><th>Job</th><th class="num">Files</th><th>Contact</th></tr></thead>
		<tbody>
			{#each list.data ?? [] as r (r._id)}
				<tr class:sel={selected === r._id} onclick={() => (selected = selected === r._id ? null : r._id)}>
					<td class="mono small">{when(r.at)}</td>
					<td>{r.category}{#if r.about}{' · '}<span class="dim">{r.about}</span>{/if}</td>
					<td>{r.message || '—'}</td>
					<td class="mono small">{r.page}</td>
					<td>{#if r.jobId}<a href="/job/{r.jobId}" onclick={(e) => e.stopPropagation()}>job</a>{/if}{#if r.entryNo} #{r.entryNo}{/if}</td>
					<td class="num">{r.files}{#if r.filesSkipped} <span class="error" title="The storage budget was full">!</span>{/if}</td>
					<td>{r.contact ?? (r.signedIn ? 'account' : '')}</td>
				</tr>
			{:else}<tr><td colspan="7" class="dim">{list.data ? 'None.' : 'Loading…'}</td></tr>{/each}
		</tbody>
	</table></div>

	{#if selected && shown.data}
		{@const r = shown.data}
		{@const then = r.jobThen as Snapshot | null}
		<div class="detail">
			<dl class="facts">
				<dt>When</dt><dd>{when(r._creationTime)}{#if r.resolvedAt}{' · '}resolved {when(r.resolvedAt)}{/if}</dd>
				<dt>About</dt><dd>{r.category}{#if r.about}{' · '}{r.about}{/if}</dd>
				<dt>Page</dt><dd class="mono small">{r.page}</dd>
				<dt>Contact</dt><dd>{#if r.contact}<a href="mailto:{r.contact}">{r.contact}</a>{/if}{#if r.email} <span class="dim">(account: {r.email})</span>{/if}{#if !r.contact && !r.email}<span class="dim">none</span>{/if}</dd>
				{#if r.jobNow}<dt>Job now</dt><dd><a href="/job/{r.jobId}">{r.jobNow.title}</a> · {r.jobNow.status}{#if r.jobNow.error}{' · '}<span class="error">{r.jobNow.error}</span>{/if}{#if r.jobNow.retained}{' · '}{r.jobNow.retained} subtitle files kept{/if}</dd>{/if}
			</dl>
			<p class="message">{r.message || '(no message)'}</p>
			{#if r.files.length}
				<p class="small">Files: {#each r.files as f, i (f.key)}{i ? ' · ' : ''}<a href={f.url} target="_blank" rel="noopener">{f.name}</a> <span class="dim">({f.source}, {Math.ceil(f.size / 1024)} KB{f.truncated ? ', cut short' : ''})</span>{/each}</p>
			{:else if r.filesSkipped}<p class="small error">Files were left out: the storage budget was full.</p>{/if}
			{#if then?.stages}
				<h4>Stages when reported</h4>
				<p class="small mono">{then.stages.map((s) => `${s.id} ${s.state} ${s.done}/${s.total}`).join(' · ')}</p>
			{/if}
			{#if then?.log?.length}
				<h4>Job log when reported</h4>
				<div class="cli">{#each then.log as l, i (i)}<div class="ln {l.kind}"><span class="t">{Math.floor(l.t / 60)}:{String(Math.floor(l.t % 60)).padStart(2, '0')}</span><span class="x">{l.stage}: {l.text}</span></div>{/each}</div>
			{/if}
			<details><summary class="small">Context from the page</summary><pre>{r.context && json(JSON.parse(r.context))}</pre></details>
			{#if then}<details><summary class="small">Job when reported</summary><pre>{json({ ...then, log: undefined })}</pre></details>{/if}
			<div class="actions">
				<button class="btn small" onclick={() => act('reports.resolve', { id: r._id, resolved: !r.resolvedAt })}>{r.resolvedAt ? 'Reopen' : 'Resolve'}</button>
				<button class="btn small alt" onclick={() => { if (confirm('Delete this report and its files?')) void act('reports.remove', { id: r._id }); }}>Delete</button>
			</div>
		</div>
	{:else if selected && shown.error}<p class="error small">{shown.error.message}</p>{/if}
</section>

<style>
	tbody tr { cursor: pointer; }
	tr.sel td { background: var(--soft); }
	.detail { margin-top: 20px; display: grid; gap: 12px; }
	.message { white-space: pre-wrap; overflow-wrap: anywhere; }
	h4 { margin: 8px 0 0; }
	.cli { height: auto; max-height: 320px; overflow: auto; }
	pre { max-height: 420px; overflow: auto; font: 12px/1.4 var(--mono); background: var(--soft); padding: 10px; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
