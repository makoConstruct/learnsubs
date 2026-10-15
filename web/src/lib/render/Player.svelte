<script lang="ts">
	// A local video file with a learnsub drawn over it. The video never leaves the browser.
	import { DEFAULT_THEME, type Learnsub, type Theme } from './learnsub';
	import { plan } from './plan';
	import { toAss } from './ass';
	import { baseName, saveAs } from '../saveas';
	import Subtitles from './Subtitles.svelte';
	import Readings from '../Readings.svelte';
	import { readings } from '../picked.svelte.ts';

	let {
		file,
		learnsub,
		lang,
		handle = null,
		theme = DEFAULT_THEME
	}: { file: File; learnsub: Learnsub; lang: string; handle?: FileSystemFileHandle | null; theme?: Theme } = $props();

	let video: HTMLVideoElement | undefined = $state();
	let box: HTMLDivElement | undefined = $state();
	let time = $state(0);
	let offset = $state(0); // seconds added to the video clock, for a copy whose timing differs
	let showSrc = $state(DEFAULT_THEME.show_src);
	let ar = $state(16 / 9);
	let error = $state('');

	let th = $derived({ ...theme, show_src: showSrc, show_furigana: readings.furigana, show_romaji: readings.romaji });
	let hasReadings = $derived(learnsub.units.some((u) => u.src_words.some((w) => w.kana)));
	let blocks = $derived(plan(learnsub.units, th));
	let url = $derived(URL.createObjectURL(file));
	$effect(() => {
		const u = url;
		return () => URL.revokeObjectURL(u);
	});

	$effect(() => {
		let raf = 0;
		const tick = () => {
			if (video) time = video.currentTime + offset;
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	});

	function onLoaded() {
		if (video?.videoWidth) ar = video.videoWidth / video.videoHeight;
		error = '';
	}
	function onError() {
		error = `This browser can't play ${file.name}. Chrome and Firefox play MP4 and WebM; MKV works in Chrome when its codecs are H.264, VP9 or AV1.`;
	}
	// The animated subtitles as a file for mpv or VLC: named after the video so players load it on their own, and
	// saved beside it when the browser knows where it is. Made here from the viewer's subtitles, never uploaded.
	let saveError = $state('');
	function saveSubs() {
		const url = URL.createObjectURL(new Blob([toAss(blocks, th, lang)], { type: 'text/x-ssa' }));
		saveAs(url, `${baseName(file.name)}.ass`, handle)
			.then(() => (saveError = ''), (e) => (saveError = `Couldn't save the subtitles: ${(e as Error).message}`))
			.finally(() => URL.revokeObjectURL(url));
	}
	const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : box?.requestFullscreen());
</script>

<div class="player" bind:this={box} style="--ar:{ar}">
	<div class="frame" style="aspect-ratio:{ar};container-type:size">
		<!-- svelte-ignore a11y_media_has_caption: the captions are the overlay -->
		<video bind:this={video} src={url} controls playsinline onloadedmetadata={onLoaded} onerror={onError} ondblclick={fullscreen}></video>
		<Subtitles {blocks} {time} theme={th} />
	</div>
</div>
{#if error}<p class="error small" style="margin-top:12px">{error}</p>{/if}
<div class="player-bar">
	<label><input type="checkbox" bind:checked={showSrc} /> Show the spoken words</label>
	{#if lang === 'ja'}<Readings missing={!hasReadings} />{/if}
	<label>Timing offset <input type="number" step="0.05" bind:value={offset} /> s</label>
	<button class="linkbtn" onclick={fullscreen}>Fullscreen</button>
	<button class="linkbtn" onclick={saveSubs}>Save the subtitles (.ass)</button>
</div>
{#if saveError}<p class="error small">{saveError}</p>{/if}
