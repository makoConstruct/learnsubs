import { AudioSample, type AudioSampleSource } from 'mediabunny';

/** Encode actual silence: container start offsets are lost by PCM consumers such as the transcriber. */
export async function addSilence(
	source: AudioSampleSource, start: number, end: number,
	format: { sampleRate: number; numberOfChannels: number }, active = () => {}
) {
	const { sampleRate, numberOfChannels } = format;
	let frame = Math.round(start * sampleRate);
	const until = Math.round(end * sampleRate);
	while (frame < until) {
		active();
		const frames = Math.min(sampleRate, until - frame);
		const sample = new AudioSample({ data: new Float32Array(frames * numberOfChannels),
			format: 'f32', sampleRate, numberOfChannels, timestamp: frame / sampleRate });
		try { await source.add(sample); } finally { sample.close(); }
		frame += frames;
	}
}
