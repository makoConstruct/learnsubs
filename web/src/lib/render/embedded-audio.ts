import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import type { TrackChoice } from './track-choice';

export type AudioChoice = TrackChoice & Readonly<{ codec: string; channels: number }>;
export async function embeddedAudio(file: Blob): Promise<readonly AudioChoice[]> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		const tracks = await input.getAudioTracks();
		if ((await Promise.all(tracks.map((t) => t.getCodec()))).some((c) => c === 'ac3' || c === 'eac3')) {
			const { registerAc3Decoder } = await import('@mediabunny/ac3');
			registerAc3Decoder();
		}
		return await Promise.all(tracks.map(async (t) => {
			const disposition = await t.getDisposition();
			return { number: t.number, language: await t.getLanguageCode(), name: await t.getName() ?? '',
				codec: await t.getCodec() ?? 'unknown', channels: t.numberOfChannels, supported: await t.canDecode(),
				isDefault: disposition.default, commentary: disposition.commentary, description: disposition.visuallyImpaired, original: disposition.original };
		}));
	} finally { input.dispose(); }
}
