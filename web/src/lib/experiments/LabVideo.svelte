<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { selectMedia } from '../render/selected-media';
	let { file, audioTrack, time = $bindable(0), duration = $bindable(0), rate = $bindable(1), children }: {
		file: File; audioTrack?: number; time?: number; duration?: number; rate?: number; children: Snippet;
	} = $props();
	let video = $state<HTMLVideoElement>();
	let paused = $state(true), error = $state(''), aspect = $state(16 / 9);
	export function seek(seconds: number) {
		if (video && video.readyState) video.currentTime = Math.max(0, Math.min(seconds, video.duration || seconds));
	}
	$effect(() => {
		const element = video, source = file, track = audioTrack;
		if (!element) return;
		const resume = untrack(() => time);
		const abort = new AbortController();
		let dispose: (() => void) | undefined;
		error = ''; duration = 0;
		element.addEventListener('loadedmetadata', () => {
			duration = element.duration; aspect = element.videoWidth / element.videoHeight || 16 / 9;
			element.playbackRate = rate;
			if (resume) seek(resume);
		}, { once: true, signal: abort.signal });
		if (track === undefined) {
			const url = URL.createObjectURL(source);
			element.src = url;
			element.addEventListener('error', () => { error = 'Browser playback failed. Select the embedded audio track for MKV playback, or try a supported MP4.'; }, { signal: abort.signal });
			dispose = () => { element.removeAttribute('src'); element.load(); URL.revokeObjectURL(url); };
		} else {
			void selectMedia(element, source, track, { signal: abort.signal, onError: e => { if (!abort.signal.aborted) error = e.message; } })
				.then(stop => { if (abort.signal.aborted) stop(); else dispose = stop; })
				.catch(e => { if (!abort.signal.aborted) error = e instanceof Error ? e.message : String(e); });
		}
		return () => { abort.abort(); dispose?.(); };
	});
	$effect(() => { if (video) video.playbackRate = rate; });
	$effect(() => {
		const element = video;
		if (!element) return;
		let frame: number;
		const tick = () => { if (element.readyState) time = element.currentTime; frame = requestAnimationFrame(tick); };
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	});
	async function toggle() {
		if (!video) return;
		try { if (video.paused) await video.play(); else video.pause(); }
		catch (e) { error = e instanceof Error ? e.message : String(e); }
	}
</script>

<div class="picture" data-testid="video-preview" style:aspect-ratio={aspect}>
	<!-- svelte-ignore a11y_media_has_caption The subtitle renderer is the caption layer. -->
	<video bind:this={video} playsinline preload="auto" onplay={() => paused = false} onpause={() => paused = true} ondurationchange={() => { if (video && Number.isFinite(video.duration)) duration = video.duration; }}></video>
	{@render children()}
</div>
<div class="actions playback">
	<button class="btn small" onclick={toggle}>{paused ? 'Play' : 'Pause'}</button>
	<label>Playback speed <select bind:value={rate} onchange={() => { if (video) video.playbackRate = rate; }}>
		{#each [0.5, 0.75, 1, 1.25, 1.5, 2] as speed}<option value={speed}>{speed}×</option>{/each}
	</select></label>
</div>
{#if error}<p role="alert">{error}</p>{/if}

<style>
	.picture { position: relative; container-type: size; background: #111; width: 100%; }
	video { display: block; width: 100%; height: 100%; }
	.playback { margin-top: 12px; }
	select { font: inherit; }
	[role=alert] { color: var(--warn); }
</style>
