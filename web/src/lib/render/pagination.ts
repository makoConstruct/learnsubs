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

/** Pages are cut where they fit planned with `theme`, and laid out with `shown`: the same theme, or one that plans room for
 * more (Player.svelte's paused glosses), so that a page shows the same words drawn either way. */
export function paginate(units: Unit[], theme: Theme, limits: PageLimits, sourceCues: number[][] = [], trLang = '', shown = theme): DisplayPage[] {
	validateLimits(limits);
	const pages: DisplayPage[] = [];
	const fits = (b: Block) => b.t1 - b.t0 <= limits.maxSeconds + 1e-8 && b.height <= limits.maxHeight && lineCount(b) <= limits.maxLines;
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
				influence: null }, th, trLang)!;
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
		const groupPages: DisplayPage[] = [];
		for (let a = 0; a < edges.length - 1;) {
			let best = a + 1, preferred = 0;
			for (let b = a + 1; b < edges.length; b++) {
				if (!fits(page(a, b, groupPages.length).block)) break;
				best = b;
				if (edges[b].reason !== 'Word boundary') preferred = b;
			}
			if (limits.boundary === 'natural' && preferred) best = preferred;
			const next = page(a, best, groupPages.length, shown);
			if (!goodTimes) next.warnings.push('No reliable word boundaries; group kept intact');
			pages.push(next); groupPages.push(next); a = best;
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
