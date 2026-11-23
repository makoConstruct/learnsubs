import { describe, expect, it } from 'vitest';
import { parseP3, srgbToP3 } from './wide-gamut';

describe('Display P3', () => {
	it('converts sRGB channels to P3', () => {
		expect(srgbToP3([255, 255, 255]).map((c) => +c.toFixed(4))).toEqual([1, 1, 1]);
		expect(srgbToP3([0, 0, 0])).toEqual([0, 0, 0]);
		expect(srgbToP3([208, 208, 208]).map((c) => Math.round(c * 255))).toEqual([208, 208, 208]); // greys stay
		// sRGB's red sits inside P3 (CSS Color 4's worked value)
		srgbToP3([255, 0, 0]).forEach((c, k) => expect(c).toBeCloseTo([0.9175, 0.2003, 0.1386][k], 4));
	});

	it('reads a display-p3 colour', () => {
		expect(parseP3('color(display-p3 0.5126 0.8209 0.9989)')).toEqual([0.5126, 0.8209, 0.9989]);
		expect(() => parseP3('#70D3FF')).toThrow();
	});
});
