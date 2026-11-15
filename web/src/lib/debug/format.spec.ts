import { describe, expect, it } from 'vitest';
import { num, seconds } from './format';

describe('num', () => {
	it('keeps three significant figures without dropping a place', () => {
		expect(num(150.2)).toBe('150');
		expect(num(99.96)).toBe('100');
		expect(num(2000.5)).toBe('2000');
		expect(num(0.62)).toBe('0.62');
		expect(num(0.6325893785848019)).toBe('0.633');
		expect(num(0.000123)).toBe('0.000123');
		expect(num(447)).toBe('447');
		expect(num(5000000)).toBe('5000000');
		expect(num(null)).toBe('—');
	});
});

describe('seconds', () => {
	it('says tenths under 10 s, whole seconds under 2 min, else minutes and seconds, rounding once', () => {
		expect(seconds(207)).toBe('0.2s');
		expect(seconds(41_400)).toBe('41s');
		expect(seconds(119_600)).toBe('2m00s');
		expect(seconds(179_600)).toBe('3m00s');
		expect(seconds(125_000)).toBe('2m05s');
	});
});
