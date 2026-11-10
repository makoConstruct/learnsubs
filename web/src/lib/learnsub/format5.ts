/** Layers stored before format 5, as format 5: what the release rewrites the archive with. A source gains `shifts`; a
 * translation loses `provenance`, which repeats its kind. */
import type { SourceLayer, SourceWord, TranslationLayer } from './layers';
import type { Cue } from './v3';

const NEIGHBOURS = 9;
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const median = (xs: number[]) => {
	const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Each line's shift (s), from its stored word times: the median, over the nine lines nearest it that have timed words
 * (itself among them when it has), of how far the middle of a line's words is from the middle of the line. A line's
 * words' middle is that of the span from its first timed word's start to its last's end. Rounded to 3 places, as the
 * pipeline writes a shift; all 0 when no line has timed words. */
export function deriveShifts({ cues, words }: { cues: Cue[]; words: SourceWord[] }): number[] {
	const spans = cues.map((): [number, number] => [Infinity, -Infinity]);
	for (const { cue, start, end } of words) {
		if (start === null || end === null || !spans[cue]) continue;
		spans[cue] = [Math.min(spans[cue][0], start), Math.max(spans[cue][1], end)];
	}
	const timed = cues.flatMap(([start, end], i) => spans[i][0] <= spans[i][1]
		? [{ line: i, off: (spans[i][0] + spans[i][1]) / 2 - (start + end) / 2000 }] : []);
	if (!timed.length) return cues.map(() => 0);
	let next = 0; // the first timed line at or after i
	return cues.map((_, i) => {
		while (next < timed.length && timed[next].line < i) next++;
		// Out from i, the nearer side first and the earlier line on a tie, until there are nine.
		let lo = next, hi = next;
		while (hi - lo < NEIGHBOURS && (lo > 0 || hi < timed.length)) {
			if (hi === timed.length || (lo > 0 && i - timed[lo - 1].line <= timed[hi].line - i)) lo--;
			else hi++;
		}
		return Math.round(median(timed.slice(lo, hi).map(t => t.off)) * 1000) / 1000;
	});
}

function versionOf(layer: unknown, format: string): number {
	if (!object(layer) || layer.format !== format) throw new Error(`Not a ${format} layer.`);
	if (layer.version !== 4 && layer.version !== 5) throw new Error(`A ${format} layer of version ${String(layer.version)}, not 4 or 5.`);
	return layer.version;
}

/** A source layer as format 5: one already in format 5 is returned as it is. A format 4 one gets its shifts: 0 for a
 * transcript, whose lines are where their speech is, and from its word times (deriveShifts) for a source of supplied
 * subtitles. */
export function toFormat5Source(layer: unknown, kind: 'transcript' | 'subtitles'): SourceLayer {
	if (versionOf(layer, 'learnsub-source') === 5) return layer as SourceLayer;
	const { lang, cues, texts, words } = layer as Omit<SourceLayer, 'version' | 'shifts'>;
	const shifts = kind === 'transcript' ? cues.map(() => 0) : deriveShifts({ cues, words });
	return { format: 'learnsub-source', version: 5, lang, cues, shifts, texts, words };
}

/** A translation layer as format 5: one already in format 5 is returned as it is; a format 4 one loses its `provenance`. */
export function toFormat5Translation(layer: unknown): TranslationLayer {
	if (versionOf(layer, 'learnsub-translation') === 5) return layer as TranslationLayer;
	const { kind, language, cues, texts, units } = layer as Omit<TranslationLayer, 'version'>;
	return { format: 'learnsub-translation', version: 5, kind, language, cues, texts, units };
}
