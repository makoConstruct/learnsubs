<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type { StageFile } from './bundle';
	import { comparePairs } from './compare';
	import { drawLane, drawLinks, drawPairLinks, drawRuler, readPalette, type Palette } from './draw';
	import { crowded, drawGuides, guides, legend, type Guide } from './guides';
	import { Links, at, clock, fileTimes, fit, follow, groups, hit, index, lanes, laneHeight, links, linksShown, pairLinks, pan, place, rows, x, zoom, type Group, type Joined, type Laid, type Rows, type View } from './view';

	// Every stage's tracks as lanes on the audio's timeline, grouped by variant and translation, with the links from
	// each item to what it was made from (slanted where it moved). Wheel zooms at the pointer, drag pans, a click
	// selects; space plays the run's audio from the cursor, ←/→ move it, +/− zoom at it, f fits the run. Lanes are drawn at
	// most once a frame, and only those in sight (and again when they come into sight). A run of both sources has its
	// compared words joined across the two variants' word lanes (compareLinks).
	let {
		stages, variants, duration, audio: audioUrl, focus = null,
		view = $bindable(), selected = $bindable(null), cursor = $bindable(0), boundaries = $bindable(true), compareLinks = $bindable(true)
	}: {
		stages: StageFile[]; variants: string[]; duration: number | null;
		/** The run's audio's URL; null while it is being extracted. */
		audio: string | null;
		/** The selected stage: the timeline scrolls to its lanes when it changes, and outlines them. */
		focus?: { key: string; tracks: string[] } | null;
		view?: View; selected?: string | null; cursor?: number; boundaries?: boolean; compareLinks?: boolean;
	} = $props();

	const LABEL_W = 132, RULER_H = 22, HEAD_H = 18, GAP = 3;
	const HIDDEN_KEY = 'learnsubs.debug.hiddenLanes';

	let hidden = $state(new Set<string>());
	let width = $state(0), pal = $state<Palette | null>(null), playing = $state(false), playMs = $state(0), playError = $state('');
	let scrollY = $state(0), viewH = $state(0), failed = $state<Record<string, string>>({});
	// The screen's pixel ratio (a lane is drawn again when it changes), and how many links aren't drawn, and which are.
	let dpr = $state(1), withheld = $state<{ show: 'all' | 'moved' | 'selected'; hidden: number }>({ show: 'all', hidden: 0 });
	// The compared pairs' links, as the links: which are drawn, and how many aren't.
	let pairsWithheld = $state<{ show: 'all' | 'moved' | 'selected'; hidden: number }>({ show: 'all', hidden: 0 }), pairCanvas = $state<HTMLCanvasElement>();
	// The boundary lanes whose lines through the lanes are withheld, too many in the view to tell apart.
	let crowdedLanes = $state<number[]>([]), guideCanvas = $state<HTMLCanvasElement>();
	let root: HTMLDivElement, scroller: HTMLDivElement, content: HTMLDivElement, area = $state<HTMLDivElement>(), ruler = $state<HTMLCanvasElement>(), linkCanvas = $state<HTMLCanvasElement>();
	let audio = $state<HTMLAudioElement>();
	const canvases = $state<Record<string, HTMLCanvasElement>>({});

	const all = $derived(lanes(stages));
	const pairs = $derived(comparePairs(stages));
	const film = $derived.by(() => {
		if (duration) return duration;
		let end = 1000;
		for (const t of all) end = Math.max(end, t.kind === 'level' ? (t.values?.length ?? 0) * (t.step_ms ?? 0) : (t.items ?? []).reduce((m, i) => Math.max(m, i.t1), 0));
		return end;
	});
	// Stacked rows by items array: the same array, kept across reads of a running job's files, is stacked once.
	const stacks = new WeakMap<object, Rows>();
	const layout = $derived.by(() => {
		const heads: { kind: string; label: string; top: number; translation: boolean }[] = [], laid: Laid[] = [];
		let top = 0;
		const shown = all.filter((t) => !hidden.has(t.id) && (boundaries || t.kind !== 'point'));
		let variant: string | null | undefined;
		for (const g of groups(shown, variants)) {
			if (g.variant !== variant || g.translation) {
				heads.push({ ...headOf(g), top, translation: !!g.translation });
				top += HEAD_H;
			}
			variant = g.variant;
			for (const track of g.tracks) {
				let stack: Rows | null = null;
				if (track.kind === 'interval' && track.items) {
					stack = stacks.get(track.items) ?? rows(track.items);
					stacks.set(track.items, stack);
				}
				const height = laneHeight(track, stack?.count ?? 1);
				laid.push({ track, top, height, stack });
				top += height + GAP;
			}
		}
		return { heads, laid, height: top };
	});
	const focused = $derived(new Set(focus?.tracks ?? []));
	// With the boundaries on, each boundary lane's lines through its variant's or translation's lanes, and its legend.
	const guided = $derived(boundaries ? guides(layout.laid, variants) : []);
	const legends = $derived(pal ? guided.map((g) => {
		const items = layout.laid[g.lane].track.items ?? [], joined = items.filter((i) => i.from.length > 1);
		return { lane: g.lane, id: layout.laid[g.lane].track.id, entries: legend(items, pal!), joins: joined.length, inferred: joined.filter((i) => i.attrs.inferred === true).length };
	}) : []);
	const label = (id: string) => place(id, variants).what.replace(/^compare\./, '');
	/** A group's heading: its variant (and translation), "compare" for the compare stage's, else "run". */
	const heading = (g: Pick<Group, 'variant' | 'translation' | 'tracks'>) => g.translation ? `${g.variant} · ${g.translation}`
		: g.variant ?? (g.tracks[0]?.id.startsWith('compare.') ? 'compare' : 'run');

	/** What a group is, said before its name: the film's audio, a source (the spoken words, timed) and how it was made,
	 * a translation of that source and where its text came from, or the two sources compared. */
	const MADE: Record<string, string> = { transcript: 'transcribed from the audio', subtitles: 'supplied subtitles, aligned to the audio', hybrid: 'made from both by a function' };
	const FROM: Record<string, string> = { subtitles: 'supplied subtitles', gloss: 'written by the model' };
	const headOf = (g: Pick<Group, 'variant' | 'translation' | 'tracks'>) => g.translation ? { kind: 'translation', label: `${g.translation} · ${FROM[g.translation] ?? ''}${variants.length > 1 ? ` · of the ${g.variant} source` : ''}` }
		: g.variant ? { kind: 'source', label: `${g.variant} · ${MADE[g.variant] ?? ''}` }
		: g.tracks[0]?.id.startsWith('compare.') ? { kind: 'comparison', label: 'the two sources, word by word' } : { kind: 'film', label: 'audio' };
	const isWhy = (id: string) => place(id, variants).what.startsWith('boundaries.');

	// The view: the whole run at first, its width the lanes' own.
	$effect(() => {
		if (width <= 0) return;
		const v = untrack(() => view);
		if (!v) view = fit(film, width);
		else if (v.width !== width) view = { ...v, width };
	});

	// Redrawn on any change of the view, the lanes, the selection, the colours or the scroll: the latest of these is
	// drawn at the next frame. A lane is drawn again only when what it shows changed, and one that fails to draw says
	// so in its label without stopping the others.
	const MARGIN = 200; // px above and below the scroller's sight drawn ahead
	type Scene = { view: View; pal: Palette; laid: Laid[]; targets: (HTMLCanvasElement | undefined)[]; selected: string | null; focused: Set<string>; top: number; h: number; dpr: number; guides: Guide[]; pairs: Joined[] };
	let scene: Scene | null = null, frameAsked = 0;
	const drawn = new WeakMap<HTMLCanvasElement, { lane: Laid; pal: Palette; key: string }>(), linkBuffer = new Links(), pairBuffer = new Links();
	$effect(() => {
		if (!view || !pal) return;
		const top = scrollY - (content?.offsetTop ?? 0);
		scene = { view, pal, laid: layout.laid, targets: layout.laid.map((l) => canvases[l.track.id]), selected, focused, top, h: viewH, dpr, guides: guided,
			pairs: compareLinks ? pairs : [] };
		if (!frameAsked) frameAsked = requestAnimationFrame(paint);
	});
	function paint() {
		frameAsked = 0;
		if (!scene) return;
		const { view: v, pal: p, laid, targets, selected: sel, focused: foc, top, h, dpr: ratio, guides: gs, pairs: joined } = scene;
		const errors = { ...failed };
		laid.forEach((l, k) => {
			const c = targets[k], id = l.track.id;
			if (!c || l.top + l.height < top - MARGIN || l.top > top + h + MARGIN) return;
			const key = `${v.t0} ${v.t1} ${v.width} ${ratio} ${foc.has(id)} ${sel?.startsWith(id + '/') ? sel : ''}`, had = drawn.get(c);
			if (had && had.lane === l && had.pal === p && had.key === key) return;
			try {
				drawLane(c, l, v, p, sel, foc.has(id));
				drawn.set(c, { lane: l, pal: p, key });
				delete errors[id];
			} catch (e) {
				drawn.delete(c);
				errors[id] = e instanceof Error ? e.message : String(e);
			}
		});
		if (JSON.stringify(errors) !== JSON.stringify(failed)) failed = errors;
		if (guideCanvas) {
			const from = Math.max(0, top), tall = Math.max(1, Math.min(h, layout.height - from));
			const dense = gs.filter((g) => crowded(laid[g.lane].track.items ?? [], v)).map((g) => g.lane);
			guideCanvas.style.top = `${from}px`;
			guideCanvas.style.height = `${tall}px`;
			drawGuides(guideCanvas, laid, gs, new Set(dense), v, tall, from, p);
			if (dense.join() !== crowdedLanes.join()) crowdedLanes = dense;
		}
		if (linkCanvas) {
			const from = Math.max(0, top), tall = Math.max(1, Math.min(h, layout.height - from));
			linkCanvas.style.top = `${from}px`;
			linkCanvas.style.height = `${tall}px`;
			const found = links(laid, v, sel, { top: from, bottom: from + tall }, linkBuffer), shown = linksShown(found, v.width);
			drawLinks(linkCanvas, found, v.width, tall, from, p, shown.show);
			if (shown.show !== withheld.show || shown.hidden !== withheld.hidden) withheld = shown;
		}
		if (pairCanvas) {
			const from = Math.max(0, top), tall = Math.max(1, Math.min(h, layout.height - from));
			pairCanvas.style.top = `${from}px`;
			pairCanvas.style.height = `${tall}px`;
			const found = pairLinks(laid, v, joined, sel, { top: from, bottom: from + tall }, pairBuffer), shown = linksShown(found, v.width);
			drawPairLinks(pairCanvas, found, v.width, tall, from, p, shown.show);
			if (shown.show !== pairsWithheld.show || shown.hidden !== pairsWithheld.hidden) pairsWithheld = shown;
		}
	}
	$effect(() => { if (view && pal && ruler && dpr) drawRuler(ruler, view, RULER_H, pal, cursor); }); // dpr: drawn again at a new ratio

	// A newly selected stage: its first lane, just under the ruler.
	let scrolledTo: string | null = null;
	$effect(() => {
		const key = focus?.key ?? null, first = layout.laid.find((l) => focused.has(l.track.id));
		if (key === scrolledTo || !first) return;
		scrolledTo = key;
		scroller.scrollTo({ top: Math.max(0, first.top - HEAD_H), behavior: 'smooth' });
	});
	// A newly selected item off the view (chosen in the inspector): the view moved to it, its lane scrolled to.
	let shownItem: string | null = null;
	$effect(() => {
		const ref = selected, found = ref ? index(layout.laid).get(ref) : undefined;
		if (ref === shownItem || !found) return;
		shownItem = ref;
		const v = untrack(() => view);
		if (v && (found.item.t1 < v.t0 || found.item.t0 > v.t1)) view = pan(v, (found.item.t0 + found.item.t1) / 2 - (v.t0 + v.t1) / 2, film);
		const lane = layout.laid[found.lane], seen = scroller.scrollTop;
		if (lane.top < seen || lane.top + lane.height > seen + scroller.clientHeight - RULER_H) scroller.scrollTo({ top: Math.max(0, lane.top - HEAD_H), behavior: 'smooth' });
	});

	function play() {
		if (!audio) return;
		if (!audio.paused) return audio.pause();
		audio.currentTime = cursor / 1000;
		playError = '';
		audio.play().catch((e) => { playError = e instanceof Error ? e.message : String(e); });
	}
	/** The audio played from `ms` (the cursor put there), or from there on if it is playing. */
	export function playFrom(ms: number) {
		cursor = Math.max(0, Math.min(film, Math.round(ms)));
		if (view) view = follow(view, cursor, film);
		if (playing && audio) audio.currentTime = cursor / 1000;
		else play();
	}
	function frame() {
		if (!audio || audio.paused) return;
		playMs = audio.currentTime * 1000;
		if (view) {
			const next = follow(view, playMs, film);
			if (next !== view) view = next;
		}
		requestAnimationFrame(frame);
	}
	const playStarted = () => { playing = true; requestAnimationFrame(frame); };
	const playStopped = () => { playing = false; if (audio) cursor = Math.round(audio.currentTime * 1000); };

	function key(e: KeyboardEvent) {
		if (!view || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]')) return;
		const span = view.t1 - view.t0, centre = cursor >= view.t0 && cursor <= view.t1 ? cursor : (view.t0 + view.t1) / 2;
		const move = (to: number) => {
			cursor = Math.max(0, Math.min(film, Math.round(to)));
			view = follow(view!, cursor, film);
			if (playing && audio) audio.currentTime = cursor / 1000;
		};
		if (e.key === ' ') play();
		else if (e.key === 'ArrowLeft') move(cursor - span / 20);
		else if (e.key === 'ArrowRight') move(cursor + span / 20);
		else if (e.key === '+' || e.key === '=') view = zoom(view, 2, centre, film);
		else if (e.key === '-' || e.key === '_') view = zoom(view, 0.5, centre, film);
		else if (e.key === 'f') view = fit(film, view.width);
		else return;
		e.preventDefault();
	}

	// Drag pans; a press that doesn't move selects what is under it (and puts the cursor at its start).
	let press: { x: number; view: View; moved: boolean } | null = null;
	function down(e: PointerEvent) {
		if (e.button !== 0 || !view) return;
		press = { x: e.clientX, view, moved: false };
		area?.setPointerCapture(e.pointerId);
	}
	function drag(e: PointerEvent) {
		if (!press || !view) return;
		if (!(e.buttons & 1)) return void (press = null); // released where we didn't hear it
		const dx = e.clientX - press.x;
		if (Math.abs(dx) > 3) press.moved = true;
		if (press.moved) view = pan(press.view, (-dx * (press.view.t1 - press.view.t0)) / press.view.width, film);
	}
	function up(e: PointerEvent) {
		if (!press || !view || !area) return;
		const was = press;
		press = null;
		if (was.moved) return;
		const box = area.getBoundingClientRect(), px = e.clientX - box.left, py = e.clientY - box.top;
		const lane = layout.laid.find((l) => py >= l.top && py < l.top + l.height);
		const found = lane && hit(lane, view, px, py - lane.top);
		selected = found ? `${lane.track.id}/${found.id}` : null;
		shownItem = selected;
		if (found) cursor = found.t0;
	}
	// The wheel scrolls the lanes; with ctrl or ⌘ (as a trackpad's pinch comes) it zooms at the pointer; sideways, it pans.
	function wheel(e: WheelEvent) {
		if (!view || !area) return;
		const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1, dx = e.deltaX * scale, dy = e.deltaY * scale;
		if (e.ctrlKey || e.metaKey) {
			e.preventDefault();
			view = zoom(view, Math.min(2, Math.max(0.5, Math.exp(-dy * 0.01))), at(view, e.clientX - area.getBoundingClientRect().left), film);
		} else if (Math.abs(dx) > Math.abs(dy)) {
			e.preventDefault();
			view = pan(view, (dx * (view.t1 - view.t0)) / view.width, film);
		}
	}
	const setCursor = (e: MouseEvent) => { if (view) cursor = Math.max(0, Math.min(film, Math.round(at(view, e.offsetX)))); };

	function toggle(id: string, shown: boolean) {
		const next = new Set(hidden);
		if (shown) next.delete(id); else next.add(id);
		hidden = next;
		try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next])); } catch { /* not kept */ }
	}

	onMount(() => {
		try { hidden = new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]')); } catch { /* none kept */ }
		const repaint = () => { pal = readPalette(root); };
		repaint();
		// The pixel ratio, watched for its next change (a window moved to another screen, or the browser zoomed).
		let ratio: MediaQueryList | undefined;
		const rescaled = () => {
			dpr = window.devicePixelRatio || 1;
			ratio?.removeEventListener('change', rescaled);
			ratio = matchMedia(`(resolution: ${dpr}dppx)`);
			ratio.addEventListener('change', rescaled);
		};
		rescaled();
		const dark = matchMedia('(prefers-color-scheme: dark)'), theme = new MutationObserver(repaint);
		dark.addEventListener('change', repaint);
		theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
		const sizes = new ResizeObserver(() => { width = Math.max(0, scroller.clientWidth - LABEL_W); viewH = scroller.clientHeight; });
		const scrolled = () => { scrollY = scroller.scrollTop; };
		scroller.addEventListener('scroll', scrolled, { passive: true });
		sizes.observe(scroller);
		area!.addEventListener('wheel', wheel, { passive: false });
		return () => {
			dark.removeEventListener('change', repaint); ratio?.removeEventListener('change', rescaled); theme.disconnect(); sizes.disconnect(); scroller.removeEventListener('scroll', scrolled);
			area?.removeEventListener('wheel', wheel); cancelAnimationFrame(frameAsked); audio?.pause();
		};
	});
</script>

<svelte:window onkeydown={key} />

<div class="timeline" bind:this={root} style:--label="{LABEL_W}px">
	<div class="bar">
		<button type="button" disabled={!audioUrl} onclick={play} aria-label={playing ? 'pause' : 'play'}>{playing ? '❚❚' : '▶'}</button>
		<code title="cursor">{clock(playing ? playMs : cursor, 1)}</code>
		{#if view}<span class="dim">{clock(view.t0)} – {clock(view.t1)} of {clock(film)}</span>{/if}
		{#if !audioUrl}<span class="dim">no audio yet</span>{/if}
		{#if playError}<span class="error">{playError}</span>{/if}
		{#if withheld.show !== 'all'}<span class="note" title="more than one link every 2 px across: zoom in to see them all">{withheld.show === 'moved' ? `links: moved and selected only, ${withheld.hidden} still hidden` : `links: selected only, ${withheld.hidden} hidden`}</span>{/if}
		{#if pairs.length && compareLinks && pairsWithheld.show !== 'all'}<span class="note" title="more than one compared pair every 2 px across: zoom in to see them all">{pairsWithheld.show === 'moved' ? `compare links: different and selected only, ${pairsWithheld.hidden} equal hidden` : `compare links: selected only, ${pairsWithheld.hidden} hidden`}</span>{/if}
		<span class="end">
			<span class="dim keys" title="space plays from the cursor; ←→ move it; + and −, ctrl- or ⌘-wheel, or a pinch zoom; dragging or a sideways wheel pans; the wheel scrolls the lanes; f fits the run">space play · ←→ move · +− ctrl-wheel zoom · drag pan · f fit</span>
			<label><input type="checkbox" bind:checked={boundaries} /> boundaries</label>
			{#if pairs.length}<label title="lines between the subtitles' and the transcript's words the compare stage paired: faint where equal, spelled differently or both vocal sounds, red where different, dotted where a word is untimed (how far apart they are wasn't measured)"><input type="checkbox" bind:checked={compareLinks} /> compare links</label>{/if}
			<button type="button" popovertarget="timeline-lanes">lanes</button>
			<button type="button" onclick={() => view && (view = fit(film, view.width))}>fit</button>
		</span>
		<div id="timeline-lanes" popover="auto" class="lanes">
			{#each groups(all, variants) as g, k (k)}
				<div class="dim">{heading(g)}</div>
				{#each g.tracks as t (t.id)}
					<label><input type="checkbox" checked={!hidden.has(t.id)} onchange={(e) => toggle(t.id, e.currentTarget.checked)} /> {label(t.id)}</label>
				{/each}
			{/each}
		</div>
	</div>
	<div class="legend" class:shown={legends.length > 0}>
		{#each legends as g (g.id)}
			{@const where = place(g.id, variants)}
			<span title={g.id}><b>{where.what.replace('boundaries.', '')}</b>{#if where.translation || variants.length > 1}<span class="dim tr">{[variants.length > 1 ? where.variant : null, where.translation].filter(Boolean).join(' · ')}</span>{/if}:
				{#each g.entries as e (e.reason)}<span class="reason"><i style:background={e.colour}></i>{e.reason || '(none)'} {e.count}</span>{/each}
				{#if g.joins}<span class="reason" title="lines from a boundary to the translation's line it was cut for: solid as the transcriber noted it, dashed where inferred (that line's text isn't the only one, or matches only loosely)">joined {g.joins}{#if g.inferred}, {g.inferred} inferred (dashed){/if}</span>{/if}
				{#if crowdedLanes.includes(g.lane)}<span class="dim">· lines withheld, too dense: zoom in</span>{/if}</span>
		{/each}
	</div>
	<div class="scroll" bind:this={scroller}>
		<div class="ruler">
			<span></span>
			<canvas bind:this={ruler} style:width="{width}px" style:height="{RULER_H}px" onclick={setCursor}></canvas>
		</div>
		<div class="content" bind:this={content} style:height="{layout.height}px">
			{#each layout.heads as h (h.top)}<div class="head {h.kind}" style:top="{h.top}px"><b>{h.kind}</b> {h.label}</div>{/each}
			{#each layout.laid as l (l.track.id)}
				{@const file = l.track.items ? fileTimes(l.track.items) : null}
				<div class="label" class:why={isWhy(l.track.id)} class:focused={focused.has(l.track.id)} style:top="{l.top}px" style:height="{l.height}px"
					title="{l.track.id}: {l.track.kind === 'level' ? `${l.track.values?.length} values` : `${l.track.items?.length} items`}{file === 'file' ? ", on its file's own times" : file === 'mixed' ? ", some on their file's own times" : ''}{failed[l.track.id] ? `; not drawn: ${failed[l.track.id]}` : ''}">
					{#if failed[l.track.id]}<span class="error">⚠ </span>{/if}{isWhy(l.track.id) ? `↳ why ${label(l.track.id).replace('boundaries.', '')} start` : label(l.track.id)}{#if file}<span class="dim"> · {file}</span>{/if}
				</div>
			{/each}
			<div class="area" bind:this={area} style:width="{width}px" onpointerdown={down} onpointermove={drag} onpointerup={up} onpointercancel={() => (press = null)} onlostpointercapture={() => (press = null)} role="presentation">
				{#each layout.laid as l (l.track.id)}
					<canvas bind:this={canvases[l.track.id]} data-track={l.track.id} class:focused={focused.has(l.track.id)} style:top="{l.top}px" style:height="{l.height}px" style:width="{width}px"></canvas>
				{/each}
				<canvas class="links" bind:this={guideCanvas} style:width="{width}px"></canvas>
				<canvas class="links" bind:this={linkCanvas} style:width="{width}px"></canvas>
				<canvas class="links" bind:this={pairCanvas} style:width="{width}px"></canvas>
				{#if view}
					{#if cursor >= view.t0 && cursor <= view.t1}<div class="cursor" style:left="{x(view, cursor)}px"></div>{/if}
					{#if playing}<div class="playhead" style:left="{x(view, playMs)}px"></div>{/if}
				{/if}
			</div>
		</div>
	</div>
	{#if audioUrl}<audio bind:this={audio} src={audioUrl} preload="auto" onplay={playStarted} onpause={playStopped}></audio>{/if}
</div>

<style>
	.timeline {
		--tl-pick: #d9730d; --tl-moved: #1f5fbf; --tl-warn: #a3360f; --tl-differ: #c0392b;
		--tl-reason-1: #2f6fb3; --tl-reason-2: #c2571a; --tl-reason-3: #2e8b57; --tl-reason-4: #8e44ad; --tl-reason-5: #a07800; --tl-reason-6: #c0392b;
		display: grid; grid-template-rows: auto auto minmax(0, 1fr); grid-template-columns: minmax(0, 1fr); min-height: 0; height: 100%;
	}
	@media (prefers-color-scheme: dark) {
		:global(:root:not([data-theme='light'])) .timeline {
			--tl-pick: #f0a040; --tl-moved: #8fb0ff; --tl-warn: #f0a07a; --tl-differ: #f08a80;
			--tl-reason-1: #7fb0e8; --tl-reason-2: #f0a070; --tl-reason-3: #7fd39f; --tl-reason-4: #c79be0; --tl-reason-5: #e3c25a; --tl-reason-6: #f08a80;
		}
	}
	:global(:root[data-theme='dark']) .timeline {
		--tl-pick: #f0a040; --tl-moved: #8fb0ff; --tl-warn: #f0a07a; --tl-differ: #f08a80;
		--tl-reason-1: #7fb0e8; --tl-reason-2: #f0a070; --tl-reason-3: #7fd39f; --tl-reason-4: #c79be0; --tl-reason-5: #e3c25a; --tl-reason-6: #f08a80;
	}
	.bar { display: flex; align-items: center; gap: 10px; overflow: hidden; padding: 4px 10px; border-bottom: 1px solid var(--rule); white-space: nowrap; }
	.legend { display: flex; flex-wrap: wrap; gap: 0 14px; padding: 0 10px; font-size: 12px; }
	.legend.shown { padding: 2px 10px; border-bottom: 1px solid var(--rule); }
	.legend .reason { margin-left: 6px; white-space: nowrap; }
	.legend .tr { margin-left: 4px; }
	.legend i { display: inline-block; width: 3px; height: 11px; margin-right: 3px; vertical-align: -1px; }
	.bar button { font: inherit; }
	.bar .end { margin-left: auto; display: flex; align-items: center; gap: 8px; min-width: 0; }
	.keys { overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto; }
	.dim { color: var(--dim); }
	.error { color: var(--warn); }
	.note { color: var(--tl-warn); flex: none; }
	.lanes { margin: 0; inset: 90px 16px auto auto; padding: 6px 10px; max-height: 70vh; overflow: auto; border: 1px solid var(--rule); background: var(--bg); color: var(--ink); }
	.lanes label { display: block; }
	.lanes .dim { margin-top: 4px; }
	.scroll { overflow-y: auto; overflow-x: hidden; position: relative; }
	.ruler { position: sticky; top: 0; z-index: 3; display: grid; grid-template-columns: var(--label) 1fr; background: var(--bg); border-bottom: 1px solid var(--rule); }
	.ruler canvas { display: block; cursor: text; }
	.content { position: relative; }
	.head { position: absolute; left: 0; right: 0; height: 18px; padding-left: 6px; line-height: 18px; font-size: 12px; color: var(--dim); background: var(--soft); border-left: 3px solid var(--dim);
		overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
	.head b { color: var(--ink); text-transform: uppercase; letter-spacing: .05em; font-size: 11px; margin-right: 6px; }
	.head.source { border-left-color: var(--tl-reason-1); }
	.head.translation { border-left-color: var(--tl-reason-2); }
	.head.comparison { border-left-color: var(--tl-differ); }
	.label { position: absolute; left: 0; width: var(--label); padding: 0 6px 0 16px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; line-height: 16px; border-left: 3px solid transparent; }
	.label.why { color: var(--dim); font-style: italic; }
	.label.focused { border-left-color: var(--tl-moved); background: var(--soft); }
	.area { position: absolute; left: var(--label); top: 0; bottom: 0; cursor: grab; touch-action: none; }
	.area canvas { position: absolute; left: 0; display: block; }
	.area canvas.focused { outline: 1px solid var(--tl-moved); outline-offset: -1px; }
	.area .links { top: 0; pointer-events: none; }
	.cursor, .playhead { position: absolute; top: 0; bottom: 0; width: 0; border-left: 1px solid var(--tl-pick); pointer-events: none; }
	.playhead { border-left: 2px solid var(--ink); }
</style>
