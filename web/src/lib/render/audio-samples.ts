import { AudioSampleSink, type AudioSample, type InputAudioTrack } from 'mediabunny';

/** Decode a segment, warming up a fresh Dolby decoder if its first frames need prior state. */
export async function* audioSamples(
	track: InputAudioTrack, start: number, end: number, active: () => void
): AsyncGenerator<AudioSample> {
	// Some E-AC-3 frames fail in a cold FFmpeg decoder but decode correctly after
	// preceding frames. Retry only before handing any requested audio to the caller.
	// Bound the extra work; persistent corruption must still fail explicitly.
	const prerolls = track.codec === 'eac3' ? [0, 0.064, 0.256, 1, 4] : [0];
	for (const preroll of prerolls) {
		const from = Math.max(0, start - preroll);
		let emitted = false;
		try {
			active();
			for await (const sample of new AudioSampleSink(track).samples(from, end)) {
				try { active(); } catch (error) { sample.close(); throw error; }
				if (sample.timestamp + sample.duration <= start) { sample.close(); continue; }
				emitted = true;
				yield sample; // Caller trims the overlapping first sample and owns its lifetime.
			}
			return;
		} catch (error) {
			active();
			if (emitted || from === 0 || preroll === prerolls.at(-1)
				|| !(error instanceof Error) || error.message !== 'Decode failed with error code -1094995529.') throw error;
		}
	}
}
