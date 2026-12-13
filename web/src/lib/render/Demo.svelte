<script lang="ts">
	// The home page's preview: lines of Tange Sazen and the Pot Worth a Million Ryo (1935, out of copyright) cut into one
	// muted clip on a loop, a 4:1 band of each shot, low in the frame where subtitles go. The text starts at once on its
	// own clock, over a tiny still; the video fades in when it can play, from where the text has got to, and from then on
	// the text follows the video. The film, dimmed under the text, fills the column, framed in the header pattern's colour.
	// The text is sized by the band's height, as the film is, and is no larger than fits its widest line in the band.
	// It pauses and plays as the player does, by a click anywhere on it, and paused its line is drawn in the player's
	// paused study look, with the pause sign in its corner (playing, it shows no sign). Until the viewer does so themselves it pauses on its own for a few seconds at the end of some of
	// its lines, to show them that look.
	import { DEFAULT_THEME, parseLearnsub } from './learnsub';
	import { DEFAULT_LIMITS, displayPlan as plan } from './pagination';
	import PlayerIcon from './PlayerIcon.svelte';
	import { pausedPlan } from './study-view';

	import Subtitles from './Subtitles.svelte';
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
	const blocks = plan(units, DEFAULT_THEME, 'en'), pausedBlocks = pausedPlan(units, DEFAULT_THEME, 'en', DEFAULT_LIMITS);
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
	<div class="film" style:background-image="url({poster})">
		<video bind:this={video} class:shown src="/demo/tange-sazen.mp4" muted loop playsinline preload="auto" disablepictureinpicture aria-hidden="true"></video>
	</div>
	<button class="toggle" type="button" onclick={toggle} aria-pressed={paused}>{#if paused}<PlayerIcon name="pause" />{/if}</button>
	<div class="text">
		<Subtitles blocks={paused ? pausedBlocks : blocks} {time} theme={DEFAULT_THEME} unit="min(100cqh / 225, var(--demo-page) / {WIDEST})" lang="ja" trLang="en" study={paused} stilled={paused} />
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
		translate: 0 calc(-1 * var(--screen-subs-lift)); /* the lines stand this far above the bottom */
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
		/* the edges fade out into the page and are clear all round, so none shows: an ellipse that meets the sides and top
		   exactly and is centred low (bottom-heavy), opaque inside --screen-fade-hold of it, with the bottom edge eased out
		   by its own gradient, --screen-fade-bottom deep, which the ellipse alone can't clear without wasting the top */
		mask-image: radial-gradient(ellipse 50% 56% at 50% 56%, #000 var(--screen-fade-hold), transparent 100%), linear-gradient(to bottom, #000 calc(100% - var(--screen-fade-bottom)), transparent);
		mask-composite: intersect;
		filter: contrast(calc((var(--screen-white) - var(--screen-black)) / (var(--screen-white) + var(--screen-black)))) brightness(calc(var(--screen-white) + var(--screen-black)));
	}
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
	/* All of the film, the pause sign (when paused) in the film's lower left corner, over the dimming. */
	.toggle {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: flex-end;
		padding: 7px;
		border: 0;
		background: none;
		color: #ecebea; /* over the film, which is dark whatever the theme: the dark theme's ink */
		cursor: pointer;
		direction: ltr;
	}
</style>
