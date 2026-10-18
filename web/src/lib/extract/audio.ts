/** The spoken-language audio of the viewer's video, re-encoded in the browser to small mono Opus for upload
 * (the aligner and Whisper use 16 kHz mono, so nothing they need is lost). About 11 MB an hour. */
import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, OggOutputFormat, Output } from 'mediabunny';

export interface AudioTrack {
	number: number;
	language: string;
	codec: string;
	channels: number;
	seconds: number;
}

export async function audioTracks(file: Blob): Promise<AudioTrack[]> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try { return await Promise.all(
		(await input.getAudioTracks()).map(async (t) => ({
			number: t.number,
			language: t.languageCode,
			codec: (await t.getCodecParameterString()) ?? t.codec ?? '?',
			channels: t.numberOfChannels,
			seconds: (await t.computeDuration()) - Math.max(0, await t.getFirstTimestamp())
		}))
	); } finally { input.dispose(); }
}

export async function extractAudio(file: Blob, track: number, onProgress?: (f: number) => void): Promise<Blob> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	const selected = (await input.getAudioTracks()).find((t) => t.number === track);
	if (selected?.codec === 'ac3' || selected?.codec === 'eac3') {
		// WebCodecs lacks Dolby audio decoders; load the WASM fallback only when needed.
		const { registerAc3Decoder } = await import('@mediabunny/ac3');
		registerAc3Decoder();
	}
	const output = new Output({ format: new OggOutputFormat(), target: new BufferTarget() });
	const conversion = await Conversion.init({
		input,
		output,
		video: { discard: true },
		audio: (t) => (t.number === track ? { codec: 'opus', numberOfChannels: 1, sampleRate: 16000, bitrate: 24_000 } : { discard: true })
	});
	if (!conversion.isValid) throw new Error(`can't convert the audio: ${conversion.discardedTracks.map((d) => d.reason).join(', ')}`);
	conversion.onProgress = (p) => onProgress?.(p);
	await conversion.execute();
	return new Blob([output.target.buffer!], { type: 'audio/ogg' });
}
