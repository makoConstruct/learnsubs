import { describe, expect, it } from 'vitest';
import type { Word } from './learnsub';
import { breakTr } from './plan';
import { cols } from './width';

// The same cases as tests/test_render.py ColsTest: wrapping must agree with render.py.
describe('cols', () => {
	it('counts wide characters as two columns and combining marks as none', () => {
		expect(cols('我a')).toBe(3);
		expect(cols('한국')).toBe(4);
		expect(cols('ｱ')).toBe(1);
		expect(cols('ＡＢ')).toBe(4);
		expect(cols('é')).toBe(1);
		expect(cols('नमस्ते')).toBe(4);
	});

	// The same table is in tests/test_render.py (ColsTest.ZERO_WIDTH_CASES): keep the two equal.
	const ZERO_WIDTH_CASES: [string, number][] = [
		['\ufeff你好', 4], // a BOM before CJK
		['می\u200cخواهم', 7], // Persian میخواهم with its ZWNJ
		['\u0600١٢٣', 4], // Arabic number sign + digits: drawn, as before
		['\u0601\u0602\u0603\u0604\u0605\u06dd', 6], // the other drawn Arabic format characters
		['\u200b\u200c\u200d\u200e\u200f', 0], // ZWSP ZWNJ ZWJ LRM RLM
		['\u2060\u2061\u2062\u2063\u2064', 0], // WJ and the invisible math operators
		['\ufeff', 0],
		['你\u200b好\u2060吗', 6],
		['a\u200bb', 2],
		['\u200a\u00ad\u2065\u2010\u180e\u061c\u206a', 7] // neighbours outside the set keep one column
	];

	it.each(ZERO_WIDTH_CASES)('counts invisible format characters as no column: %j', (text, n) => {
		expect(cols(text)).toBe(n);
	});

	it('wraps a line with zero-width spaces as it would without them', () => {
		const words = (...surfaces: string[]) => surfaces.map((s) => ({ surface: s, core: s }) as Word);
		const plain = breakTr(words('你好', '世界'), 8, '');
		expect(plain).toEqual([[0, 1]]);
		expect(breakTr(words('你\u200b好', '世\u200b界'), 8, '')).toEqual(plain);
	});
});
