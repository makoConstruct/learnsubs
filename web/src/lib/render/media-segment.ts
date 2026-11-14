import {
	AudioSampleSource, EncodedAudioPacketSource, EncodedPacketSink,
	EncodedVideoPacketSource, Mp4OutputFormat, Output, StreamTarget,
	type AudioEncodingConfig, type AudioSample, type EncodedPacket, type InputAudioTrack, type InputVideoTrack
} from 'mediabunny';
import { addSilence } from '../extract/silence';
import { audioSamples } from './audio-samples';
import { t } from '../i18n/index.svelte';

const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;
// An encoded run writes its audio out in fragments of at least this long, so each segment's audio is appended with
// that segment, less at most this much (and the encoder's lookahead), which comes with the next.
const FRAGMENT_SECONDS = 0.25;
/** `silent`: the track's audio is played elsewhere (stretched-audio.ts), and the video gets silence in its place.
 * With an audio track the video keeps time by the audio device, as the stretched audio does, and stays a video with
 * sound to the browser (Chrome may pause one that has none while its tab is hidden). */
export type AudioPlan = { readonly kind: 'copy' } | { readonly kind: 'encode'; readonly config: AudioEncodingConfig; readonly silent?: boolean };

/** The selected audio, decoded and encoded continuously from `start` (where playback loaded or seeked to) through the
 * segments that follow on from there, into one fragmented MP4. Encoding each segment afresh primed a new encoder at
 * every join, which played as a click every segment. A seek, or anything else that breaks the run, starts a new one. */
export class AudioRun {
	/** Where the audio asked for so far ends: the `until` of the last extend. A segment starting here continues the run. */
	end: number;
	private readonly output: Output;
	private readonly source: AudioSampleSource;
	private readonly samples: AsyncGenerator<AudioSample>;
	private chunks: Uint8Array<ArrayBuffer>[] = [];
	private written = 0;
	private fragments = false; // whether a fragment has been written: before the first, there is no init segment either
	private position: number; // where the audio added so far ends
	private carry: AudioSample | undefined; // a decoded sample that reaches past the last `until`
	private active: () => void = () => {};
	private started = false;
	private finished = false;

	constructor(private readonly audio: InputAudioTrack, config: AudioEncodingConfig, private readonly start: number, silent = false) {
		this.end = this.position = start;
		const target = new StreamTarget(new WritableStream({
			write: ({ data, position }) => {
				this.active();
				if (position !== this.written) throw new Error('The remuxer produced non-streamable media.');
				this.written += data.byteLength;
				this.fragments ||= hasBox(data, 'moof');
				this.chunks.push(data.slice());
			}
		}));
		this.output = new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: FRAGMENT_SECONDS }), target });
		this.source = new AudioSampleSource(config);
		this.output.addAudioTrack(this.source);
		// With no samples, everything a segment asks for is filled with silence.
		this.samples = silent ? (async function* (): AsyncGenerator<AudioSample> {})() : audioSamples(audio, start, Infinity, () => this.active());
	}

	/** Adds the audio up to `until` (and with `last`, everything the encoder still holds), and returns the bytes written
	 * since the last call: the first time, with the run's init segment. */
	async extend(until: number, active: () => void, last: boolean): Promise<ArrayBuffer> {
		this.active = active;
		// The encoder goes on writing after the segment is done: its check, which a seek since has made fail, must not
		// fail the run, which the next segment may continue (a seek back into what is buffered, or the seek restoring a
		// position). Cancelling the run stops what is written between segments.
		try { return await this.add(until, active, last); }
		finally { this.active = () => {}; }
	}

	private async add(until: number, active: () => void, last: boolean): Promise<ArrayBuffer> {
		if (!this.started) { this.started = true; await this.output.start(); }
		for (;;) {
			const sample = this.carry ?? (await this.samples.next()).value;
			this.carry = undefined;
			if (!sample) break; // the track ends before `until`: silence fills the rest
			try {
				const startFrame = Math.max(0, Math.round((this.position - sample.timestamp) * sample.sampleRate));
				const endFrame = Math.min(sample.numberOfFrames, Math.round((until - sample.timestamp) * sample.sampleRate));
				if (startFrame < endFrame) {
					const trimmed = sample.trim(startFrame, endFrame);
					try {
						await addSilence(this.source, this.position, trimmed.timestamp, trimmed, active);
						await this.source.add(trimmed);
						this.position = trimmed.timestamp + trimmed.duration;
					} finally { trimmed.close(); }
				}
				if (endFrame < sample.numberOfFrames) { this.carry = sample; break; } // its rest is the next segment's
			} finally { if (this.carry !== sample) sample.close(); }
		}
		if (!this.carry || last) { await addSilence(this.source, this.position, until, this.audio, active); this.position = Math.max(this.position, until); }
		this.end = until;
		if (last) { this.finished = true; this.source.close(); await this.output.finalize(); }
		// The encoder writes behind what it is given. A run's first bytes carry its init segment, which a video restored
		// at a position waits for before it can seek there: silence is added faster than it is encoded, so wait for them.
		for (const deadline = performance.now() + 3000; !this.fragments && until - this.start > 2 * FRAGMENT_SECONDS && performance.now() < deadline;) {
			await new Promise((resolve) => setTimeout(resolve, 4));
			active();
		}
		const bytes = new Uint8Array(this.chunks.reduce((n, c) => n + c.byteLength, 0));
		if (bytes.byteLength > MAX_SEGMENT_BYTES) throw new Error(t('watch.error.segmentTooBig'));
		let at = 0;
		for (const chunk of this.chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
		this.chunks = [];
		return bytes.buffer;
	}

	cancel() {
		this.carry?.close();
		this.carry = undefined;
		void this.samples.return(undefined).catch(() => {});
		if (!this.finished) { this.finished = true; void this.output.cancel().catch((error: unknown) => console.error('Remux cleanup failed', error)); }
	}
}

/** One segment, from keyframe `first` to keyframe `end` (null: to the end, `until`): its video, and its audio, copied,
 * or with an encoding plan, taken from `run`, which the segment must continue. */
export async function remux(
	visual: InputVideoTrack, audio: InputAudioTrack, plan: AudioPlan, first: EncodedPacket, end: EncodedPacket | null,
	until: number, active: () => void, setOutput: (output: Output) => void, discontinuity = true, run?: AudioRun
): Promise<{ video: ArrayBuffer; audio: ArrayBuffer }> {
	if (plan.kind === 'encode' && run?.end !== Math.max(0, first.timestamp)) throw new Error('Encoded audio must continue its run.');
	let totalSize = 0;
	const makeOutput = () => {
		const chunks: Uint8Array<ArrayBuffer>[] = [];
		let size = 0;
		const target = new StreamTarget(new WritableStream({
			write({ data, position }) {
				active();
				if (position !== size) throw new Error('The remuxer produced non-streamable media.');
				totalSize += data.byteLength;
				if (totalSize > MAX_SEGMENT_BYTES) throw new Error(t('watch.error.segmentTooBig'));
				size += data.byteLength;
				chunks.push(data.slice());
			}
		}));
		const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented' }), target });
		setOutput(output);
		return { output, bytes: () => {
			const bytes = new Uint8Array(size);
			let position = 0;
			for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
			return bytes.buffer;
		} };
	};
	// Separate tracks keep an audio splice (a new run's priming) from resetting MSE's video frame processing in the
	// middle of a GOP.
	const video = makeOutput(), sound = plan.kind === 'copy' ? makeOutput() : null;
	const videoSource = new EncodedVideoPacketSource(visual.codec!);
	const audioSource = sound && new EncodedAudioPacketSource(audio.codec!);
	video.output.addVideoTrack(videoSource, { rotation: visual.rotation });
	if (sound && audioSource) sound.output.addAudioTrack(audioSource);
	const [videoConfig, audioConfig] = await Promise.all([visual.getDecoderConfig(), audio.getDecoderConfig()]);
	active();
	if (!videoConfig || !audioConfig) throw new Error('Missing decoder configuration for selected media.');
	// CRA keyframes are random-access points, but their leading RASL pictures still refer to the
	// preceding GOP. Drop those only when starting a fresh decode sequence (load/seek).
	// Continuous playback must retain them, otherwise every GOP transition loses valid pictures.
	let leading = visual.codec === 'hevc' && discontinuity;
	const addVideo = async (packet: EncodedPacket) => {
		if (leading && packet !== first) {
			if (hasHevcRasl(packet.data, videoConfig)) return;
			leading = false;
		}
		await videoSource.add(packet, { decoderConfig: videoConfig });
	};
	await Promise.all([video.output.start(), sound?.output.start()]);
	// Add in timestamp order to keep the muxer's per-track queues bounded.
	const videoSink = new EncodedPacketSink(visual);
	let packetBytes = 0;
	const account = (packet: EncodedPacket) => {
		packetBytes += packet.data.byteLength;
		if (packetBytes > MAX_SEGMENT_BYTES) throw new Error(t('watch.error.segmentTooBig'));
	};
	let v: EncodedPacket | null = first;
	if (!sound || !audioSource) {
		const [, encoded] = await Promise.all([
			(async () => {
				while (v) {
					active();
					account(v);
					await addVideo(v);
					v = await videoSink.getNextPacket(v);
					if (v && end && v.sequenceNumber === end.sequenceNumber) v = null;
				}
				videoSource.close();
				await video.output.finalize();
			})(),
			run!.extend(until, active, !end)
		]);
		return { video: video.bytes(), audio: encoded };
	}
	const audioSink = new EncodedPacketSink(audio);
	let a = await audioSink.getPacket(Math.max(0, first.timestamp)) ?? await audioSink.getFirstPacket();
	// The packet the join falls in ended the previous segment: appending it again overlaps the two, which MSE splices
	// (audibly). After a load or seek nothing precedes it, so it starts this one.
	if (!discontinuity && a && a.timestamp < first.timestamp) a = await audioSink.getNextPacket(a);
	while (v || (a && a.timestamp < until)) {
		active();
		if (v && (!a || v.timestamp <= a.timestamp || a.timestamp >= until)) {
			account(v);
			await addVideo(v);
			v = await videoSink.getNextPacket(v);
			if (v && end && v.sequenceNumber === end.sequenceNumber) v = null;
		} else if (a) {
			// Negative priming packets are outside the source timeline; don't shift either track.
			account(a);
			if (a.timestamp >= 0) await audioSource.add(a, { decoderConfig: audioConfig });
			a = await audioSink.getNextPacket(a);
		}
	}
	videoSource.close();
	audioSource.close();
	await Promise.all([video.output.finalize(), sound.output.finalize()]);
	return { video: video.bytes(), audio: sound.bytes() };
}

/** Whether what the muxer wrote has a box of this type in it (it writes whole boxes, a few at a time). */
function hasBox(data: Uint8Array, type: string): boolean {
	const code = [...type].map((c) => c.charCodeAt(0));
	for (let i = 4; i + 4 <= data.length; i++) if (data[i] === code[0] && data[i + 1] === code[1] && data[i + 2] === code[2] && data[i + 3] === code[3]) return true;
	return false;
}

function hasHevcRasl(data: Uint8Array, config: VideoDecoderConfig): boolean {
	const rasl = (offset: number) => {
		const type = (data[offset] >> 1) & 63;
		return type === 8 || type === 9;
	};
	if (config.description) {
		const description = ArrayBuffer.isView(config.description)
			? new Uint8Array(config.description.buffer, config.description.byteOffset, config.description.byteLength)
			: new Uint8Array(config.description);
		if (description.length < 22) throw new Error('Truncated HEVC decoder configuration.');
		const lengthSize = (description[21] & 3) + 1;
		for (let offset = 0; offset < data.length;) {
			if (offset + lengthSize > data.length) throw new Error('Truncated HEVC packet length.');
			let length = 0;
			for (let i = 0; i < lengthSize; i++) length = length * 256 + data[offset++];
			if (length < 2 || offset + length > data.length) throw new Error('Invalid HEVC packet length.');
			if (rasl(offset)) return true;
			offset += length;
		}
	} else {
		// Annex B uses three- or four-byte start codes instead of length prefixes.
		for (let offset = 0; offset + 4 < data.length; offset++) {
			if (data[offset] === 0 && data[offset + 1] === 0 && data[offset + 2] === 1 && rasl(offset + 3)) return true;
		}
	}
	return false;
}
