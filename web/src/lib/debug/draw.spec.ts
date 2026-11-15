import { describe, expect, it } from 'vitest';
import { peak } from './draw';

describe('peak', () => {
	it('finds the loudest of a feature film\'s level (400,000 values) without spreading them into a call', () => {
		const values: (number | null)[] = Array.from({ length: 400_000 }, (_, k) => (k % 997) / 10_000);
		values[123_456] = 0.75;
		values[7] = null;
		expect(peak(values)).toBe(0.75);
		expect(peak([])).toBe(1e-6);
		expect(peak([null, 0])).toBe(1e-6);
	});
});
