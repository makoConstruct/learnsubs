/** What the pipeline will make of a subtitle track, before a job is started: learnsubs/ingest.py's as_srt takes furigana,
 * songs' lyrics and typeset signs or karaoke out and joins typeset dialogue's pieces into lines. A port of its
 * ruby_styles, sign_styles (song_styles among them) and join_fragments' grouping, on the file as pysubs2 reads it;
 * tests/subtitle_cases.json holds summaries both give. */

import { parseTimed } from './parse';

export type StyleRole = 'dialogue' | 'typeset' | 'sign' | 'furigana';

export interface StyleCount {
	name: string;
	role: StyleRole;
	lines: number; // its lines, comments aside
	joined?: number; // typeset dialogue: the lines its pieces make
}

export interface SubAnalysis {
	lines: number; // comments aside
	dialogue: number; // lines left with text: what the pipeline is given
	chars: number; // code points of their text, tags aside: what a job's estimate counts (job.dialogue_chars)
	start: number; // ms: the first dialogue line's start, the last one's end (0 without dialogue)
	end: number;
	times: { start: number; end: number }[]; // ms: when each dialogue line shows, in the file's order
	styles: StyleCount[]; // in order of their first line
}

export interface Line {
	start: number;
	end: number;
	style: string;
	text: string; // ASS text, tags and all
}
/** A Dialogue line of an ASS/SSA script, with its margins (0: the style's). */
export interface AssLine extends Line {
	margins: [number, number, number]; // MarginL, MarginR, MarginV
}
/** Where a style puts its lines: alignment in \an numbering (numpad: 7 8 9 the top row) and margins. */
export interface AssStyle {
	an: number;
	margins: [number, number, number];
}

export const PLACED = /\\(?:pos|move)\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)/;
const TYPESET = /\\(?:pos|move)\(|\\[kK][fo]?\d/;
/** [earliest start, latest end] of lines (spread arguments overflow on karaoke tracks of 100k pieces). */
const span = (lines: { start: number; end: number }[]) =>
	lines.reduce(([a, b], l) => [Math.min(a, l.start), Math.max(b, l.end)], [Infinity, -Infinity]);
const TIME = /^(\d{1,2}):(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/;

/** pysubs2's plaintext, stripped: empty for a line with nothing to read. */
const plain = (text: string) => text.replace(/{[^}]*}/g, '').replace(/\\h/g, ' ').replace(/\\[nN]/g, '\n').trim();

/** SSA's (V4 Styles) alignment numbers (1 2 3 bottom, 5 6 7 top, 9 10 11 middle) in \an numbering. */
const SSA_AN: Record<number, number> = { 1: 1, 2: 2, 3: 3, 5: 7, 6: 8, 7: 9, 9: 4, 10: 5, 11: 6 };
/** Whether a subtitle file is ASS/SSA, told from its text as pysubs2 tells it: a script without styles is not. */
export const isAss = (text: string) => /V4\+? Styles/i.test(text);

/** An ASS/SSA script as pysubs2 reads it: Dialogue lines in its fixed field order (Format lines aside), the styles
 * named in the header or by comments, where each declared style puts its lines, and PlayResX and PlayResY. */
export function readAss(src: string) {
	const lines: AssLine[] = [], styles: string[] = [], placing = new Map<string, AssStyle>();
	let info = false, ssa = false, playResX: string | undefined, playResY: string | undefined;
	const num = (s: string | undefined) => (Number.isFinite(Number(s)) ? Number(s) : 0);
	const ms = (s: string) => {
		const m = s.trim().replace(/^-/, '').match(TIME);
		return m ? ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4] * 10 ** (3 - m[4].length) : 0;
	};
	for (const raw of src.replace(/^﻿/, '').split(/\r?\n/)) {
		const line = raw.trim();
		if (/^\[.+\]$/.test(line)) {
			info = line.includes('Info');
			ssa = /^\[V4 Styles\]$/i.test(line);
		} else if (info) {
			const at = line.indexOf(':'), key = line.slice(0, at);
			if (!line.startsWith(';') && key === 'PlayResY') playResY = line.slice(at + 1).trim();
			if (!line.startsWith(';') && key === 'PlayResX') playResX = line.slice(at + 1).trim();
		} else if (line.startsWith('Style:')) {
			const f = line.slice(6).trim().split(','), a = ssa ? 12 : 18; // Alignment, then MarginL, MarginR, MarginV
			styles.push(f[0]);
			const an = ssa ? SSA_AN[num(f[a])] : num(f[a]);
			placing.set(f[0], { an: an >= 1 && an <= 9 ? an : 2, margins: [num(f[a + 1]), num(f[a + 2]), num(f[a + 3])] });
		} else if (line.startsWith('Dialogue:')) {
			const f = line.slice(9).trim().split(',');
			if (f.length >= 10) lines.push({ start: ms(f[1]), end: ms(f[2]), style: f[3], text: f.slice(9).join(','), margins: [num(f[5]), num(f[6]), num(f[7])] });
		} else if (line.startsWith('Comment:')) styles.push(line.slice(8).trim().split(',')[3] ?? '');
	}
	return { lines, styles, placing, playResX, playResY };
}

/** The gap within which placed pieces are one row: 2% of the script's height (ingest.line_height). */
export function rowHeight(playResY: string | undefined) {
	const y = Number(playResY || 288);
	return (Number.isFinite(y) ? y : 288) * 0.02;
}

/** A subtitle file's lines, its format told from its text as pysubs2 tells it (SRT and WebVTT as one Default style of
 * plain lines), and the gap within which placed pieces are one row: 2% of the script's height. */
function read(text: string) {
	if (!isAss(text)) return { lines: parseTimed(text).map((c) => ({ ...c, style: 'Default', text: c.text.replace(/\n/g, '\\N') })), styles: [], height: rowHeight(undefined) };
	const { lines, styles, playResY } = readAss(text);
	return { lines, styles, height: rowHeight(playResY) };
}

/** ingest.ruby_styles: karaskel's "<style>-furigana" readings typeset above another style's lines. */
export function rubyStyles(lines: Line[], declared: string[]): Set<string> {
	const styles = new Set([...declared, ...lines.map((l) => l.style)]);
	return new Set([...styles].filter((s) => s.endsWith('-furigana') && styles.has(s.slice(0, -'-furigana'.length))));
}

// ingest._SONG_WORDS: words of a style's name that make it a song's lyrics (OP and ED only in capitals or lower case).
const SONG_WORDS = new Set(['opening', 'ending', 'song', 'songs', 'insert', 'karaoke', 'lyric', 'lyrics', 'romaji']);
const NAME_WORDS = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g;
/** ingest._bins: how many tenths of the track [t0, t1] these line starts fall in. */
const bins = (starts: number[], t0: number, t1: number) =>
	new Set(starts.map((s) => Math.min(9, Math.floor((10 * (s - t0)) / Math.max(t1 - t0, 1))))).size;

/** text._core: a token without the punctuation around it; combining marks are kept (they end words in Thai and Indic
 * scripts). */
const core = (token: string) => token.replace(/^[^\p{L}\p{N}\p{M}_]+|[^\p{L}\p{N}\p{M}_]+$/gu, '');
/** text.on_screen: a line of text on the screen by how subtitles write one: every cased letter a capital, in two words
 * or more, one of them with two capitals or more. */
function onScreen(text: string) {
	const cased = [...text].filter((c) => /\p{Uppercase}|\p{Lowercase}/u.test(c));
	const words = new Set(text.split(/\s+/).map(core).filter(Boolean));
	return cased.length > 0 && cased.every((c) => /\p{Uppercase}/u.test(c)) && words.size >= 2
		&& [...words].some((w) => [...w].filter((c) => /\p{Uppercase}/u.test(c)).length >= 2);
}

/** ingest.song_styles: styles named for a song, or bunched in the songs and shown only at another style's times
 * (`songs`); twinned so but most of their rows on-screen text (in capitals), a caption over a sign, not a lyric
 * (`captions`: Link Click's "News"). */
export function songStyles(lines: Line[]): { songs: Set<string>; captions: Set<string> } {
	if (!lines.length) return { songs: new Set(), captions: new Set() };
	const times = new Map<string, Set<string>>(); // `start end` of each line shown
	for (const l of lines) {
		if (!times.has(l.style)) times.set(l.style, new Set());
		times.get(l.style)!.add(`${l.start} ${l.end}`);
	}
	const [t0, t1] = span(lines);
	const named = [...times.keys()].filter((s) => (s.match(NAME_WORDS) ?? []).some((w) => ['OP', 'ED', 'op', 'ed'].includes(w) || SONG_WORDS.has(w.toLowerCase())));
	const twinned = [...times].filter(([s, shown]) => shown.size >= 3 && bins([...shown].map((k) => +k.split(' ')[0]), t0, t1) < 5
		&& [...times].some(([other, also]) => other !== s && [...shown].every((k) => also.has(k)))).map(([s]) => s);
	const captions = new Set(twinned.filter((s) => {
		if (named.includes(s)) return false;
		const texts = lines.flatMap((l) => (l.style === s && plain(l.text) ? [plain(l.text)] : []));
		return texts.filter(onScreen).length > texts.length / 2;
	}));
	return { songs: new Set([...named, ...twinned.filter((s) => !captions.has(s))]), captions };
}

/** ingest.sign_styles: [signs (songs and captions among them), typeset dialogue]. `otherStarts`: the other side's line
 * starts, ms, sorted. */
export function signStyles(lines: Line[], otherStarts: number[], height: number): [Set<string>, Set<string>] {
	const count = new Map<string, number>(), placed = new Map<string, number>();
	for (const l of lines) {
		count.set(l.style, (count.get(l.style) ?? 0) + 1);
		if (TYPESET.test(l.text)) placed.set(l.style, (placed.get(l.style) ?? 0) + 1);
	}
	const { songs: sung, captions } = songStyles(lines), songs = new Set([...sung, ...captions]);
	const styles = [...count].filter(([s, n]) => (placed.get(s) ?? 0) > n / 2 && !songs.has(s)).map(([s]) => s);
	if (!styles.length) return [songs, new Set()];
	const [t0, t1] = span(lines);
	const matched = (t: number) => {
		let lo = 0, hi = otherStarts.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (otherStarts[mid] < t - 100) lo = mid + 1;
			else hi = mid;
		}
		return lo < otherStarts.length && otherStarts[lo] <= t + 100;
	};
	const dialogue = (style: string) => {
		const shown = new Map<string, { start: number; y: number | null }>(); // by start and end: its first piece's y
		for (const l of lines) {
			const key = `${l.start}-${l.end}`;
			if (l.style !== style || shown.has(key)) continue;
			const m = l.text.match(PLACED);
			shown.set(key, { start: l.start, y: m ? parseFloat(m[2]) : null });
		}
		if (shown.size < 3) return false;
		if (bins([...shown.values()].map(({ start }) => start), t0, t1) < 5) return false;
		const ys = [...shown.values()].flatMap(({ y }) => (y === null ? [] : [y])).sort((a, b) => a - b);
		const onBaseline = ys.length > 0 && ys.filter((y) => Math.abs(y - ys[ys.length >> 1]) <= height).length >= 0.8 * shown.size;
		return onBaseline || [...shown.values()].filter(({ start }) => matched(start)).length >= shown.size / 2;
	};
	const typeset = new Set(styles.filter(dialogue));
	return [new Set([...styles.filter((s) => !typeset.has(s)), ...songs]), typeset];
}

/** What as_srt will make of a subtitle file, given the other side's subtitles, if any, whose timings tell typeset
 * dialogue from signs. */
export function analyseSubtitles(text: string, other?: string): SubAnalysis {
	const { lines, styles: declared, height } = read(text);
	const otherStarts = other === undefined ? [] : read(other).lines.map((l) => l.start).sort((a, b) => a - b);
	const ruby = rubyStyles(lines, declared);
	const kept = lines.filter((l) => !ruby.has(l.style));
	const [signs, typeset] = signStyles(kept, otherStarts, height);
	const styles = new Map<string, StyleCount>();
	for (const l of lines) {
		const role: StyleRole = ruby.has(l.style) ? 'furigana' : signs.has(l.style) ? 'sign' : typeset.has(l.style) ? 'typeset' : 'dialogue';
		const s = styles.get(l.style);
		if (s) s.lines++;
		else styles.set(l.style, { name: l.style, role, lines: 1 });
	}
	// Dialogue: each line of a plain style, each group of a typeset style's pieces shown at the same times.
	const shown = new Map<string, { start: number; end: number; text: boolean }>();
	let chars = 0;
	kept.forEach((l, i) => {
		if (signs.has(l.style)) return;
		const key = typeset.has(l.style) ? `${l.style}\n${l.start}\n${l.end}` : `${i}`;
		const had = shown.get(key), text = plain(l.text);
		shown.set(key, { start: l.start, end: l.end, text: !!had?.text || text !== '' });
		chars += [...text].length;
	});
	for (const key of shown.keys()) {
		const style = styles.get(key.split('\n')[0]);
		if (style?.role === 'typeset') style.joined = (style.joined ?? 0) + 1;
	}
	const dialogue = [...shown.values()].filter((l) => l.text);
	const [start, end] = dialogue.length ? span(dialogue) : [0, 0];
	return {
		lines: lines.length,
		dialogue: dialogue.length,
		chars,
		start,
		end,
		times: dialogue.map(({ start, end }) => ({ start, end })),
		styles: [...styles.values()]
	};
}
