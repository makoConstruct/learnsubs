// Signs (text in the picture: Learnsub.signs) as the player shows them: in groups of signs up at once.
import type { Cue } from '../learnsub/v3';

/** Signs shown together, from `start` to `end` (ms), their texts in stored order (reading order for signs that start
 * together). */
export interface SignGroup { start: number; end: number; texts: string[] }

/** A brief sign stays up this long after its start (ms); a sign starting meanwhile joins its group (signGroups). */
export const HOLD_MS = 1500;

/** One language's signs (in order of start) as groups: each sign held for HOLD_MS at least, consecutive signs whose
 * held times overlap form one, which ends where its last held sign does. A sign starting before a group ends joins it,
 * so the next group starts at or after its end: groups never overlap and stay in order. */
export function signGroups(signs: readonly Cue[]): SignGroup[] {
	const groups: SignGroup[] = [];
	for (const [start, end, text] of signs) {
		const last = groups.at(-1), held = Math.max(end, start + HOLD_MS);
		if (last && start < last.end) { last.end = Math.max(last.end, held); last.texts.push(text); }
		else groups.push({ start, end: held, texts: [text] });
	}
	return groups;
}

/** The group up at `ms` (start <= ms < end), or null. */
export function groupAt(groups: readonly SignGroup[], ms: number): SignGroup | null {
	let lo = 0, hi = groups.length; // the first group starting after ms is at hi
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (groups[mid].start <= ms) lo = mid + 1; else hi = mid;
	}
	const g = groups[lo - 1];
	return g && ms < g.end ? g : null;
}

/** `texts` in at most `count` columns, in order down each column, balanced by length (a column is closed once it holds
 * its share of the characters). */
export function columnsOf(texts: readonly string[], count: number): string[][] {
	const share = texts.reduce((n, t) => n + t.length, 0) / Math.max(1, count);
	const columns: string[][] = [[]];
	let filled = 0;
	for (const text of texts) {
		if (columns.at(-1)!.length && filled >= share * columns.length && columns.length < count) columns.push([]);
		columns.at(-1)!.push(text);
		filled += text.length;
	}
	return columns;
}
