import type { Item, Matching, StageFile, Track } from './bundle';

// What the matching view and the pages panel read from the bundle: which unit's matching an item on the timeline
// belongs to, the words the player drops, the other translation's units on the same source words, sharpened against
// raw, and a translation's pages made again with other limits against the bundle's.

/** A matching's translation, "<variant>.<translation>" (its id is <variant>.<translation>.unit.<merged id>). */
export const translationOf = (matchingId: string) => matchingId.slice(0, matchingId.lastIndexOf('.unit.'));
/** The merged unit a unit matching is of, as a reference. */
export const mergedRef = (matchingId: string) => `${translationOf(matchingId)}.merged/${matchingId.slice(matchingId.lastIndexOf('.') + 1)}`;
const trackOf = (ref: string) => ref.slice(0, ref.lastIndexOf('/'));

/** The track `id` in whichever stage file has it, as written (its items in the file's order). */
export function findTrack(stages: StageFile[], id: string): Track | undefined {
	for (const s of stages) for (const t of s.tracks) if (t.id === id) return t;
	return undefined;
}
const itemOf = (stages: StageFile[], ref: string): Item | undefined =>
	findTrack(stages, trackOf(ref))?.items?.find((i) => i.id === ref.slice(ref.lastIndexOf('/') + 1));

type Owners = { byId: Map<string, Matching>; byWord: Map<string, Matching[]> };
const owners = new WeakMap<StageFile[], Owners>();
/** The unit matchings, by id and by each word they list in rows or cols. */
function unitIndex(stages: StageFile[]): Owners {
	let out = owners.get(stages);
	if (!out) {
		out = { byId: new Map(), byWord: new Map() };
		for (const s of stages) for (const m of s.matchings) if (m.kind === 'unit') {
			out.byId.set(m.id, m);
			for (const c of [...m.rows, ...m.cols]) {
				const had = out.byWord.get(c.ref);
				if (had) had.push(m); else out.byWord.set(c.ref, [m]);
			}
		}
		owners.set(stages, out);
	}
	return out;
}
export const matchingById = (stages: StageFile[], id: string) => unitIndex(stages).byId.get(id);

/** The unit matching of what `ref` names: a page's (of V.T.pages or V.T.pages (tried)), a merged unit's or a unit's merged unit, or the unit whose matching
 * lists the word; a source word in units of both translations, the one of `prefer` ("<variant>.<translation>") if it is
 * one of them, else the first. `page`: `ref` is a page. Null for anything else. */
export function matchingFor(stages: StageFile[], ref: string, prefer?: string | null): { matching: Matching; page: boolean } | null {
	const track = trackOf(ref), index = unitIndex(stages);
	const ofMerged = (merged: string | undefined) => {
		if (!merged) return undefined;
		const t = trackOf(merged);
		return index.byId.get(`${t.slice(0, -'.merged'.length)}.unit.${merged.slice(merged.lastIndexOf('/') + 1)}`);
	};
	let found: Matching | undefined;
	const page = track.endsWith('.pages') || track.endsWith('.pages (tried)');
	if (page) found = ofMerged(itemOf(stages, ref)?.from.find((r) => trackOf(r).endsWith('.merged')));
	else if (track.endsWith('.merged')) found = ofMerged(ref);
	else if (track.endsWith('.units')) {
		const merged = findTrack(stages, `${track.slice(0, -'.units'.length)}.merged`);
		const into = merged?.items?.find((i) => i.from.includes(ref));
		found = into && ofMerged(`${merged!.id}/${into.id}`);
	} else {
		const all = index.byWord.get(ref) ?? [];
		found = all.find((m) => prefer && translationOf(m.id) === prefer) ?? all[0];
	}
	return found ? { matching: found, page } : null;
}

const nonzero = (v: number | null | undefined) => typeof v === 'number' && v !== 0;

type Places = { rows: Set<number>; cols: Set<number> };
/** The words the site's player doesn't show (no text: rebuild drops them), as the pages stage wrote them on the
 * matching (attrs.not_shown); none before it has. */
export function notShown(m: Matching): Places {
	const said = m.attrs.not_shown as { rows?: number[]; cols?: number[] } | undefined;
	return { rows: new Set(said?.rows ?? []), cols: new Set(said?.cols ?? []) };
}

/** The words the player shows that have no link after sharpening: their row (a source word) or column (a translation
 * word) all zero in `sharp`, the words not shown left out. None without `sharp`. */
export function unlinked(m: Matching): Places {
	const rows = new Set<number>(), cols = new Set<number>(), { sharp } = m.matrices, hidden = notShown(m);
	if (!sharp) return { rows, cols };
	m.cols.forEach((_, i) => { if (!hidden.cols.has(i) && !sharp[i]?.some(nonzero)) cols.add(i); });
	m.rows.forEach((_, j) => { if (!hidden.rows.has(j) && !sharp.some((r) => nonzero(r?.[j]))) rows.add(j); });
	return { rows, cols };
}

/** sharp − raw, [col][row]; null where either is missing. Null without both matrices. */
export function difference(m: Matching): (number | null)[][] | null {
	const { raw, sharp } = m.matrices;
	if (!raw || !sharp) return null;
	return m.cols.map((_, i) => m.rows.map((_, j) => {
		const s = sharp[i]?.[j], r = raw[i]?.[j];
		return typeof s === 'number' && typeof r === 'number' ? s - r : null;
	}));
}

/** The other translation's unit matchings of the same variant sharing a source word with `m`, by start. */
export function overlapping(stages: StageFile[], m: Matching): Matching[] {
	const mine = translationOf(m.id), variant = mine.slice(0, mine.lastIndexOf('.')), index = unitIndex(stages), out = new Set<Matching>();
	for (const r of m.rows) for (const o of index.byWord.get(r.ref) ?? []) {
		const t = translationOf(o.id);
		if (t !== mine && t.slice(0, t.lastIndexOf('.')) === variant) out.add(o);
	}
	return [...out].sort((a, b) => a.t0 - b.t0 || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/** The translations of the variant that have unit matchings ("<variant>.<translation>"). */
export function translationsOf(stages: StageFile[], variant: string): string[] {
	const out = new Set<string>();
	for (const id of unitIndex(stages).byId.keys()) if (id.startsWith(variant + '.')) out.add(translationOf(id));
	return [...out];
}

// Pages.

/** A page of `POST /runs/<run>/pages` (learnsubs/debug/pages.py paginate): its layer unit by index, its words by
 * place in that unit (the unit's matching's rows and cols), ms. */
export type TriedPage = {
	unit: number; part: number; t0: number; t1: number; text: string; source_words: number[]; translation_words: number[];
	ending: string; warnings: string[]; lines: number; height: number;
};
export type Limits = { maxSeconds: number; maxHeight: number; maxLines: number; boundary: 'natural' | 'word' };
/** Each layer unit's merged unit in the bundle (pages.placement): its id, or null and why it isn't one. */
export type Placed = { merged: string | null; reason: string | null };
export type PagesAnswer = { limits: Limits; base_limits: Limits; pages: TriedPage[]; units: unknown[]; placed: Placed[] } & Record<string, unknown>;

/** A page as both lists are compared: its merged unit's id and its span. */
export type Span = { unit: string; t0: number; t1: number };
const key = (p: Span) => `${p.unit} ${p.t0} ${p.t1}`;

/** The bundle's pages (V.T.pages) as spans. */
export const bundleSpans = (pages: Item[]): Span[] => pages.map((p) => ({ unit: String(p.attrs.unit), t0: p.t0, t1: p.t1 }));

/** The pages made again as the bundle's items: each from the merged unit the server placed its layer unit on
 * (answer.placed, as the pages stage places them), `differs` where no bundle page has its unit and span; the track
 * V.T.pages (tried). The pages of a layer unit not placed are left out: they are `unplaced`. */
export function triedTrack(prefix: string, answer: PagesAnswer, bundle: Span[]): Track {
	const had = new Set(bundle.map(key)), items: Item[] = [];
	answer.pages.forEach((p, n) => {
		const unit = answer.placed[p.unit]?.merged;
		if (unit == null) return;
		items.push({ id: String(n), t0: p.t0, t1: p.t1, text: p.text, from: [`${prefix}.merged/${unit}`],
			attrs: { unit, part: p.part, ending: p.ending, warnings: p.warnings, lines: p.lines, height: p.height,
				source_words: p.source_words, translation_words: p.translation_words, differs: !had.has(key({ unit, t0: p.t0, t1: p.t1 })) } });
	});
	return { id: `${prefix}.pages (tried)`, name: 'pages (tried)', kind: 'interval', items };
}

/** The layer units the server couldn't place on a merged unit, with why, and how many pages each was given. */
export const unplaced = (answer: PagesAnswer) => answer.placed.flatMap((p, unit) => p.merged === null
	? [{ unit, reason: p.reason ?? 'not placed', pages: answer.pages.filter((x) => x.unit === unit).length }] : []);

/** Two lists of pages compared: how many each has, how many of the second aren't in the first (by unit and span) and
 * the reverse, and the units whose pages differ. */
export function comparePages(before: Span[], after: Span[]): { before: number; after: number; added: number; removed: number; units: Set<string> } {
	const a = new Set(before.map(key)), b = new Set(after.map(key)), units = new Set<string>();
	let added = 0, removed = 0;
	for (const p of after) if (!a.has(key(p))) { added++; units.add(p.unit); }
	for (const p of before) if (!b.has(key(p))) { removed++; units.add(p.unit); }
	return { before: before.length, after: after.length, added, removed, units };
}

/** Which of a unit's words a page shows (by place in its matching's rows and cols), and of its translation words
 * those also on another of the unit's pages. `pages`: the unit's pages, each its source and translation words by
 * place; `k`: the page's place among them. */
export function pageWords(pages: { src: number[]; tr: number[] }[], k: number): { src: Set<number>; tr: Set<number>; repeated: Set<number> } {
	const page = pages[k], repeated = new Set<number>();
	for (const i of page.tr) if (pages.some((p, n) => n !== k && p.tr.includes(i))) repeated.add(i);
	return { src: new Set(page.src), tr: new Set(page.tr), repeated };
}

/** A bundle page's words (references) as places in its unit's matching; a reference the matching hasn't is left out. */
export function placesOf(m: Matching, page: Item): { src: number[]; tr: number[] } {
	const at = (cells: { ref: string }[], refs: unknown) => (Array.isArray(refs) ? refs : [])
		.map((r) => cells.findIndex((c) => c.ref === r)).filter((k) => k >= 0);
	return { src: at(m.rows, page.attrs.source_words), tr: at(m.cols, page.attrs.translation_words) };
}

// The diagram's layout.

/** Words of a matching's rows laid in bands no wider than `room` px: each list (a row's words, in their order, `pos`
 * where along the unit each falls) taken in order of pos, its own order kept; a word that would overflow its row starts
 * the next band, all rows together. Returns each band's words by list. A word wider than room is a row on its own. */
export function bands<T extends { pos: number; width: number }>(lists: T[][], room: number, gap = 4): T[][][] {
	const out: T[][][] = [], at = lists.map(() => 0), used = lists.map(() => 0);
	let band = lists.map(() => [] as T[]);
	for (;;) {
		let pick = -1;
		lists.forEach((l, k) => { if (at[k] < l.length && (pick < 0 || l[at[k]].pos < lists[pick][at[pick]].pos)) pick = k; });
		if (pick < 0) break;
		const word = lists[pick][at[pick]++];
		if (band[pick].length && used[pick] + gap + word.width > room) {
			out.push(band);
			band = lists.map(() => []);
			used.fill(0);
		}
		used[pick] += (band[pick].length ? gap : 0) + word.width;
		band[pick].push(word);
	}
	if (band.some((r) => r.length)) out.push(band);
	return out;
}
