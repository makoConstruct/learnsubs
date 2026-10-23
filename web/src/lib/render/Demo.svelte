<script lang="ts">
	import { displayPlan as plan } from './pagination';
	// The home page's preview: a stretch of clip B played on a loop, without the video.
	import { DEFAULT_THEME, parseLearnsub } from './learnsub';

	import Subtitles from './Subtitles.svelte';
	import clip from './fixtures/B_kaworu.learnsub.json';

	const from = 0, to = 40;
	const blocks = plan(parseLearnsub(clip).units, DEFAULT_THEME, 'en');
	let time = $state(from);
	$effect(() => {
		let raf = 0, t0: number | null = null;
		const tick = (ms: number) => {
			t0 ??= ms;
			time = from + (((ms - t0) / 1000) % (to - from));
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	});
</script>

<div class="stage">
	<Subtitles {blocks} {time} theme={DEFAULT_THEME} unit="calc(100cqw / 900)" lang="ja" trLang="en" />
</div>

<style>
	.stage {
		position: relative;
		aspect-ratio: 900 / 190;
		container-type: size;
	}
</style>
