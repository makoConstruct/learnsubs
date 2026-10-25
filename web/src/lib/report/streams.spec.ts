import { describe, expect, it } from 'vitest';
import { streamSummary } from './streams';

describe('streamSummary', () => {
	it('summarises the tracks /get read and the subtitles chosen', () => {
		const file = new File([''], 'Film.2001.mkv', { type: 'video/x-matroska' });
		expect(streamSummary({ file, seconds: 5400.4, probed: true,
			audio: [{ number: 1, codec: 'A_AAC', language: 'jpn', channels: 2, seconds: 5400 }],
			subtitles: [{ number: 3, codec: 'S_TEXT/ASS', language: 'eng', name: 'Signs', isDefault: false, isForced: true }],
			spoken: { kind: 'none' }, translation: { kind: 'file', file: new File([''], 'en.srt') } })).toEqual({
			type: 'video/x-matroska', seconds: 5400, audio: [{ number: 1, codec: 'A_AAC', language: 'jpn', channels: 2 }],
			subtitles: [{ number: 3, codec: 'S_TEXT/ASS', language: 'eng', name: 'Signs', default: false, forced: true }],
			subtitlesProbed: true, spoken: null, translation: { file: 'en.srt' }
		});
	});
});
