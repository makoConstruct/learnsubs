import { describe, expect, it } from 'vitest';
import { madeFromTrack, readsTextTracks } from './text-tracks';

describe('the text tracks /get makes a version from', () => {
	it("are a Matroska file's SRT and ASS tracks", () => {
		for (const name of ['a.mkv', 'a.WEBM', 'a.mka']) expect(readsTextTracks({ name })).toBe(true);
		expect(madeFromTrack({ name: 'a.mkv' }, { codec: 'S_TEXT/UTF8' })).toBe(true);
		expect(madeFromTrack({ name: 'a.mkv' }, { codec: 'S_TEXT/ASS' })).toBe(true);
		expect(madeFromTrack({ name: 'a.mkv' }, { codec: 'S_HDMV/PGS' })).toBe(false);
	});
	it("never an MP4's, whose tx3g tracks /watch can read", () => {
		expect(readsTextTracks({ name: 'a.mp4' })).toBe(false);
		expect(madeFromTrack({ name: 'a.mp4' }, { codec: 'tx3g' })).toBe(false);
		expect(madeFromTrack({ name: 'a.mp4' }, { codec: 'S_TEXT/UTF8' })).toBe(false);
	});
});
