/** Subtitle cues with canonical text, as learnsubs/timings.py's `canon` makes it from pysubs2's plain text. */

export interface SubCue {
	start: number; // ms
	end: number;
	text: string; // canonical
}

const TAG = /<[^>]*>|{[^}]*}/g;
const STRIP = /^[ \t 　﻿]+|[ \t 　﻿]+$/g;

export function canon(plain: string): string {
	return plain
		.replace(/\r/g, '')
		.replace(TAG, '')
		.split('\n')
		.map((l) => l.replace(STRIP, ''))
		.filter(Boolean)
		.join('\n');
}

export const STAMP = /(\d{1,2}):(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?/g;
export const ms = (h: string, m: string, s: string, frac = '0') => ((+h * 60 + +m) * 60 + +s) * 1000 + Math.round(+`0.${frac}` * 1000);

/** A time as SRT writes it, ms. */
export const srtStamp = (t: number) => new Date(t).toISOString().slice(11, 23).replace('.', ',');
/** Cues as an SRT file. */
export const srtOf = (cues: readonly SubCue[]) => cues.map((c, i) => `${i + 1}\n${srtStamp(c.start)} --> ${srtStamp(c.end)}\n${c.text}\n`).join('\n');

const REFS: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f' };
/** WebVTT's character references (&amp; &lt; &gt; &nbsp; &lrm; &rlm;, numeric ones) as the characters they name, as a
 * browser reads a track and learnsubs/ingest.py's read_subtitles does (html.unescape); another name stays as written. */
export const decodeRefs = (s: string) =>
	s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (all, dec, hex, name) => {
		const code = dec ? +dec : hex ? parseInt(hex, 16) : undefined;
		if (code !== undefined) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
		return REFS[name.toLowerCase()] ?? all;
	});

/** A WebVTT cue's payload as SRT text: its timestamps (karaoke) and its tags other than <i> <b> <u> (voice <v Name>,
 * class <c.x>, <ruby>, <lang>) taken out, then its character references read. */
export const vttPayload = (raw: string) =>
	decodeRefs(raw.replace(/<\d[\d:.]*>/g, '').replace(/<\/?(?![ibu]>)[a-z][^>]*>/gi, ''));

const VTT_STAMP = /(?:(\d+):)?(\d{1,2}):(\d{1,2})\.(\d{1,3})/g;

/** WebVTT: blocks apart by blank lines; a block with a timing line ("mm:ss.ttt --> mm:ss.ttt", hours optional, cue
 * settings after it) is a cue, its lines after that its payload; the header, NOTE, STYLE and REGION blocks and a cue's
 * identifier line are not text. */
export function parseVtt(src: string): SubCue[] {
	const cues: SubCue[] = [];
	for (const block of src.replace(/\r/g, '').replace(/^\ufeff/, '').split(/\n[ \t]*\n/)) {
		const lines = block.split('\n');
		const at = lines.findIndex((l) => l.includes('-->'));
		if (at < 0 || /^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
		const stamps = [...lines[at].matchAll(VTT_STAMP)];
		if (stamps.length < 2) continue;
		const [a, b] = stamps.slice(0, 2).map((m) => ms(m[1] ?? '0', m[2], m[3], m[4]));
		cues.push({ start: a, end: b, text: canon(vttPayload(lines.slice(at + 1).join('\n'))) });
	}
	return cues;
}

/** SRT and WebVTT: a line with two timestamps starts a cue; the lines up to the next one are its text
 * (pysubs2's reading, including dropping the next cue's number). A file that starts "WEBVTT" is read as WebVTT
 * (parseVtt): its hours are optional and its blocks, tags and references are its own. */
export function parseTimed(src: string): SubCue[] {
	if (/^\ufeff?WEBVTT\b/.test(src)) return parseVtt(src);
	const cues: { start: number; end: number; lines: string[] }[] = [];
	for (const line of src.replace(/\r/g, '').split('\n')) {
		const stamps = [...line.matchAll(STAMP)];
		if (stamps.length === 2 && line.includes('-->')) {
			const [a, b] = stamps.map((m) => ms(m[1], m[2], m[3], m[4]));
			cues.push({ start: a, end: b, lines: [] });
		} else cues.at(-1)?.lines.push(line);
	}
	return cues.map((c) => ({ start: c.start, end: c.end, text: canon(c.lines.join('\n').trim().replace(/\n+ *\d+ *$/, '')) }));
}

/** An ASS Dialogue's Text field to canonical text. */
export const assText = (raw: string) => canon(raw.replace(TAG, '').replace(/\\h/g, ' ').replace(/\\[nN]/g, '\n'));
