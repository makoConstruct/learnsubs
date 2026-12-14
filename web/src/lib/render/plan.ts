/** Port of learnsubs/render.py's timing and layout: activations, influence sharpening, line breaks, stacking.
 * Instead of writing ASS events, it produces blocks that the browser draws over the video every frame. */
import type { Theme, Unit, Word } from './learnsub';
import { trJoiner } from '../languages';
import { cols } from './width';
import { EM, RUBY_PAD_EM, rubyOverhang, rubySegments, width } from './furigana';
import { sets } from './sets';

export type Act = (t: number) => number;

export interface Block {
	unit: Unit;
	/** sharpened influence, or null when the translated words are shown plainly */
	sharp: number[][] | null;
	srcAct: Act[];
	trAct: Act[];
	/** each src word's set and each translated word's set (sets.ts), -1 for a word in none; all -1 for a unit shown
	 * plainly. A block made still (`still`) keeps its unit's numbers and is drawn plainly all the same. */
	srcSet: number[];
	trSet: number[];
	trLines: number[][];
	/** between translated words: '' for languages written without spaces */
	trJoiner: string;
	srcLines: number[][];
	/** the `above` aid drawn over the src words (theme show_above; furigana.ts places kana over kanji) */
	ruby: boolean;
	/** the src words shown with their readings in place (theme show_above with reading_inline: stress or vowel marks) */
	inline: boolean;
	/** the src words again, romanized (theme show_below), under the src line */
	belowLines: number[][];
	/** the src words' glosses drawn under them (theme show_gloss, where any src word has one) */
	gloss: boolean;
	/** a gloss's idiom line (Unit `idiom`), drawn under the translation at the readings' size where the theme plans it
	 * (show_idiom: Advanced view): its words' activity by their own influence on the spoken words, each word's set the
	 * set of the spoken word its own set links it to (srcSet), so it takes that word's colour; its lines by word index */
	idiom?: { sharp: number[][] | null; act: Act[]; set: number[]; lines: number[][] };
	height: number;
	core: [number, number];
	t0: number;
	t1: number;
	slot: number;
	margin: number;
}

// ---------- curves ----------

export function activity(t: number, s: number | null | undefined, e: number | null | undefined, th: Theme) {
	if (s == null || e == null) return 0;
	const a = th.attack, r = th.release;
	if (t <= s - a || t >= e + r) return 0;
	if (t < s) return (t - (s - a)) / a;
	if (t <= e) return 1;
	return 1 - (t - e) / r;
}

export const ease = (x: number, th: Theme) => 1 - (1 - x) ** th.ease_power;

const alike = (a: string, b: string) =>
	a === b || (Math.min(a.length, b.length) >= 2 && (a.startsWith(b) || b.startsWith(a)));
const argmax = (xs: number[]) => xs.reduce((best, x, i) => (x > xs[best] ? i : best), 0);

/** When a translated word repeats and its best src sources look alike, pair the occurrences up in order and damp
 * the other pairings (see render.py). */
export function orderRepeats(infl: number[][], trCores: string[], srcCores: string[], th: Theme) {
	const damp = th.repeat_damp, tau = 0.5;
	const out = infl.map((r) => r.slice());
	const groups = new Map<string, number[]>();
	trCores.forEach((w, i) => {
		const k = w.toLowerCase();
		groups.set(k, [...(groups.get(k) ?? []), i]);
	});
	for (const rows of groups.values()) {
		if (rows.length < 2) continue;
		const best = new Set(rows.filter((i) => Math.max(...infl[i]) >= tau).map((i) => srcCores[argmax(infl[i])]));
		const cols = srcCores.flatMap((w, j) => ([...best].some((b) => alike(w, b)) ? [j] : []));
		if (cols.length < 2) continue;
		const keep = new Set<string>();
		rows.forEach((i, k) => keep.add(`${i},${cols[pyRound((k * (cols.length - 1)) / (rows.length - 1))]}`));
		cols.forEach((j, k) => keep.add(`${rows[pyRound((k * (rows.length - 1)) / (cols.length - 1))]},${j}`));
		for (const i of rows) for (const j of cols) if (!keep.has(`${i},${j}`)) out[i][j] *= damp;
	}
	return out;
}

/** Python's round(): halves go to the even neighbour. */
export function pyRound(x: number) {
	const f = Math.floor(x), d = x - f;
	return d > 0.5 || (d === 0.5 && f % 2 === 1) ? f + 1 : f;
}

/** Row/column competition, then drop faint links (see render.py). */
export function sharpen(infl: number[][], th: Theme) {
	const g = th.competition;
	const rmax = infl.map((r) => Math.max(...r) || 1);
	const cmax = infl[0].map((_, j) => Math.max(...infl.map((r) => r[j])) || 1);
	return infl.map((r, i) =>
		r.map((x, j) => {
			const y = g ? x * ((x / rmax[i]) * (x / cmax[j])) ** (g / 2) : x;
			return y >= th.min_influence ? y : 0;
		})
	);
}

// ---------- line breaking ----------

/** Split word indices into balanced lines of roughly equal width, each about <= maxCols (width.ts cols). */
export function breakLines(lengths: number[], maxCols: number) {
	const total = lengths.reduce((a, b) => a + b, 0);
	const n = Math.max(1, Math.ceil(total / maxCols));
	const lines: number[][] = [];
	let cur: number[] = [], acc = 0;
	lengths.forEach((ln, k) => {
		if (cur.length && lines.length < n - 1 && acc + ln / 2 > (total / n) * (lines.length + 1)) {
			lines.push(cur);
			cur = [];
		}
		cur.push(k);
		acc += ln;
	});
	lines.push(cur);
	return lines;
}

/** Translated words as their cues' own lines (a word with `br` starts one, so each cue does too), each balanced into more
 * if too long. */
export function breakTr(tr: Word[], maxCols: number, joiner = ' ') {
	const lines: number[][] = [];
	let start = 0;
	for (let k = 1; k <= tr.length; k++) {
		if (k === tr.length || tr[k].br) {
			const seg = tr.slice(start, k).map((w) => cols(w.surface) + cols(joiner));
			for (const line of breakLines(seg, maxCols)) lines.push(line.map((i) => start + i));
			start = k;
		}
	}
	return lines;
}

// ---------- units -> blocks ----------

const LATIN_PUNCT: Record<string, string> = {
	'。': '.', '、': ',', '・': ' ', '「': '"', '」': '"', '『': '"', '』': '"', '〜': '~', '～': '~',
	'،': ',', '؛': ';', '؟': '?', '۔': '.', '।': '.', '॥': '.'
};
/** A src word as displayed in the romanized line (its `below` aid in place of its core), with Japanese, Arabic-script
 * and Devanagari punctuation as Latin. */
export const belowText = (w: Word) =>
	(w.below ? w.surface.replace(w.core, w.below) : w.surface)
		.replace(/[。、・「」『』〜～،؛؟۔।॥]/g, (c) => LATIN_PUNCT[c])
		.normalize('NFKC')
		.trim();
/** A src word as displayed with its reading in place of its core (Russian stress marks, Arabic harakat, …). */
export const inlineText = (w: Word) => (w.above && w.core ? w.surface.replace(w.core, w.above) : w.surface).trim();

/** A src word's width in columns with its readings over it: a reading wider than the characters it is over takes room
 * on both sides of them (furigana.ts rubyOverhang). A column is half an em of the src size. */
const rubyCols = (w: Word, th: Theme) =>
	cols(w.surface) + rubySegments(w).reduce((a, s) => a + 2 * rubyOverhang(s, th.src_size, th.above_size), 0) / (EM * th.src_size / 2);

/** A gloss wraps within this many ems of its size: Subtitles.svelte draws it so, and planUnit counts it so. */
export const GLOSS_MAX_EM = 10;
/** A src word's gloss's width in columns, padded as a reading is, at most GLOSS_MAX_EM; 0 for a word without. */
const glossCols = (w: Word, th: Theme) =>
	w.gloss ? (Math.min(width(w.gloss, th.above_size), GLOSS_MAX_EM * EM * th.above_size) + 2 * RUBY_PAD_EM * EM * th.above_size) / (EM * th.src_size / 2) : 0;
/** How many lines a gloss takes, wrapped within GLOSS_MAX_EM as a browser wraps it: at its spaces and after its hyphens,
 * each line taking what fits, and a piece wider than that broken anywhere. 0 for a word without. */
function glossRows(w: Word, th: Theme) {
	if (!w.gloss) return 0;
	const size = th.above_size, most = GLOSS_MAX_EM * EM * size, space = width(' ', size);
	let rows = 0, at = most; // how far the last line is filled
	for (const word of w.gloss.trim().split(/\s+/))
		word.split(/(?<=-)/).forEach((piece, k) => {
			const x = width(piece, size), gap = k ? 0 : space;
			if (at + gap + x <= most) at += gap + x;
			else {
				const n = Math.max(1, Math.ceil(x / most));
				rows += n;
				at = x - (n - 1) * most;
			}
		});
	return rows;
}

/** A unit's idiom line as planUnit draws it (Block `idiom`): lit as translated words are, by its own sharpened influence;
 * each word coloured as the spoken word its own set begins with (`srcSet`, the unit's sets), or, where that word is in
 * none of the unit's sets, a colour after theirs, one a spoken word; broken into lines as wide as the translation's at
 * the readings' size. */
function planIdiom(u: Unit, idiom: NonNullable<Unit['idiom']>, srcSet: number[], th: Theme, joiner: string): NonNullable<Block['idiom']> {
	const src = u.src_words, words = idiom.words;
	const sharp = idiom.influence?.length && src.length
		? sharpen(orderRepeats(idiom.influence, words.map((w) => w.core || w.surface), src.map((w) => w.core), th), th) : null;
	const act = words.map((_, i) => sharp
		? (t: number) => ease(Math.max(0, ...sharp[i].map((x, j) => x * activity(t, src[j].start, src[j].end, th))), th)
		: () => 1);
	const own = sets({ ...u, tr_words: words, influence: idiom.influence, groups: idiom.groups }, sharp);
	const after = Math.max(-1, ...srcSet) + 1, fresh = new Map<number, number>();
	const first = (n: number) => own.src.indexOf(n);
	const set = own.tr.map((n) => {
		if (n < 0) return -1;
		const j = first(n);
		if (srcSet[j] >= 0) return srcSet[j];
		if (!fresh.has(j)) fresh.set(j, after + fresh.size);
		return fresh.get(j)!;
	});
	return { sharp, act, set, lines: breakTr(words, Math.round(th.max_tr_cols * th.tr_size / th.above_size), joiner) };
}

/** `trLang`: the translation's language, which decides how its words are joined. */
export function planUnit(u: Unit, th: Theme, trLang = ''): Omit<Block, 'slot' | 'margin'> | null {
	const src = u.src_words, tr = u.tr_words;
	const showSrc = th.show_src && src.length > 0;
	const above = showSrc && th.show_above && src.some((w) => w.above);
	const ruby = above && !th.reading_inline, inline = above && !!th.reading_inline, showBelow = th.show_below && src.some((w) => w.below);
	const gloss = showSrc && !!th.show_gloss && src.some((w) => w.gloss);
	if (!tr.length && !showSrc && !showBelow) return null;
	const spoken = src.filter((w) => w.start != null).map((w) => [w.start!, w.end!]);
	const core0 = spoken.length ? Math.min(...spoken.map(([s]) => s - th.attack)) : u.start;
	const core1 = spoken.length ? Math.max(...spoken.map(([, e]) => e + th.release)) : u.end;

	let sharp: number[][] | null = null;
	if (u.influence?.length) {
		const ordered = orderRepeats(u.influence, tr.map((w) => w.core || w.surface), src.map((w) => w.core), th);
		sharp = sharpen(ordered, th);
	}
	const srcAct = src.map((w) => (t: number) => ease(activity(t, w.start, w.end, th), th));
	const linked = u.influence != null && src.length > 0;
	const trAct = tr.map((_, i) =>
		linked && sharp
			? (t: number) => ease(Math.max(0, ...sharp![i].map((x, j) => x * activity(t, src[j].start, src[j].end, th))), th)
			: () => (linked ? 0 : 1) // no src words to link to: shown plainly
	);

	const joiner = trJoiner(trLang);
	// show_tr false: the translation gets no lines (nor its idiom line), and only the spoken words are drawn
	const showTr = th.show_tr !== false;
	const trLines = showTr && tr.length ? breakTr(tr, th.max_tr_cols, joiner) : [];
	const srcCols = (w: Word) => (ruby ? rubyCols(w, th) : cols(w.surface));
	const srcLines = showSrc ? breakLines(src.map((w) => (gloss ? Math.max(srcCols(w), glossCols(w, th)) : srcCols(w))), th.max_src_cols) : [];
	// the romanized line is Latin, so it breaks like a spaced translation
	const belowLines = showBelow ? breakLines(src.map((w) => cols(belowText(w)) + 1), th.max_below_cols ?? th.max_tr_cols) : [];
	let height = trLines.length * th.tr_size * th.line_height;
	if (srcLines.length + belowLines.length) height += th.src_gap + (srcLines.length + belowLines.length) * th.src_size * th.line_height;
	if (ruby) height += srcLines.length * th.above_size * th.line_height;
	if (gloss) for (const line of srcLines) height += Math.max(...line.map((k) => glossRows(src[k], th))) * th.above_size * th.line_height;
	const shown = linked ? sharp : null, set = sets(u, shown);
	const idiom = showTr && th.show_idiom && u.idiom ? planIdiom(u, u.idiom, set.src, th, joiner) : undefined;
	if (idiom) height += th.src_gap + idiom.lines.length * th.above_size * th.line_height;
	return {
		unit: u, sharp: shown, srcAct, trAct, srcSet: set.src, trSet: set.tr, trLines, trJoiner: joiner, srcLines, ruby, inline, belowLines, gloss,
		...(idiom && { idiom }), height, core: [core0, core1],
		t0: Math.min(u.start, core0 - th.lead_in),
		t1: Math.max(u.end, core1 + th.lead_out)
	};
}

/** Trim lead-in/out padding against neighbours, then stack blocks that still overlap in time. */
export function layout(planned: Omit<Block, 'slot' | 'margin'>[], th: Theme): Block[] {
	const blocks = planned.map((b) => ({ ...b, slot: 0, margin: 0 })).sort((a, b) => a.t0 - b.t0);
	for (let k = 0; k + 1 < blocks.length; k++) {
		const a = blocks[k], b = blocks[k + 1];
		if (a.t1 > b.t0) {
			const overlap = a.core[1] - b.core[0];
			if (overlap < th.max_overlap_cut) {
				const cut = overlap <= 0 ? Math.max(a.core[1], b.core[0] - th.lead_in) : (a.core[1] + b.core[0]) / 2;
				a.t1 = b.t0 = Math.max(cut, a.t0 + 0.1);
			}
		}
	}
	const placed: Block[] = [];
	for (const b of blocks) {
		b.t0 = Math.max(b.t0, 0);
		const live = placed.filter((p) => p.t1 > b.t0 + 0.01);
		const taken = new Set(live.map((p) => p.slot));
		b.slot = 0;
		while (taken.has(b.slot)) b.slot++;
		b.margin = Math.max(th.margin_bottom, ...live.filter((p) => p.slot < b.slot).map((p) => p.margin + p.height + th.stack_gap));
		placed.push(b);
	}
	return blocks;
}

export function plan(units: Unit[], th: Theme, trLang = ''): Block[] {
	return layout(units.map((u) => planUnit(u, th, trLang)).filter((b) => b !== null), th);
}

/** The blocks with no time between them where nothing is shown, on a clip `length` s long (the front page's preview,
 * Demo.svelte, and its render): each lasts until the next starts, the last until the clip's end and the first from its
 * start, so on a loop too one line follows another at once. */
export function gapless(blocks: Block[], length: number): Block[] {
	return blocks.map((b, k) => ({ ...b, t0: k ? b.t0 : 0, t1: k + 1 < blocks.length ? Math.max(b.t1, blocks[k + 1].t0) : length }));
}

/** Blocks on screen at time t, by start time. Blocks are sorted by t0 and are at most a few seconds long. */
export function visible(blocks: Block[], t: number) {
	let lo = 0, hi = blocks.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (blocks[mid].t0 <= t) lo = mid + 1;
		else hi = mid;
	}
	const out: Block[] = [];
	for (let k = lo - 1; k >= 0 && t - blocks[k].t0 < 120; k--) if (t < blocks[k].t1) out.push(blocks[k]);
	return out.reverse();
}

/** The theme for a translation shown alone: no src line and no reading aids. */
export const translationOnly = (th: Theme): Theme => ({ ...th, show_src: false, show_above: false, show_below: false });
/** `b` with its translated words shown plainly and still: fully lit, as words with nothing to link to are. */
export const still = (b: Block): Block => ({ ...b, sharp: null, trAct: b.trAct.map(() => () => 1) });
