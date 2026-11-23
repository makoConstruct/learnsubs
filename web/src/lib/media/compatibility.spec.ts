import { describe, expect, it } from 'vitest';
import { reportedAudioLanguage } from '../render/track-choice';
import { assessCompatibility, compatMessage, distinctive, otherStarts, decodeEnd, languagesAgree, mismatch, paddedFrames, referenceWindows, validReference, type AudioReference, type MediaProfile } from './compatibility';

const profile: MediaProfile = { version: 1, video: { start: 0, end: 600 }, audio: { start: 0, end: 600, track: 2, language: 'ja' } };
const hashes = Array.from({ length: 220 }, (_, i) => Math.imul(i + 1, 2654435761) >>> 0);
const reference: AudioReference = { version: 1, windows: [0, 114, 228, 342, 456, 570].map(start => ({ start, duration: 30, hashes })) };

const shifted = (lag: number): AudioReference => ({ ...reference, windows: reference.windows.map(w => ({
	...w, hashes: w.hashes.map((_, i) => w.hashes[i - lag] ?? 0)
})) });

describe('compatible audio timelines', () => {
	it('allows encoding differences and changed track numbers when content and timing agree', () => {
		const candidate = { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: w.hashes.map(h => (h ^ 1) >>> 0) })) };
		expect(assessCompatibility(profile, { ...profile, audio: { ...profile.audio, track: 7, language: 'jpn' } }, reference, candidate).status).toBe('compatible');
	});
	it('rejects stream timing, language, and audio-content differences', () => {
		expect(assessCompatibility(profile, { ...profile, video: { start: 0, end: 601 } }, reference, reference).status).toBe('incompatible');
		expect(assessCompatibility(profile, { ...profile, audio: { ...profile.audio, language: 'en' } }, reference, reference).status).toBe('incompatible');
		const wrong = { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: w.hashes.map(h => (~h) >>> 0) })) };
		expect(assessCompatibility(profile, profile, reference, wrong).status).toBe('incompatible');
	});
	it('refuses two tagged tracks that differ, before any fingerprint', () => {
		const result = assessCompatibility(profile, { ...profile, audio: { ...profile.audio, language: 'eng' } }, reference, reference);
		expect(result).toEqual({ status: 'incompatible', reason: 'languages' });
	});
	it.each(['und', 'mul', '', 'UND'])('leaves a track tagged "%s" to the fingerprint, on either side', language => {
		const untagged = { ...profile, audio: { ...profile.audio, language } };
		const wrong = { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: w.hashes.map(h => (~h) >>> 0) })) };
		expect(assessCompatibility(profile, untagged, reference, reference).status).toBe('compatible');
		expect(assessCompatibility(untagged, profile, reference, reference).status).toBe('compatible');
		expect(assessCompatibility(untagged, untagged, reference, reference).status).toBe('compatible');
		expect(assessCompatibility(profile, untagged, reference, wrong)).toEqual({ status: 'incompatible', reason: 'audio' });
	});
	it('holds a track to the language the viewer selected only where it says one', () => {
		for (const [track, language, agrees] of [['jpn', 'ja', true], ['eng', 'ja', false], ['und', 'ja', true], ['mul', 'ja', true], ['', 'ja', true]] as const)
			expect(languagesAgree(track, language)).toBe(agrees);
	});
	it('accepts a copy whose audio ends within the stream tolerance of the anchor\'s, on the anchor\'s windows', () => {
		const anchor: MediaProfile = { ...profile, video: { start: 0, end: 600 }, audio: { ...profile.audio, end: 600 } };
		const windows = referenceWindows(anchor), last = windows.at(-1)!;
		expect(last.start + last.duration).toBe(600);
		const ref: AudioReference = { version: 1, windows: windows.map(w => ({ ...w, hashes })) };
		const short = { ...anchor, audio: { ...anchor.audio, end: 599.98 } };
		expect(validReference(ref, short)).toBe(true);
		expect(assessCompatibility(anchor, short, ref, ref).status).toBe('compatible');
		expect(decodeEnd(last, short)).toBe(599.98);
		expect(decodeEnd(windows[0], short)).toBe(windows[0].start + windows[0].duration);
		expect(validReference(ref, { ...anchor, audio: { ...anchor.audio, end: 599.7 } })).toBe(false);
	});
	it('accepts a copy whose audio starts within the stream tolerance after the anchor\'s, on the anchor\'s windows', () => {
		const windows = referenceWindows(profile), first = windows[0];
		expect(first.start).toBe(0);
		const ref: AudioReference = { version: 1, windows: windows.map(w => ({ ...w, hashes })) };
		const late = { ...profile, audio: { ...profile.audio, start: 0.02 } };
		expect(validReference(ref, late)).toBe(true);
		expect(assessCompatibility(profile, late, ref, ref).status).toBe('compatible');
		expect(paddedFrames(first, late, 48000)).toBe(960);
		expect(paddedFrames(windows[1], late, 48000)).toBe(0);
		expect(paddedFrames(first, profile, 48000)).toBe(0);
		expect(validReference(ref, { ...profile, audio: { ...profile.audio, start: 0.3 } })).toBe(false);
	});
	it('says why two tracks can\'t be one audio, before any fingerprint', () => {
		expect(mismatch(profile, profile)).toBeNull();
		expect(mismatch(profile, { ...profile, audio: { ...profile.audio, end: 599.8, language: 'und' } })).toBeNull();
		expect(mismatch(profile, { ...profile, audio: { ...profile.audio, end: 599.7 } })).toBe('timelines');
		expect(mismatch(profile, { ...profile, video: { start: 0, end: 601 } })).toBe('timelines');
		expect(mismatch(profile, { ...profile, audio: { ...profile.audio, language: 'en' } })).toBe('languages');
	});
	it.each([-40, -1, 0, 1, 40])('compensates a consistent %i-step lag, including the search boundaries', lag => {
		const result = assessCompatibility(profile, profile, reference, shifted(lag));
		expect(result.status).toBe('compatible');
		// A later candidate needs subtitles displayed later (a negative player offset).
		expect(result).toHaveProperty('subtitleOffsetSeconds', lag === 0 ? 0 : -lag * (1365 / 11025));
	});
	it.each([-41, 41])('rejects a %i-step lag outside the search range', lag => {
		expect(assessCompatibility(profile, profile, reference, shifted(lag)).status).toBe('incompatible');
	});
	it('rejects drift even when every individual window is a good match', () => {
		const drift = shifted(1); drift.windows[5] = shifted(2).windows[5];
		expect(assessCompatibility(profile, profile, reference, drift).status).toBe('incompatible');
	});
	it('leaves repeated sequences with tied lags unverified', () => {
		const repeating = { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: w.hashes.map((_, i) => hashes[i % 16]) })) };
		expect(assessCompatibility(profile, profile, repeating, repeating).status).toBe('unverified');
	});
	it('requires enough overlapping hashes after allowing for the whole search range', () => {
		const short = { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: w.hashes.slice(0, 199) })) };
		expect(assessCompatibility(profile, profile, reference, short).status).toBe('unverified');
		const enough = { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: w.hashes.slice(0, 200) })) };
		expect(assessCompatibility(profile, profile, reference, enough).status).toBe('compatible');
	});
	it('does not accept different requested windows', () => {
		const wrongWindows = { ...reference, windows: reference.windows.map(w => ({ ...w, start: w.start + 1 })) };
		expect(assessCompatibility(profile, profile, reference, wrongWindows).status).toBe('unverified');
	});
	it('never treats silence, missing evidence, or malformed durations as a match', () => {
		const silent = { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: Array(220).fill(0) })) };
		expect(assessCompatibility(profile, profile, silent, silent).status).toBe('unverified');
		expect(assessCompatibility(profile, profile, reference, { version: 1, windows: [] }).status).toBe('unverified');
		expect(assessCompatibility(profile, { ...profile, audio: { ...profile.audio, end: NaN } }, reference, reference).status).toBe('unverified');
	});
	it('schedules bounded windows within the playable range', () => {
		expect(referenceWindows(profile)).toEqual([0, 114, 228, 342, 456, 570].map(start => ({ start, duration: 30 })));
		expect(referenceWindows({ ...profile, audio: { ...profile.audio, start: 10, end: 20 } })).toEqual([{ start: 10, duration: 10 }]);
	});
});

describe('moving a reference\'s silent window', () => {
	const windows = [0, 288, 576, 864, 1152, 1440].map(start => ({ start, duration: 30 }));
	it('calls silence and mostly silence not distinctive', () => {
		expect(distinctive(Array(221).fill(7))).toBe(false);
		expect(distinctive([...Array(150).fill(7), ...Array.from({ length: 71 }, (_, i) => i)])).toBe(false);
		expect(distinctive(Array.from({ length: 221 }, (_, i) => i))).toBe(true);
	});
	it('moves the last window only inward and the first only forward, nearest first, clear of their neighbours', () => {
		expect(otherStarts(windows, 5)).toEqual([1407.75, 1375.5, 1343.25, 1311, 1278.75, 1246.5, 1214.25, 1182]);
		expect(otherStarts(windows, 0).slice(0, 2)).toEqual([32.25, 64.5]);
		expect(otherStarts(windows, 0).at(-1)).toBe(258);
	});
	it('tries both sides of a window in the middle', () => {
		const starts = otherStarts(windows, 2);
		expect(starts.slice(0, 2)).toEqual([576 - 32.25, 576 + 32.25]);
		expect(Math.min(...starts)).toBe(318);
		expect(Math.max(...starts)).toBe(834);
	});
	it('has nowhere to go with no room between windows', () => {
		expect(otherStarts([{ start: 0, duration: 30 }, { start: 30, duration: 30 }, { start: 60, duration: 30 }], 2)).toEqual([]);
		expect(otherStarts([{ start: 0, duration: 30 }], 0)).toEqual([]);
	});
});

describe('what the viewer is told of a check', () => {
	it('says a copy differs, couldn\'t be told, or why nothing was checked, one message for each', () => {
		expect((['matches', 'languages', 'noReference', 'unavailable'] as const).map(compatMessage)).toEqual(['matches', 'languages', 'noReference', 'unavailable']);
		expect((['timelines', 'audio', 'shift'] as const).map(compatMessage)).toEqual(['differs', 'differs', 'differs']);
		expect((['evidence', 'fewWindows', 'coverage', 'windows', 'quiet', 'overlap', 'ambiguous'] as const).map(compatMessage)).toEqual(Array(7).fill('unchecked'));
	});
});

describe('a track tagged only Chinese, against a Cantonese or a Chinese recording', () => {
	const reported = (language: string, name = '') => reportedAudioLanguage({ language, name });
	const at = (language: string): MediaProfile => ({ ...profile, audio: { ...profile.audio, language } });
	it('agrees by The Last Dance\'s titles: its Cantonese track with Cantonese, its Mandarin one with Chinese', () => {
		const cantonese = reported('zh', '粤语'), mandarin = reported('zh', '国语'); // "Cantonese", "Mandarin"
		expect([cantonese, mandarin]).toEqual(['yue', 'cmn']);
		expect([languagesAgree(cantonese, 'yue'), languagesAgree(mandarin, 'yue')]).toEqual([true, false]);
		expect([languagesAgree(mandarin, 'zh'), languagesAgree(cantonese, 'zh')]).toEqual([true, false]);
	});
	it('agrees an untitled Chinese track with either, and a Cantonese-tagged one with Cantonese only', () => {
		for (const tag of ['zh', 'chi', 'zho', 'zh-Hant']) {
			expect(reported(tag), tag).toBe('zh');
			expect([languagesAgree(reported(tag), 'yue'), languagesAgree(reported(tag), 'zh')], tag).toEqual([true, true]);
		}
		for (const tag of ['chi', 'zho']) expect(languagesAgree(tag, 'yue'), tag).toBe(true); // the tag as written, before normalising
		for (const tag of ['yue', 'zh-yue']) {
			expect(reported(tag, '国语'), tag).toBe('yue'); // a title never overrides a tag that names the variety
			expect([languagesAgree(reported(tag), 'yue'), languagesAgree(reported(tag), 'zh')], tag).toEqual([true, false]);
		}
		expect(reported('cmn', '粤语')).toBe('cmn'); // the tag says Mandarin
		expect(languagesAgree('cmn', 'yue')).toBe(false);
	});
	it('reports and agrees Japanese, English and an untagged track as before', () => {
		expect([reported('jpn', 'Cantonese'), reported('eng', '国语'), reported('und', '粤语'), reported('', 'Japanese')]).toEqual(['ja', 'en', 'und', '']);
		for (const [track, language, agrees] of [['ja', 'ja', true], ['en', 'ja', false], ['ja', 'yue', false], ['en', 'zh', false], ['und', 'yue', true], ['und', 'zh', true]] as const)
			expect(languagesAgree(track, language), `${track} ${language}`).toBe(agrees);
	});
	it('holds two tracks to one language when either says less: plain Chinese beside Cantonese, not Mandarin beside it', () => {
		expect(mismatch(at('yue'), at('zh'))).toBeNull(); // a reference from the 粤语 "Cantonese" track; a copy's untitled Chinese-tagged track
		expect(mismatch(at('zh'), at('yue'))).toBeNull();
		expect(mismatch(at('cmn'), at('zh'))).toBeNull();
		expect(mismatch(at('yue'), at('cmn'))).toBe('languages');
		expect(mismatch(at('cmn'), at('yue'))).toBe('languages');
		expect(mismatch(at('ja'), at('en'))).toBe('languages');
	});
});
