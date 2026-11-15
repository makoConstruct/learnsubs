import { describe, it, expect } from 'vitest';
import { DEFAULT_THEME, type Unit } from './learnsub';
import { plan } from './plan';
import { displayPlan, DEFAULT_LIMITS } from './pagination';
import { ABOVE_SIZES, parseSubtitleSizes, sizedLimits, sizedTheme } from './subtitle-size';

const word = (surface: string) => ({ surface, core: surface, start: 0, end: 1, below: surface });
const unit: Unit = {
	id: 1, start: 0, end: 5, influence: null,
	src_words: Array.from({ length: 12 }, () => word('wordword')),
	tr_words: Array.from({ length: 12 }, () => word('wordword'))
};
const shape = ({ srcLines, belowLines, trLines, height, margin, t0, t1 }: ReturnType<typeof plan>[number]) => ({ srcLines, belowLines, trLines, height, margin, t0, t1 });
const planned = (spoken: number, translation: number) =>
	plan([unit], sizedTheme({ ...DEFAULT_THEME, show_below: true }, { spoken, translation, above: 100, plain: 100 }), 'en')[0];

describe('subtitle sizes', () => {
	it('defaults to 100%, and drops what it doesn’t offer', () => {
		const all = { spoken: 100, translation: 100, above: 100, plain: 100 };
		expect(parseSubtitleSizes(null)).toEqual(all);
		expect(parseSubtitleSizes('not json')).toEqual(all);
		expect(parseSubtitleSizes('{"spoken":150,"translation":75,"above":125,"plain":200}')).toEqual({ spoken: 150, translation: 75, above: 125, plain: 200 });
		expect(parseSubtitleSizes('{"spoken":137,"translation":"150","plain":null}')).toEqual(all);
		expect(parseSubtitleSizes('{"above":200}')).toEqual(all);
		expect(parseSubtitleSizes('{"above":167}')).toEqual({ ...all, above: 167 });
	});
	it('at 100% plans exactly as the theme does', () => {
		const theme = { ...DEFAULT_THEME, show_below: true };
		expect(shape(planned(100, 100))).toEqual(shape(plan([unit], theme, 'en')[0]));
	});
	it('breaks lines sooner as text grows, so they stay on screen', () => {
		expect(planned(200, 100).srcLines.length).toBeGreaterThan(planned(100, 100).srcLines.length);
		expect(planned(100, 200).trLines.length).toBeGreaterThan(planned(100, 100).trLines.length);
		expect(planned(100, 100).height).toBeLessThan(planned(150, 150).height);
	});
	it('doesn’t split a block into pages just because its text is larger', () => {
		// A translation with no word links stays on every page, so only the spoken words can be split.
		const timed = Array.from({ length: 8 }, (_, i) => ({ surface: 'wordword', core: 'wordword', start: i * 0.5, end: i * 0.5 + 0.25 }));
		const short: Unit = { id: 1, start: 0, end: 4, influence: null, src_words: timed, tr_words: timed.map(({ surface, core }) => ({ surface, core })) };
		const sizes = { spoken: 200, translation: 200, above: 100, plain: 100 };
		expect(displayPlan([short], sizedTheme(DEFAULT_THEME, sizes), 'en', DEFAULT_LIMITS).length).toBeGreaterThan(1);
		expect(displayPlan([short], sizedTheme(DEFAULT_THEME, sizes), 'en', sizedLimits(sizes)).length).toBe(1);
	});
	it('scales the page limits with the larger size, and leaves them alone at 100%', () => {
		expect(sizedLimits({ spoken: 100, translation: 100, above: 100, plain: 200 })).toEqual(DEFAULT_LIMITS);
		expect(sizedLimits({ spoken: 75, translation: 200, above: 100, plain: 100 })).toMatchObject({ maxHeight: DEFAULT_LIMITS.maxHeight * 2, maxLines: DEFAULT_LIMITS.maxLines * 2, maxSeconds: DEFAULT_LIMITS.maxSeconds });
		expect(Number.isInteger(sizedLimits({ spoken: 125, translation: 100, above: 100, plain: 100 }).maxLines)).toBe(true);
	});
	it('scales limits it is given in place of the defaults', () => {
		const base = { ...DEFAULT_LIMITS, maxSeconds: 30, maxHeight: 100, maxLines: 3 };
		expect(sizedLimits({ spoken: 200, translation: 100, above: 100, plain: 100 }, base)).toEqual({ ...base, maxHeight: 200, maxLines: 6 });
	});
	it('breaks the romanized line by the spoken size, which draws it, not the translation size', () => {
		expect(planned(200, 75).belowLines.length).toBeGreaterThan(planned(100, 75).belowLines.length);
		expect(planned(100, 200).belowLines.length).toBe(planned(100, 100).belowLines.length);
	});
	it('draws the aid over the words at its own size of theirs', () => {
		const sized = (spoken: number, above: number) => sizedTheme(DEFAULT_THEME, { spoken, translation: 100, above, plain: 100 }).above_size;
		expect(sized(100, 100)).toBe(DEFAULT_THEME.above_size);
		expect(sized(100, 150)).toBe(DEFAULT_THEME.above_size * 1.5);
		expect(sized(200, 150)).toBe(DEFAULT_THEME.above_size * 3);
		expect(sized(100, Math.max(...ABOVE_SIZES))).toBeCloseTo(40, 0);
	});
});
