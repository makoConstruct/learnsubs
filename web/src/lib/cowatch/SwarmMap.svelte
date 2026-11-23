<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { hueColor, shadeColor } from './Disc.svelte';
	import type { Session } from './session.svelte';
	import { mapView } from './map-open.svelte';
	import { ARROW, CAPTION, MAP_W, captionBox, cardArrowX, cardLineY, cardOf, cardTextX, glide, heading, hiddenOf, lanesOf, laneSpeed, mapBox, meshLayout, natLine, pairKey, pointOn,
		rttColour, shifted, sidesOf, spotsOf, swarmGraph, type LaneShape, type MapBox, type MapEdge, type MapGraph, type MapNode, type Placed, type Side } from './swarm-map';
	import { rates, type Telemetry } from './telemetry';
	import { i18n } from '../i18n/index.svelte';
	import { displayLocales } from '../languages';

	// The session's swarm as one picture under the player (swarm-map.ts): each person a disc with a ring filled to their
	// share of the film, and on its clearest side (sidesOf) their name, NAT class and IP families, share and buffer; each link between two of
	// them a band coloured by its round trip, with a lane per direction that carries data,
	// as wide as its rate and moving towards whoever receives it, faster the faster it is; dotted where a relay carries
	// it. Links come from this browser's own and from the cards it holds of everyone else's. It is laid out by force,
	// settling from where it was; where links crowd over each other the lightest are left out (hiddenOf). An edge's round
	// trip and rates share a card on it, each rate after an arrow along its lane, where
	// along it that clears the nodes and other edges' (spotsOf), each keeping its spot from one measure to the next while it
	// stays clear. Measured every second while open, paths every 2; when the layout moves someone (more than a nudge) the
	// drawing glides to it, and under reduced motion (followed as it changes) it jumps and the lanes stand still. Where no
	// spot is clear the edge goes without one. Captions sit on a plate of the ground, so lanes stop short of
	// them. The drawing is left to right whatever the page's direction, and draws back as people join (mapBox) at least
	// 720 wide at its first zoom, wider as it draws back, scrolling sideways in its box on a phone; screen readers skip it for
	// the compact telemetry list.
	let { session }: { session: Session } = $props();

	const DISC = 15, RING = 20, AROUND = 2 * Math.PI * RING; // a node's disc and the ring of its share, in the map's units
	const GLIDE = 600; // ms a node takes to move to where it is laid out next
	const GROUND = '#140f0d';
	let graph = $state.raw<MapGraph>({ nodes: [], edges: [], fastest: 0 });
	let box = $state.raw<MapBox>({ w: MAP_W, h: 340 });
	let shown = $state.raw<Placed>(new Map()); // where the template draws everything at each measure; the glide moves on from there
	let spots = $state.raw(new Map<MapEdge, number>()); // where along each edge its card goes, for the layout; none: not drawn
	let sides = $state.raw(new Map<string, Side>()); // which side of each node its caption goes on, for the layout
	let map: HTMLElement;
	// What the glide moves, by key: nodes by id, an edge's band and card by `a|b`, a lane and its card's arrow by `from>to`.
	const nodeEls: Record<string, SVGGElement | null> = {}, bandEls: Record<string, SVGLineElement | null> = {}, cardEls: Record<string, SVGGElement | null> = {};
	const laneEls: Record<string, SVGLineElement | null> = {}, arrowEls: Record<string, SVGPathElement | null> = {};

	const number = $derived((i18n.tag, new Intl.NumberFormat(displayLocales(), { maximumFractionDigits: 1 })));
	const percent = $derived((i18n.tag, new Intl.NumberFormat(displayLocales(), { style: 'percent' })));
	const format = (n: number) => number.format(n);
	const lanes = $derived(graph.edges.flatMap((e) => lanesOf(e, shown, DISC).map((l) => ({ ...l, e }))));

	const edgeKey = (e: MapEdge) => `${e.a}|${e.b}`;
	const laneKey = (l: LaneShape) => `${l.from}>${l.to}`;
	const spot = (e: MapEdge, at: Placed) => { const t = spots.get(e); return t === undefined ? undefined : pointOn(e, at, t); };
	const haveLine = (n: MapNode) => [n.share !== undefined && percent.format(n.share), n.buffer !== undefined && `+${number.format(Math.floor(n.buffer))} s`].filter(Boolean).join(' · ');

	/** Moves the drawing to `at` without Svelte: what the glide does every frame. */
	function place(at: Placed) {
		const line = (el: SVGLineElement | null, x1: number, y1: number, x2: number, y2: number) => {
			if (!el) return;
			el.setAttribute('x1', `${x1}`); el.setAttribute('y1', `${y1}`); el.setAttribute('x2', `${x2}`); el.setAttribute('y2', `${y2}`);
		};
		for (const n of graph.nodes) { const p = at.get(n.id); if (p) nodeEls[n.id]?.setAttribute('transform', `translate(${p.x} ${p.y})`); }
		for (const e of graph.edges) {
			const a = at.get(e.a), b = at.get(e.b), p = spot(e, at), k = edgeKey(e);
			if (!a || !b) continue;
			line(bandEls[k], a.x, a.y, b.x, b.y);
			if (p) cardEls[k]?.setAttribute('transform', `translate(${p.x} ${p.y})`);
			for (const l of lanesOf(e, at, DISC)) { line(laneEls[laneKey(l)], l.x1, l.y1, l.x2, l.y2); arrowEls[laneKey(l)]?.setAttribute('transform', `rotate(${heading(l)})`); }
		}
	}

	$effect(() => {
		const motion = matchMedia('(prefers-reduced-motion: reduce)'); // matches: no motion
		let ticks = 0, before: Telemetry | null = null, film: string | undefined, previous: Placed = new Map(), labelled = new Map<MapEdge, number>(), beside = new Map<string, Side>();
		let from: Placed = new Map(), target: Placed = new Map(), start = 0, raf = 0, last = 0, gliding = false, seen = true, hidden = new Set<string>(), width = MAP_W;
		const offsets = new Map<string, number>();
		const at = (t: number) => glide(from, target, (t - start) / GLIDE); // where each node is drawn at time `t`
		const across = (p: Placed, dx: number): Placed => new Map([...p].map(([id, { x, y }]) => [id, { x: x + dx, y }]));
		const take = () => {
			const next = session.telemetry(ticks++ % 2 === 0), room = session.room, peers = room?.peers ?? [];
			const measured = next ? rates(before, next).peers : new Map();
			before = next;
			const g = swarmGraph({ me: session.me ?? '', peers, snap: next, rates: measured, reach: session.reach, progress: (p) => session.progress(p) });
			if (room?.film?.id !== film) { film = room?.film?.id; previous = new Map(); labelled = new Map(); beside = new Map(); hidden = new Set(); } // a new film: lay the mesh and labels out afresh
			const b = mapBox(g);
			if (b.w !== width) { const dx = (b.w - width) / 2; [previous, from, target, width] = [across(previous, dx), across(from, dx), across(target, dx), b.w]; } // drawn back or in: keep everyone about the centre
			box = b;
			const placed = meshLayout(g, b, previous);
			previous = placed;
			const now = performance.now(), drawn = at(now), move = !motion.matches && shifted(drawn, placed); // the mesh's sub-unit nudges just land
			const here = move ? drawn : placed;
			[from, target, start, gliding] = [here, placed, now, move];
			hidden = hiddenOf(g, placed, DISC, hidden);
			graph = { ...g, edges: g.edges.filter((e) => !hidden.has(pairKey(e))) }; // `fastest` still the whole graph's, so lanes keep their pace
			sides = beside = sidesOf(graph, placed, DISC, b, beside);
			spots = labelled = spotsOf(graph, placed, DISC, format, labelled, sides);
			shown = new Map([...placed].map(([id, p]) => [id, here.get(id) ?? p]));
			run();
		};
		/** Starts the loop, unless it is running, the map is off screen, or motion isn't allowed. */
		const run = () => { if (!raf && seen && !motion.matches) { last = 0; raf = requestAnimationFrame(frame); } };
		const frame = (t: number) => {
			raf = 0;
			if (!gliding && !graph.fastest) return; // nothing moves: stopped until the next measure starts it
			raf = requestAnimationFrame(frame);
			const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
			last = t;
			if (document.hidden) return;
			if (gliding) { place(at(t)); gliding = t - start < GLIDE; } // until it lands
			for (const e of graph.edges) for (const [lane, rate] of [[`${e.a}>${e.b}`, e.ab?.rate], [`${e.b}>${e.a}`, e.ba?.rate]] as const) {
				const el = laneEls[lane];
				if (!el || rate === undefined) continue;
				const offset = ((offsets.get(lane) ?? 0) - laneSpeed(rate, graph.fastest) * dt) % 12; // both dash patterns repeat every 12
				offsets.set(lane, offset);
				el.setAttribute('stroke-dashoffset', `${offset}`);
			}
		};
		const stop = () => { cancelAnimationFrame(raf); raf = 0; };
		/** The loop runs while motion is allowed; turned off, the drawing lands where it was going and stands still. */
		const follow = () => {
			stop();
			if (!motion.matches) run();
			else if (gliding) { place(target); gliding = false; }
		};
		untrack(take); // it reads the session: not this effect's to follow
		const timer = setInterval(take, 1000);
		motion.addEventListener('change', follow);
		// Scrolled out of sight the loop stops; back in sight it picks up (a glide cut short lands).
		const sight = new IntersectionObserver((entries) => { seen = entries.at(-1)!.isIntersecting; if (seen) run(); else stop(); }); // the latest
		sight.observe(map);
		return () => { clearInterval(timer); stop(); sight.disconnect(); motion.removeEventListener('change', follow); };
	});
	// Opened by the button, not when it comes back with the page (a reload, another film): then it is shown.
	onMount(() => { if (mapView.reveal) { mapView.reveal = false; map.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } });
</script>

<section class="map" bind:this={map}>
	<svg viewBox="0 0 {box.w} {box.h}" direction="ltr" aria-hidden="true" style:min-width="{(720 * box.w) / MAP_W}px">
		{#each graph.edges as e (edgeKey(e))}
			{@const a = shown.get(e.a)}
			{@const b = shown.get(e.b)}
			{#if a && b}<line bind:this={bandEls[edgeKey(e)]} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={rttColour(e.rtt)} stroke-opacity="0.07" stroke-width={e.ab && e.ba ? 16 : 10} stroke-linecap="round" />{/if}
		{/each}
		{#each lanes as l (laneKey(l))}
			<line bind:this={laneEls[laneKey(l)]} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke={rttColour(l.e.rtt)} stroke-opacity="0.75" stroke-width={l.width}
				stroke-dasharray={l.e.relayed ? '2 10' : '9 3'} stroke-linecap={l.e.relayed ? 'round' : 'butt'} />
		{/each}
		{#each graph.edges as e (edgeKey(e))}
			{@const p = spot(e, shown)}
			{@const card = cardOf(e, shown, DISC, format)}
			{#if p && card}
				<g bind:this={cardEls[edgeKey(e)]} transform="translate({p.x} {p.y})">
					<rect x={-card.w / 2} y={-card.h / 2} width={card.w} height={card.h} rx="6" fill={GROUND} stroke={rttColour(e.rtt)} stroke-opacity="0.4" />
					{#each card.lines as line, i (line.lane ? `${line.lane.from}>${line.lane.to}` : 'rtt')}
						{#if line.lane}
							<g transform="translate({cardArrowX(card)} {cardLineY(card, i) - 3.5})">
								<path bind:this={arrowEls[`${line.lane.from}>${line.lane.to}`]} d={ARROW} transform="rotate({line.lane.angle})" fill={rttColour(e.rtt)} stroke={rttColour(e.rtt)} stroke-width="1.4" stroke-linejoin="round" />
							</g>
							<text class="rate" x={cardTextX(card)} y={cardLineY(card, i)} style:fill={rttColour(e.rtt)}>{line.text}</text>
						{:else}
							<text y={cardLineY(card, i)} text-anchor="middle" style:fill={rttColour(e.rtt)}>{line.text}</text>
						{/if}
					{/each}
				</g>
			{/if}
		{/each}
		{#each graph.nodes as n (n.id)}
			{@const p = shown.get(n.id)}
			{@const have = haveLine(n)}
			{@const side = sides.get(n.id) ?? 'below'}
			{@const caption = CAPTION[side]}
			{@const nudge = side === 'above' && !have ? 13 : 0}
			{@const plate = captionBox(n, { x: 0, y: 0 }, side)}
			{#if p}
				<g bind:this={nodeEls[n.id]} transform="translate({p.x} {p.y})">
					<rect x={plate.x0} y={plate.y0 + nudge} width={plate.x1 - plate.x0} height={plate.y1 - plate.y0 - (have ? 0 : 13)} rx="4" fill={GROUND} fill-opacity="0.8" />
					<circle r={RING} fill={GROUND} stroke="#ffffff12" stroke-width="3" />
					{#if n.share !== undefined}<circle r={RING} fill="none" stroke={n.known ? '#ddd4cf' : '#786f6b'} stroke-width="3" stroke-dasharray="{AROUND * n.share} {AROUND}" transform="rotate(-90)" />{/if}
					{#if n.known}
						<circle r={DISC} style:fill={shadeColor(n.hue, n.sat, n.shift)} />
						<g transform="rotate({-n.angle})"><circle class="mark-coloured" r={DISC} style:fill={hueColor(n.hue)} /></g>
					{:else}
						<circle r={DISC} fill="#221d1a" stroke="#8e837d" stroke-width="1.5" stroke-dasharray="2 3" />
					{/if}
					{#if n.me}<circle r={DISC} fill="none" stroke="#fff" stroke-width="1.5" />{/if}
					<text class="name" x={caption.x} y={caption.ys[0] + nudge} text-anchor={caption.anchor}>{n.name}</text>
					<text class="dim" x={caption.x} y={caption.ys[1] + nudge} text-anchor={caption.anchor}>{natLine(n)}</text>
					{#if have}<text x={caption.x} y={caption.ys[2]} text-anchor={caption.anchor}>{have}</text>{/if}
				</g>
			{/if}
		{/each}
	</svg>
</section>

<style>
	.map { margin-top: 16px; background: #140f0d; border: 1px solid #ffffff10; border-radius: 8px; color: #eeebe9; scroll-margin: 16px; overflow-x: auto; }
	svg { display: block; width: 100%; height: auto; } /* min-width (720 at the first zoom): narrower, its text would be too small to read */
	/* The halo (HALO in swarm-map.ts): the ground's colour round the letters, under their fill. */
	text { fill: #d4cdc9; font: 11px var(--sans); font-variant-numeric: tabular-nums; paint-order: stroke; stroke: #140f0d; stroke-width: 4px; stroke-linejoin: round; }
	.rate { font-size: 10px; }
	.name { font: 600 12px var(--sans); fill: #f2efee; }
	.dim { fill: #8e837d; }
</style>
