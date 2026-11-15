<script lang="ts" module>
	/** A word of a row: its key (unique among all rows), text, where along the diagram it falls (pos: rows are cut into
	 * bands together, by pos) and any px its markup adds beside the text's own width and padding. */
	export type BandWord = { key: string; text: string; pos: number; pad?: number };
	/** A line from a word in a row above (from) to one in a row below (to), by key, with its stroke. */
	export type BandLine = { key: string; from: string; to: string; stroke: string; width: number; opacity: number; dash?: string; title?: string };
</script>

<script lang="ts" generics="W extends BandWord">
	import { tick, type Snippet } from 'svelte';
	import { bands } from './matching';

	// Rows of words, one under another, laid in bands no wider than the diagram (the rows cut together, a word that would
	// overflow its row starting the next band), with lines between words of different rows. The caller draws each word
	// (`word`): an element with data-spot={w.key}, which the lines are measured from. A line with a title can be hovered
	// (online). `labels`: each row's name, written in a gutter at its left; `gaps`: the px above each row after the
	// first (56: room for the lines between them). `fill`: the height (px) there is for the diagram: words that fit in one
	// band are spread over it, the lines between them longer and easier to tell apart.
	let { lists, lines, rowClass = [], labels = [], gaps = [], fill, word, online, onleave }: {
		lists: W[][]; lines: BandLine[]; rowClass?: string[]; labels?: string[]; gaps?: number[]; fill?: number; word: Snippet<[W]>;
		online?: (key: string | null) => void; onleave?: () => void;
	} = $props();

	let box = $state<HTMLDivElement>(), room = $state(0), font = $state('13px system-ui, sans-serif');
	let measurer: CanvasRenderingContext2D | null = null;
	const widthOf = (text: string) => {
		measurer ??= document.createElement('canvas').getContext('2d');
		if (!measurer) return text.length * 8 + 12;
		measurer.font = font;
		return Math.ceil(measurer.measureText(text).width) + 12; // its padding and border
	};
	const LABELS = 72; // the gutter the rows' names are written in, when they have any
	const named = $derived(labels.some(Boolean));
	const laid = $derived(room ? bands(lists.map((l) => l.map((w) => ({ w, pos: w.pos, width: widthOf(w.text) + (w.pad ?? 0) }))), room - (named ? LABELS : 0)) : []);

	const spread = $derived.by(() => {
		const rows = lists.filter((l) => l.length).length;
		if (fill === undefined || laid.length !== 1 || rows < 2) return undefined;
		return Math.round(Math.max(44, Math.min(150, (fill - rows * 24 - 12) / (rows - 1))));
	});
	// The words' boxes, measured once laid out: their middles across and their top and bottom, in the diagram's px.
	type Spot = { x: number; top: number; bottom: number };
	let spots = $state<Map<string, Spot>>(new Map()), size = $state({ w: 0, h: 0 });
	async function measure() {
		await tick();
		if (!box) return;
		const origin = box.getBoundingClientRect(), found = new Map<string, Spot>();
		for (const el of box.querySelectorAll<HTMLElement>('[data-spot]')) {
			const r = el.getBoundingClientRect();
			found.set(el.dataset.spot!, { x: r.left - origin.left + r.width / 2, top: r.top - origin.top, bottom: r.bottom - origin.top });
		}
		spots = found;
		size = { w: box.clientWidth, h: box.scrollHeight };
	}
	$effect(() => { void laid; void spread; void measure(); });
	$effect(() => {
		if (!box) return;
		const css = getComputedStyle(box);
		font = `13px system-ui, ${css.getPropertyValue('--jp').trim() || 'sans-serif'}`;
		// The new width is laid out at the next frame: laying it out inside the observer's callback changes the box's
		// height, which may change its width again (a scrollbar), a loop the browser reports as an error.
		let frame = 0;
		const seen = new ResizeObserver(() => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => { if (box) { room = Math.max(120, box.clientWidth); void measure(); } });
		});
		seen.observe(box);
		return () => { seen.disconnect(); cancelAnimationFrame(frame); };
	});

	const drawn = $derived(lines.flatMap((l) => {
		const a = spots.get(l.from), b = spots.get(l.to);
		return a && b ? [{ ...l, x0: a.x, y0: a.bottom, x1: b.x, y1: b.top }] : [];
	}));
</script>

<div class="diagram" class:named class:one={spread !== undefined} style:--names="{LABELS}px" bind:this={box} onpointerleave={() => onleave?.()} role="presentation">
	{#each laid as band, b (b)}
		<div class="band">
			{#each band as row, r (r)}
				{#if lists[r].length}
					<div class="row {rowClass[r] ?? ''}" data-label={labels[r] || undefined} style:margin-top={r > 0 && (gaps[r] ?? spread) !== undefined ? `${gaps[r] ?? spread}px` : undefined}>{#each row as w (w.w.key)}{@render word(w.w)}{/each}</div>
				{/if}
			{/each}
		</div>
	{/each}
	<svg width={size.w} height={size.h} aria-hidden={online ? undefined : 'true'}>
		{#each drawn as l (l.key)}
			<line x1={l.x0} y1={l.y0} x2={l.x1} y2={l.y1} stroke={l.stroke} stroke-width={l.width} stroke-opacity={l.opacity} stroke-dasharray={l.dash} />
			{#if online && l.title}
				<line class="hit" x1={l.x0} y1={l.y0} x2={l.x1} y2={l.y1} role="presentation" onpointerenter={() => online(l.key)} onpointerleave={() => online(null)}><title>{l.title}</title></line>
			{/if}
		{/each}
	</svg>
</div>

<style>
	.diagram { position: relative; min-width: 0; flex: 1 1 0; padding-bottom: 4px; }
	.band + .band { margin-top: 18px; padding-top: 10px; border-top: 1px dashed var(--rule); }
	.row { display: flex; gap: 4px; min-height: 22px; position: relative; z-index: 1; }
	.row + .row { margin-top: 56px; }
	.named .row { padding-left: var(--names); }
	.one .row { justify-content: space-around; }
	.row[data-label]::before { content: attr(data-label); position: absolute; left: 0; top: 50%; transform: translateY(-50%); width: calc(var(--names) - 8px); line-height: 1.1;
		font-size: 10px; color: var(--dim); text-transform: uppercase; letter-spacing: .04em; }
	svg { position: absolute; left: 0; top: 0; pointer-events: none; overflow: visible; }
	.hit { stroke: transparent; stroke-width: 9; pointer-events: stroke; }
</style>
