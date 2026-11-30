import {
	ALL_FORMATS, BlobSource, canEncodeAudio, EncodedPacketSink, Quality, Input, UrlSource,
	type Output, type InputAudioTrack
} from 'mediabunny';
import { AudioRun, remux, type AudioPlan } from './media-segment';
import { beginMediaRecovery } from './media-recovery';
import { primeStretch, stretchAudio, whenStretchCanPlay } from './stretched-audio';
export { stretchState as stretchedAudioState } from './stretched-audio';
import { t } from '../i18n/index.svelte';
import { MAX_SEGMENT_SECONDS, READ_AHEAD_SECONDS } from './read-ahead';

const SEGMENT_SECONDS = 4;
const LOCAL_READ_AHEAD_SECONDS = 60;
const KEEP_BEHIND_SECONDS = 8;
const LOCAL_KEEP_BEHIND_SECONDS = 30;
const attachments = new WeakMap<HTMLVideoElement, () => void>();
const sampleRates = new WeakMap<HTMLVideoElement, number>(); // of the audio track each video plays
/** MediaSource, or where only Apple's ManagedMediaSource exists (iPhone Safari), that: the same API for what this does.
 * Undefined where neither does. */
/** HEVC is decoded by Apple's VideoToolbox, in every browser on a Mac, iPhone or iPad (an iPad's says Macintosh). Only
 * there does each HEVC seek take a fresh MediaSource: elsewhere a seek keeps what is buffered, as other codecs do. */
const appleDecoder = typeof navigator !== 'undefined' && /Macintosh|iPhone|iPad|iPod/.test(navigator.userAgent);
const mediaSource = (): typeof MediaSource | undefined =>
	typeof MediaSource !== 'undefined' ? MediaSource : (globalThis as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;

/** How the selected media is being played, for problem reports. */
export type MediaInfo = { videoCodec: string | null; audioCodec: string | null; mime: string; plan: string; duration: number; restarts: number };
type PlaybackOptions = { readonly signal?: AbortSignal; readonly onError?: (error: Error) => void; readonly onInfo?: (info: MediaInfo) => void };
type Sound = Awaited<ReturnType<typeof stretchAudio>>;
/** `stretch`: play the audio stretched, apart from the video, if that can be done: `onSound` says whether it was. */
type AttachOptions = PlaybackOptions & {
	readonly stretch?: boolean; readonly onSound?: (sound: Sound, sampleRate: number) => void; readonly onStretchLost?: (again: boolean) => void;
};

/** For the gesture that changes the film's speed: where an audio context may only start in a gesture, it starts in
 * this one. */
export function prepareStretchedAudio(video: HTMLVideoElement) {
	const rate = sampleRates.get(video);
	if (rate) primeStretch(rate);
}

/** The browser can't play the file's video at all, whatever the audio. */
export class UnsupportedVideo extends Error { override name = 'UnsupportedVideo'; }

class PlaybackRestart extends Error {
	readonly time: number;
	readonly rate: number;
	constructor(video: HTMLVideoElement, readonly decodeError = true) {
		super(video.error?.message || t('watch.error.undecodable'));
		this.time = video.currentTime;
		this.rate = video.playbackRate;
	}
}

/** Own the attachment across decoder resets; old cleanup functions cannot remove a replacement. */
export async function selectMedia(
	video: HTMLVideoElement, source: Blob | string, audioTrack: number, options: PlaybackOptions = {}
): Promise<() => void> {
	if (options.signal?.aborted) throw new DOMException('Selected media was replaced.', 'AbortError');
	if (!Number.isSafeInteger(audioTrack) || audioTrack < 0) throw new Error('Invalid embedded audio track number.');
	attachments.get(video)?.();
	const lifecycle = new AbortController();
	let stop: (() => void) | undefined;
	let connecting = false, wantsPlay = !video.paused, attempts = 0;
	let pending: Error | undefined;
	const cleanup = () => {
		if (lifecycle.signal.aborted) return;
		lifecycle.abort();
		options.signal?.removeEventListener('abort', cleanup);
		stop?.();
		if (attachments.get(video) === cleanup) attachments.delete(video);
	};
	attachments.set(video, cleanup);
	options.signal?.addEventListener('abort', cleanup, { once: true });
	video.addEventListener('play', () => { wantsPlay = true; }, { signal: lifecycle.signal });
	video.addEventListener('pause', () => {
		// A fatal media error pauses the element before delivering its error event.
		if (!video.error && !connecting) wantsPlay = false;
	}, { signal: lifecycle.signal });
	const report = (error: Error) => {
		if (lifecycle.signal.aborted) return;
		cleanup();
		if (options.onError) options.onError(error);
		else video.dispatchEvent(new ErrorEvent('error', { error, message: error.message }));
	};
	// At any speed but 1x the selected audio is stretched apart from the video (stretched-audio.ts), which plays
	// silence in its place. The first change of speed attaches the media again in that form, as a decoder reset does,
	// and it stays in it (`engaged`) for as long as this film and track play, at 1x too: going back would attach it
	// once more. `stretched` is the form in place. A browser or track that can't do it, or one waiting for a gesture,
	// plays as it always has.
	let stretched = false, engaged = false, stretchable = true, blocked = false;
	const stretch = (rate: number) => stretchable && !blocked && (rate !== 1 || engaged);
	const reattach = () => {
		if (connecting || lifecycle.signal.aborted || stretch(video.playbackRate) === stretched) return;
		const restart = new PlaybackRestart(video, false);
		stop?.();
		void connect(restart).catch(report);
	};
	const waitForGesture = (sampleRate: number) => {
		if (blocked) return;
		blocked = true;
		whenStretchCanPlay(sampleRate, lifecycle.signal, () => { blocked = false; reattach(); });
	};
	// Not before every listener has seen the viewer's change of speed on the video as it was: a watch-together session
	// publishes it from there, and takes nothing from a video that is being restored.
	video.addEventListener('ratechange', () => setTimeout(reattach, 0), { signal: lifecycle.signal });
	const connect = async (failure?: Error) => {
		connecting = true;
		let resume: PlaybackRestart | undefined;
		let restored: (() => void) | undefined;
		let connected = false;
		try {
			for (;;) {
				if (lifecycle.signal.aborted) throw new DOMException('Selected media was replaced.', 'AbortError');
				if (failure) {
					if (!(failure instanceof PlaybackRestart) || (failure.decodeError && attempts++ >= 2)) throw failure;
					resume = failure;
					restored ??= beginMediaRecovery(video);
				}
				pending = undefined;
				const failed = new AbortController();
				try {
					stretched = false;
					stop = await attachMedia(video, source, audioTrack, {
						signal: lifecycle.signal,
						stretch: stretch(resume?.rate ?? video.playbackRate),
						onSound: (sound, sampleRate) => {
							stretched = engaged = sound === 'stretched';
							if (sound === 'unavailable') stretchable = false;
							if (sound === 'blocked') waitForGesture(sampleRate);
						},
						onStretchLost: (again) => {
							// Back to the video's own audio; at 1x it stays there.
							engaged = false;
							if (again) waitForGesture(sampleRates.get(video) ?? 0); else stretchable = false;
							reattach();
						},
						onInfo: (info) => options.onInfo?.({ ...info, restarts: attempts }),
						onError: (error) => {
							if (connecting) { pending = error; failed.abort(); }
							else void connect(error).catch(report);
						}
					}, resume?.time ?? 0);
					if (pending) throw pending;
					if (resume) {
						const restoredSignal = AbortSignal.any([lifecycle.signal, failed.signal, AbortSignal.timeout(15_000)]);
						const seeked = video.seeking ? event(video, 'seeked', restoredSignal) : Promise.resolve();
						const rateChanged = video.playbackRate !== resume.rate ? event(video, 'ratechange', restoredSignal) : Promise.resolve();
						video.playbackRate = resume.rate;
						await Promise.all([seeked, rateChanged]);
						if (resume.time >= video.duration - 0.01) wantsPlay = false;
						if (wantsPlay) {
							try { await video.play(); }
							catch (error) {
								if (!(error instanceof DOMException) || !['AbortError', 'NotAllowedError'].includes(error.name)) throw error;
								wantsPlay = !video.paused;
							}
						}
						if (pending) throw pending;
					}
					connected = true;
					return;
				} catch (error) {
					failure = pending ?? (error instanceof Error ? error : new Error(String(error)));
				}
			}
		} finally {
			connecting = false; restored?.();
			// The rate may have crossed 1x, or the stretched audio been lost, while this was attaching.
			if (connected) reattach();
		}
	};
	try { await connect(); return cleanup; }
	catch (error) { cleanup(); throw error; }
}

/** Copy only the selected embedded audio and primary video into bounded fMP4 segments.
 * Video and supported audio are copied; other decodable audio is encoded at high quality.
 * Original presentation timestamps are retained; the video remains the only playback clock.
 * Unsupported codecs fail explicitly rather than silently playing the default audio.
 * Later streaming failures go to onError (or an ErrorEvent when no callback is supplied).
 */
async function attachMedia(
	video: HTMLVideoElement, source: Blob | string, audioTrack: number,
	options: AttachOptions, startTime: number
): Promise<() => void> {
	if (options.signal?.aborted) throw new DOMException('Selected media was replaced.', 'AbortError');
	const Source = mediaSource();
	if (!Source) throw new Error(t('watch.error.noMediaSource'));
	const media = new Source();
	// A ManagedMediaSource plays only on an element that won't hand it to AirPlay (it has no source AirPlay could use).
	const managed = typeof MediaSource === 'undefined', remote = video.disableRemotePlayback;
	if (managed) video.disableRemotePlayback = true;
	const url = URL.createObjectURL(media);
	const lifecycle = new AbortController();
	let disposed = false;
	let outputs: Output[] = [];
	let run: AudioRun | undefined; // encoded audio continuing from the last segment appended (media-segment.ts)
	const dropRun = () => { run?.cancel(); run = undefined; };
	let timer: ReturnType<typeof setInterval> | undefined;
	let seekTimer: ReturnType<typeof setTimeout> | undefined;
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
		clearTimeout(seekTimer);
		dropRun();
		input.dispose(); // Also aborts pending URL/range reads.
		for (const output of outputs) void output.cancel().catch((error: unknown) => console.error('Remux cleanup failed', error));
		if (video.getAttribute('src') === url) {
			video.removeAttribute('src');
			video.load();
		}
		URL.revokeObjectURL(url);
		if (managed) video.disableRemotePlayback = remote;
	};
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
		if (video.error) fail(video.error.code === MediaError.MEDIA_ERR_DECODE
			? new PlaybackRestart(video) : new Error(video.error.message || t('watch.error.undecodable')));
	}, { signal: lifecycle.signal });

	try {
		if (options.signal?.aborted) cleanup();
		active();
		const [visual, audioTracks] = await Promise.all([input.getPrimaryVideoTrack(), input.getAudioTracks()]);
		active();
		const audio = audioTracks.find(track => track.number === audioTrack);
		if (!audio) throw new Error(t('watch.error.noAudioTrack', { n: audioTrack }));
		if (!visual?.codec || !audio.codec) throw new Error(t('watch.error.unknownCodec'));
		const codecs = await Promise.all([visual.getCodecParameterString(), audio.getCodecParameterString()]);
		const duration = await input.computeDuration([visual, audio]);
		active();
		if (!Number.isFinite(duration) || duration <= 0) throw new Error(t('watch.error.noDuration'));
		sampleRates.set(video, audio.sampleRate);
		let { mime, plan } = await playbackAudio(audio, codecs[0], codecs[1], duration, active, !!options.stretch);
		if (options.stretch) {
			const silent = plan.kind === 'encode' && plan.silent;
			const sound = silent ? await stretchAudio(video, audio, startTime, lifecycle.signal, (again) => options.onStretchLost?.(again)) : 'unavailable';
			active();
			options.onSound?.(sound, audio.sampleRate);
			if (silent && sound !== 'stretched') ({ mime, plan } = await playbackAudio(audio, codecs[0], codecs[1], duration, active, false));
		}
		const how = plan.kind === 'copy' ? 'copy' : plan.silent ? 'stretch' : `encode:${plan.config.codec}${plan.config.transform ? `:${plan.config.transform.numberOfChannels}ch` : ''}`;
		options.onInfo?.({ videoCodec: codecs[0], audioCodec: codecs[1], mime, plan: how, duration, restarts: 0 });
		await opened;
		active();
		const buffers = [media.addSourceBuffer(`video/mp4; codecs="${codecs[0]}"`), media.addSourceBuffer(mime)];
		media.duration = duration;
		const videoPackets = new EncodedPacketSink(visual);
		let next = startTime;
		let initial = true;
		let readAhead = typeof source === 'string' ? READ_AHEAD_SECONDS : LOCAL_READ_AHEAD_SECONDS;
		let keepBehind = typeof source === 'string' ? KEEP_BEHIND_SECONDS : LOCAL_KEEP_BEHIND_SECONDS;
		let busy = false;
		let eof = false;
		let continuous = false;

		const bufferedEnd = (time: number) => {
			for (let i = 0; i < video.buffered.length; i++) {
				if (video.buffered.start(i) <= time + 0.05 && video.buffered.end(i) > time) return video.buffered.end(i);
			}
			return time;
		};
		const update = async (buffer: SourceBuffer, operation: () => void) => {
			active();
			const operationAbort = new AbortController();
			const signal = AbortSignal.any([lifecycle.signal, operationAbort.signal]);
			const done = event(buffer, 'updateend', signal, 'error');
			try { operation(); } catch (error) {
				// A synchronous failure emits no updateend. Release its waiter before retrying.
				void done.catch(() => {});
				operationAbort.abort();
				throw error;
			}
			await done;
			active();
		};
		const remove = async (start: number, end: number) => {
			for (const buffer of buffers) await update(buffer, () => buffer.remove(start, end));
		};
		const pump = async () => {
			if (busy || disposed) return;
			busy = true;
			const version = generation;
			try {
				active();
				const time = initial ? startTime : video.currentTime;
				if ((!initial && !video.seeking && time >= duration - 0.01) || bufferedEnd(time) - time >= readAhead) return;
				const coveredEnd = bufferedEnd(time);
				if (next < time || next > time + readAhead || eof) {
					if (coveredEnd > time + 0.1) return;
					next = time;
					eof = false;
					continuous = false;
				}
				const first = await videoPackets.getKeyPacket(next, { verifyKeyPackets: true })
					?? await videoPackets.getFirstKeyPacket({ verifyKeyPackets: true });
				if (!first) throw new Error(t('watch.error.noKeyframe'));
				// The first keyframe SEGMENT_SECONDS on or later: getKeyPacket gives the last one at or before a time, which
				// with keyframes every 2.002 s made 2 s segments.
				let end = await videoPackets.getKeyPacket(first.timestamp + SEGMENT_SECONDS, { verifyKeyPackets: true });
				if (!end || end.timestamp < first.timestamp + SEGMENT_SECONDS) end = await videoPackets.getNextKeyPacket(end ?? first, { verifyKeyPackets: true });
				const until = end?.timestamp ?? duration;
				if (until - first.timestamp > MAX_SEGMENT_SECONDS) throw new Error(t('watch.error.keyframesFar'));
				active();
				if (version !== generation) return;
				const segmentActive = () => {
					active();
					if (version !== generation) throw new DOMException('Seek superseded.', 'AbortError');
				};
				// A segment starting where the run's audio ends continues it; any other starts a new run (a seek, an eviction,
				// or a segment whose appends never happened).
				const start = Math.max(0, first.timestamp);
				if (plan.kind === 'encode' && run?.end !== start) { dropRun(); run = new AudioRun(audio, plan.config, start, plan.silent); }
				const segment = await remux(visual, audio, plan, first, end, until, segmentActive, (current) => { outputs.push(current); }, !continuous, run);
				outputs = [];
				active();
				if (version !== generation) return;
				// Remove both old and remote seek ranges; native buffered describes only retained media.
				const behind = Math.max(0, time - keepBehind);
				if (behind > 0) await remove(0, behind);
				if (time + readAhead + MAX_SEGMENT_SECONDS < duration) {
					await remove(time + readAhead + MAX_SEGMENT_SECONDS, duration);
				}
				if (version !== generation) return;
				for (const [i, bytes] of [segment.video, segment.audio].entries()) {
					const buffer = buffers[i];
					if (!bytes.byteLength) continue; // a run whose next fragment isn't written yet
					try {
						await update(buffer, () => buffer.appendBuffer(bytes));
					} catch (error) {
						if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error;
						// Keep a smaller working set under memory pressure, then retry this append once.
						readAhead = READ_AHEAD_SECONDS;
						keepBehind = KEEP_BEHIND_SECONDS;
						if (time > keepBehind) await update(buffer, () => buffer.remove(0, time - keepBehind));
						// Evict at an exact keyframe boundary and keep that demux cursor. Native buffer
						// ends are rounded/intersected with audio and are unsafe as keyframe search times.
						let cut = await videoPackets.getKeyPacket(time + readAhead, { verifyKeyPackets: true });
						if (cut && cut.timestamp <= time) cut = await videoPackets.getNextKeyPacket(cut, { verifyKeyPackets: true });
						if (cut) await update(buffer, () => buffer.remove(cut.timestamp, duration));
						if (version !== generation) return;
						if (cut && first.timestamp > cut.timestamp) {
							await remove(cut.timestamp, duration);
							next = cut.timestamp;
							eof = false;
							continuous = false;
							return;
						}
						await update(buffer, () => buffer.appendBuffer(bytes));
					}
				}
				next = until;
				eof = !end;
				continuous = true;
				if (eof && media.readyState === 'open') media.endOfStream();
			} catch (error) {
				dropRun();
				await Promise.allSettled(outputs.map(output => output.cancel()));
				outputs = [];
				if (version === generation && !disposed) throw error;
			} finally {
				busy = false;
			}
		};
		await pump(); // Initial parsing, muxing and append errors reject the caller's promise.
		active();
		initial = false;
		if (startTime) {
			// Before metadata, setting currentTime only records a deferred seek: `seeking`
			// stays false and restoration could finish before its control events are delivered.
			if (video.readyState < 1) await event(video, 'loadedmetadata', lifecycle.signal, 'error');
			active();
			video.currentTime = startTime;
		}
		const schedule = () => { void pump().catch(fail); };
		let restoringSeek = startTime > 0;
		video.addEventListener('seeking', () => {
			generation++;
			clearTimeout(seekTimer);
			if (restoringSeek && Math.abs(video.currentTime - startTime) < 0.001) {
				restoringSeek = false;
			} else if (visual.codec === 'hevc' && appleDecoder) {
				// VideoToolbox can retain incompatible references across disjoint HEVC ranges.
				// A fresh MediaSource is needed for buffered seeks as well: a native seek
				// can begin at a CRA with leading pictures that need pre-seek references.
				// Let every listener observe the original user seek before recovery changes
				// the element. A newer seek or cleanup invalidates this deferred restart.
				const version = generation;
				seekTimer = setTimeout(() => {
					if (!disposed && version === generation) fail(new PlaybackRestart(video, false));
				}, 0);
				return;
			}
			schedule();
		}, { signal: lifecycle.signal });
		video.addEventListener('timeupdate', schedule, { signal: lifecycle.signal });
		timer = setInterval(schedule, typeof source === 'string' ? 250 : 50);
		return cleanup;
	} catch (error) {
		const cancelled = disposed;
		cleanup();
		if (cancelled) throw new DOMException('Selected media was replaced.', 'AbortError');
		throw error;
	}
}

/** How the video element gets its audio. `silent`: as silence, the track itself being decoded and played stretched
 * (stretched-audio.ts): where it can't be decoded, or no silence encoded, the answer is the plan without it. */
async function playbackAudio(
	audio: InputAudioTrack, videoCodec: string | null, audioCodec: string | null, duration: number, active: () => void, silent = false
): Promise<{ readonly mime: string; readonly plan: AudioPlan }> {
	const supported = (mime: string) => !!mediaSource()?.isTypeSupported(mime);
	const mimeFor = (codec: string | null) => `audio/mp4; codecs="${codec}"`;
	if (!videoCodec) throw new Error(t('watch.error.unknownCodec'));
	if (!supported(`video/mp4; codecs="${videoCodec}"`)) throw new UnsupportedVideo(t('watch.error.unsupportedVideo', { video: videoCodec }));
	// Both SourceBuffers must cover the video timeline. Encode incomplete audio tracks
	// so missing lead-ins and tails can be represented by actual silent samples.
	const coversVideo = await audio.getFirstTimestamp() <= 0 && await audio.computeDuration() >= duration;
	active();
	const copy = coversVideo && audioCodec && supported(mimeFor(audioCodec)) ? { mime: mimeFor(audioCodec), plan: { kind: 'copy' } as const } : null;
	if (copy && !silent) return copy;
	if (audio.codec === 'ac3' || audio.codec === 'eac3') {
		const { registerAc3Decoder } = await import('@mediabunny/ac3');
		active();
		registerAc3Decoder();
	}
	if (await audio.canDecode()) {
		// Preserve the source channel count and sample rate; this is playback, not transcription audio. Where no encoder
		// takes that many channels (Chrome on Linux encodes no AAC, and Opus only in stereo), mix down to stereo.
		const quality = new Quality('high');
		const layouts = audio.numberOfChannels > 2 ? [audio.numberOfChannels, 2] : [audio.numberOfChannels];
		for (const numberOfChannels of layouts) {
			for (const codec of ['aac', 'opus'] as const) {
				const mime = mimeFor(codec === 'aac' ? 'mp4a.40.2' : 'opus');
				if (supported(mime) && await canEncodeAudio(codec, { numberOfChannels, sampleRate: audio.sampleRate, quality })) {
					active();
					const transform = numberOfChannels !== audio.numberOfChannels ? { transform: { numberOfChannels } } : {};
					return { mime, plan: { kind: 'encode', config: { codec, quality, ...transform }, silent } };
				}
			}
		}
	}
	if (copy) return copy;
	throw new Error(t('watch.error.unsupportedCodecs', { video: videoCodec, audio: audioCodec ?? audio.codec ?? t('watch.error.unknownAudioName') }));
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
		const failure = () => finish(new Error(t('watch.error.segmentRejected')));
		const aborted = () => finish(new DOMException('Selected media was replaced.', 'AbortError'));
		target.addEventListener(name, success, { once: true });
		if (errorName) target.addEventListener(errorName, failure, { once: true });
		signal.addEventListener('abort', aborted, { once: true });
		if (signal.aborted) aborted();
	});
}
