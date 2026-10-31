/** The spoken-language audio of the viewer's video, re-encoded in the browser to small mono Opus for upload
 * (the aligner and the transcriber use 16 kHz mono, so nothing they need is lost). About 11 MB an hour. */
import { ALL_FORMATS, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, Input, OggOutputFormat, Output, type InputAudioTrack } from 'mediabunny';
import { addSilence } from './silence';

export interface AudioTrack {
	number: number;
	language: string;
	name?: string;
	commentary?: boolean;
	description?: boolean;
	codec: string;
	channels: number;
	seconds: number;
}

async function describeTrack(t: InputAudioTrack) {
	const { commentary, visuallyImpaired } = await t.getDisposition();
	return { name: await t.getName() ?? '', commentary, description: visuallyImpaired };
}

export async function audioTracks(file: Blob): Promise<AudioTrack[]> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try { return await Promise.all(
		(await input.getAudioTracks()).map(async (t) => ({
			number: t.number,
			language: t.languageCode,
			...await describeTrack(t),
			codec: (await t.getCodecParameterString()) ?? t.codec ?? '?',
			channels: t.numberOfChannels,
			seconds: (await t.computeDuration()) - Math.max(0, await t.getFirstTimestamp())
		}))
	); } finally { input.dispose(); }
}

/** `signal` stops the decoding (and rejects) when the visitor leaves. */
export async function extractAudio(file: Blob, track: number, onProgress?: (f: number) => void, signal?: AbortSignal): Promise<Blob> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	const output = new Output({ format: new OggOutputFormat(), target: new BufferTarget() });
	try {
		signal?.throwIfAborted();
		const selected = (await input.getAudioTracks()).find((t) => t.number === track);
		if (!selected) throw new Error('The selected audio track does not exist.');
		if (selected.codec === 'ac3' || selected.codec === 'eac3') {
			const { registerAc3Decoder } = await import('@mediabunny/ac3');
			registerAc3Decoder();
		}
		const duration = await selected.computeDuration();
		const source = new AudioSampleSource({ codec: 'opus', bitrate: 24_000,
			transform: { numberOfChannels: 1, sampleRate: 16000 } });
		output.addAudioTrack(source);
		await output.start();
		let next = 0;
		for await (const sample of new AudioSampleSink(selected).samples(0)) {
			try {
				signal?.throwIfAborted();
				const startFrame = Math.max(0, Math.round((next - sample.timestamp) * sample.sampleRate));
				if (startFrame >= sample.numberOfFrames) continue;
				const trimmed = sample.trim(startFrame, sample.numberOfFrames);
				try {
					await addSilence(source, next, trimmed.timestamp, trimmed);
					await source.add(trimmed);
					next = trimmed.timestamp + trimmed.duration;
					onProgress?.(Math.min(1, next / duration));
				} finally { trimmed.close(); }
			} finally { sample.close(); }
		}
		source.close();
		await output.finalize();
		onProgress?.(1);
		return new Blob([output.target.buffer!], { type: 'audio/ogg' });
	} catch (error) {
		await output.cancel();
		throw error;
	} finally { input.dispose(); }
}
