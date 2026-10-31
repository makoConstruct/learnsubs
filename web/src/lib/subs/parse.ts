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

/** SRT and WebVTT: a line with two timestamps starts a cue; the lines up to the next one are its text
 * (pysubs2's reading, including dropping the next cue's number). */
export function parseTimed(src: string): SubCue[] {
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
