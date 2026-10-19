import {
	AudioSampleSource, EncodedAudioPacketSource, EncodedPacketSink,
	EncodedVideoPacketSource, Mp4OutputFormat, Output, StreamTarget,
	type AudioEncodingConfig, type EncodedPacket, type InputAudioTrack, type InputVideoTrack
} from 'mediabunny';
import { addSilence } from '../extract/silence';
import { audioSamples } from './audio-samples';

const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;
export type AudioPlan = { readonly kind: 'copy' } | { readonly kind: 'encode'; readonly config: AudioEncodingConfig };

export async function remux(
	visual: InputVideoTrack, audio: InputAudioTrack, plan: AudioPlan, first: EncodedPacket, end: EncodedPacket | null,
	until: number, active: () => void, setOutput: (output: Output) => void, discontinuity = true
): Promise<{ video: ArrayBuffer; audio: ArrayBuffer }> {
	let totalSize = 0;
	const makeOutput = () => {
		const chunks: Uint8Array<ArrayBuffer>[] = [];
		let size = 0;
		const target = new StreamTarget(new WritableStream({
			write({ data, position }) {
				active();
				if (position !== size) throw new Error('The remuxer produced non-streamable media.');
				totalSize += data.byteLength;
				if (totalSize > MAX_SEGMENT_BYTES) throw new Error('Selected media segment exceeds the 32 MiB playback limit.');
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
	// Encoder priming can overlap adjacent audio segments. Separate tracks prevent the
	// audio splice from resetting MSE's video frame processing in the middle of a GOP.
	const video = makeOutput(), sound = makeOutput();
	const videoSource = new EncodedVideoPacketSource(visual.codec!);
	const audioSource = plan.kind === 'copy'
		? new EncodedAudioPacketSource(audio.codec!) : new AudioSampleSource(plan.config);
	video.output.addVideoTrack(videoSource, { rotation: visual.rotation });
	sound.output.addAudioTrack(audioSource);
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
	await Promise.all([video.output.start(), sound.output.start()]);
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
					await addVideo(v);
					v = await videoSink.getNextPacket(v);
					if (v && end && v.sequenceNumber === end.sequenceNumber) v = null;
				}
			})(),
			(async () => {
				let next = Math.max(0, first.timestamp);
				for await (const sample of audioSamples(audio, Math.max(0, first.timestamp), until, active)) {
					try {
						active();
						const startFrame = Math.max(0, Math.round((next - sample.timestamp) * sample.sampleRate));
						const endFrame = Math.min(sample.numberOfFrames, Math.round((until - sample.timestamp) * sample.sampleRate));
						if (startFrame >= endFrame) continue;
						const trimmed = sample.trim(startFrame, endFrame);
						try {
							await addSilence(audioSource, next, trimmed.timestamp, trimmed, active);
							await audioSource.add(trimmed);
							next = trimmed.timestamp + trimmed.duration;
						} finally { trimmed.close(); }
					} finally { sample.close(); }
				}
				await addSilence(audioSource, next, until, audio, active);
			})()
		]);
	} else {
		let a = await audioSink.getPacket(Math.max(0, first.timestamp)) ?? await audioSink.getFirstPacket();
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
	}
	videoSource.close();
	audioSource.close();
	await Promise.all([video.output.finalize(), sound.output.finalize()]);
	return { video: video.bytes(), audio: sound.bytes() };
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
