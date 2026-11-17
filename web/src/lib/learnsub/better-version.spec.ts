import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudioChoice, TrackChoice } from '../render/track-choice';
import { betterVersionTrack, markNoticeSeen, noticeSeen } from './better-version';

const SPOKEN = ['ja', 'en', 'fr'] as const;
type Spoken = (typeof SPOKEN)[number];
/** A Japanese family in its original language, a transcript its only version; a file with Japanese audio and a plainly
 * labelled Japanese text track, numbered 3. */
const family: { lang: Spoken; originals: string[]; versions: { kind: 'transcript' | 'subtitles' }[] } = { lang: 'ja', originals: ['ja'], versions: [{ kind: 'transcript' }] };
const jpn: AudioChoice = { number: 1, language: 'jpn' }, eng: AudioChoice = { number: 2, language: 'eng' };
const track: TrackChoice = { number: 3, language: 'jpn', name: 'Japanese', isDefault: false, supported: true };
const file = { audio: [jpn], text: [track] };
const viewer = { native: 'en', learning: null };

describe('betterVersionTrack', () => {
	it('is the track a new job would take as the spoken text, for a family with only transcribed versions', () => {
		expect(betterVersionTrack({ lang: 'ja', originals: ['ja'], versions: [{ kind: 'transcript' }] }, file, viewer, SPOKEN)).toBe(3);
	});
	it('is none for a family that has a version from supplied subtitles, or no version at all', () => {
		expect(betterVersionTrack({ ...family, versions: [{ kind: 'transcript' }, { kind: 'subtitles' }] }, file, viewer, SPOKEN)).toBeNull();
		expect(betterVersionTrack({ ...family, versions: [] }, file, viewer, SPOKEN)).toBeNull();
	});
	it('is none where a new job would take no track: a likely dub, no text track, or a partial one', () => {
		expect(betterVersionTrack({ ...family, originals: ['en'] }, { ...file, audio: [jpn, eng] }, viewer, SPOKEN)).toBeNull(); // a likely dub
		expect(betterVersionTrack(family, { ...file, text: [] }, viewer, SPOKEN)).toBeNull();
		expect(betterVersionTrack(family, { ...file, text: [{ ...track, name: 'Signs', isForced: true }] }, viewer, SPOKEN)).toBeNull();
	});
});

describe('the notice seen', () => {
	afterEach(() => { vi.unstubAllGlobals(); });
	const storage = (items: Record<string, string> = {}) => ({ getItem: (k: string) => items[k] ?? null, setItem: (k: string, v: string) => { items[k] = v; } });

	it('is kept for its family', () => {
		const items: Record<string, string> = {};
		vi.stubGlobal('localStorage', storage(items));
		expect(noticeSeen('e')).toBe(false);
		markNoticeSeen('e');
		expect(noticeSeen('e')).toBe(true);
		expect(noticeSeen('other')).toBe(false);
		expect(Object.keys(items)).toEqual(['better-version-seen:e']);
	});
	it('is not seen in a private window, and marking it there does nothing', () => {
		const refuses = () => { throw new DOMException('denied'); };
		vi.stubGlobal('localStorage', { getItem: refuses, setItem: refuses });
		expect(noticeSeen('e')).toBe(false);
		expect(() => markNoticeSeen('e')).not.toThrow();
	});
});
