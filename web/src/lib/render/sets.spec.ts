import { describe, expect, it } from 'vitest';
import type { Unit } from './learnsub';
import { sets } from './sets';

/** A unit of `nSrc` spoken and `nTr` translated words; sets reads only their counts and the unit's groups. */
const unit = (nSrc: number, nTr: number, groups?: [number[], number[]][]): Unit => ({
	id: 0, start: 0, end: 1, influence: null,
	src_words: Array.from({ length: nSrc }, (_, j) => ({ surface: `s${j}`, core: `s${j}`, start: j / 10, end: j / 10 + 0.05 })),
	tr_words: Array.from({ length: nTr }, (_, i) => ({ surface: `t${i}`, core: `t${i}` })),
	...(groups && { groups })
});

// Each `sharp` below is a sharpened matrix, [translated word][spoken word]; a cell above 0 is lit.
describe('sets', () => {
	it('makes each of the unit’s groups a set', () => {
		// Every word is in a group, so the matrix adds nothing: the groups are sets 0 and 1 by their first spoken words.
		const sharp = [[1, 1, 1], [1, 1, 1], [1, 1, 1]];
		expect(sets(unit(3, 3, [[[0, 1], [0]], [[2], [1, 2]]]), sharp)).toEqual({ src: [0, 0, 1], tr: [0, 1, 1] });
	});

	it('numbers groups by their first spoken word, whatever their order in the list', () => {
		expect(sets(unit(3, 2, [[[2], [1]], [[0, 1], [0]]]), [[1, 1, 1], [1, 1, 1]])).toEqual({ src: [0, 0, 1], tr: [0, 1] });
	});

	it('pairs each spoken word with the translated words whose brightest lit cell is with it', () => {
		// t0 -> s0, t1 -> s2, t2 -> s1: sets by first spoken word are s0 {t0}, s1 {t2}, s2 {t1}.
		expect(sets(unit(3, 3), [[0.9, 0, 0], [0, 0, 0.7], [0, 0.5, 0]])).toEqual({ src: [0, 1, 2], tr: [0, 2, 1] });
		// t0 and t1 both choose s1, so they are one set with it; s0, chosen by none, is in none.
		expect(sets(unit(2, 2), [[0, 0.4], [0.2, 0.3]])).toEqual({ src: [-1, 0], tr: [0, 0] });
	});

	it('sends a translated word with two lit cells to the brighter, a tie to the earlier spoken word', () => {
		// t0 is brighter with s1 (0.8 > 0.4); t1 is lit equally with both and goes to s0. Sets: s0 {t1}, s1 {t0}.
		expect(sets(unit(2, 2), [[0.4, 0.8], [0.6, 0.6]])).toEqual({ src: [0, 1], tr: [1, 0] });
	});

	it('counts only cells with spoken words in no group', () => {
		// Group {s0, t0}. t1's only lit cell is with s0, which is grouped, so t1 is in no set, and so is s1.
		expect(sets(unit(2, 2, [[[0], [0]]]), [[0.9, 0], [0.8, 0]])).toEqual({ src: [0, -1], tr: [0, -1] });
		// t1 is brightest with the grouped s0 but also lit with s1, which it goes with: set 1 {s1, t1}.
		expect(sets(unit(2, 2, [[[0], [0]]]), [[0.9, 0], [0.9, 0.3]])).toEqual({ src: [0, 1], tr: [0, 1] });
	});

	it('leaves a word with no lit cell in no set', () => {
		// t1 has no lit cell; s1 is chosen by no translated word.
		expect(sets(unit(2, 2), [[0.5, 0], [0, 0]])).toEqual({ src: [0, -1], tr: [0, -1] });
	});

	it('colours a unit without groups by pairs alone, and a dense row does not join two spoken words', () => {
		// s1 is lit with both t0 and t1, so connected cells would chain s0-t0-s1-t1-s2 into one set. Each translated word
		// goes with its brightest spoken word instead: s0 {t0} and s2 {t1}; s1, nobody's brightest, is in none.
		expect(sets(unit(3, 2), [[0.9, 0.5, 0], [0, 0.6, 0.8]])).toEqual({ src: [0, -1, 1], tr: [0, 1] });
		// Every cell lit: t0 -> s0 (0.9), t1 -> s2 (0.8), t2 -> s1 (0.7), three sets, not one.
		expect(sets(unit(3, 3), [[0.9, 0.4, 0.3], [0.3, 0.4, 0.8], [0.2, 0.7, 0.3]])).toEqual({ src: [0, 1, 2], tr: [0, 2, 1] });
	});

	it('gives a unit shown plainly no sets', () => {
		expect(sets(unit(2, 2, [[[0], [0, 1]]]), null)).toEqual({ src: [-1, -1], tr: [-1, -1] });
		expect(sets(unit(0, 2), null)).toEqual({ src: [], tr: [-1, -1] });
	});

	it('numbers groups and pairs together by their first spoken word', () => {
		// Group {s1, s3, t2}; the rest pair as t0 -> s4, t1 -> s0, t3 -> s2 (t2's row is grouped and not counted).
		// By first spoken word: s0 {t1} is 0, the group (s1) is 1, s2 {t3} is 2, s4 {t0} is 3.
		const sharp = [[0, 0, 0, 0, 0.7], [0.6, 0, 0, 0, 0], [0.9, 0.9, 0.9, 0.9, 0.9], [0, 0, 0.9, 0, 0]];
		expect(sets(unit(5, 4, [[[1, 3], [2]]]), sharp)).toEqual({ src: [0, 1, 2, 1, 3], tr: [3, 0, 1, 2] });
	});
});
