import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { validProfile, type MediaProfile } from './compatibility';
import { reportedAudioLanguage } from '../render/track-choice';
import { t } from '../i18n/index.svelte';

/** Container/video measurement, independent of the chosen audio or a provider runtime. */
export async function videoDuration(file: Blob): Promise<number | undefined> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		const video = await input.getPrimaryVideoTrack();
		if (!video) return;
		const seconds = (await video.computeDuration()) - Math.max(0, await video.getFirstTimestamp());
		return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
	} finally { input.dispose(); }
}

/** Title tags the container carries, e.g. MKV's TITLE or ORIGINAL_TITLE, MP4's ©nam; often a cleaner or native title. */
export async function mediaTitles(file: Blob): Promise<string[]> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		const tags = await input.getMetadataTags();
		const raw = Object.entries(tags.raw ?? {}).flatMap(([key, value]) => /title|^©nam$/i.test(key) ? [value].flat().filter(v => typeof v === 'string') : []);
		return [...new Set([tags.title, ...raw].flatMap(t => t?.trim() ? [t.trim()] : []))];
	} finally { input.dispose(); }
}

/** The evidence of a copy of a film for one of its audio tracks: video's and the track's timelines, and the track's language
 * as reportedAudioLanguage reads its tag and title (Cantonese or Mandarin where a track tagged only Chinese says so). */
export async function probeMedia(file: Blob, track: number): Promise<MediaProfile> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		const video = await input.getPrimaryVideoTrack();
		const audio = (await input.getAudioTracks()).find(t => t.number === track);
		if (!video || !audio) throw new Error(t('watch.error.probeTracks'));
		const [vs, ve, as, ae] = await Promise.all([video.getFirstTimestamp(), video.computeDuration(), audio.getFirstTimestamp(), audio.computeDuration()]);
		const profile: MediaProfile = { version: 1, video: { start: vs, end: ve },
			audio: { start: as, end: ae, track, language: reportedAudioLanguage({ language: await audio.getLanguageCode(), name: await audio.getName() ?? '' }) } };
		if (!validProfile(profile)) throw new Error(t('watch.error.probeTimeline'));
		return profile;
	} finally { input.dispose(); }
}
