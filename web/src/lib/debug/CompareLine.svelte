<script lang="ts">
	import { resolve, type Item, type Matching, type StageFile } from './bundle';
	import { WARN_DT_MS, hybridWords, linePairs, pairStroke, timeOrigin, words, type Note, type Origin, type Pair } from './compare';
	import { clock } from './view';
	import WordBands, { type BandLine } from './WordBands.svelte';

	// A subtitle line's compare matching, source over source: its words above (each shaded by its CTC score, as the
	// timeline shades it), the transcript's words counted with it below, a line for each equal pair coloured by how far
	// apart their starts are, a dashed one for each pair of different words and a finely dashed quiet one for spelling
	// or two sounds; a word only written or only heard outlined, with no line, and a sound on one side dashed quietly. With a hybrid, its words for the line in a third row (inferred: by its lines' overlap in
	// time), each marked with where its start came from as far as equal starts tell. Hovering a pair or a word shows its
	// texts and times; clicking a word selects it on the timeline, the cursor at its start (onpick).
	let { stages, matching: m, selected = null, onpick }: {
		stages: StageFile[]; matching: Matching; selected?: string | null; onpick: (ref: string) => void;
	} = $props();

	type Side = 'sub' | 'heard' | 'hybrid';
	type Word = { key: string; side: Side; k: number; ref: string; text: string; pos: number; pad: number; item?: Item; origin?: Origin };
	const all = $derived(words(stages));
	const pairs = $derived(linePairs(stages, m));
	const line = $derived(resolve(stages, `subtitles.src.lines/${m.attrs.line}`));
	const hasHybrid = $derived(stages.some((s) => s.variant === 'hybrid'));
	const hybrid = $derived(hasHybrid ? hybridWords(stages, line ?? m) : []);
	const pairOf = (side: 'row' | 'col', k: number) => pairs.findIndex((p) => p[side] === k);

	const lists = $derived.by(() => {
		const sub: Word[] = m.rows.map((r, k) => {
			const item = all.get(r.ref);
			return { key: `sub ${k}`, side: 'sub', k, ref: r.ref, text: r.text, pos: item?.t0 ?? m.t0, pad: typeof item?.attrs.score === 'number' ? 26 : 0, item };
		});
		const heard: Word[] = m.cols.map((c, k) => {
			const item = all.get(c.ref), p = pairs[pairOf('col', k)];
			return { key: `heard ${k}`, side: 'heard', k, ref: c.ref, text: c.text, pos: p?.row != null ? sub[p.row].pos : item?.t0 ?? m.t0, pad: 0, item };
		});
		const made: Word[] = hybrid.map((h, k) => ({ key: `hybrid ${k}`, side: 'hybrid', k, ref: h.ref, text: h.item.text, pos: h.item.t0, pad: 22,
			item: h.item, origin: timeOrigin(stages, h.item, m) }));
		return [sub, heard, made];
	});

	// The pair hovered (by its place in pairs), from its line or either of its words; or a word with no pair.
	let hovered = $state<{ pair: number } | { word: Word } | null>(null);
	$effect(() => { void m.id; hovered = null; });
	const signed = (dt: number | null) => (dt === null ? 'no dt' : `${dt > 0 ? '+' : ''}${dt} ms`);
	const at = (i: Item | undefined) => (i ? `${clock(i.t0, 1)}${i.attrs.timed === false ? ' (untimed: its line’s)' : ''}` : '?');
	const KIND: Record<Pair['kind'], string> = { equal: 'equal', spelling: 'spelling', sound: 'sound', different: 'different',
		'only-written': 'only written', 'only-heard': 'only heard' };
	const NOTE: Record<Note, string> = { split: 'a run cut differently', script: 'in another script', homophone: 'a homophone' };
	const kindOfPair = (p: Pair) => `${KIND[p.kind]}${p.notes?.length ? ` (${p.notes.map((n) => NOTE[n]).join(', ')})` : ''}`;
	function describe(p: Pair): string {
		const a = p.row !== null ? m.rows[p.row] : null, b = p.col !== null ? m.cols[p.col] : null;
		if (a && b) return `${a.text} → ${b.text}: ${kindOfPair(p)}, written ${at(all.get(a.ref))}, heard ${at(all.get(b.ref))}, dt ${signed(p.dt)}`;
		const w = a ?? b!;
		return `${w.text}: ${kindOfPair(p)}, ${at(all.get(w.ref))}`;
	}
	const lines = $derived(pairs.flatMap((p, n): BandLine[] => {
		if (p.row === null || p.col === null) return [];
		const on = hovered && 'pair' in hovered && hovered.pair === n, { stroke, dash } = pairStroke(p);
		return [{ key: `p${n}`, from: `sub ${p.row}`, to: `heard ${p.col}`, title: describe(p), stroke, dash,
			width: (p.kind === 'equal' ? 2 : 1.5) + (on ? 1.5 : 0), opacity: on || !hovered ? 0.95 : 0.35 }];
	}));

	const ORIGIN: Record<Origin['from'], [string, string]> = {
		subtitle: ['S', 'the subtitle word’s'], transcript: ['T', 'the transcript word’s'], both: ['S=T', 'both sources’ (equal there)'],
		own: ['own', 'neither source word’s: its own'], untimed: ['–', 'none: it has no times of its own']
	};
	// A subtitle word's CTC score (a hybrid's words may carry one over from the word they were made from: not shown).
	const scoreOf = (w: Word) => (w.side === 'sub' && typeof w.item?.attrs.score === 'number' ? w.item.attrs.score : null);
	const kindOf = (w: Word) => w.side === 'hybrid' ? `from-${w.origin!.from}` : pairs[pairOf(w.side === 'sub' ? 'row' : 'col', w.k)]?.kind ?? 'none';
	function titleOf(w: Word): string {
		const score = scoreOf(w), base = `${w.ref} ${at(w.item)}`;
		if (w.side === 'sub') return `${base}, CTC score ${score === null ? 'none' : score.toFixed(2)}`;
		if (w.side === 'heard') return base;
		const o = w.origin!, from = 'word' in o ? ` (${o.word}${o.heard ? `, ${o.heard}` : ''})` : '';
		return `${base}. Its start is ${ORIGIN[o.from][1]}${from}: inferred from equal starts, not recorded. Shown with this line because its hybrid line overlaps it in time (inferred).`;
	}
	function hover(w: Word) {
		const n = w.side === 'hybrid' ? -1 : pairOf(w.side === 'sub' ? 'row' : 'col', w.k);
		hovered = n >= 0 ? { pair: n } : { word: w };
	}
	function said(w: Word): string {
		if (w.side !== 'hybrid') return `${w.text}: ${titleOf(w)}`;
		const o = w.origin!;
		return `${w.text} (hybrid) ${at(w.item)}: its start is ${ORIGIN[o.from][1]}${'word' in o ? ` (${all.get(o.word)?.text ?? o.word})` : ''}, inferred from equal starts`;
	}
	const readout = $derived(!hovered ? null : 'pair' in hovered ? describe(pairs[hovered.pair]) : said(hovered.word));
	const isOn = (w: Word) => !!hovered && ('word' in hovered ? hovered.word.key === w.key
		: w.side !== 'hybrid' && pairs[hovered.pair]?.[w.side === 'sub' ? 'row' : 'col'] === w.k);
	const a = $derived(m.attrs as Record<string, number | null>);
</script>

{#snippet wordOf(w: Word)}
	{@const score = scoreOf(w)}
	<button type="button" class="word {w.side} {kindOf(w)}" data-spot={w.key} class:on={isOn(w)} class:sel={selected === w.ref} class:scored={score !== null} title={titleOf(w)}
		style:--score={score === null ? null : `${Math.round((0.08 + 0.42 * Math.max(0, Math.min(1, score))) * 100)}%`}
		onpointerenter={() => hover(w)} onclick={() => onpick(w.ref)}>{w.text}{#if score !== null}<small>{score.toFixed(2)}</small>{/if}{#if w.origin}<small class="origin">{ORIGIN[w.origin.from][0]}</small>{/if}</button>
{/snippet}

<div class="line">
	<div class="head">
		<b title={m.id}>line {a.line}</b>
		<span class="dim">{clock(m.t0)}–{clock(m.t1)} · heard {a.heard_frac ?? '—'} · shift {a.shift_ms ?? 0} ms · {m.rows.length} × {m.cols.length} words</span>
		<span class="key" title="an equal pair's colour: how far apart its words start, from 0 to {WARN_DT_MS} ms or more either way">dt = transcript − subtitle, ms <i class="scale"></i> 0–{WARN_DT_MS}+</span>
		<span class="key" title="an equal pair one of whose words is untimed (its line's times), or a word of a run cut differently but its first: nothing says how far apart they are"><i class="dash untimed"></i> no dt</span>
		<span class="key"><i class="dash"></i> different</span>
		<span class="key"><i class="box only-written"></i> only written</span>
		<span class="key"><i class="box only-heard"></i> only heard</span>
		<span class="key" title="the same word with a vowel held or cut, or two vocal sounds; dashed on its own: a sound on one side only. None is a disagreement"><i class="dash minor"></i> spelling, sound</span>
		{#if lists[2].length}<span class="key" title="a hybrid word, shown with this line because its line overlaps it in time; its mark is where its start came from, inferred from equal starts with a word of this line of the same text: the subtitle word's (S), the transcript word's (T), both (S=T), or its own"><i class="box hybrid"></i> hybrid: S T S=T own, inferred</span>{/if}
	</div>
	<p class="readout">{#if readout}{readout}{:else}<span class="dim">hover a pair or a word for its times; click a word to hear it</span>{/if}</p>
	<WordBands {lists} {lines} rowClass={['sub', 'heard', 'hybrid']} labels={['subtitles', 'transcript', 'hybrid (lines by overlap, inferred)']} gaps={[0, 44, 24]} word={wordOf} online={(k) => (hovered = k ? { pair: Number(k.slice(1)) } : null)} onleave={() => (hovered = null)} />
	{#if hasHybrid && !lists[2].length}<p class="dim">No hybrid line overlaps this line by half the shorter of the two.</p>{/if}
</div>

<style>
	/* Its colours (--c-near, --c-dt, --c-differ, --c-written, --c-heard) are the source bench's (Compare.svelte). */
	.line { padding: 6px 12px; overflow: auto; min-height: 0; min-width: 0; }
	.head { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; font-size: 12px; }
	.head b { font-size: 13px; }
	.dim { color: var(--dim); }
	.key { white-space: nowrap; color: var(--dim); }
	.key i { display: inline-block; vertical-align: middle; margin-right: 3px; }
	.scale { width: 40px; height: 4px; background: linear-gradient(to right, var(--c-near), var(--c-dt)); }
	.dash { width: 18px; border-top: 2px dashed var(--c-differ); }
	.dash.untimed { border-top: 2px dotted var(--dim); }
	.dash.minor { border-top: 2px dashed var(--c-minor); }
	.box { width: 12px; height: 10px; border: 2px solid; border-radius: 2px; }
	.box.only-written { border-color: var(--c-written); }
	.box.only-heard { border-color: var(--c-heard); }
	.box.hybrid { border: 1px dashed var(--dim); }
	.readout { margin: 2px 0 2px; font-size: 12px; min-height: 1.4em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.word { font: 13px/1.2 system-ui, var(--jp, sans-serif); padding: 2px 5px; border: 1px solid var(--rule); border-radius: 3px; background: var(--bg); color: var(--ink); cursor: pointer; white-space: nowrap; }
	.word small { font-size: 10px; color: var(--dim); margin-left: 3px; }
	.word.scored { background: color-mix(in srgb, var(--ink) var(--score), var(--bg)); }
	.word.only-written { border: 2px solid var(--c-written); }
	.word.only-heard { border: 2px solid var(--c-heard); }
	.word.different { border-color: var(--c-differ); }
	.word.spelling, .word.sound { border: 1px dashed var(--c-minor); }
	.word.hybrid { border-style: dashed; }
	.word.from-own .origin { color: var(--c-dt); }
	.word.on { box-shadow: 0 0 0 1px var(--ink); }
	.word.sel { outline: 2px solid var(--tl-pick, #d9730d); outline-offset: 1px; }
</style>
