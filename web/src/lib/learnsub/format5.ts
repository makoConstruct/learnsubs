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

/** Why a layer can't be rewritten. The message says what about the layer's shape is wrong and never what the layer
 * holds, so it can go in a release's log. */
export class Format5Error extends Error {}
function refuse(what: string): never { throw new Format5Error(what); }

function versionOf(layer: unknown, format: string): number {
	if (!object(layer) || layer.format !== format) refuse(`Not a ${format} layer.`);
	if (layer.version !== 4 && layer.version !== 5) refuse(`A ${format} layer of version ${typeof layer.version === 'number' ? layer.version : 'unknown'}, not 4 or 5.`);
	return layer.version;
}

// A format 4 layer is converted only if it is what format 4 wrote, field for field: one that lacks a field would make a
// broken layer, and a field with no place in format 5 would be dropped without a word.
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const within = (x: unknown, length: number) => Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) < length;
function fieldsOf(layer: Record<string, unknown>, what: string, needed: string[], optional: string[] = []) {
	for (const field of needed) if (layer[field] === undefined) refuse(`A format 4 ${what} layer has no ${field}.`);
	if (Object.keys(layer).some(field => !needed.includes(field) && !optional.includes(field))) refuse(`A format 4 ${what} layer has a field format 5 has no place for.`);
}
/** The layer's lines: times and a checksum for each, and a text for each. */
function linesOf({ cues, texts }: Record<string, unknown>, what: string): number {
	if (!Array.isArray(cues) || cues.some(c => !Array.isArray(c) || c.length !== 3 || !finite(c[0]) || !finite(c[1]) || typeof c[2] !== 'string'))
		refuse(`The cues of a format 4 ${what} layer are not the times of its lines.`);
	if (!Array.isArray(texts) || texts.length !== cues.length || texts.some(text => typeof text !== 'string')) refuse(`The texts of a format 4 ${what} layer are not a text for each line.`);
	return cues.length;
}
const WORD = ['cue', 'runs', 'start', 'end', 'read'];
function format4Source(layer: Record<string, unknown>): Omit<SourceLayer, 'version' | 'shifts'> {
	fieldsOf(layer, 'source', ['format', 'version', 'lang', 'cues', 'texts', 'words']);
	if (typeof layer.lang !== 'string') refuse('A format 4 source layer has no lang.');
	const lines = linesOf(layer, 'source');
	const word = (w: unknown) => object(w) && Object.keys(w).every(field => WORD.includes(field)) && within(w.cue, lines) && Array.isArray(w.runs)
		&& (w.start === null || finite(w.start)) && (w.end === null || finite(w.end))
		&& (w.read === undefined || (Array.isArray(w.read) && w.read.length === 2 && w.read.every(r => typeof r === 'string')));
	if (!Array.isArray(layer.words) || !layer.words.every(word)) refuse('The words of a format 4 source layer are not words of its lines, each with its times.');
	return layer as Omit<SourceLayer, 'version' | 'shifts'>;
}
function format4Translation(layer: Record<string, unknown>): Omit<TranslationLayer, 'version'> {
	fieldsOf(layer, 'translation', ['format', 'version', 'kind', 'language', 'cues', 'texts', 'units'], ['provenance']);
	if (layer.kind !== 'gloss' && layer.kind !== 'subtitles') refuse('The kind of a format 4 translation layer is neither gloss nor subtitles.');
	if (typeof layer.language !== 'string') refuse('A format 4 translation layer has no language.');
	linesOf(layer, 'translation');
	const unit = (u: unknown) => object(u) && Array.isArray(u.src) && u.src.every(i => within(i, Infinity));
	if (!Array.isArray(layer.units) || !layer.units.every(unit)) refuse('The units of a format 4 translation layer are not units that number their source words.');
	return layer as Omit<TranslationLayer, 'version'>;
}

/** A source layer as format 5: one already in format 5 is returned as it is. A format 4 one gets its shifts: 0 for a
 * transcript, whose lines are where their speech is, and from its word times (deriveShifts) for a source of supplied
 * subtitles. One that isn't as format 4 wrote it throws a Format5Error, and so does any other version. */
export function toFormat5Source(layer: unknown, kind: 'transcript' | 'subtitles'): SourceLayer {
	if (versionOf(layer, 'learnsub-source') === 5) return layer as SourceLayer;
	const { lang, cues, texts, words } = format4Source(layer as Record<string, unknown>);
	const shifts = kind === 'transcript' ? cues.map(() => 0) : deriveShifts({ cues, words });
	return { format: 'learnsub-source', version: 5, lang, cues, shifts, texts, words };
}

/** A translation layer as format 5: one already in format 5 is returned as it is; a format 4 one loses its `provenance`.
 * One that isn't as format 4 wrote it throws a Format5Error, and so does any other version. */
export function toFormat5Translation(layer: unknown): TranslationLayer {
	if (versionOf(layer, 'learnsub-translation') === 5) return layer as TranslationLayer;
	const { kind, language, cues, texts, units } = format4Translation(layer as Record<string, unknown>);
	return { format: 'learnsub-translation', version: 5, kind, language, cues, texts, units };
}
