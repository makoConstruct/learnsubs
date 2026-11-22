/** A unit's sets: the words that go together, each set coloured as one when the player is paused. */
import type { Unit } from './learnsub';

/** For each spoken and each translated word of `unit`, the number of its set, or -1 for a word in no set. `sharp` is the
 * unit's sharpened matrix (plan.ts planUnit), null for a unit shown plainly, which has no sets. Each of the unit's
 * groups is a set. Among the words in no group, each translated word with a lit cell (above 0) with a spoken word in no
 * group goes with the spoken word of its brightest such cell, a tie to the earlier spoken word, and each spoken word so
 * chosen is a set with the translated words that chose it. Sets are numbered from 0 by their first spoken word. */
export function sets(unit: Unit, sharp: number[][] | null): { src: number[]; tr: number[] } {
	const src = unit.src_words.map(() => -1), tr = unit.tr_words.map(() => -1);
	if (!sharp) return { src, tr };
	const found: [number[], number[]][] = [...(unit.groups ?? [])];
	const groupedSrc = new Set(found.flatMap(([s]) => s)), groupedTr = new Set(found.flatMap(([, t]) => t));
	const chosen = new Map<number, number[]>();
	sharp.forEach((row, i) => {
		if (groupedTr.has(i)) return;
		let best = -1;
		row.forEach((x, j) => {
			if (x > 0 && !groupedSrc.has(j) && (best < 0 || x > row[best])) best = j;
		});
		if (best >= 0) chosen.set(best, [...(chosen.get(best) ?? []), i]);
	});
	for (const [j, rows] of chosen) found.push([[j], rows]);
	found.sort((a, b) => a[0][0] - b[0][0]).forEach(([s, t], n) => {
		for (const j of s) src[j] = n;
		for (const i of t) tr[i] = n;
	});
	return { src, tr };
}
