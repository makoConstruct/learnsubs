import { describe, expect, it } from 'vitest';
import { assessCompatibility, decodeEnd, languagesAgree, mismatch, paddedFrames, referenceWindows, validReference, type AudioReference, type MediaProfile } from './compatibility';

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
		expect(result).toEqual({ status: 'incompatible', reason: 'The spoken-language tracks differ.' });
	});
	it.each(['und', 'mul', '', 'UND'])('leaves a track tagged "%s" to the fingerprint, on either side', language => {
		const untagged = { ...profile, audio: { ...profile.audio, language } };
		const wrong = { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: w.hashes.map(h => (~h) >>> 0) })) };
		expect(assessCompatibility(profile, untagged, reference, reference).status).toBe('compatible');
		expect(assessCompatibility(untagged, profile, reference, reference).status).toBe('compatible');
		expect(assessCompatibility(untagged, untagged, reference, reference).status).toBe('compatible');
		expect(assessCompatibility(profile, untagged, reference, wrong)).toEqual({ status: 'incompatible', reason: 'The selected audio does not match throughout the film.' });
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
		expect(mismatch(profile, { ...profile, audio: { ...profile.audio, end: 599.7 } })).toBe('The stream timelines differ.');
		expect(mismatch(profile, { ...profile, video: { start: 0, end: 601 } })).toBe('The stream timelines differ.');
		expect(mismatch(profile, { ...profile, audio: { ...profile.audio, language: 'en' } })).toBe('The spoken-language tracks differ.');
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
