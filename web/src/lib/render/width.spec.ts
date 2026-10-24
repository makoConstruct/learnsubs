import { describe, expect, it } from 'vitest';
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
});
