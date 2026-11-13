import type { InputAudioTrack } from 'mediabunny';
// Signalsmith Stretch's own Web Audio build: one file that registers its processor when loaded in a worklet, with
// the WASM inside it. Pinned exactly: what is sent to its processor below is its 1.3.2 message format.
import workletUrl from 'signalsmith-stretch?url';
import { audioSamples } from './audio-samples';
import { filmAt, follow, JUMP_SECONDS, place, STARTING_JUMP_SECONDS, stereo, type Anchor } from './stretch-follow';

// A film at another speed than its own, its audio stretched by a phase vocoder (Signalsmith Stretch) instead of the
// browser's own time-domain stretcher, which doubles and smears the consonants of slowed speech. Once a film has
// been played so it stays so, at 1x too (selected-media.ts). The video element stays the only clock: it plays the
// picture (with a silent audio track, selected-media.ts) at the chosen rate, the selected track is decoded here and
// stretched in an AudioWorklet, and its stretch is trimmed to keep what is heard on what is shown. At exactly 1x the
// worklet plays the track as it is (our patch to it: its own output there is the track with its phases made anew).

const AHEAD_SECONDS = 8; // decoded audio kept ahead of the picture
const BEHIND_SECONDS = 20; // and behind it, so stepping back a line or repeating one decodes nothing again
const LEAD_IN_SECONDS = 0.3; // audio before the start, for the stretcher's analysis window
const CHUNK_SECONDS = 0.2;
const STARTING_MS = 400; // after the sound starts or changes speed, it is put on the picture often and exactly (stretch-follow.ts)

type Stretcher = {
	/** From context time `output`, play input time `input` (seconds into the audio added) at `rate`, or nothing. */
	schedule(change: { output: number; active: boolean; input?: number; rate?: number }): void;
	addBuffers(channels: Float32Array<ArrayBuffer>[]): void;
	/** Forgets the audio before input time `before`; without it, all of it, and input time starts at 0 again. */
	dropBuffers(before?: number): void;
	/** Empties the stretcher of the sound it has taken in and not yet played: a tenth of a second or so past where
	 * it stopped, which would otherwise be heard when it next starts, wherever that is. */
	reset(): void;
};
type Engine = { readonly context: AudioContext; readonly gain: GainNode; readonly stretcher: Promise<Stretcher | null>; owner: object | null; idle?: ReturnType<typeof setTimeout> };
/** One context and one stretcher for the page, reused: a worklet processor that has started never goes away. */
let engine: Engine | undefined;
/** What the audio's following of the picture has done, for problem reports and tests. */
export const following = { error: 0, jumps: 0, underruns: 0, rate: 0 };

async function load(context: AudioContext, gain: GainNode): Promise<Stretcher | null> {
	try {
		await context.audioWorklet.addModule(workletUrl);
		const node = new AudioWorkletNode(context, 'signalsmith-stretch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
		await new Promise<void>((resolve, reject) => {
			node.port.onmessage = (e: MessageEvent<unknown[]>) => { if (e.data[0] === 'ready') resolve(); };
			node.onprocessorerror = () => reject(new Error('The stretcher did not start.'));
			setTimeout(reject, 10_000, new Error('The stretcher did not start in time.'));
		});
		node.port.onmessage = null;
		node.connect(gain);
		let id = 0;
		const call = (method: string, args: unknown[], transfer: Transferable[] = []) => node.port.postMessage([id++, method, ...args], transfer);
		return {
			schedule: (change) => call('schedule', [change]),
			addBuffers: (channels) => call('addBuffers', [channels], channels.map((c) => c.buffer)),
			dropBuffers: (before) => call('dropBuffers', before === undefined ? [] : [before]),
			reset: () => call('configure', [{}]) // configuring it again, as it is, starts it afresh
		};
	} catch (error) {
		console.warn('Stretched audio is unavailable', error);
		return null;
	}
}

/** The context at the track's own sample rate (the stretcher doesn't resample), made on first use. */
function open(sampleRate: number): Engine | null {
	if (engine && engine.context.sampleRate === sampleRate && engine.context.state !== 'closed') return engine;
	if (typeof AudioContext === 'undefined' || typeof AudioWorkletNode === 'undefined') return null;
	void engine?.context.close().catch(() => {});
	engine = undefined;
	let context: AudioContext;
	try { context = new AudioContext({ sampleRate, latencyHint: 'playback' }); } catch { return null; }
	if (context.sampleRate !== sampleRate) { void context.close().catch(() => {}); return null; }
	// Sound from an AudioContext obeys an iPhone's silent switch unless the page says it plays media.
	const session = (navigator as { audioSession?: { type: string } }).audioSession;
	if (session) session.type = 'playback';
	const gain = context.createGain();
	gain.gain.value = 0;
	gain.connect(context.destination);
	return (engine = { context, gain, stretcher: load(context, gain), owner: null });
}

/** Called in the gesture that changes the film's speed: where a context may only start in one (Safari), this is it. */
export function primeStretch(sampleRate: number) {
	void open(sampleRate)?.context.resume().catch(() => {});
}

/** Calls `ready` once a gesture has let the context run, for a film playing at another speed with the browser's own
 * stretch because it couldn't (the rate came from a watch-together room, not from this viewer). */
export function whenStretchCanPlay(sampleRate: number, signal: AbortSignal, ready: () => void) {
	const stop = new AbortController(), heard = AbortSignal.any([signal, stop.signal]);
	const attempt = () => {
		const context = open(sampleRate)?.context;
		void context?.resume().then(() => { if (!heard.aborted && context.state === 'running') { stop.abort(); ready(); } }).catch(() => {});
	};
	for (const type of ['pointerup', 'keydown']) addEventListener(type, attempt, { capture: true, passive: true, signal: heard });
}

/** The context time whose sound is leaving the speakers at `now` (performance.now()). */
export function sounding(context: AudioContext, now: number): number {
	const stamp = context.getOutputTimestamp?.();
	if (stamp?.contextTime && stamp.performanceTime) return stamp.contextTime + (now - stamp.performanceTime) / 1000;
	return context.currentTime - (context.outputLatency || context.baseLatency || 0);
}

/** For measuring what is heard (e2e/stretched-audio.spec.ts): the context, and the node everything heard passes. */
export const stretchOutput = () => engine && { context: engine.context, node: engine.gain as AudioNode };

/** For problem reports: whether stretched audio is playing, the delay the browser reports to the speakers, and how
 * the audio has kept to the picture (`error`: film seconds it was off at the last look). */
export const stretchState = () => engine ? { playing: !!engine.owner, context: engine.context.state, sampleRate: engine.context.sampleRate,
	outputLatency: engine.context.outputLatency, baseLatency: engine.context.baseLatency, ...following } : null;

/** Plays `track` for `video`, stretched to the video's rate and kept on its picture, until `signal` aborts. `from`:
 * where the video is about to play from (it may not be there yet).
 * 'blocked': the browser wants a gesture before it lets a context sound (whenStretchCanPlay); 'unavailable': this
 * browser can't do it. In both the caller plays the track itself. `lost` is called if the sound stops later: `again`
 * says whether it may be tried again (the context was suspended) or not (the track didn't decode). */
export async function stretchAudio(
	video: HTMLVideoElement, track: InputAudioTrack, from: number, signal: AbortSignal, lost: (again: boolean) => void
): Promise<'stretched' | 'blocked' | 'unavailable'> {
	const mine = open(track.sampleRate);
	if (!mine) return 'unavailable';
	const { context, gain } = mine, rate = context.sampleRate;
	clearTimeout(mine.idle);
	if (context.state !== 'running') await Promise.race([context.resume().catch(() => {}), new Promise((r) => setTimeout(r, 400))]);
	const stretcher = await mine.stretcher;
	if (!stretcher || signal.aborted) return 'unavailable';
	if (context.state !== 'running') return 'blocked';
	const me = {};
	mine.owner = me;
	const owned = () => mine.owner === me && !signal.aborted;

	// The audio added to the stretcher: its input time 0 is film time `base`; `fed` frames have been added, and what
	// lies before `kept` seconds of them has been dropped.
	let base = 0, fed = 0, kept = 0, generation = 0, feeding = false, origin = NaN;
	const feed = async (from: number) => {
		const run = ++generation;
		origin = from;
		const live = () => { if (run !== generation || !owned()) throw new DOMException('Superseded.', 'AbortError'); };
		base = Math.max(0, from - LEAD_IN_SECONDS); fed = 0; kept = 0; feeding = true;
		stretcher.dropBuffers();
		const samples = audioSamples(track, base, Infinity, live);
		let pending: Float32Array[][] = [], frames = 0;
		const flush = () => {
			if (!frames) return;
			const channels = pending[0].map(() => new Float32Array(frames));
			let at = 0;
			for (const part of pending) { part.forEach((plane, c) => channels[c].set(plane, at)); at += part[0].length; }
			stretcher.addBuffers(channels);
			fed += frames; pending = []; frames = 0;
		};
		const add = (part: Float32Array[]) => { if (part[0].length) { pending.push(part); frames += part[0].length; } };
		// Not held back before it has a first couple of seconds: a video being restored at a position isn't there yet.
		const paced = async () => {
			while (base + (fed + frames) / rate - video.currentTime > AHEAD_SECONDS && (fed + frames) / rate > LEAD_IN_SECONDS + 2) {
				flush();
				await new Promise((r) => setTimeout(r, 200));
				live();
			}
		};
		try {
			let width = 1;
			for (;;) {
				await paced();
				const sample = (await samples.next()).value;
				if (!sample) break;
				try {
					live();
					const { pad, skip } = place(fed + frames, Math.round((sample.timestamp - base) * rate));
					// A gap in the track is silence, added a second at a time so that a long one isn't held all at once.
					for (let left = pad; left > 0; left -= rate) {
						add(Array.from({ length: width }, () => new Float32Array(Math.min(left, rate))));
						if (left > rate) await paced();
					}
					if (skip < sample.numberOfFrames) {
						const planes = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
							const plane = new Float32Array(sample.numberOfFrames);
							sample.copyTo(plane, { planeIndex, format: 'f32-planar' });
							return plane;
						});
						const mixed = stereo(planes, skip);
						// One layout for the whole run: a buffer's channels are read by position.
						if (frames && mixed.length !== width) flush();
						width = mixed.length;
						add(mixed);
					}
				} finally { sample.close(); }
				if (frames >= CHUNK_SECONDS * rate) flush();
			}
			flush();
			if (run === generation) feeding = false; // the track's end: what follows is silence
		} catch (error) {
			if (run === generation && owned() && !(error instanceof DOMException && error.name === 'AbortError')) {
				console.error('Stretched audio stopped decoding', error);
				lost(false);
			}
		} finally {
			void samples.return(undefined).catch(() => {});
		}
	};

	let anchor: Anchor | null = null, level = -1, started = 0, starting: ReturnType<typeof setTimeout> | undefined;
	let last: { now: number; time: number } | undefined, still = 0, speedWas = NaN;
	const volume = (target: number) => {
		if (target === level) return;
		level = target;
		gain.gain.cancelScheduledValues(context.currentTime);
		gain.gain.setTargetAtTime(target, context.currentTime, 0.01);
	};
	const quiet = () => {
		volume(0);
		last = undefined; still = 0;
		silence();
	};
	const silence = () => {
		if (!anchor) return;
		anchor = null;
		stretcher.schedule({ output: context.currentTime, active: false });
		stretcher.reset();
	};
	const tick = () => {
		if (!owned()) return;
		const now = performance.now(), time = video.currentTime, speed = video.playbackRate;
		if (video.paused || video.ended || video.seeking || video.readyState < 3 || !(speed > 0)) return quiet();
		// A video that says it plays while its time stands still is waiting for data.
		if (last && now - last.now >= 50) {
			still = time - last.time < 0.3 * speed * (now - last.now) / 1000 ? still + 1 : 0;
			last = { now, time };
		}
		last ??= { now, time };
		if (still >= 2) { volume(0); silence(); return; }
		const heard = sounding(context, now), before = anchor;
		// A change of speed is a start too: what had left for the speakers before it plays out at the old speed.
		if (!before || speed !== speedWas) started = now;
		speedWas = speed;
		const begun = now - started < STARTING_MS;
		anchor = follow(anchor, heard, time - base, speed, begun ? STARTING_JUMP_SECONDS : JUMP_SECONDS);
		if (before) {
			following.error = filmAt(before, heard) - (time - base);
			if (!begun && Math.abs(following.error) > JUMP_SECONDS * speed) following.jumps++;
		}
		if (begun) { clearTimeout(starting); starting = setTimeout(tick, 20); }
		if (time - base > fed / rate - 0.05 && feeding) following.underruns++;
		following.rate = anchor.rate;
		stretcher.schedule({ output: anchor.at, input: anchor.film, rate: anchor.rate, active: true });
		volume(video.muted ? 0 : video.volume);
		const behind = time - BEHIND_SECONDS - base;
		if (behind > kept + 2) { kept = behind; stretcher.dropBuffers(behind); }
	};
	const seeking = () => {
		quiet();
		// Within the audio held, or where it is being read from already (a restored position), nothing is read again.
		const time = video.currentTime, start = base + kept + (base + kept > 0 ? 0.2 : 0);
		if (!(time >= start && time <= base + fed / rate - 0.5) && Math.abs(time - origin) > 0.001) void feed(time);
	};

	const stop = new AbortController(), events = { signal: stop.signal };
	video.addEventListener('seeking', seeking, events);
	for (const type of ['play', 'playing', 'pause', 'waiting', 'seeked', 'ratechange', 'volumechange', 'ended', 'emptied']) video.addEventListener(type, tick, events);
	context.addEventListener('statechange', () => { if (owned() && context.state !== 'running') lost(true); }, events);
	const timer = setInterval(tick, 100);
	signal.addEventListener('abort', () => {
		stop.abort();
		clearInterval(timer);
		clearTimeout(starting);
		generation++;
		if (mine.owner !== me) return;
		mine.owner = null;
		gain.gain.cancelScheduledValues(context.currentTime);
		gain.gain.setTargetAtTime(0, context.currentTime, 0.01);
		stretcher.schedule({ output: context.currentTime, active: false });
		stretcher.reset();
		stretcher.dropBuffers();
		// Nothing to play: let the audio device go, unless another film (or this one, reattached) takes over first.
		mine.idle = setTimeout(() => { if (!mine.owner) void context.suspend().catch(() => {}); }, 5000);
	}, { once: true });
	void feed(from);
	tick();
	return 'stretched';
}
