import { describe, expect, it } from 'vitest';
import type { Item, Matching, StageFile, Track } from './bundle';
import { WARN_DT_MS, comparePairs, compareLineOf, dtColour, dtShare, equalPairs, filterLines, hybridWords, linePairs, lineRows, pairStroke, sortLines, summaryOf, timeOrigin, words } from './compare';

const item = (id: string | number, t0: number, t1: number, extra: Partial<Item> = {}): Item =>
	({ id: String(id), t0, t1, text: '', attrs: {}, from: [], ...extra });
const track = (id: string, items: Item[]): Track => ({ id, name: id, kind: 'interval', items });
const file = (stage: string, variant: string | null, tracks: Track[], matchings: Matching[] = [], data = {}): StageFile =>
	({ stage, variant, translation: null, tracks, matchings, data });
const word = (id: number, t0: number, text: string, attrs: Record<string, unknown>) => item(id, t0, t0 + 400, { text, attrs });
const cells = (side: string, ids: number[], texts: string[]) => ids.map((k, n) => ({ ref: `${side}.src.words/${k}`, text: texts[n] }));

// Line 0: subtitle words 0-2 (今日 は いい), heard words 0, 1 (今日 いい): 今日 equal (+50), は only written, いい equal
// (+600). A non-square line: 3 rows, 2 cols, so matrix [col][row] read the wrong way round would pair other words.
// Line 1: subtitle words 3, 4 (駅 まで), heard 2, 3, 5 (駅 に はい): 駅 equal (subtitle word untimed: no dt), まで/に
// different, はい only heard. Heard word 4 is untimed. Heard word 6 (えっと) is heard outside every line.
const subWords = [word(0, 1000, '今日', { line: 0, score: 0.9 }), word(1, 1500, 'は', { line: 0, score: 0.2 }), word(2, 2000, 'いい', { line: 0, score: null }),
	word(3, 9000, '駅', { line: 1, score: 0.8, timed: false }), word(4, 9800, 'まで', { line: 1, score: 0.4 })];
const heardWords = [word(0, 1050, '今日', {}), word(1, 2600, 'いい', {}), word(2, 9100, 'えき', {}), word(3, 9900, 'に', {}),
	word(4, 9000, 'ね', { timed: false }), word(5, 10_500, 'はい', {}), word(6, 18_000, 'えっと', {})];
const m0: Matching = { id: 'compare.line.0', kind: 'compare', t0: 1000, t1: 2400, rows: cells('subtitles', [0, 1, 2], ['今日', 'は', 'いい']),
	cols: cells('transcript', [0, 1], ['今日', 'いい']), matrices: { equal: [[1, 0, 0], [0, 0, 1]] }, attrs: { line: 0 } };
const m1: Matching = { id: 'compare.line.1', kind: 'compare', t0: 9000, t1: 10_200, rows: cells('subtitles', [3, 4], ['駅', 'まで']),
	cols: cells('transcript', [2, 3, 5], ['えき', 'に', 'はい']), matrices: { equal: [[1, 0], [0, 0], [0, 0]] }, attrs: { line: 1 } };
const disagreements = [
	item(0, 1500, 1900, { attrs: { kind: 'only-written', line: 0, dt_ms: null }, from: ['subtitles.src.words/1'] }),
	item(1, 9800, 10_300, { attrs: { kind: 'different', line: 1, dt_ms: 100 }, from: ['subtitles.src.words/4', 'transcript.src.words/3'] }),
	item(2, 10_500, 10_900, { attrs: { kind: 'only-heard', line: 1, dt_ms: null }, from: ['transcript.src.words/5'] }),
	item(3, 18_000, 18_400, { attrs: { kind: 'only-heard', line: null, dt_ms: null }, from: ['transcript.src.words/6'] })
];
const numbers = [
	{ line: 0, heard_frac: 0.8, equal: 2, different: 0, 'only-written': 1, 'only-heard': 0, dt_ms: 325 },
	{ line: 1, heard_frac: 0.5, equal: 1, different: 1, 'only-written': 0, 'only-heard': 1, dt_ms: null },
	{ line: 2, heard_frac: null, equal: 0, different: 0, 'only-written': 0, 'only-heard': 0, dt_ms: null }
];
const summary = { equal: 3, different: 1, 'only-written': 1, 'only-heard': 2, only_heard_outside: 1, written: 5, heard: 7, heard_frac: 0.7, dt_abs_median_ms: 325, dt_abs_p90_ms: 600 };
const subLines = [item(0, 1000, 2400, { text: '今日はいい' }), item(1, 9000, 10_200, { text: '駅まで' }), item(2, 12_000, 13_000, { text: '……' })];
const stages: StageFile[] = [
	file('align', 'subtitles', [track('subtitles.src.words', subWords)]),
	file('source', 'subtitles', [track('subtitles.src.lines', subLines)]),
	file('align', 'transcript', [track('transcript.src.words', heardWords)]),
	file('compare', null, [track('compare.disagreements', disagreements)], [m0, m1], { summary, lines: numbers })
];

describe('equalPairs', () => {
	it('reads the matrix as [col][row] on a line with more rows than cols', () => {
		expect(equalPairs(m0)).toEqual([{ row: 0, col: 0 }, { row: 2, col: 1 }]);
		expect(equalPairs(m1)).toEqual([{ row: 0, col: 0 }]);
	});
	it('has none without an equal matrix', () => {
		expect(equalPairs({ ...m0, matrices: {} })).toEqual([]);
	});
});

describe('linePairs', () => {
	it('pairs the equal words with the dt their starts give, and the line\'s disagreements by their words', () => {
		expect(linePairs(stages, m0)).toEqual([
			{ kind: 'equal', row: 0, col: 0, dt: 50, item: null },
			{ kind: 'equal', row: 2, col: 1, dt: 600, item: null },
			{ kind: 'only-written', row: 1, col: null, dt: null, item: 'compare.disagreements/0' }
		]);
	});
	it('gives no dt where a word is untimed, the recorded dt to a different pair, and leaves out a word heard outside every line', () => {
		expect(linePairs(stages, m1)).toEqual([
			{ kind: 'equal', row: 0, col: 0, dt: null, item: null },
			{ kind: 'different', row: 1, col: 1, dt: 100, item: 'compare.disagreements/1' },
			{ kind: 'only-heard', row: null, col: 2, dt: null, item: 'compare.disagreements/2' }
		]);
	});
});

describe('lineRows', () => {
	const rows = lineRows(stages);
	it('is every line with its numbers, its time and text, its matching, and its equal words\' widest |dt|', () => {
		expect(rows.map((r) => [r.line, r.t0, r.text, r.matching, r.maxDt, r.disagree])).toEqual([
			[0, 1000, '今日はいい', 'compare.line.0', 600, 1], [1, 9000, '駅まで', 'compare.line.1', null, 2], [2, 12_000, '……', null, null, 0]]);
		expect(rows[0]).toMatchObject({ heard_frac: 0.8, equal: 2, 'only-written': 1, dt_ms: 325 });
	});
	it('reads the summary', () => {
		expect(summaryOf(stages)).toEqual(summary);
		expect(summaryOf(stages.slice(0, 3))).toBeNull();
	});
	it('sorts by a column either way, lines without a value last both ways', () => {
		expect(sortLines(rows, 'heard_frac', 'asc').map((r) => r.line)).toEqual([1, 0, 2]);
		expect(sortLines(rows, 'heard_frac', 'desc').map((r) => r.line)).toEqual([0, 1, 2]);
		expect(sortLines(rows, 'maxDt', 'asc').map((r) => r.line)).toEqual([0, 1, 2]);
		expect(sortLines(rows, 'maxDt', 'desc').map((r) => r.line)).toEqual([0, 1, 2]);
		expect(sortLines(rows, 't0', 'desc').map((r) => r.line)).toEqual([2, 1, 0]);
		expect(sortLines(rows, 'only-heard', 'desc').map((r) => r.line)).toEqual([1, 0, 2]);
		expect(sortLines(rows, 'text', 'asc').map((r) => r.line)).toEqual([2, 0, 1]);
		expect(rows.map((r) => r.line)).toEqual([0, 1, 2]); // not in place
	});
	it('filters to lines with a disagreement, and to lines whose equal words are more than N ms apart', () => {
		expect(filterLines(rows, { disagreeing: true, apart: null }).map((r) => r.line)).toEqual([0, 1]);
		expect(filterLines(rows, { disagreeing: false, apart: 300 }).map((r) => r.line)).toEqual([0]);
		expect(filterLines(rows, { disagreeing: false, apart: 600 }).map((r) => r.line)).toEqual([]);
		expect(filterLines(rows, { disagreeing: false, apart: null })).toHaveLength(3);
	});
});

describe('the dt scale', () => {
	it('grows from 0 at no dt to 1 at WARN_DT_MS and past it, either sign', () => {
		expect(WARN_DT_MS).toBe(500);
		expect([0, 250, -250, 500, 1200].map(dtShare)).toEqual([0, 0.5, 0.5, 1, 1]);
		expect(dtShare(null)).toBeNull();
	});
	it('is neutral at 0 and the warning colour at 500 ms', () => {
		expect(dtColour(0)).toBe('color-mix(in srgb, var(--c-dt) 0%, var(--c-near))');
		expect(dtColour(-125)).toBe('color-mix(in srgb, var(--c-dt) 25%, var(--c-near))');
		expect(dtColour(900)).toBe('color-mix(in srgb, var(--c-dt) 100%, var(--c-near))');
		expect(dtColour(null)).toBe('var(--dim)');
	});
	it('draws an equal pair without a dt dotted, apart from one at dt 0, and a different pair dashed', () => {
		const pair = (kind: 'equal' | 'different', dt: number | null) => ({ kind, row: 0, col: 0, dt, item: null });
		expect(pairStroke(pair('equal', 0))).toEqual({ stroke: dtColour(0), dash: undefined });
		expect(pairStroke(pair('equal', 600))).toEqual({ stroke: dtColour(600), dash: undefined });
		expect(pairStroke(pair('equal', null))).toEqual({ stroke: 'var(--dim)', dash: '1 3' });
		expect(pairStroke(pair('different', 100))).toEqual({ stroke: 'var(--c-differ)', dash: '4 3' });
	});
});

describe('the hybrid', () => {
	// Hybrid lines: 0 as subtitle line 0; 1 merges subtitle line 1 and more; 2 overlaps subtitle line 0's end by 100 ms.
	const hybrid = [
		file('align', 'hybrid', [track('hybrid.src.words', [word(0, 1050, '今日', { line: 0 }), word(1, 1500, 'は', { line: 0 }), word(2, 2100, 'いい', { line: 0 }),
			word(3, 9000, '駅', { line: 1 }), word(4, 9900, 'まで', { line: 1, timed: false }), word(5, 2400, 'よ', { line: 2 }),
			word(6, 9100, '駅', { line: 1 }), word(7, 18_000, 'えっと', { line: 1 }), word(8, 1050, 'あ', { line: 0 }), word(9, 9900, 'まで', { line: 1 })])]),
		file('source', 'hybrid', [track('hybrid.src.lines', [item(0, 1000, 2400), item(1, 8800, 11_000), item(2, 2300, 3300)])])
	];
	const all = [...stages, ...hybrid];
	it('finds the words of the hybrid\'s lines overlapping the subtitle line by at least half the shorter of the two', () => {
		const refs = (k: number) => hybridWords(all, subLines[k]).map((w) => Number(w.ref.split('/')[1]));
		expect(refs(0)).toEqual([0, 1, 2, 8]);
		expect(refs(1)).toEqual([3, 4, 6, 7, 9]);
		expect(hybridWords(all, subLines[2])).toEqual([]);
		expect(hybridWords(stages, subLines[0])).toEqual([]);
	});
	it('tells where a hybrid word\'s start came from when it equals a word of the line\'s with its text', () => {
		const at = (k: number) => { const line = [0, 1, 2, 8].includes(k) ? 0 : 1;
			return timeOrigin(all, hybridWords(all, subLines[line]).find((w) => w.ref === `hybrid.src.words/${k}`)!.item, [m0, m1][line]); };
		expect(at(0)).toMatchObject({ from: 'transcript', word: 'transcript.src.words/0' });
		expect(at(1)).toMatchObject({ from: 'subtitle', word: 'subtitles.src.words/1' });
		expect(at(2)).toEqual({ from: 'own' });
		// The subtitle word 駅 and the heard ね start where it does, but untimed (at their line's start): its own.
		expect(at(3)).toEqual({ from: 'own' });
		expect(at(4)).toEqual({ from: 'untimed' });
		// 駅 at えき's start: えき is the equal partner of the subtitle word 駅 (the same comparison key), so the transcript's.
		expect(at(6)).toMatchObject({ from: 'transcript', word: 'transcript.src.words/2' });
		// A word at the start of えっと, heard far from this line (in no word of it): its own, however equal the start.
		expect(at(7)).toEqual({ from: 'own' });
		// あ at 今日's start in its own line: another text, so its own.
		expect(at(8)).toEqual({ from: 'own' });
		// まで at に's start: に is まで's different partner (another key), so not the transcript's.
		expect(at(9)).toEqual({ from: 'own' });
	});
	it('says both when a start is both sides\' (dt 0), and prefers a word of the same text', () => {
		const tied = [file('align', 'subtitles', [track('subtitles.src.words', [word(0, 500, 'あ', {}), word(1, 500, 'い', {})])]),
			file('align', 'transcript', [track('transcript.src.words', [word(0, 500, 'い', {})])])];
		const m: Matching = { ...m0, rows: cells('subtitles', [0, 1], ['あ', 'い']), cols: cells('transcript', [0], ['い']), matrices: { equal: [[0, 1]] } };
		expect(timeOrigin(tied, word(9, 500, 'い', {}), m)).toEqual({ from: 'both', word: 'subtitles.src.words/1', heard: 'transcript.src.words/0' });
	});
	it('says its own when the hybrid word or the word at its start has no text: nothing says they are one word', () => {
		const tied = [file('align', 'subtitles', [track('subtitles.src.words', [word(0, 500, 'あ', {}), word(1, 500, '', {})])]),
			file('align', 'transcript', [track('transcript.src.words', [word(0, 500, 'あ', {})])])];
		const m: Matching = { ...m0, rows: cells('subtitles', [0, 1], ['あ', '']), cols: cells('transcript', [0], ['あ']), matrices: { equal: [[1, 0]] } };
		expect(timeOrigin(tied, word(9, 500, '', {}), m)).toEqual({ from: 'own' });
		const textless: Matching = { ...m, rows: cells('subtitles', [1], ['']), cols: cells('transcript', [0], ['']), matrices: { equal: [[0]] } };
		expect(timeOrigin(tied, word(9, 500, 'あ', {}), textless)).toEqual({ from: 'own' });
	});
});

describe('comparePairs', () => {
	it('is every equal and different pair with both words, by the earlier start, saying which have an untimed word', () => {
		expect(comparePairs(stages)).toEqual([
			{ a: 'subtitles.src.words/0', b: 'transcript.src.words/0', t0: 1000, t1: 1050, different: false, untimed: false },
			{ a: 'subtitles.src.words/2', b: 'transcript.src.words/1', t0: 2000, t1: 2600, different: false, untimed: false },
			// 駅 is untimed (its line's start): the 100 ms between the starts wasn't measured.
			{ a: 'subtitles.src.words/3', b: 'transcript.src.words/2', t0: 9000, t1: 9100, different: false, untimed: true },
			{ a: 'subtitles.src.words/4', b: 'transcript.src.words/3', t0: 9800, t1: 9900, different: true, untimed: false }
		]);
	});
});

describe('compareLineOf', () => {
	it('is the compared line a reference is of, null for a word heard outside every line, undefined for anything else', () => {
		expect(compareLineOf(stages, 'subtitles.src.lines/2')).toBe(2);
		expect(compareLineOf(stages, 'subtitles.src.words/4')).toBe(1);
		expect(compareLineOf(stages, 'transcript.src.words/5')).toBe(1);
		expect(compareLineOf(stages, 'compare.disagreements/0')).toBe(0);
		expect(compareLineOf(stages, 'compare.disagreements/3')).toBeNull();
		expect(compareLineOf(stages, 'transcript.src.words/6')).toBeNull();
		// A transcript word in no pair (punctuation alone has no key) isn't heard outside: it isn't compared at all.
		expect(compareLineOf(stages, 'transcript.src.words/4')).toBeUndefined();
		expect(compareLineOf(stages, 'transcript.gloss.units/1')).toBeUndefined();
	});
	it('indexes the source words by reference', () => {
		expect(words(stages).get('transcript.src.words/3')?.text).toBe('に');
	});
});

describe('the kinds the comparison tells apart', () => {
	// Line 0: subtitle words 0, 1 (今月 金) and heard word 0 (今月金): one run cut differently, equal, its dt (+70)
	// recorded on its first pair only; subtitle word 2 (なあ) and heard word 1 (な): spelling. Heard word 2 (ん) is a
	// sound only heard. Line 1: subtitle word 3 (要) and heard word 3 (洋): different, a homophone.
	const sw = [word(0, 5380, '今月', { line: 0 }), word(1, 5620, '金', { line: 0 }), word(2, 6000, 'なあ', { line: 0 }), word(3, 9000, '要', { line: 1 })];
	const hw = [word(0, 5450, '今月金', {}), word(1, 6010, 'な', {}), word(2, 6500, 'ん', {}), word(3, 9030, '洋', {})];
	const n0: Matching = { id: 'compare.line.0', kind: 'compare', t0: 5000, t1: 7000, rows: cells('subtitles', [0, 1, 2], ['今月', '金', 'なあ']),
		cols: cells('transcript', [0, 1, 2], ['今月金', 'な', 'ん']),
		matrices: { equal: [[1, 1, 0], [0, 0, 0], [0, 0, 0]], split: [[1, 1, 0], [0, 0, 0], [0, 0, 0]], dt_ms: [[70, null, null], [null, null, 10], [null, null, null]] },
		attrs: { line: 0 } };
	const n1: Matching = { id: 'compare.line.1', kind: 'compare', t0: 9000, t1: 9500, rows: cells('subtitles', [3], ['要']), cols: cells('transcript', [3], ['洋']),
		matrices: { equal: [[0]], dt_ms: [[30]] }, attrs: { line: 1 } };
	const loud = [item(0, 9000, 9430, { attrs: { kind: 'different', line: 1, dt_ms: 30, notes: ['homophone'] }, from: ['subtitles.src.words/3', 'transcript.src.words/3'] })];
	const minor = [item(0, 6000, 6410, { attrs: { kind: 'spelling', line: 0, dt_ms: 10 }, from: ['subtitles.src.words/2', 'transcript.src.words/1'] }),
		item(1, 6500, 6900, { attrs: { kind: 'sound', line: 0, dt_ms: null }, from: ['transcript.src.words/2'] })];
	const told = { equal: 2, spelling: 1, sound: 1, different: 1, 'only-written': 0, 'only-heard': 0, disagreements: 1, only_heard_outside: 0, written: 4, heard: 4,
		notes: { split: 2, script: 0, homophone: 1 }, strict: { equal: 1, different: 3, 'only-written': 1, 'only-heard': 1 },
		heard_frac: 1, dt_abs_median_ms: 70, dt_abs_p90_ms: 70 };
	const lines = [{ line: 0, heard_frac: 1, equal: 2, spelling: 1, sound: 1, different: 0, 'only-written': 0, 'only-heard': 0, dt_ms: 70 },
		{ line: 1, heard_frac: 1, equal: 0, spelling: 0, sound: 0, different: 1, 'only-written': 0, 'only-heard': 0, dt_ms: null }];
	const kinds: StageFile[] = [
		file('align', 'subtitles', [track('subtitles.src.words', sw)]),
		file('source', 'subtitles', [track('subtitles.src.lines', [item(0, 5000, 7000, { text: '今月 金 なあ' }), item(1, 9000, 9500, { text: '要' })])]),
		file('align', 'transcript', [track('transcript.src.words', hw)]),
		file('compare', null, [track('compare.disagreements', loud), track('compare.minor', minor)], [n0, n1], { summary: told, lines })
	];
	it('takes an equal pair\'s dt as recorded, none on a run\'s words but its first, and marks a run cut differently', () => {
		expect(linePairs(kinds, n0)).toEqual([
			{ kind: 'equal', row: 0, col: 0, dt: 70, item: null, notes: ['split'] },
			{ kind: 'equal', row: 1, col: 0, dt: null, item: null, notes: ['split'] },
			{ kind: 'spelling', row: 2, col: 1, dt: 10, item: 'compare.minor/0' },
			{ kind: 'sound', row: null, col: 2, dt: null, item: 'compare.minor/1' }
		]);
		expect(linePairs(kinds, n1)).toEqual([{ kind: 'different', row: 0, col: 0, dt: 30, item: 'compare.disagreements/0', notes: ['homophone'] }]);
	});
	it('counts spelling and sounds apart from the disagreements, and reads a line recorded before them as having none', () => {
		const rows = lineRows(kinds);
		expect(rows.map((r) => [r.line, r.disagree, r.minor, r.spelling, r.sound])).toEqual([[0, 0, 2, 1, 1], [1, 1, 0, 0, 0]]);
		expect(lineRows(stages).map((r) => [r.minor, r.spelling, r.sound])).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
		expect(filterLines(rows, { disagreeing: false, minor: true, apart: null }).map((r) => r.line)).toEqual([0]);
		expect(filterLines(rows, { disagreeing: true, apart: null }).map((r) => r.line)).toEqual([1]);
		expect(sortLines(rows, 'sound', 'desc').map((r) => r.line)).toEqual([0, 1]);
	});
	it('draws spelling and a sound quietly, apart from a different pair', () => {
		const [, , spelling] = linePairs(kinds, n0);
		expect(pairStroke(spelling)).toEqual({ stroke: 'var(--c-minor)', dash: '2 3' });
		expect(pairStroke(linePairs(kinds, n1)[0])).toEqual({ stroke: 'var(--c-differ)', dash: '4 3' });
	});
	it('joins on the timeline spelling as an equal pair is, a homophone as a different one', () => {
		expect(comparePairs(kinds).map((p) => [p.a, p.b, p.different])).toEqual([
			['subtitles.src.words/0', 'transcript.src.words/0', false], ['subtitles.src.words/1', 'transcript.src.words/0', false],
			['subtitles.src.words/2', 'transcript.src.words/1', false], ['subtitles.src.words/3', 'transcript.src.words/3', true]]);
	});
	it('finds the line of a spelling or a sound', () => {
		expect(compareLineOf(kinds, 'compare.minor/1')).toBe(0);
		expect(compareLineOf(kinds, 'transcript.src.words/2')).toBe(0);
	});
	it('reads the strict count and the notes in the summary', () => {
		expect(summaryOf(kinds)).toMatchObject({ disagreements: 1, strict: { different: 3 }, notes: { split: 2, homophone: 1 } });
	});
});
