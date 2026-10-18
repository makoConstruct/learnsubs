import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { audioLanguage, validProfile, type MediaProfile } from './compatibility';

export async function probeMedia(file: Blob, track: number): Promise<MediaProfile> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		const video = await input.getPrimaryVideoTrack();
		const audio = (await input.getAudioTracks()).find(t => t.number === track);
		if (!video || !audio) throw new Error('Select an existing video and spoken-language audio track.');
		const [vs, ve, as, ae] = await Promise.all([video.getFirstTimestamp(), video.computeDuration(), audio.getFirstTimestamp(), audio.computeDuration()]);
		const profile: MediaProfile = { version: 1, video: { start: vs, end: ve },
			audio: { start: as, end: ae, track, language: audioLanguage(await audio.getLanguageCode()) } };
		if (!validProfile(profile)) throw new Error('The selected streams have no finite playable timeline.');
		return profile;
	} finally { input.dispose(); }
}
