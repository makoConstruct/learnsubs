import type { Item, Matching, StageFile } from './bundle';
import { findTrack } from './matching';
import type { Joined } from './view';

// What the source bench reads from the bundle (learnsubs/debug/compare.py's compare stage, and the hybrid variant):
// each subtitle line's word pairs with the transcript, the lines as a table, the colour of a pair's time apart, and
// for a hybrid the words shown with a line and where each one's start came from. Words are those of
// subtitles.src.words and transcript.src.words (compare.WRITTEN, compare.HEARD), refs <track>/<place>.

// What a difference between the two is (compare.py's KINDS): equal; spelling (the same word, a vowel held or cut) and
// sound (a cry, a laugh, a grunt), which aren't disagreements; and the disagreements, different, only-written and
// only-heard. A comparison recorded before spelling and sound were told apart has only the four kinds strict counts.
export type Kind = 'equal' | 'spelling' | 'sound' | 'different' | 'only-written' | 'only-heard';
type Strict = 'equal' | 'different' | 'only-written' | 'only-heard';
export const LOUD: Kind[] = ['different', 'only-written', 'only-heard'];
export const QUIET: Kind[] = ['spelling', 'sound'];
/** A pair's notes: of a run of words cut differently, of one word in another script, of a homophone. */
export type Note = 'split' | 'script' | 'homophone';
// The tracks of the pairs that aren't equal: the disagreements, and spelling and sounds.
export const DISAGREEMENTS = 'compare.disagreements', MINOR = 'compare.minor';
const PAIRED = [DISAGREEMENTS, MINOR];
const WRITTEN = 'subtitles.src.words', HEARD = 'transcript.src.words', HYBRID = 'hybrid.src.words';

/** The compare stage's summary (data.summary): the count of each kind, the disagreements together, of the pairs those
 * heard where no subtitle line is, the words each side compared, the pairs with each note, the share heard, the equal
 * pairs' |dt| median and p90, and the four kinds as words keyed by their surfaces and paired in order count them
 * (strict). The newer fields are missing from a comparison recorded before them. */
export type Summary = Record<Strict, number> & Partial<Record<'spelling' | 'sound' | 'disagreements', number>> & {
	only_heard_outside: number; written: number; heard: number; heard_frac: number | null;
	dt_abs_median_ms: number | null; dt_abs_p90_ms: number | null;
	notes?: Record<Note, number>; strict?: Record<Strict, number>;
};
/** A subtitle line's numbers (data.lines): its share heard, the count of each kind (spelling and sound missing from
 * a line recorded before them), its equal pairs' median dt. */
export type LineNumbers = Record<Strict, number> & Partial<Record<'spelling' | 'sound', number>> & {
	line: number; heard_frac: number | null; dt_ms: number | null;
};

const trackOf = (ref: string) => ref.slice(0, ref.lastIndexOf('/'));
const timed = (i: Item | undefined): i is Item => !!i && i.attrs.timed !== false;
const compareFile = (stages: StageFile[]) => stages.find((s) => s.stage === 'compare' && s.variant === null);
const notesOf = (attrs: Record<string, unknown>) =>
	Array.isArray(attrs.notes) && attrs.notes.length ? { notes: attrs.notes as Note[] } : {};

/** The compare stage's summary; null without a compare stage file. */
export const summaryOf = (stages: StageFile[]) => (compareFile(stages)?.data.summary as Summary | undefined) ?? null;

type Paired = Item & { track: string }; // a pair that isn't equal, with the track it is of
type Index = { words: Map<string, Item>; byLine: Map<number | null, Paired[]>; matchings: Matching[]; heardIn: Map<string, number | null> };
const indexes = new WeakMap<StageFile[], Index>();
/** The source words by reference, the disagreements by line, the compare matchings, and each transcript word's line. */
function indexOf(stages: StageFile[]): Index {
	let out = indexes.get(stages);
	if (!out) {
		out = { words: new Map(), byLine: new Map(), matchings: [], heardIn: new Map() };
		for (const id of [WRITTEN, HEARD, HYBRID]) for (const i of findTrack(stages, id)?.items ?? []) out.words.set(`${id}/${i.id}`, i);
		for (const id of PAIRED) for (const i of findTrack(stages, id)?.items ?? []) {
			const d = { ...i, track: id }, line = typeof d.attrs.line === 'number' ? d.attrs.line : null, had = out.byLine.get(line);
			if (had) had.push(d); else out.byLine.set(line, [d]);
		}
		for (const d of out.byLine.get(null) ?? []) for (const ref of d.from) out.heardIn.set(ref, null); // heard outside every line
		for (const s of stages) for (const m of s.matchings) if (m.kind === 'compare') {
			out.matchings.push(m);
			for (const c of m.cols) out.heardIn.set(c.ref, m.attrs.line as number);
		}
		indexes.set(stages, out);
	}
	return out;
}
/** The source words (subtitles', transcript's and hybrid's src.words) by reference. */
export const words = (stages: StageFile[]) => indexOf(stages).words;

/** A compare matching's equal pairs, by place in its rows (subtitle words) and cols (transcript words): `equal` is
 * [col][row]. */
export function equalPairs(m: Matching): { row: number; col: number }[] {
	const equal = m.matrices.equal, out: { row: number; col: number }[] = [];
	if (!equal) return out;
	m.rows.forEach((_, row) => m.cols.forEach((_, col) => { if (equal[col]?.[row] === 1) out.push({ row, col }); }));
	return out;
}

/** A pair of a line: its words' places (null for the side it hasn't), dt (ms, the transcript word's start less the
 * subtitle word's; null where either is untimed, for a word on one side only, and for the words of a run cut
 * differently but its first), the item it is (null for an equal pair) and its notes, where it has any. */
export type Pair = { kind: Kind; row: number | null; col: number | null; dt: number | null; item: string | null; notes?: Note[] };

/** The pairs of a compare matching's line: its equal pairs, each word of a run cut differently joined to each of the
 * run's words of the other side ("split": the matrix split), dt as the bundle recorded it (matrix dt_ms) or, in a
 * bundle without that, from their words' starts; and the other pairs counted with its line (dt as recorded), each by
 * its words' places. */
export function linePairs(stages: StageFile[], m: Matching): Pair[] {
	const { words: all, byLine } = indexOf(stages);
	const { dt_ms: apart, split } = m.matrices;
	const out: Pair[] = equalPairs(m).map(({ row, col }) => {
		const a = all.get(m.rows[row].ref), b = all.get(m.cols[col].ref);
		const dt = apart ? (apart[col]?.[row] ?? null) : timed(a) && timed(b) ? b.t0 - a.t0 : null;
		return { kind: 'equal', row, col, dt, item: null, ...(split?.[col]?.[row] === 1 ? { notes: ['split'] as Note[] } : {}) };
	});
	for (const d of byLine.get(m.attrs.line as number) ?? []) {
		const row = m.rows.findIndex((c) => d.from.includes(c.ref)), col = m.cols.findIndex((c) => d.from.includes(c.ref));
		out.push({ kind: d.attrs.kind as Kind, row: row < 0 ? null : row, col: col < 0 ? null : col,
			dt: typeof d.attrs.dt_ms === 'number' ? d.attrs.dt_ms : null, item: `${d.track}/${d.id}`, ...notesOf(d.attrs) });
	}
	return out;
}

/** A subtitle line as the table shows it: its numbers (spelling and sound 0 on a line recorded before them), its span
 * and text (subtitles.src.lines), its compare matching (null for a line without a word), the widest |dt| of its equal
 * pairs, how many pairs disagree and how many are spelling or a sound (minor). */
export type LineRow = LineNumbers & Record<'spelling' | 'sound', number> & {
	t0: number; t1: number; text: string; matching: string | null; maxDt: number | null; disagree: number; minor: number;
};

const rowsMemo = new WeakMap<StageFile[], LineRow[]>();
/** Every subtitle line the compare stage numbered, in order. */
export function lineRows(stages: StageFile[]): LineRow[] {
	let out = rowsMemo.get(stages);
	if (out) return out;
	const lines = (compareFile(stages)?.data.lines as LineNumbers[] | undefined) ?? [];
	const items = new Map((findTrack(stages, 'subtitles.src.lines')?.items ?? []).map((i) => [i.id, i]));
	const byLine = new Map(indexOf(stages).matchings.map((m) => [m.attrs.line as number, m]));
	out = lines.map((n) => {
		const m = byLine.get(n.line), i = items.get(String(n.line));
		const dts = m ? linePairs(stages, m).flatMap((p) => (p.kind === 'equal' && p.dt !== null ? [Math.abs(p.dt)] : [])) : [];
		const spelling = n.spelling ?? 0, sound = n.sound ?? 0;
		return { ...n, spelling, sound, t0: i?.t0 ?? m?.t0 ?? 0, t1: i?.t1 ?? m?.t1 ?? 0, text: i?.text ?? m?.rows.map((r) => r.text).join('') ?? '',
			matching: m?.id ?? null, maxDt: dts.length ? Math.max(...dts) : null, disagree: n.different + n['only-written'] + n['only-heard'],
			minor: spelling + sound };
	});
	rowsMemo.set(stages, out);
	return out;
}

export type SortKey = 't0' | 'text' | 'heard_frac' | Kind | 'dt_ms' | 'maxDt';
/** The lines sorted by a column (a copy), lines without a value last either way, ties in their order. */
export function sortLines(rows: LineRow[], key: SortKey, dir: 'asc' | 'desc'): LineRow[] {
	const sign = dir === 'asc' ? 1 : -1;
	return [...rows].sort((a, b) => {
		const x = a[key], y = b[key];
		if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
		return sign * (typeof x === 'string' ? x.localeCompare(y as string) : x - (y as number));
	});
}

/** The lines with a disagreement (when `disagreeing`), with spelling or a sound (when `minor`), whose equal words are
 * more than `apart` ms apart (when given). */
export const filterLines = (rows: LineRow[], f: { disagreeing: boolean; minor?: boolean; apart: number | null }) =>
	rows.filter((r) => (!f.disagreeing || r.disagree > 0) && (!f.minor || r.minor > 0) &&
		(f.apart === null || (r.maxDt !== null && r.maxDt > f.apart)));

/** Where a pair's time apart reads as a warning. */
export const WARN_DT_MS = 500;
/** How far along the dt scale a pair is: 0 at no dt, 1 at WARN_DT_MS or more apart either way; null without one. */
export const dtShare = (dt: number | null) => (dt === null ? null : Math.min(1, Math.abs(dt) / WARN_DT_MS));
/** A pair's colour: --c-near at no dt, mixed toward --c-dt as it grows to WARN_DT_MS; --dim without a dt (drawn apart
 * from dt 0 by its dash: pairStroke). */
export function dtColour(dt: number | null): string {
	const share = dtShare(dt);
	return share === null ? 'var(--dim)' : `color-mix(in srgb, var(--c-dt) ${Math.round(share * 100)}%, var(--c-near))`;
}

/** How a pair's line is drawn: an equal pair in its dt's colour, solid, or dotted without a dt (a word untimed, or a
 * word of a run cut differently but its first: nothing says how far apart they are); spelling or a sound finely dashed
 * in the quiet --c-minor; a different pair dashed in --c-differ. */
export function pairStroke(p: Pair): { stroke: string; dash: string | undefined } {
	if (p.kind === 'spelling' || p.kind === 'sound') return { stroke: 'var(--c-minor)', dash: '2 3' };
	if (p.kind !== 'equal') return { stroke: 'var(--c-differ)', dash: '4 3' };
	return p.dt === null ? { stroke: 'var(--dim)', dash: '1 3' } : { stroke: dtColour(p.dt), dash: undefined };
}

// The hybrid.

/** The hybrid's words shown with a subtitle line: those of the hybrid's lines (hybrid.src.lines) that overlap it in time
 * by at least half the shorter of the two lines (a point line: when it falls inside the other), in order. Inferred: the
 * hybrid may make its lines anew, and nothing records which of its lines was made from which. */
export function hybridWords(stages: StageFile[], line: Pick<Item, 't0' | 't1'>): { ref: string; item: Item }[] {
	const lines = findTrack(stages, 'hybrid.src.lines')?.items ?? [], ws = findTrack(stages, HYBRID)?.items ?? [];
	const ids = new Set(lines.filter((h) => {
		const over = Math.min(h.t1, line.t1) - Math.max(h.t0, line.t0), shorter = Math.min(h.t1 - h.t0, line.t1 - line.t0);
		return shorter <= 0 ? over >= 0 : over >= shorter / 2;
	}).map((h) => h.id));
	return ws.filter((w) => ids.has(String(w.attrs.line))).map((item) => ({ ref: `${HYBRID}/${item.id}`, item }));
}

/** Where a hybrid word's start came from, as far as equal times tell: the start of a timed word shown with its line
 * (the compare matching's rows, subtitle words, and cols, transcript words) of the same text, of both (one each, as
 * alike: dt 0), or of neither (its own); `untimed` for a word without its own times. A word is of the same text when
 * its text is the hybrid word's or its equal partner's is (an equal pair has one comparison key: 駅 heard as えき); a
 * word or hybrid word without text is of no word's text, so a start it shares is its own. `word`/`heard`: the word whose start it is. An inference: the
 * hybrid's function records nothing of where its times came from, and a start may fall on a word's by chance. */
export type Origin = { from: 'subtitle' | 'transcript' | 'both'; word: string; heard?: string } | { from: 'own' | 'untimed' };

export function timeOrigin(stages: StageFile[], w: Item, m: Matching): Origin {
	if (!timed(w)) return { from: 'untimed' };
	const all = words(stages), pairs = equalPairs(m);
	const find = (cells: Matching['cols'], partner: (k: number) => string | undefined) => cells.find((c, k) => {
		const i = all.get(c.ref);
		return timed(i) && i.t0 === w.t0 && !!w.text && !!c.text && (c.text === w.text || partner(k) === w.text);
	})?.ref;
	const sub = find(m.rows, (k) => { const p = pairs.find((x) => x.row === k); return p && m.cols[p.col].text; });
	const heard = find(m.cols, (k) => { const p = pairs.find((x) => x.col === k); return p && m.rows[p.row].text; });
	if (sub && heard) return { from: 'both', word: sub, heard };
	if (sub) return { from: 'subtitle', word: sub };
	if (heard) return { from: 'transcript', word: heard };
	return { from: 'own' };
}

// The timeline.

const pairsMemo = new WeakMap<StageFile[], Joined[]>();
/** Every pair of two words both in the bundle, for the timeline (a the subtitle word, b the transcript word, untimed
 * when either is: the gap between their starts wasn't measured), by t0: different only a different pair, spelling and
 * a sound joined as quietly as an equal pair (each word of a run cut differently to each of the other side's). */
export function comparePairs(stages: StageFile[]): Joined[] {
	let out = pairsMemo.get(stages);
	if (out) return out;
	const { words: all, matchings, byLine } = indexOf(stages);
	out = [];
	const push = (a: string, b: string, different: boolean) => {
		const x = all.get(a), y = all.get(b);
		if (x && y) out!.push({ a, b, t0: Math.min(x.t0, y.t0), t1: Math.max(x.t0, y.t0), different, untimed: !timed(x) || !timed(y) });
	};
	for (const m of matchings) for (const { row, col } of equalPairs(m)) push(m.rows[row].ref, m.cols[col].ref, false);
	for (const ds of byLine.values()) for (const d of ds) {
		const a = d.from.find((r) => trackOf(r) === WRITTEN), b = d.from.find((r) => trackOf(r) === HEARD);
		if (a && b) push(a, b, d.attrs.kind === 'different');
	}
	out.sort((p, q) => p.t0 - q.t0 || p.t1 - q.t1);
	pairsMemo.set(stages, out);
	return out;
}

/** The subtitle line a reference is compared with: a subtitle line's, a subtitle word's, a transcript word's (the
 * line it is counted with; null for one heard outside every line), a disagreement's or a spelling's or sound's (null:
 * heard outside). Undefined for anything else, a transcript word in no pair among them. */
export function compareLineOf(stages: StageFile[], ref: string): number | null | undefined {
	const track = trackOf(ref), id = ref.slice(ref.lastIndexOf('/') + 1), index = indexOf(stages);
	if (track === 'subtitles.src.lines') return Number(id);
	if (track === WRITTEN) { const line = index.words.get(ref)?.attrs.line; return typeof line === 'number' ? line : null; }
	if (track === HEARD) return index.heardIn.get(ref);
	if (PAIRED.includes(track)) {
		const line = findTrack(stages, track)?.items?.find((i) => i.id === id)?.attrs.line;
		return typeof line === 'number' ? line : null;
	}
	return undefined;
}
