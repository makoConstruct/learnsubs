import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import { chromaprint } from './chromaprint';
import { decodeEnd, distinctive, otherStarts, paddedFrames, referenceWindows, validReference, type AudioReference, type AudioWindow, type MediaProfile } from './compatibility';

const scope = globalThis as unknown as {
	onmessage: (event: MessageEvent<{ file: Blob; profile: MediaProfile; windows?: AudioWindow[] }>) => void;
	postMessage: (message: unknown) => void;
};

// The profile comes from probeMedia on the page: probe.ts brings i18n (runes), which a worker bundle can't run.
scope.onmessage = async ({ data: { file, profile, windows } }) => {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		const requested = windows ?? referenceWindows(profile);
		if (!validReference({ version: 1, windows: requested.map(w => ({ ...w, hashes: [] })) }, profile)) throw new Error('Invalid audio fingerprint windows.');
		const audio = (await input.getAudioTracks()).find(t => t.number === profile.audio.track)!;
		if (audio.codec === 'ac3' || audio.codec === 'eac3') {
			const { registerAc3Decoder } = await import('@mediabunny/ac3'); registerAc3Decoder();
		}
		if (!await audio.canDecode()) throw new Error('This browser cannot fingerprint the selected audio codec.');
		const { Fingerprinter } = await chromaprint();
		const sink = new AudioSampleSink(audio), result: AudioReference = { version: 1, windows: [] };
		const read = async (window: AudioWindow) => {
			const printer = new Fingerprinter();
			const end = decodeEnd(window, profile);
			let rate = 0, frames = 0;
			try {
				for await (const sample of sink.samples(window.start, end)) {
					try {
						if (!rate) {
							rate = sample.sampleRate; printer.start(rate, 1);
							frames = paddedFrames(window, profile, rate);
							if (frames) printer.consume(new Int16Array(frames));
						}
						if (sample.sampleRate !== rate) throw new Error('Audio sample rate changes within the selected window.');
						const from = Math.max(0, Math.ceil((window.start - sample.timestamp) * rate));
						const to = Math.min(sample.numberOfFrames, Math.ceil((end - sample.timestamp) * rate));
						if (to <= from) continue;
						const expectedStart = window.start + frames / rate;
						if (Math.abs(sample.timestamp + from / rate - expectedStart) > 0.005) throw new Error('Audio has a gap or overlapping timestamps.');
						const mono = new Int16Array(to - from);
						const channels = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
							const channel = new Float32Array(sample.numberOfFrames);
							sample.copyTo(channel, { format: 'f32-planar', planeIndex });
							return channel;
						});
						for (let i = from; i < to; i++) {
							let value = 0; for (const channel of channels) value += channel[i];
							mono[i - from] = Math.max(-32768, Math.min(32767, value / channels.length * 32768));
						}
						printer.consume(mono); frames += mono.length;
					} finally { sample.close(); }
				}
				if (!rate || Math.abs(frames / rate - (end - window.start)) > 0.01) throw new Error('Could not read the complete audio window.');
				printer.finish();
				return { ...window, hashes: Array.from(printer.getFingerprint()) };
			} finally { printer.free(); }
		};
		for (let i = 0; i < requested.length; i++) {
			let best = await read(requested[i]);
			// A new reference's window of silence is evidence of nothing: it goes where there's sound. Asked for windows, stay on them.
			if (!windows && !distinctive(best.hashes)) {
				for (const start of otherStarts([...result.windows, ...requested.slice(i)], i)) {
					const other = await read({ start, duration: best.duration }).catch(() => null);
					if (other && new Set(other.hashes).size > new Set(best.hashes).size) best = other;
					if (distinctive(best.hashes)) break;
				}
			}
			result.windows.push(best);
			scope.postMessage({ progress: result.windows.length / requested.length });
		}
		scope.postMessage({ result });
	} catch (error) { scope.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
	finally { input.dispose(); }
};
