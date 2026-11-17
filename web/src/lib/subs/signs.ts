/** Film signs: the text in the picture a typeset subtitle track translates (shop signs, phone screens, newscast captions,
 * episode titles), reduced to text and timing when a job's inputs are read, to be stored with the learnsub. Which styles
 * are signs is ingest.sign_only_styles' decision (tests/sign_style_cases.json holds styles both give); of where the file
 * placed a sign only the order signs shown together are read in is kept. */

import { isTranslationLanguage, normalizeLanguage } from '../languages';
import { analyseSubtitles, isAss, PLACED, readAss, rowHeight, rubyStyles, signStyles, songStyles, type AssLine, type AssStyle } from './analyse';

export type Sign = [number, number, string]; // ms, ms, text: as v3's Cue
/** Whose timeline a set of signs is on: the file whose audio was extracted, or the subtitle input they came from. */
export type SignsFrom = 'audio' | 'src_subs' | 'tr_subs';
/** The `signs` job input: one set per language. */
export type SignsInput = Record<string, { from: SignsFrom; signs: Sign[] }>;

/** The bound on a `signs` upload. */
export const SIGNS_BYTES = 2 * 2 ** 20;
const MERGE_GAP = 100; // ms: the same text again within it is one sign (motion-tracked signs are written once a frame)
const TOGETHER = 100; // ms: signs starting within it of a group's first start together (typesetters stagger them a frame or two)
const MAX_SIGNS = 2000, MAX_BYTES = 200 * 2 ** 10; // a set past either (JSON text) is a pathological track: dropped whole

/** ingest.sign_only_styles: the styles of a track's signs, captions among them, not songs or furigana. `otherStarts`:
 * another track's line starts, ms, sorted, which tell typeset dialogue from signs. */
export function signStylesOf(text: string, otherStarts: number[]): Set<string> {
	if (!isAss(text)) return new Set();
	const { lines, styles, playResY } = readAss(text);
	return signOnly(lines, styles, otherStarts, rowHeight(playResY));
}

/** As ingest.as_srt decides: furigana taken out first, then sign_styles' signs less song_styles' songs. */
function signOnly(lines: AssLine[], declared: string[], otherStarts: number[], height: number) {
	const ruby = rubyStyles(lines, declared), kept = lines.filter((l) => !ruby.has(l.style));
	const { songs } = songStyles(kept);
	return new Set([...signStyles(kept, otherStarts, height)[0]].filter((s) => !songs.has(s)));
}

/** A sign's text: pysubs2's plaintext of what isn't drawn (in drawing mode, \p1 or higher, text is drawing commands),
 * each row trimmed, empty rows left out. */
function signText(text: string) {
	let drawing = false, out = '';
	for (const [, tags, run] of text.matchAll(/{([^}]*)}|([^{]+|{)/g)) {
		if (tags === undefined) out += drawing ? '' : run;
		else for (const [, p] of tags.matchAll(/\\p\s*(-?\d+)/g)) drawing = +p > 0;
	}
	return out.replace(/\\h/g, ' ').replace(/\\[nN]/g, '\n').split('\n').map((row) => row.trim()).filter(Boolean).join('\n');
}

/** Where a line sits in the script's frame, [x, y]: its \pos or \move start point, else where its alignment (\an, else
 * its style's) and margins (its own, else its style's) put it. */
function placeOf(l: AssLine, style: AssStyle | undefined, width: number, height: number): [number, number] {
	const at = l.text.match(PLACED);
	if (at) return [parseFloat(at[1]), parseFloat(at[2])];
	const an = Number(l.text.match(/\\an([1-9])/)?.[1] ?? style?.an ?? 2);
	const [left, right, vertical] = l.margins.map((m, i) => m || (style?.margins[i] ?? 0));
	return [an % 3 === 1 ? left : an % 3 === 0 ? width - right : (left + width - right) / 2, an >= 7 ? vertical : an >= 4 ? height / 2 : height - vertical];
}

/** How long any of `spans` is shown, ms. */
function covered(spans: readonly { start: number; end: number }[]) {
	let total = 0, reach = -Infinity;
	for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
		const from = Math.max(start, reach);
		if (end > from) [total, reach] = [total + end - from, end];
	}
	return total;
}

/** The signs of an ASS track, by start, those that start together in reading order; none from SRT or WebVTT.
 * `reference`: the lines of the dialogue the track goes with (the source's, when it is subtitles; else the track's own
 * dialogue). Their starts tell typeset dialogue from signs, and a track whose signs would be more than half its lines or
 * a third of its dialogue time is taken for dialogue and gives none. */
export function signsOf(text: string, reference?: readonly { start: number; end: number }[]): Sign[] {
	if (!isAss(text)) return [];
	const { lines, styles, placing, playResX, playResY } = readAss(text);
	const otherStarts = (reference ?? []).map((r) => r.start).sort((a, b) => a - b);
	const signStyle = signOnly(lines, styles, otherStarts, rowHeight(playResY));
	if (!signStyle.size) return [];
	const resX = Number(playResX), resY = Number(playResY);
	const height = resY > 0 ? resY : resX > 0 ? (resX * 3) / 4 : 288, width = resX > 0 ? resX : (height * 4) / 3;
	// The sign styles' lines with text to read, by start (one ending before it starts is none: the pipeline would refuse
	// the input); the same text again on screen, or within MERGE_GAP, is one sign from its first start to its last end,
	// placed where it was first.
	const read = lines.flatMap((l) => (signStyle.has(l.style) && l.end >= l.start ? [{ l, text: signText(l.text) }] : [])).filter((e) => e.text).sort((a, b) => a.l.start - b.l.start);
	const merged: { start: number; end: number; text: string; at: [number, number] }[] = [], last = new Map<string, (typeof merged)[number]>();
	for (const { l, text } of read) {
		const had = last.get(text);
		if (had && l.start - had.end <= MERGE_GAP) had.end = Math.max(had.end, l.end);
		else {
			const sign = { start: l.start, end: l.end, text, at: placeOf(l, placing.get(l.style), width, height) };
			merged.push(sign);
			last.set(text, sign);
		}
	}
	// Signs that start together (within TOGETHER of the first, and then from its start) are read in rows top to bottom
	// (within 2% of the height of a row's first, one row), each left to right.
	merged.sort((a, b) => a.start - b.start);
	const signs: Sign[] = [];
	for (let i = 0, j = 0; i < merged.length; i = j) {
		for (j = i; j < merged.length && merged[j].start - merged[i].start <= TOGETHER; j++);
		const rows: (typeof merged)[] = [];
		for (const s of merged.slice(i, j).sort((a, b) => a.at[1] - b.at[1] || a.at[0] - b.at[0])) {
			const row = rows.at(-1);
			if (row && s.at[1] - row[0].at[1] <= height * 0.02) row.push(s);
			else rows.push([s]);
		}
		for (const row of rows) for (const s of row.sort((a, b) => a.at[0] - b.at[0])) signs.push([merged[i].start, s.end, s.text]);
	}
	const dialogue = reference?.length ? reference : analyseSubtitles(text).times;
	if (signs.length > dialogue.length / 2 || covered(signs.map(([start, end]) => ({ start, end }))) > covered(dialogue) / 3) return [];
	if (signs.length > MAX_SIGNS || new TextEncoder().encode(JSON.stringify(signs)).length > MAX_BYTES) return [];
	return signs;
}

/** One set of signs per language, keyed by the code translations use (normalizeLanguage: 'eng' and 'en-US' are 'en'),
 * from every track's: the supplied translation's, else the one with the most signs (the first of those). Empty sets,
 * and languages no translation is made in ('und' among them), are left out. */
export function chooseSigns(candidates: readonly { language: string; from: SignsFrom; signs: Sign[] }[]): SignsInput {
	const chosen: SignsInput = {};
	for (const { language, from, signs } of candidates) {
		const code = normalizeLanguage(language), had = chosen[code];
		if (!signs.length || !/^[a-z]{2,3}$/.test(code) || !isTranslationLanguage(code)) continue;
		if (!had || (had.from !== 'tr_subs' && (from === 'tr_subs' || signs.length > had.signs.length))) chosen[code] = { from, signs };
	}
	return chosen;
}
