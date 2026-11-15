<script lang="ts">
	import { untrack } from 'svelte';
	import { paginate, resolve, type Item, type Matching, type StageFile, type Translation } from './bundle';
	import { DEFAULT_LIMITS } from '#lib/render/pagination.ts';
	import { bundleSpans, comparePages, findTrack, mergedRef, pageWords, placesOf, translationOf, triedTrack, unplaced, type Limits, type PagesAnswer } from './matching';
	import { clock } from './view';

	// The selected merged unit's pages, as the bundle has them and, with other limits, as the site's pagination makes
	// them again (POST /runs/<run>/pages; nothing is written): each page's span, lines, height, ending and warnings
	// against the limits in force, and a page's words. `tried`: the pages made again, for the timeline's lane.
	let { run, n, stages, matching: m, page = null, tried = $bindable(null), onpick }: {
		run: string; n: number; stages: StageFile[]; matching: Matching; page?: string | null;
		tried?: { prefix: string; track: ReturnType<typeof triedTrack>; answer: PagesAnswer } | null; onpick: (ref: string) => void;
	} = $props();

	const prefix = $derived(translationOf(m.id));
	const variant = $derived(prefix.slice(0, prefix.lastIndexOf('.'))), translation = $derived(prefix.slice(prefix.lastIndexOf('.') + 1) as Translation);
	const data = $derived(stages.find((s) => s.stage === 'pages' && s.variant === variant && s.translation === translation)?.data as
		{ limits?: Limits; base_limits?: Limits } | undefined);
	const bundlePages = $derived(findTrack(stages, `${prefix}.pages`)?.items ?? []);
	const merged = $derived(findTrack(stages, `${prefix}.merged`)?.items ?? []);
	const mine = $derived(mergedRef(m.id));
	const ofUnit = (items: Item[]) => items.filter((p) => p.from.includes(mine));

	// The limits asked for, from the stage's base limits (the site's defaults until they are read); a change is sent a
	// moment after the last, one request at a time. `asked` counts what was asked: an answer to an older ask than the
	// latest (one sent before a reset, or before the translation changed) is dropped.
	let limits = $state<Limits>({ ...DEFAULT_LIMITS });
	let sending = $state(false), error = $state(''), timer: ReturnType<typeof setTimeout> | undefined, again = false, asked = 0;
	$effect(() => {
		const base = data?.base_limits;
		void prefix;
		untrack(() => {
			limits = { ...(base ?? DEFAULT_LIMITS) };
			if (tried && tried.prefix !== prefix) tried = null;
			error = ''; asked++;
		});
	});
	const same = (a?: Limits, b?: Limits) => !!a && !!b && a.maxSeconds === b.maxSeconds && a.maxHeight === b.maxHeight && a.maxLines === b.maxLines && a.boundary === b.boundary;
	function changed() {
		clearTimeout(timer);
		timer = setTimeout(send, 400);
	}
	async function send() {
		if (sending) return void (again = true);
		const wanted = { ...limits }, at = prefix, ask = ++asked;
		if (same(wanted, data?.base_limits) && !tried) return;
		if (![wanted.maxSeconds, wanted.maxHeight, wanted.maxLines].every((v) => Number.isFinite(v) && v > 0)) return void (error = 'each limit must be a number above 0');
		sending = true; error = '';
		try {
			const answer = await paginate(run, { variant, translation, limits: wanted, n });
			if (ask === asked) tried = { prefix: at, answer, track: triedTrack(at, answer, bundleSpans(bundlePages)) };
		} catch (e) {
			if (ask === asked) error = e instanceof Error ? e.message : String(e);
		} finally {
			sending = false;
			if (again) { again = false; void send(); }
		}
	}
	function reset() {
		clearTimeout(timer);
		limits = { ...(data?.base_limits ?? DEFAULT_LIMITS) };
		tried = null; error = ''; again = false; asked++;
	}
	const shownTried = $derived(tried?.prefix === prefix ? tried : null);
	const triedPages = $derived(shownTried?.track.items ?? []);
	const compared = $derived(shownTried ? comparePages(bundleSpans(bundlePages), bundleSpans(triedPages)) : null);
	// The layer units the server couldn't place on a merged unit: not compared, nor in the lane.
	const apart = $derived(shownTried ? unplaced(shownTried.answer) : []);

	type Row = { ref: string; item: Item; words: { src: number[]; tr: number[] } };
	const rowsOf = (items: Item[], track: string, tried: boolean): Row[] => ofUnit(items).map((item) => ({ ref: `${track}/${item.id}`, item,
		words: tried ? { src: (item.attrs.source_words as number[]) ?? [], tr: (item.attrs.translation_words as number[]) ?? [] } : placesOf(m, item) }));
	const lists = $derived([
		{ name: 'bundle', limits: data?.limits, rows: rowsOf(bundlePages, `${prefix}.pages`, false) },
		...(shownTried ? [{ name: 'tried', limits: shownTried.answer.limits, rows: rowsOf(triedPages, `${prefix}.pages (tried)`, true) }] : [])
	]);
	// The page shown in words: the one selected, if it is one of this unit's.
	const preview = $derived.by(() => {
		for (const l of lists) {
			const k = l.rows.findIndex((r) => r.ref === page);
			if (k >= 0) return { list: l.name, row: l.rows[k], words: pageWords(l.rows.map((r) => r.words), k) };
		}
		return null;
	});
	const over = (v: number, limit: number | undefined) => limit !== undefined && v > limit + 1e-6;
	const warnings = (i: Item) => (Array.isArray(i.attrs.warnings) ? (i.attrs.warnings as string[]) : []);
</script>

<div class="pages">
	<div class="head">
		<b title={mine}>pages of unit {resolve(stages, mine)?.id ?? '?'}</b> <span class="dim">{prefix}</span>
		<label>seconds <input type="number" min="0.5" step="0.5" bind:value={limits.maxSeconds} oninput={changed} /></label>
		<label>height <input type="number" min="1" step="10" bind:value={limits.maxHeight} oninput={changed} /></label>
		<label>lines <input type="number" min="1" step="1" bind:value={limits.maxLines} oninput={changed} /></label>
		<label>boundary <select bind:value={limits.boundary} onchange={changed}><option value="natural">natural</option><option value="word">word</option></select></label>
		<button type="button" onclick={reset} disabled={!tried && same(limits, data?.base_limits)}>reset</button>
		{#if sending}<span class="dim">paginating…</span>{/if}
		{#if error}<span class="error">{error}</span>{/if}
	</div>
	{#if compared}
		<p class="dim sum">{prefix}: the bundle's {compared.before} pages, tried {compared.after}: {compared.added} new, {compared.removed} gone{#if compared.units.size}, in {compared.units.size} of {merged.length} units{/if}{#if !compared.added && !compared.removed}: the same pages{/if}</p>
		{#each apart as u (u.unit)}<p class="warn sum">not comparable: {u.reason}; its {u.pages} tried pages aren't counted or drawn</p>{/each}
	{:else if data?.base_limits}
		<p class="dim sum">the bundle's pages, made with these limits{#if data.limits && !same(data.limits, data.base_limits)} (sized to {data.limits.maxSeconds} s, {data.limits.maxHeight} high, {data.limits.maxLines} lines){/if}; change one to page the translation again</p>
	{/if}
	<div class="lists">
		{#each lists as l (l.name)}
			<table>
				<caption>{l.name}{#if l.limits}<span class="dim limits">≤ {l.limits.maxSeconds} s, {l.limits.maxLines} lines, {l.limits.maxHeight} high, {l.limits.boundary}</span>{/if}</caption>
				<thead><tr><th>#</th><th>span</th><th>s</th><th>lines</th><th>height</th><th>ending</th><th>warnings</th></tr></thead>
				<tbody>
					{#each l.rows as r (r.ref)}
						{@const i = r.item}
						{@const secs = (i.t1 - i.t0) / 1000}
						<tr class:sel={page === r.ref} class:differs={i.attrs.differs === true} onclick={() => onpick(r.ref)}>
							<td>{i.attrs.part}</td><td>{clock(i.t0)}–{clock(i.t1)}</td>
							<td class:over={over(secs, l.limits?.maxSeconds)}>{secs.toFixed(2)}</td>
							<td class:over={over(Number(i.attrs.lines), l.limits?.maxLines)}>{i.attrs.lines}</td>
							<td class:over={over(Number(i.attrs.height), l.limits?.maxHeight)}>{Number(i.attrs.height).toFixed(0)}</td>
							<td>{i.attrs.ending}</td><td class="warn">{warnings(i).join('; ')}</td>
						</tr>
					{:else}
						<tr><td colspan="7" class="dim">no pages{l.name === 'bundle' ? ' (the player shows none of this unit, or the pages stage placed none)' : ''}</td></tr>
					{/each}
				</tbody>
			</table>
		{/each}
	</div>
	{#if preview}
		<div class="preview">
			<p class="dim">{preview.list} page {preview.row.item.attrs.part}: <span class="mark">on this page</span> <span class="mark rep">also on another page</span></p>
			<p class="src">{#each m.rows as w, j (j)}<span class:mark={preview.words.src.has(j)}>{w.text}</span>{' '}{/each}</p>
			<p>{#each m.cols as w, i (i)}<span class:mark={preview.words.tr.has(i)} class:rep={preview.words.repeated.has(i)}>{w.text}</span>{' '}{/each}</p>
		</div>
	{:else}
		<p class="dim">Click a page for its words.</p>
	{/if}
</div>

<style>
	.pages { padding: 6px 12px; overflow: auto; min-height: 0; }
	.head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
	.head input { width: 64px; font: inherit; }
	.head select, .head button { font: inherit; }
	.dim { color: var(--dim); font-weight: normal; }
	.error, .warn { color: var(--warn); }
	.sum { margin: 4px 0; }
	.limits { margin-left: 6px; }
	.lists { display: flex; flex-wrap: wrap; gap: 8px 24px; align-items: flex-start; }
	table { border-collapse: collapse; font-size: 12px; }
	caption { text-align: left; font-weight: 600; padding-bottom: 2px; }
	th { font-weight: normal; color: var(--dim); text-align: left; padding: 0 8px 0 0; }
	td { padding: 1px 8px 1px 0; white-space: nowrap; font-variant-numeric: tabular-nums; }
	tbody tr { cursor: pointer; }
	tbody tr:hover { background: var(--soft); }
	tr.sel { outline: 2px solid var(--tl-pick, #d9730d); outline-offset: -2px; }
	tr.differs td:first-child { box-shadow: inset 3px 0 var(--tl-warn, #a3360f); padding-left: 6px; }
	td.over { color: var(--warn); font-weight: 600; }
	td.over::after { content: ' >'; }
	.preview p { margin: 4px 0; font: 15px/1.6 system-ui, var(--jp, sans-serif); }
	.preview p.dim { font-size: 12px; }
	.preview span:not(.mark) { color: var(--dim); opacity: 0.6; }
	.preview .mark { background: color-mix(in srgb, var(--tl-pick, #d9730d) 22%, transparent); border-radius: 2px; padding: 0 2px; }
	.preview .mark.rep { opacity: 0.5; }
	.preview p.dim .mark { color: var(--ink); }
</style>
