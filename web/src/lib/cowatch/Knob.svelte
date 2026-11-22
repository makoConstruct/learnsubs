<script lang="ts">
	// A knob for one whole number (Identity.svelte): its scale round it, a ring of its colours from `min` to `max` (the
	// slider's `stops`), a dash out from that at its value, and in the middle what it's set to (`colour`). Colours that see
	// through (as a mark's shade does, at none) are over the page's colour, so nothing shows through them. Dragging turns it, but only once the pointer is further than
	// --knob-dead from its centre: the first time in a drag, it jumps to point at the pointer (the nearer end, from the gap
	// past both ends); then it turns by how far round the centre the pointer goes, divided by `gearing` (a CSS
	// variable, e.g. --knob-hue-gearing; none is 1:1), paused while the pointer comes back within reach. A `cyclic` knob
	// goes round and round (a hue: one turn of the knob is the whole range); any other sweeps --knob-sweep degrees from
	// `min` to `max`. A tap opens a vertical slider over it, its handle where the knob is; the next press on that sets the
	// value and, let go, closes it, as a tap outside it or Escape does.
	let { value = $bindable(), min, max, label, cyclic = false, gearing, colour, stops }: {
		value: number; min: number; max: number; label: string; cyclic?: boolean; gearing?: string;
		colour: string; // the knob's fill
		stops: string[]; // the slider's colours, bottom (min) to top (max)
	} = $props();

	const css = (name: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
	const sweep = () => (cyclic ? 360 : css('--knob-sweep') || 320);
	const span = $derived(cyclic ? max - min + 1 : max - min);
	const angle = $derived((cyclic ? 0 : -sweep() / 2) + ((value - min) / span) * sweep());
	const scale = $derived.by(() => {
		const s = sweep(), at = stops.map((c, i) => `${c} ${(i / (stops.length - 1)) * s}deg`).join(', ');
		return cyclic ? `conic-gradient(in oklch, ${at})` : `conic-gradient(from ${-s / 2}deg in oklch, ${at}, transparent ${s}deg)`;
	});
	function set(v: number) {
		value = cyclic ? min + ((((Math.round(v) - min) % span) + span) % span) : Math.min(max, Math.max(min, Math.round(v)));
	}

	let knob: HTMLElement;
	let drag: { at: number; turned: boolean; far: number; x: number; y: number; last?: number } | null = null;
	/** The value the knob has pointing `a` degrees clockwise from straight up. */
	function pointing(a: number) {
		const s = sweep();
		if (cyclic) return min + ((((a % 360) + 360) % 360) / 360) * span;
		const along = a + s / 2; // a is within ±180: the gap's middle is straight down
		return min + (Math.min(s, Math.max(0, along)) / s) * span;
	}
	function down(e: PointerEvent) {
		knob.setPointerCapture(e.pointerId);
		drag = { at: value, turned: false, far: 0, x: e.clientX, y: e.clientY };
	}
	function move(e: PointerEvent) {
		if (!drag) return;
		drag.far = Math.max(drag.far, Math.hypot(e.clientX - drag.x, e.clientY - drag.y));
		const r = knob.getBoundingClientRect(), dx = e.clientX - r.left - r.width / 2, dy = e.clientY - r.top - r.height / 2;
		if (Math.hypot(dx, dy) <= (css('--knob-dead') || 50)) { drag.last = undefined; return; }
		const a = (Math.atan2(dx, -dy) * 180) / Math.PI; // clockwise from straight up
		if (!drag.turned) {
			drag.at = pointing(a);
			set(drag.at);
			drag.turned = true;
		} else if (drag.last !== undefined) {
			const turn = ((a - drag.last + 540) % 360) - 180; // the small way round, so crossing straight down isn't a whole turn
			drag.at += (turn / ((gearing && css(gearing)) || 1)) * (span / sweep());
			if (!cyclic) drag.at = Math.min(max, Math.max(min, drag.at));
			set(drag.at);
			drag.turned = true;
		}
		drag.last = a;
	}
	function up() {
		const tap = drag && !drag.turned && drag.far < 10;
		drag = null;
		if (tap) { placed = share; open = true; }
	}
	function key(e: KeyboardEvent) {
		const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
		if (by) set(value + by);
		else if (e.key === 'Home' || e.key === 'End') value = e.key === 'Home' ? min : max;
		else if (e.key !== 'Escape') return;
		e.preventDefault();
		if (e.key === 'Escape') open = false;
	}

	// The slider: placed, as it opens, so its handle is on the knob; it stays there while the handle moves.
	let open = $state(false), track = $state<HTMLElement>(), placed = $state(0);
	const share = $derived((value - min) / (max - min));
	function slide(e: PointerEvent) {
		const r = track!.getBoundingClientRect();
		set(min + (1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))) * (max - min));
	}
	function press(e: PointerEvent) {
		track!.setPointerCapture(e.pointerId);
		slide(e);
	}
	function outside(e: PointerEvent) {
		if (open && !knob.contains(e.target as Node) && !track?.contains(e.target as Node)) open = false;
	}
</script>

<svelte:window onpointerdown={outside} onkeydown={(e) => { if (open && e.key === 'Escape') open = false; }} />
<span class="holder">
	<span bind:this={knob} class="knob" role="slider" tabindex="0" aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
		title={label} onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={() => (drag = null)} onkeydown={key}>
		<span class="ring" style:background="{scale}, var(--bg)"></span>
		<span class="face" style:background="linear-gradient({colour}, {colour}), var(--bg)"></span>
		<span class="hand" style:transform="rotate({angle}deg)"></span>
	</span>
	{#if open}
		<!-- For a pointer: the knob is the slider to anything else. -->
		<span bind:this={track} class="track" role="presentation" style:background="linear-gradient(to top in oklch, {stops.join(', ')}), var(--bg)" style:--share={share} style:--placed={placed}
			onpointerdown={press} onpointermove={(e) => track!.hasPointerCapture(e.pointerId) && slide(e)} onpointerup={() => (open = false)}>
			<span class="thumb"></span>
		</span>
	{/if}
</span>

<style>
	.holder { position: relative; display: inline-grid; }
	.knob { position: relative; display: block; width: var(--knob-size); height: var(--knob-size); border-radius: 50%; cursor: grab; touch-action: none; user-select: none; }
	.knob:active { cursor: grabbing; }
	.ring, .face, .hand { position: absolute; border-radius: 50%; pointer-events: none; }
	.ring { inset: 0; mask: radial-gradient(closest-side, transparent calc(100% - var(--line)), #000 calc(100% - var(--line) + 1px)); }
	.face { inset: calc(var(--line) + 3px); }
	/* Where it points: a dash of the text's colour standing out from the ring, flat at both ends. */
	.hand { inset: 0; }
	.hand::after { content: ''; position: absolute; left: 50%; top: 0; width: var(--line); height: var(--knob-marker-length);
		translate: -50% -100%; background: var(--ink); }
	.track { position: absolute; z-index: 5; left: 50%; width: 14px; height: var(--knob-slider-length); border-radius: 7px; cursor: pointer; touch-action: none;
		top: calc(var(--knob-size) / 2 - (1 - var(--placed)) * var(--knob-slider-length)); translate: -50% 0; box-shadow: 0 6px 20px rgb(0 0 0 / .25); }
	.thumb { position: absolute; left: 50%; top: calc((1 - var(--share)) * 100%); width: 22px; height: 22px; translate: -50% -50%; border-radius: 50%; background: var(--ink);
		pointer-events: none; }
</style>
