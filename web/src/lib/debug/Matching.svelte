<script lang="ts">
	import { resolve, type Matching, type StageFile } from './bundle';
	import { difference, findTrack, mergedRef, notShown, overlapping, translationOf, translationsOf, unlinked } from './matching';
	import { clock } from './view';
	import WordBands, { type BandLine } from './WordBands.svelte';

	// A merged unit's word matching: its source words in a row, its translation words below, a line per pair weighted
	// by the chosen matrix (allowed, raw, sharp: [translation word][source word]) or by sharp − raw, and the same matrix
	// as a heatmap. A unit with more words than fit across is laid in bands, the rows cut together. Hovering or clicking a
	// word keeps only its lines and shows its numbers; clicking a source or translation word also selects it on the
	// timeline (onpick). The other translation's units on the same source words can be shown above.
	let { stages, matching: m, selected = null, onpick }: {
		stages: StageFile[]; matching: Matching; selected?: string | null; onpick: (ref: string) => void;
	} = $props();

	type Mode = string; // a matrix's name, or 'difference'
	let mode = $state<Mode>('raw'), withOther = $state(true);
	// The word hovered, and the one clicked (kept until clicked again): its side and place.
	type Focus = { side: 'row' | 'col' | 'other'; at: number; unit?: number } | null;
	let hovered = $state<Focus>(null), pinned = $state<Focus>(null), cell = $state<{ k: number; i: number; j: number } | null>(null);
	const focus = $derived(hovered ?? pinned);

	const modes = $derived([...['allowed', 'raw', 'sharp'].filter((k) => m.matrices[k]), ...Object.keys(m.matrices).filter((k) => !['allowed', 'raw', 'sharp'].includes(k)),
		...(m.matrices.raw && m.matrices.sharp ? ['difference'] : [])]);
	const shown = $derived(modes.includes(mode) ? mode : (modes.includes('raw') ? 'raw' : modes[0]));
	const matrixOf = (x: Matching) => (shown === 'difference' ? difference(x) : x.matrices[shown]) ?? null;
	const values = $derived(matrixOf(m));
	const hidden = $derived(notShown(m)), loose = $derived(unlinked(m));
	const prefix = $derived(translationOf(m.id));
	const variant = $derived(prefix.slice(0, prefix.lastIndexOf('.')));
	const canOther = $derived(translationsOf(stages, variant).length > 1);
	const others = $derived(withOther && canOther ? overlapping(stages, m) : []);
	// The translations by name: this unit's, and the other one of the same source ("subtitles" beside "gloss").
	const nameOf = (id: string) => translationOf(id).split('.').at(-1) ?? '';
	const mine = $derived(nameOf(m.id));
	const otherName = $derived(translationsOf(stages, variant).map((t) => t.split('.').at(-1)!).find((t) => t !== mine) ?? 'other');
	// Every matrix shown, in the diagram's order: each unit of the other translation on the same source words, then
	// this unit's (its name in full ink).
	const grids = $derived([...others.map((o, u) => ({ x: o, name: `${otherName}${others.length > 1 ? ` ${u + 1}` : ''}`, other: u })), { x: m, name: mine, other: -1 }]
		.map((g) => ({ ...g, values: matrixOf(g.x) })).filter((g) => g.values));
	// The room there is (the panel's, less the lines above): the diagram is spread over its height, and the matrices'
	// cells are as large as fit beside it, in at most half the width, so neither scrolls in a panel of a usual size.
	let bodyEl = $state<HTMLDivElement>(), room = $state({ w: 0, h: 0 });
	$effect(() => {
		if (!bodyEl) return;
		const seen = new ResizeObserver(() => { if (bodyEl) room = { w: bodyEl.clientWidth, h: bodyEl.clientHeight }; });
		seen.observe(bodyEl);
		return () => seen.disconnect();
	});
	const HEAD = 64, SIDE = 84, GAP = 18; // a matrix's column headings' height, its row headings' width, the gap between two
	const cellPx = $derived.by(() => {
		if (!room.w || !grids.length) return 13;
		const across = grids.reduce((n, g) => n + g.x.rows.length, 0), down = Math.max(...grids.map((g) => g.x.cols.length));
		const w = (room.w * 0.5 - grids.length * SIDE - (grids.length - 1) * GAP) / across, h = (room.h - HEAD - 30) / down;
		return Math.max(7, Math.min(30, Math.floor(Math.min(w, h))));
	});

	// Where the unit came from: its merged item, the units it was merged from and why, each unit's lines.
	const merged = $derived(resolve(stages, mergedRef(m.id)));
	const units = $derived((merged?.from ?? []).map((ref) => ({ ref, item: resolve(stages, ref) })));
	const why = $derived(merged?.attrs.why);
	const kept = $derived(findTrack(stages, `${prefix}.boundaries.merged`)?.items?.find((i) => String(i.attrs.unit) === merged?.id)?.attrs.reason);

	// The words in rows (another translation's above, if shown, then the source's, then the translation's), at their
	// place along the unit (a source word's place; a translation word's in proportion; another translation's word in
	// proportion over the source words its unit shares), laid in bands as wide as the diagram.
	type Word = { key: string; side: 'row' | 'col' | 'other'; k: number; unit?: number; text: string; ref: string; pos: number; pad: number; first?: boolean };
	const spotKey = (side: string, k: number, unit?: number) => `${side} ${unit ?? ''} ${k}`;
	const lists = $derived.by(() => {
		const R = Math.max(1, m.rows.length), C = Math.max(1, m.cols.length);
		const src: Word[] = m.rows.map((r, k) => ({ key: spotKey('row', k), side: 'row', k, text: r.text, ref: r.ref, pos: k + 0.5, pad: 0 }));
		const tr: Word[] = m.cols.map((c, k) => ({ key: spotKey('col', k), side: 'col', k, text: c.text, ref: c.ref, pos: ((k + 0.5) / C) * R, pad: 0 }));
		const other: Word[] = others.flatMap((o, unit) => {
			const js = o.rows.map((r) => m.rows.findIndex((x) => x.ref === r.ref)).filter((j) => j >= 0);
			const lo = Math.min(...js), span = Math.max(...js) + 1 - lo;
			return o.cols.map((c, k): Word => ({ key: spotKey('other', k, unit), side: 'other', k, unit, text: c.text, ref: c.ref,
				pos: lo + ((k + 0.5) / Math.max(1, o.cols.length)) * span, pad: k === 0 && unit > 0 ? 13 : 0, first: k === 0 && unit > 0 }));
		});
		return [other, src, tr];
	});
	$effect(() => { void m.id; pinned = null; hovered = null; });

	const valueAt = (x: (number | null)[][] | null, i: number, j: number) => { const v = x?.[i]?.[j]; return typeof v === 'number' ? v : null; };
	const lit = (v: number | null) => v !== null && v !== 0;
	const lines = $derived.by(() => {
		const out: BandLine[] = [];
		const line = (key: string, from: string, to: string, v: number) => out.push({ key, from, to, stroke: stroke(v), width: weight(v), opacity: strength(v) });
		m.cols.forEach((_, i) => m.rows.forEach((_, j) => {
			const v = valueAt(values, i, j);
			if (!lit(v)) return;
			if (focus && !((focus.side === 'row' && focus.at === j) || (focus.side === 'col' && focus.at === i))) return;
			line(`${i} ${j}`, spotKey('row', j), spotKey('col', i), v!);
		}));
		others.forEach((o, u) => {
			const x = matrixOf(o);
			o.cols.forEach((_, i) => o.rows.forEach((r, jo) => {
				const j = m.rows.findIndex((c) => c.ref === r.ref), v = valueAt(x, i, jo);
				if (j < 0 || !lit(v)) return;
				if (focus && !((focus.side === 'row' && focus.at === j) || (focus.side === 'other' && focus.unit === u && focus.at === i))) return;
				line(`o${u} ${i} ${jo}`, spotKey('other', i, u), spotKey('row', j), v!);
			}));
		});
		return out;
	});
	// allowed is 0 or 1: a thin line for each pair allowed. A score's line is as wide and as strong as its value.
	const binary = $derived(shown === 'allowed');
	const stroke = (v: number) => shown === 'difference' ? (v > 0 ? 'var(--m-gain)' : 'var(--m-loss)') : 'var(--ink)';
	const weight = (v: number) => binary ? 1 : 0.5 + 3.5 * Math.min(1, Math.abs(v));
	const strength = (v: number) => binary ? 0.55 : 0.15 + 0.85 * Math.min(1, Math.abs(v));
	/** A value to two places, a small one to two significant digits (never "-0.00"). */
	const fmt = (v: number | null) => {
		if (v === null) return '—';
		if (v === 0) return '0';
		const said = Math.abs(v) < 0.01 ? v.toPrecision(2) : v.toFixed(2);
		return shown === 'difference' && v > 0 ? `+${said}` : said;
	};

	// The focused word's numbers: a source word's against each translation word (and the other's), a translation word's
	// against each source word.
	const readout = $derived.by(() => {
		if (!focus) return null;
		if (focus.side === 'col') return { word: m.cols[focus.at]?.text, against: m.rows.map((r, j) => ({ text: r.text, v: valueAt(values, focus.at, j) })) };
		if (focus.side === 'other') {
			const o = others[focus.unit!];
			return o && { word: o.cols[focus.at]?.text, against: o.rows.map((r, j) => ({ text: r.text, v: valueAt(matrixOf(o), focus.at, j) })) };
		}
		return { word: m.rows[focus.at]?.text, against: [...m.cols.map((c, i) => ({ text: c.text, v: valueAt(values, i, focus.at) })),
			...others.flatMap((o) => { const jo = o.rows.findIndex((r) => r.ref === m.rows[focus.at]?.ref), x = matrixOf(o);
				return jo < 0 ? [] : o.cols.map((c, i) => ({ text: `${c.text}*`, v: valueAt(x, i, jo) })); })] };
	});

	/** A word clicked: pinned (or unpinned); a source or translation word is also selected on the timeline. The other
	 * translation's word is only pinned: selecting it would show its own unit, away from this comparison. */
	function click(w: Word) {
		const f: NonNullable<Focus> = { side: w.side, at: w.k, unit: w.unit };
		const same = pinned && pinned.side === f.side && pinned.at === f.at && pinned.unit === f.unit;
		pinned = same ? null : f;
		if (!same && w.side !== 'other') onpick(w.ref);
	}
	const isOn = (w: Word) => focus?.side === w.side && focus.at === w.k && focus.unit === w.unit;
	const markOf = (w: Word) => w.side === 'other' ? '' : (w.side === 'row' ? hidden.rows : hidden.cols).has(w.k) ? 'hidden'
		: (w.side === 'row' ? loose.rows : loose.cols).has(w.k) ? 'loose' : '';
	const titleOf = (w: Word) => `${w.side === 'other' ? `${others[w.unit!]?.id}: ` : ''}${w.ref}${markOf(w) === 'hidden' ? ': not shown by the player'
		: markOf(w) === 'loose' ? ': no link after sharpening' : ''}`;
	const cellColour = (v: number | null) => v === null ? 'transparent' : shown === 'difference'
		? `color-mix(in srgb, ${v > 0 ? 'var(--m-gain)' : 'var(--m-loss)'} ${Math.round(Math.min(1, Math.abs(v)) * 100)}%, transparent)`
		: `color-mix(in srgb, var(--ink) ${Math.round(Math.max(0, Math.min(1, v)) * 85)}%, transparent)`;
	const short = (ref: string) => ref.slice(ref.indexOf('.') + 1);
</script>

{#snippet wordOf(w: Word)}
	{#if w.first}<span class="divider" title="a unit boundary of the other translation"></span>{/if}
	<button type="button" class="word {markOf(w)}" data-spot={w.key} class:other={w.side === 'other'} class:on={isOn(w)} class:sel={w.side !== 'other' && selected === w.ref} title={titleOf(w)}
		onpointerenter={() => (hovered = { side: w.side, at: w.k, unit: w.unit })} onclick={() => click(w)}>{w.text}</button>
{/snippet}

<div class="matching">
	<div class="head">
		<b title={m.id}>unit {merged?.id ?? m.id}</b> <span class="dim">{prefix} · {clock(m.t0)}–{clock(m.t1)} · {m.rows.length} × {m.cols.length} words</span>
		<span class="modes" role="group" aria-label="matrix">
			{#each modes as k (k)}<button type="button" aria-pressed={shown === k} onclick={() => (mode = k)}>{k === 'difference' ? 'sharp − raw' : k}</button>{/each}
		</span>
		{#if canOther}<label title="the {otherName}' units on the same source words: their words above the source's, and their matrices beside this one"><input type="checkbox" bind:checked={withOther} /> beside the {otherName}</label>{/if}
		{#if shown === 'difference'}<span class="dim"><span class="gain">gained</span> and <span class="loss">lost</span> by sharpening</span>{/if}
		{#if hidden.rows.size || hidden.cols.size}<span class="dim"><s class="hidden">struck</s>: not shown by the player</span>{/if}
		{#if loose.rows.size || loose.cols.size}<span class="dim"><span class="loose">dotted</span>: no link after sharpening</span>{/if}
	</div>
	<div class="under">
		{#if readout}
			<p class="readout"><b>{readout.word}</b>{#each readout.against as a, k (k)}<span class:dim={!lit(a.v)}>{a.text} {fmt(a.v)}</span>{/each}{#if others.length && focus?.side === 'row'}<span class="dim">(* the {otherName})</span>{/if}</p>
		{:else if units.length}
			<ul class="from">
				<li class="dim">{units.length > 1 ? `merged from ${units.length} units${why ? ` (${why})` : ''}:` : 'from:'}</li>
				{#each units as u (u.ref)}
					<li><button type="button" class="ref" onclick={() => onpick(u.ref)}>{short(u.ref)}</button>{#if u.item?.from.length}<span class="dim arrow">←</span>{#each u.item.from as f (f)}<button type="button" class="ref dim" title={resolve(stages, f)?.text ?? ''} onclick={() => onpick(f)}>{short(f)}</button>{/each}{/if}</li>
				{/each}
				{#if kept}<li class="dim">boundary at its start: {kept}</li>{/if}
				<li class="dim">· hover or click a word for its numbers</li>
			</ul>
		{/if}
	</div>
	<div class="body" bind:this={bodyEl} style:--cell="{cellPx}px" style:--heat-head="{HEAD}px" style:--heat-side="{SIDE}px">
		<WordBands {lists} {lines} rowClass={['other', 'src', 'tr']} labels={[others.length ? otherName : '', 'source', mine]} fill={room.h || undefined} word={wordOf} onleave={() => (hovered = null)} />
		{#if grids.length}
			<div class="heat" role="presentation" onpointerleave={() => (cell = null)}>
				<p class="dim cell">{#if cell && grids[cell.k]}{@const g = grids[cell.k]}{g.x.rows[cell.j]?.text} → {g.x.cols[cell.i]?.text}: <b>{fmt(valueAt(g.values, cell.i, cell.j))}</b>{:else}{shown === 'difference' ? 'sharp − raw' : shown}: a row is a translation word, a column a source word{/if}</p>
				<div class="grids">
					{#each grids as g, k (g.x.id)}
						{@const own = g.other < 0}
						<table title={g.x.id}>
							<thead><tr><th class="name" class:own>{g.name}</th>{#each g.x.rows as r, j (j)}<th class="v" class:on={focus?.side === 'row' && m.rows[focus.at]?.ref === r.ref} title={r.ref}><span>{r.text}</span></th>{/each}</tr></thead>
							<tbody>
								{#each g.x.cols as c, i (i)}
									{@const rowOn = own ? focus?.side === 'col' && focus.at === i : focus?.side === 'other' && focus.unit === g.other && focus.at === i}
									<tr>
										<th class:on={rowOn} title={c.ref}>{c.text}</th>
										{#each g.x.rows as r, j (j)}
											{@const v = valueAt(g.values, i, j)}
											<td style:background={cellColour(v)} class:on={rowOn || (focus?.side === 'row' && m.rows[focus.at]?.ref === r.ref)}
												title="{r.text} → {c.text}: {fmt(v)}" onpointerenter={() => (cell = { k, i, j })}></td>
										{/each}
									</tr>
								{/each}
							</tbody>
						</table>
					{/each}
				</div>
			</div>
		{/if}
	</div>
</div>

<style>
	.matching { --m-gain: #2e7d32; --m-loss: #c0392b; padding: 6px 12px; overflow: auto; min-height: 0; display: grid; grid-template-rows: auto auto minmax(0, 1fr); grid-template-columns: minmax(0, 1fr); }
	@media (prefers-color-scheme: dark) { :global(:root:not([data-theme='light'])) .matching { --m-gain: #7bc47f; --m-loss: #f08a80; } }
	:global(:root[data-theme='dark']) .matching { --m-gain: #7bc47f; --m-loss: #f08a80; }
	.head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
	.dim { color: var(--dim); }
	.modes { display: inline-flex; }
	.modes button { font: inherit; padding: 1px 8px; border: 1px solid var(--rule); background: var(--bg); color: var(--ink); margin-left: -1px; cursor: pointer; }
	.modes button[aria-pressed='true'] { background: var(--ink); color: var(--bg); }
	.under { min-height: 1.5em; margin-top: 4px; font-size: 12px; overflow: hidden; white-space: nowrap; }
	.from { margin: 0; padding: 0; list-style: none; display: flex; gap: 0 14px; }
	.from .ref + .ref { margin-left: 6px; }
	.from .arrow { margin: 0 4px; }
	.ref { font: inherit; background: none; border: 0; padding: 0; cursor: pointer; color: inherit; text-decoration: underline; text-decoration-color: var(--rule); }
	.ref.dim { color: var(--dim); }
	.body { display: flex; gap: 12px 20px; align-items: flex-start; margin-top: 6px; min-height: 0; }
	.heat { flex: none; max-width: 50%; }
	.grids { display: flex; gap: 18px; align-items: flex-start; }
	.divider { width: 0; border-left: 1px solid var(--dim); margin: 0 6px; align-self: stretch; }
	.word { font: 13px/1.2 system-ui, var(--jp, sans-serif); padding: 2px 5px; border: 1px solid var(--rule); border-radius: 3px; background: var(--bg); color: var(--ink); cursor: pointer; white-space: nowrap; }
	.word.other { border-style: dashed; color: var(--dim); }
	.word.on { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); }
	.word.sel { outline: 2px solid var(--tl-pick, #d9730d); outline-offset: 1px; }
	.word.hidden, s.hidden { text-decoration: line-through; text-decoration-color: var(--m-loss); }
	.word.hidden { border-style: dashed; border-color: var(--m-loss); color: var(--dim); }
	.word.loose, span.loose { text-decoration: underline dotted var(--m-loss); text-underline-offset: 3px; }
	.heat table { border-collapse: collapse; font-size: 11px; }
	.heat th { font-weight: normal; color: var(--dim); text-align: right; padding: 0 4px; max-width: var(--heat-side); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1; }
	.heat th.name { text-transform: uppercase; letter-spacing: .04em; text-align: left; vertical-align: bottom; padding-bottom: 3px; }
	.heat th.name.own { color: var(--ink); font-weight: 600; }
	.heat th.v { padding: 0; height: var(--heat-head); max-width: none; vertical-align: bottom; }
	.heat th.v span { display: inline-block; writing-mode: vertical-rl; max-height: var(--heat-head); overflow: hidden; padding: 2px 0; }
	.heat th.on { color: var(--ink); font-weight: 600; }
	.heat td { width: var(--cell); height: var(--cell); min-width: var(--cell); border: 1px solid var(--rule); padding: 0; }
	.heat td.on { border-color: var(--dim); }
	.cell { margin: 0 0 4px; font-size: 12px; min-height: 1.4em; }
	.gain { color: var(--m-gain); }
	.loss { color: var(--m-loss); }
	.readout { margin: 0; display: flex; gap: 0 10px; }
</style>
