<script lang="ts">
	import { displayPlan as plan } from './pagination';
	// The home page's preview: lines of Tange Sazen and the Pot Worth a Million Ryo (1935, out of copyright) cut into one
	// muted clip on a loop, a 4:1 band of each shot, low in the frame where subtitles go. The text starts at once on its
	// own clock, over a tiny still; the video fades in when it can play, from where the text has got to, and from then on
	// the text follows the video. The text keeps to the column; the film, dimmed under it, runs the width of the screen.
	import { DEFAULT_THEME, parseLearnsub } from './learnsub';

	import Subtitles from './Subtitles.svelte';
	import clip from './demo/tange_sazen.learnsub.json';
	import poster from './demo/tange_sazen.poster.jpg?inline';

	const LENGTH = 118.869; // the clip's length (s)
	const blocks = plan(parseLearnsub(clip).units, DEFAULT_THEME, 'en');
	let time = $state(0), video: HTMLVideoElement | undefined = $state(), shown = $state(false);
	$effect(() => {
		let raf = 0, t0: number | null = null, following = false;
		const v = video!;
		const tick = (ms: number) => {
			t0 ??= ms;
			time = following ? v.currentTime : ((ms - t0) / 1000) % LENGTH;
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		const start = () => {
			v.currentTime = time;
			v.play().then(() => { following = true; shown = true; }, () => {}); // refused (power saving): the text goes on alone
		};
		if (v.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) start();
		else v.addEventListener('canplay', start, { once: true });
		return () => { cancelAnimationFrame(raf); v.removeEventListener('canplay', start); };
	});
</script>

<div class="stage">
	<div class="film" style:background-image="url({poster})">
		<video bind:this={video} class:shown src="/demo/tange-sazen.mp4" muted loop playsinline preload="auto" disablepictureinpicture aria-hidden="true"></video>
		<div class="title">TANGE SAZEN: THE MILLION RYO POT · 1935</div>
	</div>
	<div class="text">
		<Subtitles {blocks} {time} theme={DEFAULT_THEME} unit="calc(100cqw / 900)" lang="ja" trLang="en" />
	</div>
</div>

<style>
	.stage {
		position: relative;
		aspect-ratio: 4 / 1;
	}
	.text {
		position: absolute;
		inset: 0;
		container-type: size;
	}
	/* Out to the page's edges but for a line's width of black either side (the page, body, is a container). */
	.film {
		position: absolute;
		inset-block: 0;
		inset-inline: calc(50% - 50cqw + var(--line));
		overflow: hidden;
		background: center bottom / cover no-repeat;
		filter: brightness(0.6);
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
	.title {
		position: absolute;
		top: 5px;
		left: 7px;
		font: 500 8px/1 var(--mono);
		letter-spacing: 0.04em;
		color: #000;
	}
</style>
