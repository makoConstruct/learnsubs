<script lang="ts">
	import { SPOKEN, info } from '#lib/languages.ts';
	import type { Decision } from '#lib/render/track-choice.ts';
	import { probe as probeFilm, startRun, type Probe } from './bundle';

	// A new run: a film's path, its tracks as the site would choose them (POST /probe), each choice open to change, the
	// source, a clip and a name, then POST /runs. Every field left as the site chose it is left out of the request.
	let { onstarted }: { onstarted: (run: string) => void } = $props();

	let film = $state(''), lang = $state(''), originals = $state(''), stated = $state(''), madeIn = $state('');
	let probed = $state<{ film: string; result: Probe } | null>(null), probing = $state(false), error = $state('');
	// A subtitle choice: a track's number, 'none' or 'file' (the path in its own field).
	let audio = $state<number | null>(null), src = $state('none'), tr = $state('none'), srcFile = $state(''), trFile = $state('');
	let source = $state<string | null>(null), from = $state<number | null>(null), to = $state<number | null>(null), name = $state(''), starting = $state(false);
	// A hybrid ("module:function", hybrids.py's contract): a third source made from both, so only with source "both".
	let hybrid = $state('');
	// Paid calls through the deployed key's relay, under a grant of `cap` dollars (at most MAX_CAP, as Convex's grant);
	// with the relay the supplied subtitles are aligned there too, unless `localAlign`. Without it, all is local.
	const MAX_CAP = 50;
	let relay = $state(false), cap = $state<number | null>(5), localAlign = $state(false);

	const list = (v: string) => v.split(/[\s,]+/).filter(Boolean);
	// What the work is known by, as the Get page knows it once the work is chosen (launch.py's LISTS): each only when given.
	const known = () => ({ ...(list(originals).length && { originals: list(originals) }), ...(list(stated).length && { stated: list(stated) }),
		...(list(madeIn).length && { madeIn: list(madeIn) }) });
	let asked = 0;
	async function probe() {
		const path = film.trim();
		if (!path) return;
		const mine = ++asked;
		probing = true; error = '';
		try {
			const result = await probeFilm({ film: path, ...(lang && { lang }), ...known() });
			if (mine !== asked) return;
			probed = { film: path, result };
			const d = result.decisions, pick = (v: number | null) => (v === null ? 'none' : String(v));
			audio = d.audioTrack.value; src = pick(d.srcSubs.value); tr = pick(d.trSubs.value);
			source = null;
		} catch (e) {
			if (mine === asked) { probed = null; error = e instanceof Error ? e.message : String(e); }
		} finally {
			if (mine === asked) probing = false;
		}
	}

	const subs = (pick: string, file: string) => (pick === 'none' ? null : pick === 'file' ? file.trim() : Number(pick));
	const srcSubs = $derived(subs(src, srcFile)), trSubs = $derived(subs(tr, trFile));
	// Spoken-language subtitles make the subtitles source possible, and the default (source: null until one is picked).
	const sourced = $derived(srcSubs === null ? 'transcript' : source ?? 'subtitles');
	const slug = (path: string) => (path.split('/').at(-1) ?? '').replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'film';
	const capOk = $derived(!relay || (cap !== null && cap > 0 && cap <= MAX_CAP));
	const ready = $derived(!!probed && probed.film === film.trim() && !probing && !starting && capOk
		&& !(src === 'file' && !srcFile.trim()) && !(tr === 'file' && !trFile.trim()));

	async function start() {
		if (!probed) return;
		const d = probed.result.decisions, body: Record<string, unknown> = { film: probed.film };
		if (lang) body.lang = lang;
		Object.assign(body, known());
		if (audio !== d.audioTrack.value) body.audioTrack = audio;
		if (srcSubs !== d.srcSubs.value) body.srcSubs = srcSubs;
		if (trSubs !== d.trSubs.value) body.trSubs = trSubs;
		if (sourced !== (srcSubs === null ? 'transcript' : 'subtitles')) body.source = sourced;
		if (from !== null) body.from = from;
		if (to !== null) body.to = to;
		if (name.trim()) body.run = name.trim();
		if (sourced === 'both' && hybrid.trim()) body.hybrid = hybrid.trim();
		if (relay) Object.assign(body, { relay: true, cap, ...(localAlign && { localAlign: true }) });
		starting = true; error = '';
		try { onstarted((await startRun(body)).run); } catch (e) { error = e instanceof Error ? e.message : String(e); } finally { starting = false; }
	}

	// What each decision said of a track, the list's own first.
	const said = (decisions: [string, Decision<unknown>][], n: number) =>
		decisions.flatMap(([label, d]) => d.considered.filter((c) => c.number === n).map((c) => ({ label, ...c })));
	const flags = (t: Record<string, unknown>) => ['isDefault', 'isForced', 'original', 'commentary', 'description'].filter((f) => t[f]).map((f) => f.replace(/^is/, '').toLowerCase());
</script>

{#snippet considered(decisions: [string, Decision<unknown>][], n: number)}
	{#each said(decisions, n) as c, i (i)}<span class="said" class:other={i > 0 || c.label !== decisions[0][0]}>{c.label}: {#if c.score !== null}<b>{c.score}</b>{' '}{/if}{c.note}</span>{/each}
{/snippet}

{#snippet subtitleList(title: string, key: 'srcSubs' | 'trSubs', other: 'srcSubs' | 'trSubs', pick: string, set: (v: string) => void, file: string, setFile: (v: string) => void)}
	{@const p = probed!.result}
	{@const d = p.decisions[key]}
	{@const ds: [string, Decision<unknown>][] = [[key === 'srcSubs' ? 'src' : 'tr', d], [other === 'srcSubs' ? 'src' : 'tr', p.decisions[other]]]}
	<fieldset>
		<legend>{title} <span class="rule">rule: {d.rule}</span></legend>
		<table>
			<tbody>
				<tr class:pick={d.value === null}><td><input type="radio" name={key} value="none" checked={pick === 'none'} onchange={() => set('none')} aria-label="none" /></td><td class="num">{#if d.value === null}<span class="star" title="the site's choice">★</span>{/if}</td><td colspan="4">none</td></tr>
				{#each p.tracks.text as t (t.number)}
					<tr class:pick={d.value === t.number} class:unsupported={!t.supported}>
						<td><input type="radio" name={key} checked={pick === String(t.number)} disabled={!t.supported} onchange={() => set(String(t.number))} aria-label="track {t.number}" /></td>
						<td class="num">#{t.number}{#if d.value === t.number}<span class="star" title="the site's choice">★</span>{/if}</td>
						<td>{t.language || '—'}</td><td>{t.name}</td>
						<td class="flags">{[...flags(t), t.codec, ...(t.supported ? [] : ['unsupported'])].join(' ')}</td>
						<td>{@render considered(ds, t.number)}</td>
					</tr>
				{/each}
				<tr><td><input type="radio" name={key} checked={pick === 'file'} onchange={() => set('file')} aria-label="a file" /></td><td colspan="2">a file…</td>
					<td colspan="3"><input class="path" type="text" placeholder="/path/to/subtitles.srt" value={file} oninput={(e) => { setFile(e.currentTarget.value); set('file'); }} /></td></tr>
			</tbody>
		</table>
	</fieldset>
{/snippet}

<form class="new" onsubmit={(e) => { e.preventDefault(); void probe(); }}>
	<h2>New run</h2>
	<label class="film">film <input type="text" bind:value={film} placeholder="/path/to/film.mkv" spellcheck="false" /></label>
	<button type="submit" disabled={!film.trim() || probing}>{probing ? 'probing…' : 'probe'}</button>
	<label>spoken language
		<select value={lang} onchange={(e) => { lang = e.currentTarget.value; void probe(); }}>
			<option value="">site's choice{probed ? ` (${probed.result.decisions.lang.value ?? 'none'})` : ''}</option>
			{#each SPOKEN as code (code)}<option value={code}>{code} · {info(code)?.name}</option>{/each}
		</select>
	</label>
	<label>originals <input type="text" bind:value={originals} placeholder="ja, en" size="10" onchange={() => void probe()} /></label>
	<label>stated <input type="text" bind:value={stated} placeholder="yue" size="6" onchange={() => void probe()} /></label>
	<label>made in <input type="text" bind:value={madeIn} placeholder="Q8646" size="8" onchange={() => void probe()} /></label>
</form>

{#if error}<p class="error">{error}</p>{/if}

{#if probed}
	{@const p = probed.result}
	{@const d = p.decisions}
	<p class="film-facts">{(p.tracks.duration_ms / 1000).toFixed(1)} s · spoken language <b>{d.lang.value ?? 'none'}</b> <span class="rule">rule: {d.lang.rule}</span>{#if d.dub}{' '}· <b>dub</b>: its audio may be a dub{/if}</p>
	<fieldset>
		<legend>audio <span class="rule">rule: {d.audioTrack.rule}</span></legend>
		<table>
			<tbody>
				{#each p.tracks.audio as t (t.number)}
					<tr class:pick={d.audioTrack.value === t.number}>
						<td><input type="radio" name="audio" checked={audio === t.number} onchange={() => (audio = t.number)} aria-label="audio {t.number}" /></td>
						<td class="num">#{t.number}{#if d.audioTrack.value === t.number}<span class="star" title="the site's choice">★</span>{/if}</td>
						<td>{t.language || '—'}</td><td>{t.name}</td>
						<td class="flags">{[...flags(t), t.codec, ...(t.start_ms ? [`starts +${t.start_ms} ms`] : [])].join(' ')}</td>
						<td>{@render considered([['audio', d.audioTrack], ['lang', d.lang]], t.number)}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</fieldset>
	{@render subtitleList('spoken-language subtitles', 'srcSubs', 'trSubs', src, (v) => (src = v), srcFile, (v) => (srcFile = v))}
	{@render subtitleList('translation subtitles', 'trSubs', 'srcSubs', tr, (v) => (tr = v), trFile, (v) => (trFile = v))}

	<!-- Not a form: Enter in a field doesn't start a paid run; the button does. -->
	<div class="go">
		<span>source
			{#each ['subtitles', 'transcript', 'both'] as m (m)}
				<label><input type="radio" name="source" checked={sourced === m} disabled={m !== 'transcript' && srcSubs === null} onchange={() => (source = m)} /> {m}</label>
			{/each}
		</span>
		<label title={sourced === 'both' ? 'a function given both sources and their comparison that returns a third (learnsubs/debug/hybrids.py)' : 'a hybrid is made from both sources: choose source both'}>hybrid
			<input type="text" class="hybrid" bind:value={hybrid} disabled={sourced !== 'both'} placeholder="module:function" spellcheck="false" /></label>
		<label>clip from <input type="number" min="0" step="any" bind:value={from} placeholder="0" /></label>
		<label>to <input type="number" min="0" step="any" bind:value={to} placeholder={String(p.tracks.duration_ms / 1000)} /> s</label>
		<label>run <input type="text" bind:value={name} placeholder={slug(probed.film)} spellcheck="false" /></label>
		<label><input type="checkbox" bind:checked={relay} /> pay with the deployed key (relay)</label>
		{#if relay}
			<label>cap $<input type="number" min="0.01" max={MAX_CAP} step="any" bind:value={cap} /></label>
			<label><input type="checkbox" bind:checked={localAlign} /> align on this machine</label>
		{/if}
		<button type="button" disabled={!ready} onclick={() => void start()}>{starting ? 'starting…' : 'start'}</button>
	</div>
{/if}

<style>
	h2 { font-size: 14px; margin: 0 8px 0 0; }
	form { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; margin-bottom: 8px; }
	.film { flex: 1 1 420px; display: flex; gap: 6px; align-items: center; }
	.film input { flex: 1; min-width: 0; }
	input, select, button { font: inherit; }
	input[type='number'] { width: 7em; }
	.go input[type='text'] { width: 20em; }
	.go input.hybrid { width: 16em; }
	.film-facts { margin: 4px 0 8px; }
	fieldset { border: 1px solid var(--rule); margin: 0 0 8px; padding: 2px 8px 6px; min-width: 0; }
	legend { font-weight: 600; padding: 0 4px; }
	.rule { font-weight: normal; color: var(--dim); }
	table { border-collapse: collapse; width: 100%; }
	td { padding: 1px 8px 1px 0; vertical-align: baseline; }
	td:last-child { width: 100%; }
	.num { white-space: nowrap; font-variant-numeric: tabular-nums; }
	.star { color: var(--caution); margin-left: 2px; }
	tr.pick { background: var(--soft); }
	.unsupported { color: var(--dim); }
	.flags { color: var(--dim); white-space: nowrap; }
	td:nth-child(4) { white-space: nowrap; }
	.said { margin-right: 12px; white-space: nowrap; }
	.said.other { color: var(--dim); }
	.path { width: 100%; }
	.go { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; margin-bottom: 8px; }
	.go label { display: inline-flex; gap: 4px; align-items: center; }
	.go > span { display: inline-flex; gap: 10px; align-items: center; }
	.error { color: var(--warn); white-space: pre-wrap; }
</style>
