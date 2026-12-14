/** Port of learnsubs/render.py's ASS writer: the learnsub as an animated .ass file the viewer can save and play in
 * mpv or VLC beside their video. Built in the browser from the opened learnsub, never stored. */
import type { Theme, Word } from './learnsub';
import { inlineText, pyRound, belowText, type Act, type Block } from './plan';
import { isRtl, scriptFont } from '../languages';
import { rubyOverhang, rubySegments, width } from './furigana';

// ---------- ASS helpers ----------

function assTime(t: number) {
	const cs = pyRound(Math.max(0, t) * 100);
	const p2 = (n: number) => String(n).padStart(2, '0');
	return `${Math.floor(cs / 360000)}:${p2(Math.floor(cs / 6000) % 60)}:${p2(Math.floor(cs / 100) % 60)}.${p2(cs % 100)}`;
}

const rgb = (hex: string) => [0, 2, 4].map((k) => parseInt(hex.replace('#', '').slice(k, k + 2), 16));
const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
const assColor = ([r, g, b]: number[]) => `&H${[b, g, r].map((c) => hex2(pyRound(c))).join('')}&`;
const assAlpha = (opacity: number) => `&H${hex2(pyRound((1 - Math.max(0, Math.min(1, opacity))) * 255))}&`;
const escape = (text: string) => text.replace(/\{/g, '(').replace(/\}/g, ')').replace(/\\/g, '/');
/** Python's str() of a float: 1.0 stays "1.0". */
const pyFloat = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

/** Maps an activation in [0,1] to override tags for the two layers (render.py's Look). */
function look(th: Theme) {
	const idle = rgb(th.idle_color), active = rgb(th.active_color);
	const opacity = (a: number) => th.idle_opacity + (th.active_opacity - th.idle_opacity) * a;
	return {
		outline: (a: number) => {
			const op = opacity(a);
			return `\\1a&HFF&\\bord${(th.outline + th.thicken * a).toFixed(2)}\\3a${assAlpha(op)}\\4a${assAlpha(op * 0.5)}`;
		},
		fill: (a: number) => {
			const col = assColor(idle.map((i, k) => i + (active[k] - i) * a));
			const op = assAlpha(opacity(a));
			return `\\shad0\\bord${(th.thicken * a).toFixed(2)}\\1c${col}\\3c${col}\\1a${op}\\3a${op}`;
		}
	};
}
type Tags = (a: number) => string;

/** Override block that animates `tags(activation)` along the piecewise-linear activation curve. */
function animated(text: string, act: Act, keys: number[], t0: number, tags: Tags) {
	const out = [tags(act(t0))];
	let prevT = t0, prevA = act(t0);
	for (const t of keys) {
		const a = act(t);
		if (Math.abs(a - prevA) > 0.01) out.push(`\\t(${pyRound((prevT - t0) * 1000)},${pyRound((t - t0) * 1000)},${tags(a)})`);
		prevT = t;
		prevA = a;
	}
	return '{' + out.join('') + '}' + escape(text);
}

function blockEvents(b: Block, th: Theme, wordGap: string, offset: number) {
	const { unit: u, t1 } = b;
	if (t1 <= offset) return [];
	// Evaluate clipped cues at the video's start so word animations stay in sync too.
	const t0 = Math.max(b.t0, offset);
	const src = u.src_words, tr = u.tr_words;
	const spoken = src.filter((w) => w.start != null);
	const keys = [...new Set(spoken.flatMap((w) => [w.start! - th.attack, w.start!, w.end!, w.end! + th.release]))]
		.sort((x, y) => x - y)
		.filter((k) => t0 < k && k <= t1);
	const runs = (words: Word[], lines: number[][], act: Act[], sep: string, tags: Tags, text = (w: Word) => w.surface.trim()) =>
		lines.map((line) => line.map((k) => animated(text(words[k]), act[k], keys, t0, tags)).join(sep)).join('\\N');

	const events: [number, string, number, string][] = [];
	const margin = pyRound(b.margin);
	if (b.trLines.length) {
		// no src words to link to: shown plainly
		const lk = look(b.sharp ? th : { ...th, active_opacity: th.tr_only_opacity });
		events.push([0, 'TR', margin, runs(tr, b.trLines, b.trAct, b.trJoiner, lk.outline, trText(b))], [1, 'TR', margin, runs(tr, b.trLines, b.trAct, b.trJoiner, lk.fill, trText(b))]);
	}
	// From the translation lines up: the romanized line, then the src words as written.
	const lk = look(th);
	let sm = margin + pyRound(b.trLines.length * th.tr_size * th.line_height + th.src_gap);
	const both = (lines: number[][], sep: string, text?: (w: Word) => string) =>
		events.push([0, 'SRC', sm, runs(src, lines, b.srcAct, sep, lk.outline, text)], [1, 'SRC', sm, runs(src, lines, b.srcAct, sep, lk.fill, text)]);
	if (b.belowLines.length) {
		both(b.belowLines, ' ', belowText);
		sm += pyRound(b.belowLines.length * th.src_size * th.line_height);
	}
	if (!b.ruby) {
		if (b.srcLines.length) both(b.srcLines, wordGap, b.inline ? inlineText : undefined);
	} else {
		// One event per line, from the bottom, laid out as the player draws it, with each reading placed over its run
		// (furigana.ts): a run keeps its characters together under a reading wider than it is, and the room the reading
		// takes on both sides is a space scaled to it.
		const r = th.above_size / th.src_size;
		const rk = look({ ...th, outline: th.outline * r, thicken: th.thicken * r });
		const space = width(' ', th.src_size);
		const spacer = (px: number) => (px > 0 ? `{\\fscx${+(px / space * 100).toFixed(1)}} {\\fscx100}` : '');
		for (const line of b.srcLines.toReversed()) {
			const segs = line.flatMap((k, n) => rubySegments(src[k]).map((s, m) =>
				({ ...s, k, first: m === 0, gap: m === 0 && n > 0 ? RUBY_GAP_EM * space : 0, w: width(escape(s.text), th.src_size), over: rubyOverhang(s, th.src_size, th.above_size) })));
			// The space before each run: the word gap, and what its reading and the one before it reach past their runs.
			const before = segs.map((s, i) => (i ? s.gap + s.over + segs[i - 1].over : 0));
			const text = (tags: Tags) => segs.map((s, i) => spacer(before[i]) + (s.first ? animated(s.text, b.srcAct[s.k], keys, t0, tags) : escape(s.text))).join('');
			events.push([0, 'SRC', sm, text(lk.outline)], [1, 'SRC', sm, text(lk.fill)]);
			let x = 640 - segs.reduce((a, s, i) => a + s.w + before[i], 0) / 2;
			// Bottom of the reading's box, so its kana sit just over the kanji (Noto Sans CJK: baseline 0.2 of the size
			// up from the box's bottom, kanji 0.57 above it).
			const y = 720 - sm - 0.77 * th.src_size + 0.15 * th.above_size - 3;
			segs.forEach((s, i) => {
				x += before[i];
				if (s.ruby) {
					const at = `{\\an2\\pos(${(x + s.w / 2).toFixed(1)},${y.toFixed(1)})\\fs${th.above_size}}`;
					events.push([0, 'SRC', 0, at + animated(s.ruby, b.srcAct[s.k], keys, t0, rk.outline)],
						[1, 'SRC', 0, at + animated(s.ruby, b.srcAct[s.k], keys, t0, rk.fill)]);
				}
				x += s.w;
			});
			sm += pyRound((th.src_size + th.above_size) * th.line_height);
		}
	}
	return events.map(([layer, style, mv, text]) => `Dialogue: ${layer},${assTime(t0 - offset)},${assTime(t1 - offset)},${style},,0,0,${mv},,${text}`);
}

/** A translated word as drawn: words joined without spaces keep a space they end with (between Thai clauses). */
export const trText = (b: Pick<Block, 'trJoiner'>) => (w: Word) => (b.trJoiner ? w.surface.trim() : w.surface.trimStart());

/** The script each side's text is written in, where it isn't its language's own (han-script.ts). */
export type Scripts = { src?: string | null; tr?: string | null };

/** Each style is in its side's language: the font for its script (scriptFont), and for right-to-left languages Encoding -1,
 * which has libass take each line's base direction from its text (it is left to right otherwise). */
function header(th: Theme, lang: string, trLang: string, scripts: Scripts) {
	const oc = assColor(rgb(th.outline_color)).replace(/&$/, '');
	const style = (name: string, size: number, lang: string, script?: string | null) =>
		`Style: ${name},${scriptFont(th.font, lang, script)},${size},&H00FFFFFF,&H00FFFFFF,${oc},&H80000000,0,0,0,0,100,100,0,0,1,${pyFloat(th.outline)},${pyFloat(th.shadow)},2,40,40,0,${isRtl(lang) ? -1 : 1}`;
	return `[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${style('SRC', th.src_size, lang, scripts.src)}
${style('TR', th.tr_size, trLang, scripts.tr)}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
}

/** The word gap on lines with furigana, in spaces: a narrowed space, since the font has no hair space and the readings
 * are placed from its glyph widths. */
const RUBY_GAP_EM = 0.45;

/** Spoken-language word gap when the theme leaves it to the language (langs/*.py): a hair space for Japanese. */
export const langWordGap = (lang: string) => (lang === 'ja' ? ' ' : ' ');

/** The .ass file for blocks planned with `th`, spoken in `lang` and translated into `trLang`, each side written in
 * `scripts` where given. Like the player, subtitleTime = mediaTime + offset. */
export function toAss(blocks: Block[], th: Theme, lang: string, offset = 0, trLang = 'en', scripts: Scripts = {}) {
	const gap = th.src_word_gap ?? langWordGap(lang);
	return header(th, lang, trLang, scripts) + blocks.flatMap((b) => blockEvents(b, th, gap, offset)).join('\n') + '\n';
}
