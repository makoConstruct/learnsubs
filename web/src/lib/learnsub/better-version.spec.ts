import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudioChoice, TrackChoice } from '../render/track-choice';
import { betterVersionTrack, markNoticeSeen, noticeSeen, versionRows } from './better-version';
import type { Level } from './level';

const SPOKEN = ['ja', 'en', 'fr'] as const;
type Spoken = (typeof SPOKEN)[number];
/** A Japanese family in its original language, a transcript its only version; a file with Japanese audio and a plainly
 * labelled Japanese text track, numbered 3. */
const family: { lang: Spoken; originals: string[]; versions: { kind: 'transcript' | 'subtitles'; level: Level }[] } = { lang: 'ja', originals: ['ja'], versions: [{ kind: 'transcript', level: 2 }] };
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

describe('versionRows', () => {
	const sdh: TrackChoice = { ...track, number: 4, name: 'Japanese SDH' }, odd: TrackChoice = { ...track, number: 5, name: 'Japanese 2' };
	it('lists the default track first and filled, the other full tracks by number, then a file', () => {
		expect(versionRows(family, { ...file, text: [odd, sdh, track] }, viewer, SPOKEN)).toEqual([
			{ kind: 'track', number: 3, filled: true }, { kind: 'track', number: 4, filled: false }, { kind: 'track', number: 5, filled: false }, { kind: 'file' }]);
	});
	it('fills none where a new job would take none: two plain candidates', () => {
		expect(versionRows(family, { ...file, text: [track, { ...track, number: 6 }] }, viewer, SPOKEN)).toEqual([
			{ kind: 'track', number: 3, filled: false }, { kind: 'track', number: 6, filled: false }, { kind: 'file' }]);
	});
	it('leaves out partial tracks, tracks in another language and unsupported ones', () => {
		const text = [{ ...track, name: 'Signs', isForced: true }, { ...track, number: 7, language: 'eng', name: 'English' }, { ...track, number: 8, supported: false }];
		expect(versionRows(family, { ...file, text }, viewer, SPOKEN)).toEqual([{ kind: 'file' }]);
	});
	it('lists no track once the family has a version from supplied subtitles, and a file only while none is level 3', () => {
		const low = [{ kind: 'transcript', level: 2 }, { kind: 'subtitles', level: 1 }] as const;
		expect(versionRows({ ...family, versions: low }, file, viewer, SPOKEN)).toEqual([{ kind: 'file' }]);
		expect(versionRows({ ...family, versions: [{ kind: 'subtitles', level: 3 }] }, file, viewer, SPOKEN)).toEqual([]);
	});
	it('lists nothing on a likely dub, or for a family with no version', () => {
		expect(versionRows({ ...family, originals: ['en'] }, { ...file, audio: [jpn, eng] }, viewer, SPOKEN)).toEqual([]);
		expect(versionRows({ ...family, versions: [] }, file, viewer, SPOKEN)).toEqual([]);
	});
	it('fills a row exactly when the notice would show', () => {
		for (const text of [[track], [sdh], [track, { ...track, number: 6 }], []])
			expect(versionRows(family, { ...file, text }, viewer, SPOKEN).some((r) => r.kind === 'track' && r.filled))
				.toBe(betterVersionTrack(family, { ...file, text }, viewer, SPOKEN) !== null);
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

describe('a Chinese family made in Hong Kong', () => {
	const zh = { lang: 'zh', originals: ['zh'], versions: [{ kind: 'transcript' as const, level: 2 as Level }] };
	const pair = { audio: [{ number: 1, language: 'chi' }], text: [
		{ number: 4, language: 'chi', name: '简体中文', isDefault: false, supported: true },
		{ number: 5, language: 'chi', name: '繁體中文', isDefault: false, supported: true }] };
	it('would take the traditional track, and lists it first', () => {
		expect(betterVersionTrack({ ...zh, madeIn: ['Q8646'] }, pair, viewer, ['zh'])).toBe(5);
		expect(versionRows({ ...zh, madeIn: ['Q8646'] }, pair, viewer, ['zh'])[0]).toEqual({ kind: 'track', number: 5, filled: true });
		expect(betterVersionTrack(zh, pair, viewer, ['zh'])).toBe(4); // its countries unknown
	});
});
