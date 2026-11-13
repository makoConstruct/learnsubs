/** Furigana: a Japanese word's kana reading placed over its kanji only (行って: い over 行), from the readings in the
 * archive's sealed copy (learnsubs/timings.py "read"). The overlay draws it as HTML ruby; ASS has no ruby, so ass.ts
 * places each reading itself, from the glyph widths of the theme's font. */
import type { Word } from './learnsub';

export interface Seg {
	text: string;
	ruby?: string;
}

const KANA = /[ぁ-ゖゝゞァ-ヺヽヾー]/;
const hira = (s: string) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The word as displayed (surface, trimmed), cut into runs with their readings: kana runs carry none, and each run of
 * kanji (or digits, letters) takes the part of the reading between its kana neighbours. Readings that don't fit
 * the spelling go over the whole word. */
export function rubySegments(w: Word): Seg[] {
	const text = w.surface.trim();
	const at = w.core ? text.indexOf(w.core) : -1;
	if (!w.above || at < 0 || hira(w.core) === w.above) return [{ text }];
	const runs = w.core.match(/[ぁ-ゖゝゞァ-ヺヽヾー]+|[^ぁ-ゖゝゞァ-ヺヽヾー]+/g)!;
	const m = w.above.match(new RegExp('^' + runs.map((r) => (KANA.test(r[0]) ? esc(hira(r)) : '(.+?)')).join('') + '$'));
	let g = 1;
	const core: Seg[] = m ? runs.map((r) => (KANA.test(r[0]) ? { text: r } : { text: r, ruby: m[g++] })) : [{ text: w.core, ruby: w.above }];
	const out = [{ text: text.slice(0, at) }, ...core, { text: text.slice(at + w.core.length) }];
	return out.filter((s) => s.text);
}

// ---------- widths, for placing readings in .ass files ----------

/** Advance widths (per 1000 em) in Noto Sans CJK JP Regular of the characters that aren't 1 em wide, as runs of
 * consecutive code points, "start:w,w,...". Written from the font with fontTools; everything else is 1 em. */
const TABLE = '20:224,323,474,555,555,921,680,278,338,338,467,555,278,347,278,392,555,555,555,555,555,555,555,555,555,555,278,278,555,555,555,474,946,608,657,638,688,589,552,689,728,293,535,646,543,812,723,742,633,742,635,596,599,721,575,878,573,531,603,338,392,338,555,559,606,563,618,510,620,554,325,564,607,275,275,552,284,926,610,606,620,620,388,468,377,607,521,802,498,521,475,338,270,338,555;a0:224,323,555,555,555,555,270;a8:606,832,386,479,555,347,473,606,370;b2:411,411,606,628;b7:561,606,411,407,479,873,903,889,474,608,608,608,608,608,608,918,638,589,589,589,589,293,293,293,293,712,723,742,742,742,742,742;d8:742,721,721,721,721,531,652,643,563,563,563,563,563,563,877,510,554,554,554,554,275,275,275,275,608,610,606,606,606,606,606;f8:606,607,607,607,607,521,620,521,608,563,608,563;110:712,620,589,554;11a:589,554;128:293,275,293,275;143:723,610;147:723,610;14c:742,606,742,606;152:947,937;168:721,607,721,607,721,607;192:555;1a0:742,606;1af:736,607;1cd:608,563,293,275,742,606,721,607,721,607,721,607,721,607,721,607;1f8:723,610;2002:500;2011:347,536,536,894;2018:278,278,278;201c:474,474,474;2022:340;2032:278,474;2039:302,302;203c:613;2047:910,758,758;ff61:500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500,500';
const WIDTHS = new Map<number, number>();
for (const run of TABLE.split(';')) {
	const [start, ws] = run.split(':');
	ws.split(',').forEach((x, k) => WIDTHS.set(parseInt(start, 16) + k, +x));
}

/** ASS font sizes cover ascender + descender (1.448 em for Noto Sans CJK), so an em is size / 1.448 script px. */
export const EM = 1 / 1.448;

/** Width in script px of `s` at ASS font size `size`. */
export const width = (s: string, size: number) =>
	[...s].reduce((a, c) => a + (WIDTHS.get(c.codePointAt(0)!) ?? 1000), 0) * EM * size / 1000;

/** A reading keeps this far, in ems of its own size, from the readings beside it: half of the gap between two. */
export const RUBY_PAD_EM = 0.2;

/** How far, in script px, a run's reading reaches past the run on each side. A reading wider than its run is centred over
 * it and the run keeps its characters together, so the line makes this much room on both sides of the run: the player's
 * ruby boxes do, plan.ts counts it in the line's width and ass.ts spaces the line by it. */
export const rubyOverhang = (s: Seg, size: number, aboveSize: number) =>
	s.ruby ? Math.max(0, (width(s.ruby, aboveSize) + 2 * RUBY_PAD_EM * EM * aboveSize - width(s.text, size)) / 2) : 0;
