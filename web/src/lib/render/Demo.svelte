<script lang="ts">
	// The home page's preview: lines of Tange Sazen and the Pot Worth a Million Ryo (1935, out of copyright) cut into one
	// muted clip on a loop, a 4:1 band of each shot, low in the frame where subtitles go. The text starts at once on its
	// own clock, over a tiny still; the video fades in when it can play, from where the text has got to, and from then on
	// the text follows the video. The film, dimmed under the text, fills the column, framed in the header pattern's colour.
	// The text is sized by the band's height, as the film is, and is no larger than fits its widest line in the band, but
	// its Japanese line is never smaller than --screen-subs-min; a line that, held there, doesn't fit is shrunk to fit.
	// It pauses and plays as the player does, by a click anywhere on it, and paused its line is drawn in the player's
	// paused study look, with the pause sign in its corner (playing, it shows no sign). Until the viewer does so themselves it pauses on its own for a few seconds at the end of some of
	// its lines, to show them that look.
	import { onMount } from 'svelte';
	import { DEFAULT_THEME, parseLearnsub } from './learnsub';
	import { DEFAULT_LIMITS, displayPlan as plan } from './pagination';
	import { gapless } from './plan';
	import PlayerIcon from './PlayerIcon.svelte';
	import { pausedPlan } from './study-view';

	import Subtitles, { ASS_EM } from './Subtitles.svelte';
	import clip from './demo/tange_sazen.learnsub.json';
	import poster from './demo/tange_sazen.poster.jpg?inline';

	// The band is 900 by 225 of the text's units. The clip's widest line, in them (865, measured in a browser, playing and
	// paused), with a little to spare.
	const WIDEST = 880;
	const FRAME = 1001 / 24000;
	const LENGTH = 2296 * FRAME; // the clip's length (s)
	// Where it pauses on its own, as frames of the clip: the ends of ten of its lines, about a tenth of the clip apart all
	// the way round the loop, each on its speaker's shot and clear of a cut. For how long (s).
	const AUTO_PAUSES = [181, 383, 661, 853, 1022, 1366, 1617, 1801, 1976, 2277].map((frame) => frame * FRAME), AUTO_PAUSE = 3.5;
	const units = parseLearnsub(clip).units;
	// The words flash in the highlight colour (--acc) blended with the dark theme's ink (#ecebea, as the toggle's: the film is dark whatever the theme) by --screen-flash-ink, rather than white. The
	// renderer wants a hex colour, so the blend is resolved here, again when the theme or a tweak changes the variables.
	let active = $state(DEFAULT_THEME.active_color);
	function flash() {
		const probe = document.createElement('i');
		probe.style.color = 'color-mix(in srgb, var(--acc), #ecebea var(--screen-flash-ink))';
		document.body.append(probe);
		const css = getComputedStyle(probe).color;
		probe.remove();
		const c = css.match(/[\d.]+/g)?.map(Number) ?? [];
		if (c.length < 3) return;
		const srgb = css.startsWith('color(');
		active = '#' + c.slice(0, 3).map((x) => Math.round(srgb ? x * 255 : x).toString(16).padStart(2, '0')).join('');
	}
	// The film's edges fade out into the page: a rounded rectangle, black, drawn as an SVG image blurred inward from the
	// film's edge so it is clear at the edge and opaque a fade inside it, and used as the film's mask. Its size is the
	// film's, so it is redrawn when that changes. --screen-fade is the fade's depth and --screen-fade-radius the
	// corners' radius (one, round), each in half the film's height.
	let film: HTMLElement | undefined = $state(), mask = $state('');
	function shape() {
		if (!film) return;
		const w = film.clientWidth, h = film.clientHeight, half = h / 2, css = getComputedStyle(film);
		const n = (name: string) => parseFloat(css.getPropertyValue(name)) || 0;
		const fade = Math.min(n('--screen-fade') * half, half), r = Math.min(n('--screen-fade-radius') * half, half);
		if (!w || !h) return;
		const inner = Math.max(0, r - fade);
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><filter id="b" filterUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}"><feGaussianBlur stdDeviation="${fade / 2}"/></filter><rect x="${fade}" y="${fade}" width="${Math.max(0, w - 2 * fade)}" height="${Math.max(0, h - 2 * fade)}" rx="${inner}" ry="${inner}" filter="url(#b)"/></svg>`;
		mask = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
	}
	// Held at --screen-subs-min, a line may be wider than the band: that line alone is zoomed out until it fits. Then each
	// block is placed so its lowest line's middle stands --screen-text-centerp of the band's height above its bottom, or
	// higher if that would take the line off the bottom. Refitted when the lines shown change (a line's or block's style
	// is rewritten only with its contents, but is watched too, since that drops the fitting), and when the band's size,
	// the fonts or the tweaks do.
	let text: HTMLElement | undefined = $state();
	let lines: MutationObserver | undefined;
	function fit() {
		if (!text) return;
		const all = [...text.querySelectorAll<HTMLElement>('.ln')];
		// measured at its own width (a line with glosses would otherwise be squeezed to the band's, its words spilling out)
		for (const ln of all) { ln.style.removeProperty('zoom'); ln.style.width = 'max-content'; }
		const widths = all.map((ln) => [ln.offsetWidth, (ln.parentElement as HTMLElement).clientWidth]);
		all.forEach((ln, i) => {
			const [w, room] = widths[i];
			ln.style.removeProperty('width');
			if (w > room && room) ln.style.zoom = String(room / w);
		});
		const blocks = [...text.querySelectorAll<HTMLElement>('.blk')];
		const halves = blocks.map((blk) => [...blk.querySelectorAll('.ln')].at(-1)?.getBoundingClientRect().height ?? 0);
		blocks.forEach((blk, i) => blk.style.setProperty('bottom', `max(0px, var(--screen-text-centerp) * 100cqh - ${halves[i] / 2}px)`, 'important'));
		lines?.takeRecords(); // its own changes
	}
	function sync() { flash(); shape(); fit(); }
	onMount(() => {
		sync();
		const watch = new MutationObserver(sync), size = new ResizeObserver(() => { shape(); fit(); });
		lines = new MutationObserver((records) => { if (records.some((r) => r.type !== 'attributes' || ['ln', 'blk'].some((c) => (r.target as Element).classList.contains(c)))) fit(); });
		watch.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] });
		lines.observe(text!, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['style'] });
		size.observe(film!);
		document.fonts.ready.then(fit);
		return () => { watch.disconnect(); size.disconnect(); lines?.disconnect(); };
	});
	const theme = $derived({ ...DEFAULT_THEME, active_color: active });
	// One line follows another with none between (gapless).
	const blocks = gapless(plan(units, DEFAULT_THEME, 'en'), LENGTH), pausedBlocks = gapless(pausedPlan(units, DEFAULT_THEME, 'en', DEFAULT_LIMITS), LENGTH);
	let time = $state(0), video: HTMLVideoElement | undefined = $state(), shown = $state(false), paused = $state(false);
	let autoPausePlay = true; // until the viewer pauses or plays it themselves
	let following = false, resumeAt: number | null = null;
	function setPaused(to: boolean) {
		paused = to;
		resumeAt = null;
		if (!following) return;
		if (to) video!.pause();
		else video!.play().catch(() => {});
	}
	function toggle() {
		autoPausePlay = false;
		setPaused(!paused);
	}
	$effect(() => {
		let raf = 0, last: number | null = null;
		const v = video!;
		const tick = (ms: number) => {
			const before = time;
			if (following) time = v.currentTime;
			else if (!paused && last !== null) time = (time + (ms - last) / 1000) % LENGTH;
			last = ms;
			if (autoPausePlay) {
				if (resumeAt !== null) { if (ms >= resumeAt) setPaused(false); }
				else if (!paused && AUTO_PAUSES.some((at) => (time < before ? at <= time : before < at && at <= time))) {
					setPaused(true);
					resumeAt = ms + AUTO_PAUSE * 1000;
				}
			}
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		const start = () => {
			v.currentTime = time;
			// refused (power saving): the text goes on alone
			v.play().then(() => { following = true; shown = true; if (paused) v.pause(); }, () => {});
		};
		if (v.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) start();
		else v.addEventListener('canplay', start, { once: true });
		return () => { cancelAnimationFrame(raf); v.removeEventListener('canplay', start); };
	});
</script>

<div class="stage">
	<div class="film" bind:this={film} class:masked={mask} style:mask-image={mask} style:background-image="url({poster})">
		<video bind:this={video} class:shown src="/demo/tange-sazen.mp4" muted loop playsinline preload="auto" disablepictureinpicture aria-hidden="true"></video>
	</div>
	<button class="toggle" type="button" onclick={toggle} aria-pressed={paused}>{#if paused}<PlayerIcon name="pause" />{/if}</button>
	<div class="text" bind:this={text}>
		<Subtitles blocks={paused ? pausedBlocks : blocks} {time} {theme} unit="max(var(--screen-subs-min) / {DEFAULT_THEME.src_size * ASS_EM}, min(100cqh / 225, var(--demo-page) / {WIDEST}))" lang="ja" trLang="en" study={paused} stilled={paused} />
	</div>
</div>

<style>
	/* The band's width as a length, for the text, whose own container is the band's height too. */
	@property --demo-page {
		syntax: '<length>';
		inherits: true;
		initial-value: 0px;
	}
	.stage {
		position: relative;
		container-type: inline-size; /* for --demo-page */
		width: 100%; /* stated, so the least height isn't carried over to the width by the ratio */
		aspect-ratio: 4 / 1;
		min-height: var(--screen-min-height); /* on a narrow screen: the film keeps this height, cropped at its sides */
	}
	.text {
		position: absolute;
		inset: 0; /* over the film */
		--demo-page: 100cqw;
		container-type: size;
		pointer-events: none; /* a click goes through to the film */
	}
	.text :global(.blk) { inset-inline: 0; } /* no side margins: a line may reach the band's edges */
	.film {
		position: absolute;
		inset: 0;
		overflow: hidden;
		background: center bottom / cover no-repeat;
		/* black drawn at --screen-black, white at --screen-white, linearly between: contrast takes 0–1 to an even span
		   around the middle, brightness scales it into place */
		/* the edges fade out into the page (shape() draws the mask); until it is drawn the film is hidden */
		mask-size: 100% 100%;
		mask-repeat: no-repeat;
		filter: contrast(calc((var(--screen-white) - var(--screen-black)) / (var(--screen-white) + var(--screen-black)))) brightness(calc(var(--screen-white) + var(--screen-black)));
	}
	.film:not(.masked) { opacity: 0; }
	video {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: center bottom;
		opacity: 0;
		transition: opacity 0.6s;
	}
	video.shown { opacity: 1; }
	/* the film tinted with --acc (its hue and saturation, the film's own lightness), --screen-tint of the way */
	.film::after {
		content: '';
		position: absolute;
		inset: 0;
		background: var(--acc);
		mix-blend-mode: color;
		opacity: var(--screen-tint);
		pointer-events: none;
	}
	/* All of the film, the pause sign (when paused) in the film's lower left corner, over the dimming. */
	.toggle {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: flex-end;
		padding: 7px;
		padding-bottom: max(7px, calc(-1 * var(--screen-film-gap) - 17.5px)); /* level with the film's title when that is raised into the clip (its line is 17.5px) */
		border: 0;
		background: none;
		color: #ecebea; /* over the film, which is dark whatever the theme: the dark theme's ink */
		cursor: pointer;
		direction: ltr;
	}
</style>
