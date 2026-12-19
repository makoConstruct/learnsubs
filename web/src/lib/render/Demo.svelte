<script lang="ts">
	// The home page's preview: a film's lines cut into one muted clip on a loop (demo/clips.ts: Tange Sazen, or Charade
	// for a viewer learning English, its gloss the one closest to their language), a 4:1 band of each shot. The text starts at once on its
	// own clock, over a tiny still; the video fades in when it can play, from where the text has got to, and from then on
	// the text follows the video. The film, dimmed under the text, fills the column, framed in the header pattern's colour.
	// The text is sized by the band's height, as the film is, and is no larger than fits its widest line in the band, but
	// its spoken line is never smaller than --screen-subs-min; a line that, held there, doesn't fit is shrunk to fit.
	// It pauses and plays as the player does, by a click anywhere on it, and paused its line is drawn in the player's
	// paused study look, with the pause sign in its corner (playing, it shows no sign). Until the viewer does so themselves it pauses on its own for a few seconds at the end of some of
	// its lines, to show them that look.
	import { onMount, untrack } from 'svelte';
	import { DEFAULT_THEME, inScript, parseLearnsub } from './learnsub';
	import { closestGloss, type DemoClip } from './demo/clips';
	import { sideScript } from './han-script';
	import { nativeLanguage, scriptsRead } from '../native-language.svelte';
	import { DEFAULT_LIMITS, displayPlan as plan } from './pagination';
	import { gapless } from './plan';
	import PlayerIcon from './PlayerIcon.svelte';
	import { pausedPlan } from './study-view';

	import Subtitles, { ASS_EM } from './Subtitles.svelte';

	// Shown once: a new clip is a new Demo ({#key} in +page.svelte).
	let { clip: given }: { clip: DemoClip } = $props();
	const clip = untrack(() => given);
	// The band is 900 by 225 of the text's units; its widest line in them is the clip's `widest`.
	const { widest: WIDEST, length: LENGTH, pauses: AUTO_PAUSES, video: src, poster, lang } = clip;
	const AUTO_PAUSE = 3.5; // how long it pauses on its own (s)
	// Its gloss in the viewer's language or the nearest it has, in the script they read (learnsub.ts inScript).
	const learnsub = parseLearnsub(clip.learnsub);
	const translation = $derived(learnsub.translations[closestGloss(learnsub.translations.map((t) => t.language), nativeLanguage.code)]);
	const read = $derived(scriptsRead());
	const units = $derived(inScript(translation.units, read));
	const trLang = $derived(translation.language);
	const trScript = $derived(sideScript(units, 'tr_words', trLang, translation.script, read));
	// The words flash in the highlight colour (--acc) blended with the theme's ink by --screen-flash-ink: light on the dark
	// theme's dark film, dark on the light theme's light one. At the height of their flash they go only
	// --screen-flash-intensity (0–1) of the way there from their colour unlit (--screen-unlit). The renderer wants hex
	// colours, so both are resolved here, again when the theme or a tweak changes the variables. So is how long each
	// word's pulse takes to rise before it is said and to fall after (--screen-pulse-attack, --screen-pulse-release, in
	// seconds), how thick the words' outline is (--screen-outline, in the theme's units, which scale with the text), and
	// its colour (--screen-outline-color: dark around the dark theme's light words, light around the light theme's dark
	// ones; the words' shadow takes it too).
	let active = $state(DEFAULT_THEME.active_color), idle = $state(DEFAULT_THEME.idle_color);
	let attack = $state(DEFAULT_THEME.attack), release = $state(DEFAULT_THEME.release), outline = $state(DEFAULT_THEME.outline), outlineColor = $state(DEFAULT_THEME.outline_color);
	function hex(color: string) {
		const probe = document.createElement('i');
		probe.style.color = color;
		document.body.append(probe);
		const css = getComputedStyle(probe).color;
		probe.remove();
		const c = css.match(/[\d.]+/g)?.map(Number) ?? [];
		if (c.length < 3) return undefined;
		const srgb = css.startsWith('color(');
		return '#' + c.slice(0, 3).map((x) => Math.round(srgb ? x * 255 : x).toString(16).padStart(2, '0')).join('');
	}
	function flash() {
		const css = getComputedStyle(document.documentElement);
		const unlit = hex('var(--screen-unlit)'), lit = hex('color-mix(in srgb, var(--acc), var(--ink) var(--screen-flash-ink))');
		const given = parseFloat(css.getPropertyValue('--screen-flash-intensity')), k = Number.isFinite(given) ? Math.min(1, Math.max(0, given)) : 1;
		if (unlit) idle = unlit;
		// the lerp the renderer does from idle to active by a word's activation, stopped short at k
		if (unlit && lit) {
			const ch = (c: string, i: number) => parseInt(c.slice(1 + 2 * i, 3 + 2 * i), 16);
			active = '#' + [0, 1, 2].map((i) => Math.round(ch(unlit, i) + (ch(lit, i) - ch(unlit, i)) * k).toString(16).padStart(2, '0')).join('');
		}
		// in s or ms: the production build's minifier rewrites 0.08s as 80ms
		const secs = (name: string, was: number) => {
			const s = css.getPropertyValue(name).trim(), v = parseFloat(s) / (s.endsWith('ms') ? 1000 : 1);
			return Number.isFinite(v) && v > 0 ? v : was;
		};
		attack = secs('--screen-pulse-attack', attack);
		release = secs('--screen-pulse-release', release);
		const o = parseFloat(css.getPropertyValue('--screen-outline'));
		if (Number.isFinite(o) && o >= 0) outline = o;
		outlineColor = hex('var(--screen-outline-color)') ?? outlineColor;
	}
	// The film's edges fade out into the page: a rounded rectangle, black, the stage's size, drawn as an SVG image blurred
	// across its edge, and used as the film's mask. The fade's middle (half clear), where the film seems to end, is then
	// the stage's edge whatever the fade's depth: the film reaches past the stage by that depth on each side, its fade
	// running out there. --screen-fade is the fade's depth and --screen-fade-radius the radius of the rectangle's corners
	// (one, round), each in half the stage's height. --screen-sharpen-bottom takes that much from the fade's depth on the
	// bottom edge alone (as much as all of it, leaving that edge hard): the rectangle then runs past the bottom, and the
	// bottom edge's fade is a second mask, a wide rectangle blurred by its own depth. At the sides the film reaches no
	// further than the page's edge (the fade is cut there), lest the page scroll sideways. Redrawn when the stage's
	// size, the window's or the tweaks change.
	let stage: HTMLElement | undefined = $state(), film: HTMLElement | undefined = $state(), mask = $state(''), reach = $state('');
	function shape() {
		if (!stage || !film) return;
		const sw = stage.clientWidth, sh = stage.clientHeight, half = sh / 2, css = getComputedStyle(film);
		const n = (name: string) => parseFloat(css.getPropertyValue(name)) || 0;
		const fade = Math.min(Math.max(0, n('--screen-fade') * half), half), r = Math.min(Math.max(0, n('--screen-fade-radius') * half), half);
		const bottom = Math.min(Math.max(0, fade - n('--screen-sharpen-bottom') * half), half);
		if (!sw || !sh) return;
		const at = stage.getBoundingClientRect();
		const left = Math.floor(Math.min(fade, Math.max(0, at.left))), right = Math.floor(Math.min(fade, Math.max(0, document.documentElement.clientWidth - at.right)));
		reach = `${-fade}px ${-right}px ${-bottom}px ${-left}px`;
		const w = sw + left + right, h = sh + fade + bottom;
		let body;
		if (bottom === fade)
			body = `<filter id="b" filterUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}"><feGaussianBlur stdDeviation="${fade / 2}"/></filter><rect x="${left}" y="${fade}" width="${sw}" height="${sh}" rx="${r}" ry="${r}" filter="url(#b)"/>`;
		else {
			// far enough past the film that neither blur reaches back in from an edge drawn there
			const pad = 2 * fade + r + 1;
			const blur = (id: string, by: number) => `<filter id="${id}" filterUnits="userSpaceOnUse" x="${-2 * pad}" y="${-2 * pad}" width="${w + 4 * pad}" height="${h + 4 * pad}"><feGaussianBlur stdDeviation="${by / 2}"/></filter>`;
			body = `${blur('b', fade)}${blur('c', bottom)}<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}"><rect x="${-pad}" y="${-pad}" width="${w + 2 * pad}" height="${fade + sh + pad}" fill="#fff" filter="url(#c)"/></mask><g mask="url(#m)"><rect x="${left}" y="${fade}" width="${sw}" height="${sh + bottom + pad}" rx="${r}" ry="${r}" filter="url(#b)"/></g>`;
		}
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`;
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
		size.observe(stage!);
		addEventListener('resize', shape);
		document.fonts.ready.then(fit);
		return () => { watch.disconnect(); size.disconnect(); lines?.disconnect(); removeEventListener('resize', shape); };
	});
	const theme = $derived({ ...DEFAULT_THEME, active_color: active, idle_color: idle, attack, release, outline, outline_color: outlineColor });
	// One line follows another with none between (gapless). Planned again when the pulse changes, as a line's time on
	// screen follows its words' pulses.
	const pulse = $derived({ ...DEFAULT_THEME, attack, release });
	const blocks = $derived(gapless(plan(units, pulse, trLang), LENGTH)), pausedBlocks = $derived(gapless(pausedPlan(units, pulse, trLang, DEFAULT_LIMITS), LENGTH));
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

<div class="stage" bind:this={stage}>
	<div class="film" bind:this={film} class:masked={mask} style:inset={reach} style:mask-image={mask} style:background-image="url({poster})">
		<video bind:this={video} class:shown {src} muted loop playsinline preload="auto" disablepictureinpicture aria-hidden="true"></video>
	</div>
	<button class="toggle" type="button" onclick={toggle} aria-pressed={paused}>{#if paused}<PlayerIcon name="pause" />{/if}</button>
	<div class="text" bind:this={text}>
		<Subtitles blocks={paused ? pausedBlocks : blocks} {time} {theme} unit="max(var(--screen-subs-min) / {DEFAULT_THEME.src_size * ASS_EM}, min(100cqh / 225, var(--demo-page) / {WIDEST}))" {lang} {trLang} {trScript} study={paused} stilled={paused} />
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
		pointer-events: none; /* a click goes through to the toggle */
	}
	.text :global(.blk) { inset-inline: 0; } /* no side margins: a line may reach the band's edges */
	.film {
		position: absolute;
		inset: 0;
		overflow: hidden;
		background: center bottom / cover no-repeat;
		/* its fade reaches past the stage, over the header above: a click there is the header's (the toggle takes the stage's) */
		pointer-events: none;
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
		color: var(--ink); /* over the film, dark in the dark theme and light in the light one */
		cursor: pointer;
		direction: ltr;
	}
</style>
