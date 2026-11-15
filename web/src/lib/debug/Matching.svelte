<script lang="ts">
	import { tick } from 'svelte';
	import { resolve, type Matching, type StageFile } from './bundle';
	import { difference, dropped, findTrack, mergedRef, overlapping, translationOf, translationsOf } from './matching';
	import { clock } from './view';

	// A merged unit's word matching: its source words in a row, its translation words below, a line per pair weighted
	// by the chosen matrix (allowed, raw, sharp: [translation word][source word]) or by sharp − raw, and the same matrix
	// as a heatmap. Hovering or clicking a word keeps only its lines and shows its numbers; clicking also selects it on
	// the timeline (onpick). The other translation's units on the same source words can be shown above.
	let { stages, matching: m, selected = null, onpick }: {
		stages: StageFile[]; matching: Matching; selected?: string | null; onpick: (ref: string) => void;
	} = $props();

	type Mode = string; // a matrix's name, or 'difference'
	let mode = $state<Mode>('raw'), withOther = $state(false);
	// The word hovered, and the one clicked (kept until clicked again): its side and place.
	type Focus = { side: 'row' | 'col' | 'other'; at: number; unit?: number } | null;
	let hovered = $state<Focus>(null), pinned = $state<Focus>(null), cell = $state<{ i: number; j: number } | null>(null);
	const focus = $derived(hovered ?? pinned);

	const modes = $derived([...['allowed', 'raw', 'sharp'].filter((k) => m.matrices[k]), ...Object.keys(m.matrices).filter((k) => !['allowed', 'raw', 'sharp'].includes(k)),
		...(m.matrices.raw && m.matrices.sharp ? ['difference'] : [])]);
	const shown = $derived(modes.includes(mode) ? mode : (modes.includes('raw') ? 'raw' : modes[0]));
	const matrixOf = (x: Matching) => (shown === 'difference' ? difference(x) : x.matrices[shown]) ?? null;
	const values = $derived(matrixOf(m));
	const drop = $derived(dropped(m));
	const prefix = $derived(translationOf(m.id));
	const variant = $derived(prefix.slice(0, prefix.lastIndexOf('.')));
	const canOther = $derived(translationsOf(stages, variant).length > 1);
	const others = $derived(withOther && canOther ? overlapping(stages, m) : []);

	// Where the unit came from: its merged item, the units it was merged from and why, each unit's lines.
	const merged = $derived(resolve(stages, mergedRef(m.id)));
	const units = $derived((merged?.from ?? []).map((ref) => ({ ref, item: resolve(stages, ref) })));
	const why = $derived(merged?.attrs.why);
	const kept = $derived(findTrack(stages, `${prefix}.boundaries.merged`)?.items?.find((i) => String(i.attrs.unit) === merged?.id)?.attrs.reason);

	// The words' boxes, measured once laid out: their middles across and their top and bottom, in the diagram's px.
	let box = $state<HTMLDivElement>(), size = $state({ w: 0, h: 0 });
	type Spot = { x: number; top: number; bottom: number };
	let spots = $state<{ rows: Spot[]; cols: Spot[]; other: Spot[][] }>({ rows: [], cols: [], other: [] });
	async function measure() {
		await tick();
		if (!box) return;
		const origin = box.getBoundingClientRect();
		const read = (sel: string) => [...box!.querySelectorAll<HTMLElement>(sel)].map((el) => {
			const r = el.getBoundingClientRect();
			return { x: r.left - origin.left + r.width / 2 + box!.scrollLeft, top: r.top - origin.top, bottom: r.bottom - origin.top };
		});
		spots = { rows: read('.src .word'), cols: read('.tr .word'), other: others.map((_, u) => read(`.other .word[data-unit="${u}"]`)) };
		size = { w: box.scrollWidth, h: box.scrollHeight };
	}
	$effect(() => { void m; void others; void measure(); });
	$effect(() => {
		if (!box) return;
		const seen = new ResizeObserver(() => void measure());
		seen.observe(box);
		return () => seen.disconnect();
	});
	$effect(() => { void m.id; pinned = null; hovered = null; });

	type Line = { x0: number; y0: number; x1: number; y1: number; v: number; key: string };
	const valueAt = (x: (number | null)[][] | null, i: number, j: number) => { const v = x?.[i]?.[j]; return typeof v === 'number' ? v : null; };
	const lit = (v: number | null) => v !== null && Math.abs(v) >= 0.005;
	const lines = $derived.by(() => {
		const out: Line[] = [];
		const { rows, cols, other } = spots;
		if (rows.length !== m.rows.length || cols.length !== m.cols.length) return out;
		m.cols.forEach((_, i) => m.rows.forEach((_, j) => {
			const v = valueAt(values, i, j);
			if (!lit(v)) return;
			if (focus && !((focus.side === 'row' && focus.at === j) || (focus.side === 'col' && focus.at === i))) return;
			out.push({ x0: rows[j].x, y0: rows[j].bottom, x1: cols[i].x, y1: cols[i].top, v: v!, key: `${i} ${j}` });
		}));
		others.forEach((o, u) => {
			const x = matrixOf(o), at = other[u] ?? [];
			o.cols.forEach((_, i) => o.rows.forEach((r, jo) => {
				const j = m.rows.findIndex((c) => c.ref === r.ref), v = valueAt(x, i, jo);
				if (j < 0 || !lit(v) || !at[i]) return;
				if (focus && !((focus.side === 'row' && focus.at === j) || (focus.side === 'other' && focus.unit === u && focus.at === i))) return;
				out.push({ x0: at[i].x, y0: at[i].bottom, x1: rows[j].x, y1: rows[j].top, v: v!, key: `o${u} ${i} ${jo}` });
			}));
		});
		return out;
	});
	const stroke = (v: number) => shown === 'difference' ? (v > 0 ? 'var(--m-gain)' : 'var(--m-loss)') : 'var(--ink)';
	const fmt = (v: number | null) => v === null ? '—' : shown === 'difference' && v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2);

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

	function click(f: NonNullable<Focus>, ref: string) {
		const same = pinned && pinned.side === f.side && pinned.at === f.at && pinned.unit === f.unit;
		pinned = same ? null : f;
		if (!same) onpick(ref);
	}
	const cellColour = (v: number | null) => v === null ? 'transparent' : shown === 'difference'
		? `color-mix(in srgb, ${v > 0 ? 'var(--m-gain)' : 'var(--m-loss)'} ${Math.round(Math.min(1, Math.abs(v)) * 100)}%, transparent)`
		: `color-mix(in srgb, var(--ink) ${Math.round(Math.max(0, Math.min(1, v)) * 85)}%, transparent)`;
	const short = (ref: string) => ref.slice(ref.indexOf('.') + 1);
</script>

<div class="matching">
	<div class="head">
		<b title={m.id}>unit {merged?.id ?? m.id}</b> <span class="dim">{prefix} · {clock(m.t0)}–{clock(m.t1)} · {m.rows.length} × {m.cols.length} words</span>
		<span class="modes" role="group" aria-label="matrix">
			{#each modes as k (k)}<button type="button" aria-pressed={shown === k} onclick={() => (mode = k)}>{k === 'difference' ? 'sharp − raw' : k}</button>{/each}
		</span>
		{#if canOther}<label><input type="checkbox" bind:checked={withOther} /> other translation</label>{/if}
		{#if shown === 'difference'}<span class="dim"><span class="gain">gained</span> and <span class="loss">lost</span> by sharpening</span>{/if}
		{#if drop.rows.size || drop.cols.size}<span class="dim"><s class="drop">struck</s>: dropped by the player (sharp all 0, raw not)</span>{/if}
	</div>
	{#if units.length}
		<ul class="from">
			<li class="dim">{units.length > 1 ? `merged from ${units.length} units${why ? ` (${why})` : ''}:` : 'from:'}</li>
			{#each units as u (u.ref)}
				<li><button type="button" class="ref" onclick={() => onpick(u.ref)}>{short(u.ref)}</button>{#if u.item?.from.length}<span class="dim arrow">←</span>{#each u.item.from as f (f)}<button type="button" class="ref dim" title={resolve(stages, f)?.text ?? ''} onclick={() => onpick(f)}>{short(f)}</button>{/each}{/if}</li>
			{/each}
			{#if kept}<li class="dim">its start: {kept}</li>{/if}
		</ul>
	{/if}
	<p class="readout">{#if readout}<b>{readout.word}</b>{#each readout.against as a, k (k)}<span class:dim={!lit(a.v)}>{a.text} {fmt(a.v)}</span>{/each}{#if others.length && focus?.side === 'row'}<span class="dim">(* the other translation)</span>{/if}{:else}<span class="dim">hover or click a word for its numbers</span>{/if}</p>
	<div class="body">
		<div class="diagram" bind:this={box} onpointerleave={() => (hovered = null)} role="presentation">
			{#if others.length}
				<div class="row other">
					{#each others as o, u (o.id)}
						{#if u}<span class="divider" title="a unit boundary of the other translation"></span>{/if}
						{#each o.cols as c, i (i)}
							<button type="button" class="word" data-unit={u} class:on={focus?.side === 'other' && focus.unit === u && focus.at === i} title="{o.id}: {c.ref}"
								onpointerenter={() => (hovered = { side: 'other', at: i, unit: u })} onclick={() => click({ side: 'other', at: i, unit: u }, c.ref)}>{c.text}</button>
						{/each}
					{/each}
				</div>
			{/if}
			<div class="row src">
				{#each m.rows as r, j (j)}
					<button type="button" class="word" class:drop={drop.rows.has(j)} class:on={focus?.side === 'row' && focus.at === j} class:sel={selected === r.ref}
						title="{r.ref}{drop.rows.has(j) ? ': dropped by the player' : ''}" onpointerenter={() => (hovered = { side: 'row', at: j })} onclick={() => click({ side: 'row', at: j }, r.ref)}>{r.text}</button>
				{/each}
			</div>
			<div class="row tr">
				{#each m.cols as c, i (i)}
					<button type="button" class="word" class:drop={drop.cols.has(i)} class:on={focus?.side === 'col' && focus.at === i} class:sel={selected === c.ref}
						title="{c.ref}{drop.cols.has(i) ? ': dropped by the player' : ''}" onpointerenter={() => (hovered = { side: 'col', at: i })} onclick={() => click({ side: 'col', at: i }, c.ref)}>{c.text}</button>
				{/each}
			</div>
			<svg width={size.w} height={size.h} aria-hidden="true">
				{#each lines as l (l.key)}
					<line x1={l.x0} y1={l.y0} x2={l.x1} y2={l.y1} stroke={stroke(l.v)} stroke-width={0.5 + 3.5 * Math.min(1, Math.abs(l.v))} stroke-opacity={0.15 + 0.85 * Math.min(1, Math.abs(l.v))} />
				{/each}
			</svg>
		</div>
		{#if values}
			<div class="heat">
				<table onpointerleave={() => (cell = null)}>
					<thead><tr><th></th>{#each m.rows as r, j (j)}<th class="v" class:on={focus?.side === 'row' && focus.at === j} title={r.ref}>{r.text}</th>{/each}</tr></thead>
					<tbody>
						{#each m.cols as c, i (i)}
							<tr>
								<th class:on={focus?.side === 'col' && focus.at === i} title={c.ref}>{c.text}</th>
								{#each m.rows as r, j (j)}
									{@const v = valueAt(values, i, j)}
									<td style:background={cellColour(v)} class:on={(focus?.side === 'row' && focus.at === j) || (focus?.side === 'col' && focus.at === i)}
										title="{r.text} → {c.text}: {fmt(v)}" onpointerenter={() => (cell = { i, j })}></td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
				<p class="dim cell">{#if cell}{m.rows[cell.j]?.text} → {m.cols[cell.i]?.text}: <b>{fmt(valueAt(values, cell.i, cell.j))}</b>{:else}hover a cell for its value{/if}</p>
			</div>
		{/if}
	</div>
</div>

<style>
	.matching { --m-gain: #2e7d32; --m-loss: #c0392b; padding: 6px 12px; overflow: auto; min-height: 0; }
	@media (prefers-color-scheme: dark) { :global(:root:not([data-theme='light'])) .matching { --m-gain: #7bc47f; --m-loss: #f08a80; } }
	:global(:root[data-theme='dark']) .matching { --m-gain: #7bc47f; --m-loss: #f08a80; }
	.head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
	.dim { color: var(--dim); }
	.modes { display: inline-flex; }
	.modes button { font: inherit; padding: 1px 8px; border: 1px solid var(--rule); background: var(--bg); color: var(--ink); margin-left: -1px; cursor: pointer; }
	.modes button[aria-pressed='true'] { background: var(--ink); color: var(--bg); }
	.from { margin: 4px 0 0; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: 0 14px; font-size: 12px; }
	.from .ref + .ref { margin-left: 6px; }
	.from .arrow { margin: 0 4px; }
	.ref { font: inherit; background: none; border: 0; padding: 0; cursor: pointer; color: inherit; text-decoration: underline; text-decoration-color: var(--rule); }
	.ref.dim { color: var(--dim); }
	.body { display: flex; gap: 12px 16px; align-items: flex-start; margin-top: 6px; }
	.diagram { position: relative; overflow-x: auto; min-width: 0; flex: 0 1 auto; padding-bottom: 4px; }
	.heat { flex: none; }
	.row { display: flex; gap: 4px; width: max-content; position: relative; z-index: 1; }
	.row + .row { margin-top: 64px; }
	.divider { width: 0; border-left: 1px solid var(--dim); margin: 0 6px; align-self: stretch; }
	.word { font: 13px/1.2 system-ui, var(--jp, sans-serif); padding: 2px 5px; border: 1px solid var(--rule); border-radius: 3px; background: var(--bg); color: var(--ink); cursor: pointer; white-space: nowrap; }
	.other .word { border-style: dashed; color: var(--dim); }
	.word.on { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); }
	.word.sel { outline: 2px solid var(--tl-pick, #d9730d); outline-offset: 1px; }
	.word.drop, s.drop { text-decoration: line-through; text-decoration-color: var(--m-loss); }
	.word.drop { border-style: dashed; border-color: var(--m-loss); }
	svg { position: absolute; left: 0; top: 0; pointer-events: none; overflow: visible; }
	.heat table { border-collapse: collapse; font-size: 11px; }
	.heat th { font-weight: normal; color: var(--dim); text-align: right; padding: 0 4px; max-width: 80px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.heat th.v { writing-mode: vertical-rl; text-align: left; padding: 4px 0; max-height: 90px; max-width: none; }
	.heat th.on { color: var(--ink); font-weight: 600; }
	.heat td { width: 13px; height: 13px; min-width: 13px; border: 1px solid var(--rule); padding: 0; }
	.heat td.on { border-color: var(--dim); }
	.cell { margin: 4px 0 0; font-size: 12px; }
	.gain { color: var(--m-gain); }
	.loss { color: var(--m-loss); }
	.readout { margin: 4px 0 0; font-size: 12px; display: flex; flex-wrap: wrap; gap: 0 10px; min-height: 1.4em; }
</style>
