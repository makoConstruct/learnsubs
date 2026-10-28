/** Subtitle files (SRT, WebVTT, ASS/SSA) to cues with canonical text, matching learnsubs/timings.py's `canon`
 * of pysubs2's plain text, so a cue's crc32 here equals the one in the archive's timings file. */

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

const STAMP = /(\d{1,2}):(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?/g;
const ms = (h: string, m: string, s: string, frac = '0') => ((+h * 60 + +m) * 60 + +s) * 1000 + Math.round(+`0.${frac}` * 1000);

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

/** ASS/SSA: Dialogue lines of the [Events] section. */
function parseAss(src: string): SubCue[] {
	const out: SubCue[] = [];
	let fields: string[] = [];
	let inEvents = false;
	for (const raw of src.replace(/\r/g, '').split('\n')) {
		const line = raw.trim();
		if (line.startsWith('[')) inEvents = line.toLowerCase() === '[events]';
		else if (inEvents && line.startsWith('Format:')) fields = line.slice(7).split(',').map((f) => f.trim().toLowerCase());
		else if (inEvents && line.startsWith('Dialogue:')) {
			const parts = line.slice(9).trimStart().split(',');
			const n = fields.length || 10;
			const v = [...parts.slice(0, n - 1), parts.slice(n - 1).join(',')];
			const get = (k: string, d: number) => v[fields.indexOf(k) >= 0 ? fields.indexOf(k) : d];
			const t = (s: string) => {
				const m = s.trim().match(/(\d+):(\d+):(\d+)(?:\.(\d+))?/);
				return m ? ms(m[1], m[2], m[3], m[4]) : 0;
			};
			out.push({ start: t(get('start', 1)), end: t(get('end', 2)), text: assText(get('text', n - 1)) });
		}
	}
	return out;
}

export function parseSubtitles(src: string, name = ''): SubCue[] {
	const s = src.replace(/^﻿/, '');
	return /\.(ass|ssa)$/i.test(name) || /^\s*\[Script Info\]/i.test(s) ? parseAss(s) : parseTimed(s);
}

let table: Uint32Array | undefined;
export function crc32(text: string): string {
	table ??= Uint32Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	let c = 0xffffffff;
	for (const b of new TextEncoder().encode(text)) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
	return ((c ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}
