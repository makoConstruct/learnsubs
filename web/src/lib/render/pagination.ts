/** Display pagination. Word indices, matrices and activation functions always refer to the
 * complete semantic group. A page changes visibility, never the stored subtitle or its matching. */
import type { Theme, Unit } from './learnsub';
import { layout, planUnit, type Block } from './plan';
import registry from '../../../../learnsubs/langs/languages.json' with { type: 'json' };

export interface PageLimits {
	maxSeconds: number;
	/** Height in the renderer's 720-high reference canvas, including readings. */
	maxHeight: number;
	maxLines: number;
	boundary: 'natural' | 'word';
}
export const DEFAULT_LIMITS: PageLimits = { maxSeconds: 7, maxHeight: 180, maxLines: 6, boundary: 'natural' };
export interface DisplayPage {
	groupId: number;
	part: number;
	block: Block;
	sourceWords: number[];
	translationWords: number[];
	ending: string;
	repeatedTranslationWords: number;
	warnings: string[];
}
const indices = (n: number) => Array.from({ length: n }, (_, i) => i);
/** A word that ends a sentence or a clause, in any script, before closing quotes: the marks the pipeline cuts a long
 * transcript line after (languages.json `punctuation`, learnsubs/transcribe.py). */
export const PUNCTUATION = new RegExp(`[${(registry.punctuation.sentence + registry.punctuation.clause)
	.replace(/[\\\]^-]/g, '\\$&')}][\\s”’」』]*$`, 'u');
export const lineCount = (b: Block) => b.trLines.length + b.srcLines.length + b.belowLines.length;
export function validateLimits(limits: PageLimits) {
	for (const key of ['maxSeconds', 'maxHeight', 'maxLines'] as const) {
		if (!Number.isFinite(limits[key]) || limits[key] <= 0) throw new Error(`${key} must be positive and finite.`);
	}
	if (!Number.isInteger(limits.maxLines)) throw new Error('Line target must be a whole number.');
	if (!['natural', 'word'].includes(limits.boundary)) throw new Error('Unknown boundary preference.');
}

/** A page of a group split in pages is shown for at least this long where it can be (lengthen). In the 60 translations of
 * the 17 corpus films' last runs (2026-11-28) 68 pages of split groups were shorter: 18 under 0.6 s, one or two words
 * (0.16-0.28 s) where a translation cue linked to nothing is drawn on every page and leaves room for little else (Te Karere
 * unit 105, Link Click S01E03's chant), and tails of 0.4-1.0 s that the 7 s limit left or that layout cut where the next
 * group starts, carrying a clause of English ("were unwilling to listen." for 0.64 s). Whole groups this short are lines
 * as short, which pagination leaves. */
export const MIN_PAGE_SECONDS = 1;

/** Mends a group's pages, cut at `cuts` (places in its edges), that are shown for less than MIN_PAGE_SECONDS, shortest
 * first. Of a page from one edge to another: `seconds`, how long it is shown; `fits`, whether it fits the limits; `loose`,
 * whether it fits them but for maxHeight; `height`, its height. A short page merges into the page beside it where the two
 * fit as one, else takes words from it, the two cut again where both are long enough and fit, else merges where the two
 * fit but for their height, into the lower (a page flashed can't be read, one a line taller than the target can); one that
 * can do none of these is left. A page is never made longer than maxSeconds. */
function lengthen(cuts: number[], seconds: (a: number, b: number) => number, natural: (e: number) => boolean,
	fits: (a: number, b: number) => boolean, loose: (a: number, b: number) => boolean, height: (a: number, b: number) => number) {
	const left = new Set<number>();
	for (;;) {
		const short = indices(cuts.length - 1).filter(k => seconds(cuts[k], cuts[k + 1]) < MIN_PAGE_SECONDS - 1e-8 && !left.has(cuts[k]));
		if (cuts.length < 3 || !short.length) return;
		const k = short.reduce((a, b) => seconds(cuts[b], cuts[b + 1]) < seconds(cuts[a], cuts[a + 1]) ? b : a);
		// The cut between page k and the one before it (k) or after it (k + 1), where there is one.
		const sides = [k, k + 1].filter(j => j > 0 && j < cuts.length - 1);
		const merged = (j: number) => [cuts[j - 1], cuts[j + 1]] as const;
		// Merging: the less natural cut goes first, then the one making the shorter page.
		const merge = sides.filter(j => fits(...merged(j)))
			.sort((x, y) => Number(natural(cuts[x])) - Number(natural(cuts[y])) || seconds(...merged(x)) - seconds(...merged(y)))[0];
		if (merge !== undefined) { cuts.splice(merge, 1); continue; }
		// Cutting again: at a natural boundary first, then where the shorter of the two is longest.
		let best: [number, number] | null = null, rank = -Infinity;
		for (const j of sides) for (let b = cuts[j - 1] + 1; b < cuts[j + 1]; b++) {
			const shorter = Math.min(seconds(cuts[j - 1], b), seconds(b, cuts[j + 1]));
			const r = Number(natural(b)) * 1e6 + shorter;
			if (b !== cuts[j] && shorter >= MIN_PAGE_SECONDS - 1e-8 && r > rank && fits(cuts[j - 1], b) && fits(b, cuts[j + 1])) { best = [j, b]; rank = r; }
		}
		if (best) { cuts[best[0]] = best[1]; continue; }
		const tall = sides.filter(j => loose(...merged(j))).sort((x, y) => height(...merged(x)) - height(...merged(y)))[0];
		if (tall !== undefined) cuts.splice(tall, 1);
		else left.add(cuts[k]);
	}
}

/** Pages are cut where they fit planned with `theme`, and laid out with `shown`: the same theme, or one that plans room for
 * more (Player.svelte's paused glosses), so that a page shows the same words drawn either way. */
export function paginate(units: Unit[], theme: Theme, limits: PageLimits, sourceCues: number[][] = [], trLang = '', shown = theme): DisplayPage[] {
	validateLimits(limits);
	const pages: DisplayPage[] = [];
	const fits = (b: Block) => b.t1 - b.t0 <= limits.maxSeconds + 1e-8 && b.height <= limits.maxHeight && lineCount(b) <= limits.maxLines;
	// Where layout puts each group shown whole: where the page starting it starts and the one ending it ends.
	const whole = new Map(layout(units.flatMap(u => planUnit(u, theme, trLang) ?? []), shown).map(b => [b.unit, [b.t0, b.t1] as const]));
	for (const [groupIndex, unit] of units.entries()) {
		const planned = planUnit(unit, theme, trLang);
		if (!planned) continue;
		const base: Block = { ...planned, slot: 0, margin: theme.margin_bottom };
		const shownBase: Block = shown === theme ? base : { ...planUnit(unit, shown, trLang)!, slot: 0, margin: shown.margin_bottom };
		const src = unit.src_words, tr = unit.tr_words;
		const sourceCueIds = sourceCues[groupIndex] ?? src.map(w => w.cue);
		let translationCue = 0;
		const translationCueIds = tr.map(w => { if (w.br) translationCue++; return translationCue; });
		// Retain every surviving semantic link. Unlinked punctuation/words follow the nearest linked
		// word within their English cue. Entirely unlinked cues stay visible on every page.
		const supports = tr.map((_, i) => base.sharp?.[i].flatMap((score, j) => score > 0 ? [j] : []) ?? []);
		for (let start = 0; start < tr.length;) {
			let end = start + 1;
			while (end < tr.length && !tr[end].br) end++;
			const linked = indices(end - start).map(i => start + i).filter(i => supports[i].length);
			for (let i = start; i < end; i++) if (!supports[i].length) {
				const nearest = linked.reduce((best, j) => Math.abs(j - i) < Math.abs(best - i) ? j : best, linked[0]);
				supports[i] = nearest === undefined ? indices(src.length) : supports[nearest];
			}
			start = end;
		}
		const goodTimes = src.length > 0 && src.every((w, i) => w.start != null && w.end != null
			&& Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start
			&& (i === 0 || w.start >= src[i - 1].start!));
		const edges = [{ index: 0, time: base.t0, reason: 'Group start' }];
		if (goodTimes) {
			let end = src[0].end!;
			for (let j = 1; j < src.length; j++) {
				const time = src[j].start!;
				if (time >= end && time > edges.at(-1)!.time && time < base.t1) {
					const cueBreak = sourceCueIds[j] !== undefined && sourceCueIds[j - 1] !== undefined && sourceCueIds[j] !== sourceCueIds[j - 1];
					const punctuation = PUNCTUATION.test(src[j - 1].surface);
					edges.push({ index: j, time, reason: cueBreak ? 'Source cue boundary' : punctuation ? 'Punctuation' : time - end >= 0.3 ? 'Speech gap' : 'Word boundary' });
				}
				end = Math.max(end, src[j].end!);
			}
		}
		edges.push({ index: src.length, time: base.t1, reason: 'Group end' });
		function page(a: number, b: number, part: number, th = theme): DisplayPage {
			const sourceWords = indices(edges[b].index - edges[a].index).map(i => i + edges[a].index);
			const chosen = new Set(sourceWords);
			const translationWords = indices(tr.length).filter(i => !src.length || supports[i].some(j => chosen.has(j)));
			// Reuse production line wrapping and height calculations for the visible words only.
			const measured = planUnit({ ...unit, src_words: sourceWords.map(j => src[j]),
				tr_words: translationWords.map((i, k) => ({ ...tr[i],
					br: k === 0 || translationCueIds[i] !== translationCueIds[translationWords[k - 1]] })),
				// an idiom line is drawn whole on every page (its block's, from the whole group), and measured so
				influence: null, ...(unit.idiom && { idiom: { words: unit.idiom.words, influence: null } }) }, th, trLang)!;
			const remap = (lines: number[][], words: number[]) => lines.map(line => line.map(i => words[i]));
			return { groupId: unit.id, part, sourceWords, translationWords, ending: edges[b].reason,
				repeatedTranslationWords: 0, warnings: [], block: { ...(th === theme ? base : shownBase),
					// Unique display ids are separate from groupId; original word arrays are retained.
					unit: { ...unit, id: pages.length },
					srcLines: remap(measured?.srcLines ?? [], sourceWords),
					belowLines: remap(measured?.belowLines ?? [], sourceWords),
					trLines: remap(measured?.trLines ?? [], translationWords),
					inline: measured?.inline ?? false, height: measured?.height ?? 0, ruby: measured?.ruby ?? false, gloss: measured?.gloss ?? false,
					t0: edges[a].time, t1: edges[b].time,
					core: [Math.max(edges[a].time, measured?.core[0] ?? edges[a].time), Math.min(edges[b].time, measured?.core[1] ?? edges[b].time)]
				} };
		}
		const measured = new Map<number, Block>();
		const measure = (a: number, b: number) => measured.get(a * edges.length + b)
			?? measured.set(a * edges.length + b, page(a, b, 0).block).get(a * edges.length + b)!;
		const fitsEdges = (a: number, b: number) => fits(measure(a, b));
		const cuts = [0];
		for (let a = 0; a < edges.length - 1;) {
			let best = a + 1, preferred = 0;
			for (let b = a + 1; b < edges.length; b++) {
				if (!fitsEdges(a, b)) break;
				best = b;
				if (edges[b].reason !== 'Word boundary') preferred = b;
			}
			if (limits.boundary === 'natural' && preferred) best = preferred;
			cuts.push(a = best);
		}
		// How long a page is shown: layout (below) ends a group where the next one starts, and starts it where the one
		// before ends, as it does the whole group's (`whole`), and gives a page at least 0.1 s.
		const [from, to] = whole.get(unit) ?? [base.t0, base.t1], last = edges.length - 1;
		const seconds = (a: number, b: number) => {
			const t0 = a ? edges[a].time : Math.max(edges[0].time, from);
			return Math.max(0, b === last ? Math.max(Math.min(edges[last].time, to), t0 + 0.1) - t0 : edges[b].time - t0);
		};
		lengthen(cuts, seconds, (e) => edges[e].reason !== 'Word boundary', fitsEdges,
			(a, b) => { const m = measure(a, b); return m.t1 - m.t0 <= limits.maxSeconds + 1e-8 && lineCount(m) <= limits.maxLines; },
			(a, b) => measure(a, b).height);
		const groupPages: DisplayPage[] = [];
		for (let k = 0; k < cuts.length - 1; k++) {
			const next = page(cuts[k], cuts[k + 1], k, shown);
			if (!goodTimes) next.warnings.push('No reliable word boundaries; group kept intact');
			pages.push(next); groupPages.push(next);
		}
		if (groupPages.length === 1) groupPages[0].block = { ...shownBase, unit: groupPages[0].block.unit };
		const counts = tr.map((_, i) => groupPages.filter(p => p.translationWords.includes(i)).length);
		for (const p of groupPages) p.repeatedTranslationWords = p.translationWords.filter(i => counts[i] > 1).length;
	}
	// Stack simultaneous groups using the production layout; consecutive pages share exact boundaries.
	const placed = new Map(layout(pages.map(p => p.block), shown).map(b => [b.unit.id, b]));
	for (const p of pages) {
		p.block = placed.get(p.block.unit.id)!;
		if (p.block.t1 - p.block.t0 > limits.maxSeconds + 1e-8) p.warnings.push('Duration exceeds target');
		if (p.block.height > limits.maxHeight) p.warnings.push('Height exceeds target');
		if (lineCount(p.block) > limits.maxLines) p.warnings.push('Line count exceeds target');
	}
	// visible() binary-searches start times. Interleaved groups must not remain group-contiguous.
	return pages.sort((a, b) => a.block.t0 - b.block.t0);
}

/** Shared default for playback, navigation and browser ASS exports, translated into `trLang`; its pages are cut as with
 * `theme` and laid out with `shown` (paginate). */
export function displayPlan(units: Unit[], theme: Theme, trLang = '', limits = DEFAULT_LIMITS, shown = theme): Block[] {
	return paginate(units, theme, limits, [], trLang, shown).map(page => page.block);
}
