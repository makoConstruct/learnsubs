<script lang="ts">
	// Video.js owns media controls; Learnsubs owns subtitle display and learning modes.
	import { onMount } from 'svelte';
	import '@videojs/html/video/player';
	import '@videojs/html/ui/container';
	import '@videojs/html/ui/play-button';
	import '@videojs/html/ui/mute-button';
	import '@videojs/html/ui/time-slider';
	import '@videojs/html/ui/volume-slider';
	import '@videojs/html/ui/slider-track';
	import '@videojs/html/ui/slider-fill';
	import '@videojs/html/ui/slider-buffer';
	import '@videojs/html/ui/slider-thumb';
	import '@videojs/html/ui/time';
	import '@videojs/html/ui/hotkey';
	import type { VideoPlayerElement } from '@videojs/html/video';
	import { DEFAULT_THEME, type Learnsub, type Theme } from './learnsub';
	import { plan } from './plan';
	import { currentCue, mediaRange, backwardTime, type CueRange } from './playback';
	import { toAss } from './ass';
	import { baseName, saveAs } from '../saveas';
	import Subtitles from './Subtitles.svelte';
	import Readings from '../Readings.svelte';
	import { readings } from '../picked.svelte.ts';

	let { file, learnsub, lang, handle = null, theme = DEFAULT_THEME }: {
		file: File; learnsub: Learnsub; lang: string; handle?: FileSystemFileHandle | null; theme?: Theme;
	} = $props();

	let player: VideoPlayerElement;
	let video: HTMLVideoElement;
	let box: HTMLElement;
	let time = $state(0), duration = $state(0), offset = $state<number | undefined>(0);
	let paused = $state(true), muted = $state(false), rate = $state(1);
	let isFullscreen = $state(false), expanded = $state(false);
	let showSrc = $state(DEFAULT_THEME.show_src), ar = $state(16 / 9), error = $state('');
	let loop = $state<CueRange | null>(null);
	let loopSeeking = false;
	const safeOffset = $derived(Number.isFinite(offset) ? offset! : 0);
	let th = $derived({ ...theme, show_src: showSrc, show_furigana: readings.furigana, show_romaji: readings.romaji });
	let hasReadings = $derived(learnsub.units.some((u) => u.src_words.some((w) => w.kana)));
	let blocks = $derived(plan(learnsub.units, th));
	// These are the renderer's complete display intervals, not speech/word or raw cue timings.
	let frames = $derived(blocks.map((b) => ({ start: b.t0, end: b.t1 })));
	let selected = $derived(currentCue(frames, time));
	let repeatRange = $derived(selected && mediaRange(selected, safeOffset, duration));
	let loopRange = $derived(loop && mediaRange(loop, safeOffset, duration));
	let url = $derived(URL.createObjectURL(file));
	$effect(() => { const u = url; return () => URL.revokeObjectURL(u); });
	// A new source, layout or timing alignment invalidates the previously selected frame.
	$effect(() => { void file; void frames; void safeOffset; loop = null; });
	$effect(() => {
		if (!expanded) return;
		const previous = document.body.style.overflow;
		const focused = document.activeElement;
		const background: { element: HTMLElement; inert: boolean }[] = [];
		for (let surface: HTMLElement = box; surface.parentElement; surface = surface.parentElement) {
			for (const sibling of surface.parentElement.children) {
				if (sibling instanceof HTMLElement && sibling !== surface) {
					background.push({ element: sibling, inert: sibling.inert });
					sibling.inert = true;
				}
			}
		}
		document.body.style.overflow = 'hidden';
		box.focus();
		return () => {
			document.body.style.overflow = previous;
			for (const { element, inert } of background) element.inert = inert;
			if (focused instanceof HTMLElement && focused.isConnected) focused.focus();
		};
	});

	onMount(() => {
		const sync = () => {
			paused = player.store.paused;
			muted = player.store.muted;
			rate = player.store.playbackRate;
			isFullscreen = player.store.isFullscreen;
		};
		sync();
		const unsubscribe = player.store.subscribe(sync);
		box.addEventListener('keydown', keydown);
		let raf = 0;
		const tick = () => { updateTime(); raf = requestAnimationFrame(tick); };
		raf = requestAnimationFrame(tick);
		return () => { unsubscribe(); cancelAnimationFrame(raf); box.removeEventListener('keydown', keydown); };
	});

	function updateTime() {
		if (!video) return;
		if (loopRange && !video.paused && !video.seeking && !loopSeeking && video.currentTime >= loopRange.end) {
			restartLoop();
		}
		time = video.currentTime + safeOffset;
	}
	async function seek(target: number) {
		try { await player.store.seek(target); }
		catch (e) { error = `Couldn't seek: ${(e as Error).message}`; }
	}
	async function restartLoop() {
		if (!loopRange || loopSeeking) return;
		const resume = video.ended;
		loopSeeking = true;
		try {
			await player.store.seek(loopRange.start);
			if (resume && loop) await player.store.play();
		} catch (e) { loop = null; error = `Couldn't repeat the subtitle: ${(e as Error).message}`; }
		finally { loopSeeking = false; }
	}
	function onSeeking() {
		// Seeking within a loop is useful; scrubbing outside it exits repeat mode.
		if (!loopSeeking && loopRange && (video.currentTime < loopRange.start || video.currentTime >= loopRange.end)) loop = null;
		updateTime();
	}
	function toggleLoop() {
		if (loop) { loop = null; return; }
		if (selected && repeatRange) { loop = selected; void restartLoop(); }
	}
	function back() {
		loop = null;
		void seek(backwardTime(frames, video.currentTime, safeOffset, duration));
	}
	function onLoaded() {
		if (video.videoWidth) ar = video.videoWidth / video.videoHeight;
		duration = Number.isFinite(video.duration) ? video.duration : 0;
		error = '';
		updateTime();
	}
	async function fullscreen() {
		if (expanded) { expanded = false; return; }
		if (isFullscreen) { await player.store.exitFullscreen().catch(() => {}); return; }
		// Native video fullscreen on iPhone loses DOM subtitles. Keep the whole surface in-page there.
		if (document.fullscreenEnabled) {
			try { await box.requestFullscreen(); return; } catch { /* fall back to filling the viewport */ }
		}
		expanded = true;
	}
	function keydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && expanded) { expanded = false; e.preventDefault(); return; }
		if (e.key === 'Tab' && expanded) {
			const controls = [...box.querySelectorAll<HTMLElement>('button,select,input,[tabindex]')]
				.filter((el) => el.tabIndex >= 0 && !el.matches(':disabled,[disabled]') && el.getClientRects().length);
			const first = controls[0], last = controls.at(-1);
			if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) {
				e.preventDefault(); (last ?? box).focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault(); (first ?? box).focus();
			}
			return;
		}
		if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		if (e.composedPath().some((el) => el instanceof HTMLElement && (el.matches('input,select,textarea,[role="slider"],[role="combobox"]') || el.isContentEditable))) return;
		if (e.key === 'ArrowLeft') { e.preventDefault(); back(); }
		if (e.key.toLowerCase() === 'r' && !e.repeat) { e.preventDefault(); toggleLoop(); }
		if (e.key.toLowerCase() === 'f' && !e.repeat) { e.preventDefault(); void fullscreen(); }
	}

	let saveError = $state('');
	function saveSubs() {
		const u = URL.createObjectURL(new Blob([toAss(blocks, th, lang)], { type: 'text/x-ssa' }));
		saveAs(u, `${baseName(file.name)}.ass`, handle)
			.then(() => (saveError = ''), (e) => (saveError = `Couldn't save the subtitles: ${(e as Error).message}`))
			.finally(() => URL.revokeObjectURL(u));
	}
</script>

<video-player bind:this={player}>
	<media-container bind:this={box} class="learn-player" class:expanded role="group" aria-label="Video player" style="--ar:{ar}">
		<div class="viewport">
			<div class="picture">
				<!-- svelte-ignore a11y_media_has_caption: the animated captions are the overlay -->
				<video bind:this={video} src={url} playsinline onloadedmetadata={onLoaded} ondurationchange={onLoaded}
					onerror={() => error = `This browser can't play ${file.name}. Try an MP4 with H.264 video and AAC audio.`}
					ontimeupdate={updateTime} onseeking={onSeeking} onended={() => loopRange && restartLoop()}></video>
				<Subtitles {blocks} {time} theme={th} />
			</div>
		</div>
		<div class="controls">
			<media-time-slider aria-label="Seek" class="seek-slider">
				<media-slider-track><media-slider-buffer></media-slider-buffer><media-slider-fill></media-slider-fill></media-slider-track>
				<media-slider-thumb></media-slider-thumb>
			</media-time-slider>
			<div class="control-row">
				<media-play-button>{paused ? 'Play' : 'Pause'}</media-play-button>
				<media-mute-button>{muted ? 'Unmute' : 'Mute'}</media-mute-button>
				<media-volume-slider aria-label="Volume">
					<media-slider-track><media-slider-fill></media-slider-fill></media-slider-track><media-slider-thumb></media-slider-thumb>
				</media-volume-slider>
				<span class="clock"><media-time type="current"></media-time> / <media-time type="duration"></media-time></span>
				<label>Speed <select aria-label="Playback speed" value={rate} onchange={(e) => player.store.setPlaybackRate(Number(e.currentTarget.value))}>
					{#each [0.5, 0.75, 1, 1.25, 1.5, 2] as speed}<option value={speed}>{speed}×</option>{/each}
				</select></label>
				<button type="button" onclick={fullscreen} aria-keyshortcuts="f">{expanded || isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}</button>
			</div>
			<div class="control-row learning-controls">
				<button type="button" onclick={back} disabled={!duration} title="Restart the current or recently ended subtitle; otherwise go back 4 seconds" aria-keyshortcuts="ArrowLeft">Back to subtitle</button>
				<button type="button" onclick={toggleLoop} aria-pressed={!!loop} disabled={!loop && !repeatRange} aria-keyshortcuts="r" title="Repeat the full time this subtitle frame is displayed">Repeat subtitle</button>
				{#if loopRange}<span class="loop-status" role="status">Repeating {loopRange.start.toFixed(2)}–{loopRange.end.toFixed(2)} s</span>{/if}
			</div>
		</div>
		<media-hotkey keys="Space" action="togglePaused"></media-hotkey>
		<media-hotkey keys="k" action="togglePaused"></media-hotkey>
		<media-hotkey keys="m" action="toggleMuted"></media-hotkey>
		<media-hotkey keys="ArrowRight" action="seekStep" value="4"></media-hotkey>
	</media-container>
</video-player>
{#if error}<p class="error small" role="alert">{error}</p>{/if}
<div class="player-bar">
	<label><input type="checkbox" bind:checked={showSrc} /> Show the spoken words</label>
	{#if lang === 'ja'}<Readings missing={!hasReadings} />{/if}
	<label>Timing offset <input type="number" step="0.05" bind:value={offset} /> s</label>
	<button class="linkbtn" onclick={saveSubs}>Save the subtitles (.ass)</button>
</div>
{#if saveError}<p class="error small">{saveError}</p>{/if}

<style>
	video-player { display: block; margin-top: 32px; }
	.learn-player { display: flex; flex-direction: column; background: #101317; color: #f5f5f5; width: 100%; border-radius: 8px; overflow: hidden; }
	.viewport { position: relative; width: 100%; aspect-ratio: var(--ar); container-type: size; background: #000; min-height: 0; }
	.picture { position: absolute; width: min(100cqw, calc(100cqh * var(--ar))); height: min(100cqh, calc(100cqw / var(--ar))); left: 50%; top: 50%; transform: translate(-50%, -50%); container-type: size; }
	video { display: block; width: 100%; height: 100%; }
	.controls { flex-shrink: 0; padding: 0 16px 12px; background: #171c22; }
	.control-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
	.learning-controls { margin-top: 10px; padding-top: 10px; border-top: 1px solid #343c47; }
	button, media-play-button, media-mute-button, select { font: inherit; font-size: 14px; color: inherit; background: #252d37; border: 1px solid #465160; border-radius: 4px; padding: 7px 11px; cursor: pointer; }
	button:disabled { opacity: 0.45; cursor: default; }
	button[aria-pressed="true"] { background: #e5bd76; color: #171c22; border-color: #e5bd76; }
	label, .clock, .loop-status { font-size: 13px; }
	.clock { margin-right: auto; font-variant-numeric: tabular-nums; }
	.loop-status { color: #e5bd76; }
	media-time-slider, media-volume-slider { position: relative; display: flex; align-items: center; height: 32px; cursor: pointer; touch-action: none; }
	media-volume-slider { width: 70px; }
	media-slider-track { position: absolute; left: 0; right: 0; height: 4px; border-radius: 4px; background: #515b69; }
	media-slider-buffer, media-slider-fill { position: absolute; left: 0; height: 100%; border-radius: inherit; }
	media-slider-buffer { width: var(--media-slider-buffer); background: #8290a1; }
	media-slider-fill { width: var(--media-slider-fill); background: #e5bd76; }
	media-slider-thumb { position: absolute; left: var(--media-slider-fill); width: 12px; height: 12px; border-radius: 50%; background: #fff; transform: translateX(-50%); }
	:global(.learn-player :focus-visible) { outline: 2px solid #e5bd76; outline-offset: 3px; }
	.learn-player:fullscreen, .learn-player.expanded { width: 100%; height: 100%; border-radius: 0; }
	.learn-player.expanded { position: fixed; inset: 0; width: 100vw; height: 100dvh; z-index: 1000; }
	.learn-player:fullscreen .viewport, .learn-player.expanded .viewport { flex: 1; aspect-ratio: auto; }
	@media (max-width: 600px) {
		.controls { padding: 0 10px 10px; }
		.control-row { gap: 8px; }
		media-volume-slider { display: none; }
		button, media-play-button, media-mute-button { padding: 9px; }
	}
</style>
