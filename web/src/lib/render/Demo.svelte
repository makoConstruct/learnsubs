<script lang="ts">
	import { displayPlan as plan } from './pagination';
	// The home page's preview: some lines of clip B played on a loop, without the video. The ones between are left out
	// (too bleak for a first look), and so are the silences: each line is followed by a short pause and then the next.
	import { DEFAULT_THEME, parseLearnsub } from './learnsub';

	import Subtitles from './Subtitles.svelte';
	import clip from './fixtures/B_kaworu.learnsub.json';

	const shown = new Set([0, 1, 2, 3, 4, 5, 6, 10, 12]), pause = 0.4;
	const blocks = plan(parseLearnsub(clip).units.filter(u => shown.has(u.id)), DEFAULT_THEME, 'en');
	const stretches = blocks.map((b, i) => [b.t0, Math.min(b.t1 + pause, blocks[i + 1]?.t0 ?? Infinity)]);
	const loop = stretches.reduce((n, [a, b]) => n + b - a, 0);
	const at = (t: number) => {
		for (const [a, b] of stretches) { if (t < b - a) return a + t; t -= b - a; }
		return stretches[0][0];
	};
	let time = $state(stretches[0][0]);
	$effect(() => {
		let raf = 0, t0: number | null = null;
		const tick = (ms: number) => {
			t0 ??= ms;
			time = at(((ms - t0) / 1000) % loop);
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
