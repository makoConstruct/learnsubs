import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { decodeRefs, parseTimed, parseVtt, vttPayload } from './parse';

/** Te Papa's English for He Paki Taonga i a Māui E15, as embedded in its YouTube download (WebVTT, no hours). */
const PAKI = readFileSync('src/lib/subs/fixtures/paki-taonga.en.vtt', 'utf8');

describe('parseVtt', () => {
	it("reads Te Papa's track, whose times have no hours", () => {
		const cues = parseTimed(PAKI);
		expect(cues).toHaveLength(65);
		expect(cues[0]).toEqual({ start: 19000, end: 22000, text: 'I am Māui the explorer,' });
		expect(cues[3]).toEqual({ start: 33000, end: 38000, text: 'Can you guess where this\ncarving comes from?' });
		expect(cues.at(-1)!.end).toBe(415000);
	});

	it('reads its character references as the characters they name', () => {
		const crash = parseTimed(PAKI).find((c) => c.start === 111000)!;
		expect(crash.text).toBe('until the tree crashed to the ground.');
		expect(parseTimed(PAKI).some((c) => c.text.includes('&'))).toBe(false);
	});

	it('leaves out the header, NOTE, STYLE and REGION blocks, cue identifiers and cue settings', () => {
		const src = [
			'WEBVTT - with notes',
			'',
			'STYLE',
			'::cue { color: yellow }',
			'',
			'REGION',
			'id:low width:40%',
			'',
			'NOTE a comment',
			'over two lines',
			'',
			'intro',
			'01:02:03.004 --> 01:02:05.500 align:start position:10%',
			'<v Rata>Forgive me, Tāne.</v>',
			'',
			'2',
			'00:07.000 --> 00:09.000',
			'<c.yellow>Kia</c> <00:07.500>ora &amp; <i>welcome</i>'
		].join('\n');
		expect(parseVtt(src)).toEqual([
			{ start: 3723004, end: 3725500, text: 'Forgive me, Tāne.' },
			{ start: 7000, end: 9000, text: 'Kia ora & welcome' }
		]);
	});

	it('reads a byte-order mark and CRLF line ends', () => {
		expect(parseTimed('﻿WEBVTT\r\n\r\n00:01.000 --> 00:02.000\r\nHi\r\n')).toEqual([{ start: 1000, end: 2000, text: 'Hi' }]);
	});

	it('reads SRT as before', () => {
		expect(parseTimed('1\n00:00:01,000 --> 00:00:02,500\nHello &amp; bye\n\n2\n00:00:03,000 --> 00:00:04,000\nNext\n')).toEqual([
			{ start: 1000, end: 2500, text: 'Hello &amp; bye' },
			{ start: 3000, end: 4000, text: 'Next' }
		]);
	});
});

describe('vttPayload', () => {
	it('keeps <i> <b> <u>, takes out voice, class and timestamp tags, and reads references', () => {
		expect(vttPayload('<v.loud Māui>Ko <b>Māui</b> <00:01.000><i>tipua</i>&nbsp;&#8212;&#x2014;&lrm;</v>')).toBe(
			'Ko <b>Māui</b> <i>tipua</i> ——‎'
		);
	});
});

describe('decodeRefs', () => {
	it('leaves an unknown name and an invalid number as written', () => {
		expect(decodeRefs('&hellip; &#0; &#x110000; &lt;&gt;&quot;&apos;')).toBe('&hellip; &#0; &#x110000; <>"\'');
	});
});
