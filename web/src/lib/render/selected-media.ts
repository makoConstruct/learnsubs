import {
	ALL_FORMATS, AudioSampleSink, AudioSampleSource, BlobSource, canEncodeAudio,
	EncodedAudioPacketSource, EncodedPacketSink, Quality,
	EncodedVideoPacketSource, Input, Mp4OutputFormat, Output, StreamTarget, UrlSource,
	type AudioEncodingConfig, type EncodedPacket, type InputAudioTrack, type InputVideoTrack
} from 'mediabunny';

const SEGMENT_SECONDS = 4;
const READ_AHEAD_SECONDS = 12;
const KEEP_BEHIND_SECONDS = 8;
const MAX_SEGMENT_SECONDS = 30;
const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;
const attachments = new WeakMap<HTMLVideoElement, () => void>();
type AudioPlan = { readonly kind: 'copy' } | { readonly kind: 'encode'; readonly config: AudioEncodingConfig };

/** Copy only the selected embedded audio and primary video into bounded fMP4 segments.
 * Video and supported audio are copied; other decodable audio is encoded at high quality.
 * Original presentation timestamps are retained; the video remains the only playback clock.
 * Unsupported codecs fail explicitly rather than silently playing the default audio.
 * Later streaming failures go to onError (or an ErrorEvent when no callback is supplied).
 */
export async function selectMedia(
	video: HTMLVideoElement, source: Blob | string, audioTrack: number,
	options: { readonly signal?: AbortSignal; readonly onError?: (error: Error) => void } = {}
): Promise<() => void> {
	if (options.signal?.aborted) throw new DOMException('Selected media was replaced.', 'AbortError');
	if (!Number.isSafeInteger(audioTrack) || audioTrack < 0) throw new Error('Invalid embedded audio track number.');
	attachments.get(video)?.();
	if (typeof MediaSource === 'undefined') throw new Error('Selected audio requires MediaSource support.');
	const media = new MediaSource();
	const url = URL.createObjectURL(media);
	const lifecycle = new AbortController();
	let disposed = false;
	let output: Output | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let buffer: SourceBuffer | undefined;
	let generation = 0;
	const input = new Input({
		source: typeof source === 'string'
			? new UrlSource(source, { maxCacheSize: 8 * 1024 * 1024, getRetryDelay: () => null })
			: new BlobSource(source),
		formats: ALL_FORMATS
	});
	const cleanup = () => {
		if (disposed) return;
		disposed = true;
		generation++;
		lifecycle.abort();
		options.signal?.removeEventListener('abort', cleanup);
		clearInterval(timer);
		input.dispose(); // Also aborts pending URL/range reads.
		if (output) void output.cancel().catch((error: unknown) => console.error('Remux cleanup failed', error));
		if (video.getAttribute('src') === url) {
			video.removeAttribute('src');
			video.load();
		}
		URL.revokeObjectURL(url);
		if (attachments.get(video) === cleanup) attachments.delete(video);
	};
	attachments.set(video, cleanup);
	const active = () => {
		if (disposed || video.getAttribute('src') !== url) {
			cleanup();
			throw new DOMException('Selected media was replaced.', 'AbortError');
		}
	};
	const fail = (error: unknown) => {
		if (disposed) return;
		const failure = error instanceof Error ? error : new Error(String(error));
		cleanup();
		// Release this attachment before notifying a consumer that may attach a replacement.
		if (options.onError) options.onError(failure);
		else video.dispatchEvent(new ErrorEvent('error', { error: failure, message: failure.message }));
	};
	const opened = event(media, 'sourceopen', lifecycle.signal);
	// Attach a rejection handler immediately: validation may fail before sourceopen is awaited.
	void opened.catch(() => {});
	options.signal?.addEventListener('abort', cleanup, { once: true });
	video.src = url;
	video.addEventListener('loadstart', () => {
		if (video.getAttribute('src') !== url) cleanup();
	}, { signal: lifecycle.signal });
	video.addEventListener('error', () => {
		if (video.error) fail(new Error(video.error.message || 'The browser could not decode selected media.'));
	}, { signal: lifecycle.signal });

	try {
		if (options.signal?.aborted) cleanup();
		active();
		const [visual, audioTracks] = await Promise.all([input.getPrimaryVideoTrack(), input.getAudioTracks()]);
		active();
		const audio = audioTracks.find(track => track.number === audioTrack);
		if (!audio) throw new Error(`Embedded audio track ${audioTrack} does not exist.`);
		if (!visual?.codec || !audio.codec) throw new Error('The selected media has an unknown video or audio codec.');
		const codecs = await Promise.all([visual.getCodecParameterString(), audio.getCodecParameterString()]);
		const { mime, plan } = await playbackAudio(audio, codecs[0], codecs[1], active);
		const duration = await input.computeDuration([visual, audio]);
		active();
		if (!Number.isFinite(duration) || duration <= 0) throw new Error('The selected media has no finite duration.');
		await opened;
		active();
		buffer = media.addSourceBuffer(mime);
		media.duration = duration;
		const videoPackets = new EncodedPacketSink(visual);
		let next = 0;
		let busy = false;
		let eof = false;

		const bufferedEnd = (time: number) => {
			for (let i = 0; i < video.buffered.length; i++) {
				if (video.buffered.start(i) <= time + 0.05 && video.buffered.end(i) > time) return video.buffered.end(i);
			}
			return time;
		};
		const update = async (operation: () => void) => {
			active();
			const done = event(buffer!, 'updateend', lifecycle.signal, 'error');
			try { operation(); } catch (error) {
				// A synchronous append/remove failure leaves no updateend to await; cleanup aborts it.
				void done.catch(() => {});
				throw error;
			}
			await done;
			active();
		};
		const pump = async () => {
			if (busy || disposed) return;
			busy = true;
			const version = generation;
			try {
				active();
				const time = video.currentTime;
				if (time >= duration - 0.01 || bufferedEnd(time) - time >= READ_AHEAD_SECONDS) return;
				if (next < time || next > time + READ_AHEAD_SECONDS || eof) {
					if (bufferedEnd(time) > time + 0.1) return;
					next = time;
					eof = false;
				}
				const first = await videoPackets.getKeyPacket(next, { verifyKeyPackets: true })
					?? await videoPackets.getFirstKeyPacket({ verifyKeyPackets: true });
				if (!first) throw new Error('The video has no usable keyframe.');
				let end = await videoPackets.getKeyPacket(first.timestamp + SEGMENT_SECONDS, { verifyKeyPackets: true });
				if (!end || end.timestamp <= first.timestamp) end = await videoPackets.getNextKeyPacket(first, { verifyKeyPackets: true });
				const until = end?.timestamp ?? duration;
				if (until - first.timestamp > MAX_SEGMENT_SECONDS) throw new Error('Video keyframes are too far apart for bounded selected-audio playback.');
				active();
				if (version !== generation) return;
				const segmentActive = () => {
					active();
					if (version !== generation) throw new DOMException('Seek superseded.', 'AbortError');
				};
				const segment = await remux(visual, audio, plan, first, end, until, segmentActive, (current) => { output = current; });
				output = undefined;
				active();
				if (version !== generation) return;
				// Remove both old and remote seek ranges; native buffered describes only retained media.
				const behind = Math.max(0, time - KEEP_BEHIND_SECONDS);
				if (behind > 0) await update(() => buffer!.remove(0, behind));
				if (time + READ_AHEAD_SECONDS + MAX_SEGMENT_SECONDS < duration) {
					await update(() => buffer!.remove(time + READ_AHEAD_SECONDS + MAX_SEGMENT_SECONDS, duration));
				}
				if (version !== generation) return;
				await update(() => buffer!.appendBuffer(segment));
				next = until;
				eof = !end;
				if (eof && media.readyState === 'open') media.endOfStream();
			} catch (error) {
				if (output) {
					await output.cancel();
					output = undefined;
				}
				if (version === generation && !disposed) throw error;
			} finally {
				busy = false;
			}
		};
		await pump(); // Initial parsing, muxing and append errors reject the caller's promise.
		active();
		const schedule = () => { void pump().catch(fail); };
		video.addEventListener('seeking', () => { generation++; schedule(); }, { signal: lifecycle.signal });
		video.addEventListener('timeupdate', schedule, { signal: lifecycle.signal });
		timer = setInterval(schedule, 250);
		return cleanup;
	} catch (error) {
		const cancelled = disposed;
		cleanup();
		if (cancelled) throw new DOMException('Selected media was replaced.', 'AbortError');
		throw error;
	}
}

async function playbackAudio(
	audio: InputAudioTrack, videoCodec: string | null, audioCodec: string | null, active: () => void
): Promise<{ readonly mime: string; readonly plan: AudioPlan }> {
	const mimeFor = (codec: string | null) => `video/mp4; codecs="${videoCodec}, ${codec}"`;
	if (videoCodec && audioCodec && MediaSource.isTypeSupported(mimeFor(audioCodec))) {
		return { mime: mimeFor(audioCodec), plan: { kind: 'copy' } };
	}
	if (audio.codec === 'ac3' || audio.codec === 'eac3') {
		const { registerAc3Decoder } = await import('@mediabunny/ac3');
		active();
		registerAc3Decoder();
	}
	if (videoCodec && await audio.canDecode()) {
		// Preserve the source channel count and sample rate; this is playback, not transcription audio.
		const quality = new Quality('high');
		for (const codec of ['aac', 'opus'] as const) {
			const mime = mimeFor(codec === 'aac' ? 'mp4a.40.2' : 'opus');
			if (MediaSource.isTypeSupported(mime) && await canEncodeAudio(codec, {
				numberOfChannels: audio.numberOfChannels, sampleRate: audio.sampleRate, quality
			})) {
				active();
				return { mime, plan: { kind: 'encode', config: { codec, quality } } };
			}
		}
	}
	throw new Error(`Selected audio playback does not support ${videoCodec ?? 'unknown video'} with ${audioCodec ?? audio.codec ?? 'unknown audio'} without changing its channel layout.`);
}

function event(target: EventTarget, name: string, signal: AbortSignal, errorName?: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const finish = (error?: unknown) => {
			target.removeEventListener(name, success);
			if (errorName) target.removeEventListener(errorName, failure);
			signal.removeEventListener('abort', aborted);
			if (error) reject(error); else resolve();
		};
		const success = () => finish();
		const failure = () => finish(new Error('The browser rejected the selected media segment.'));
		const aborted = () => finish(new DOMException('Selected media was replaced.', 'AbortError'));
		target.addEventListener(name, success, { once: true });
		if (errorName) target.addEventListener(errorName, failure, { once: true });
		signal.addEventListener('abort', aborted, { once: true });
		if (signal.aborted) aborted();
	});
}

async function remux(
	visual: InputVideoTrack, audio: InputAudioTrack, plan: AudioPlan, first: EncodedPacket, end: EncodedPacket | null,
	until: number, active: () => void, setOutput: (output: Output) => void
): Promise<ArrayBuffer> {
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let size = 0;
	const target = new StreamTarget(new WritableStream({
		write({ data, position }) {
			active();
			if (position !== size) throw new Error('The remuxer produced non-streamable media.');
			size += data.byteLength;
			if (size > MAX_SEGMENT_BYTES) throw new Error('Selected media segment exceeds the 32 MiB playback limit.');
			chunks.push(data.slice());
		}
	}));
	const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented' }), target });
	setOutput(output);
	const videoSource = new EncodedVideoPacketSource(visual.codec!);
	const audioSource = plan.kind === 'copy'
		? new EncodedAudioPacketSource(audio.codec!) : new AudioSampleSource(plan.config);
	output.addVideoTrack(videoSource, { rotation: visual.rotation });
	output.addAudioTrack(audioSource);
	const [videoConfig, audioConfig] = await Promise.all([visual.getDecoderConfig(), audio.getDecoderConfig()]);
	active();
	if (!videoConfig || !audioConfig) throw new Error('Missing decoder configuration for selected media.');
	await output.start();
	// Add in timestamp order to keep the muxer's per-track queues bounded.
	const videoSink = new EncodedPacketSink(visual);
	const audioSink = new EncodedPacketSink(audio);
	let packetBytes = 0;
	const account = (packet: EncodedPacket) => {
		packetBytes += packet.data.byteLength;
		if (packetBytes > MAX_SEGMENT_BYTES) throw new Error('Selected media segment exceeds the 32 MiB playback limit.');
	};
	let v: EncodedPacket | null = first;
	if (audioSource instanceof AudioSampleSource) {
		await Promise.all([
			(async () => {
				while (v) {
					active();
					account(v);
					await videoSource.add(v, { decoderConfig: videoConfig });
					v = await videoSink.getNextPacket(v);
					if (v && end && v.sequenceNumber === end.sequenceNumber) v = null;
				}
			})(),
			(async () => {
				for await (const sample of new AudioSampleSink(audio).samples(Math.max(0, first.timestamp), until)) {
					try {
						active();
						const startFrame = Math.max(0, Math.round((Math.max(0, first.timestamp) - sample.timestamp) * sample.sampleRate));
						const endFrame = Math.min(sample.numberOfFrames, Math.round((until - sample.timestamp) * sample.sampleRate));
						if (startFrame >= endFrame) continue;
						const trimmed = sample.trim(startFrame, endFrame);
						try { await audioSource.add(trimmed); } finally { trimmed.close(); }
					} finally { sample.close(); }
				}
			})()
		]);
	} else {
		let a = await audioSink.getPacket(Math.max(0, first.timestamp)) ?? await audioSink.getFirstPacket();
		while (v || (a && a.timestamp < until)) {
			active();
			if (v && (!a || v.timestamp <= a.timestamp || a.timestamp >= until)) {
				account(v);
				await videoSource.add(v, { decoderConfig: videoConfig });
				v = await videoSink.getNextPacket(v);
				if (v && end && v.sequenceNumber === end.sequenceNumber) v = null;
			} else if (a) {
				// Negative priming packets are outside the source timeline; don't shift either track.
				account(a);
				if (a.timestamp >= 0) await audioSource.add(a, { decoderConfig: audioConfig });
				a = await audioSink.getNextPacket(a);
			}
		}
	}
	videoSource.close();
	audioSource.close();
	await output.finalize();
	const bytes = new Uint8Array(size);
	let position = 0;
	for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
	return bytes.buffer;
}
