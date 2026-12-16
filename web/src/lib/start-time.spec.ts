import { describe, expect, it } from 'vitest';
import { startTime } from './start-time';

describe('startTime', () => {
	it('reads seconds, units and clock times', () => {
		expect(startTime('90')).toBe(90);
		expect(startTime('90s')).toBe(90);
		expect(startTime('12.5')).toBe(12.5);
		expect(startTime('1m30s')).toBe(90);
		expect(startTime('1m')).toBe(60);
		expect(startTime('1h2m3s')).toBe(3723);
		expect(startTime('1H5S')).toBe(3605);
		expect(startTime('1:30')).toBe(90);
		expect(startTime('1:02:03')).toBe(3723);
		expect(startTime('0:07.25')).toBe(7.25);
	});
	it('is null for nothing, zero or anything else', () => {
		for (const t of [null, '', '0', '0:00', 's', 'm', 'abc', '1:2:3:4', '-5', '1m30x', '1.5m', ':30'])
			expect(startTime(t)).toBeNull();
	});
});
