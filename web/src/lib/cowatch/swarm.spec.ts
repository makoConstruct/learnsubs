import { describe, expect, it } from 'vitest';
import { waitFor } from './swarm';

const MB = 2 ** 20;

describe('how long a peer waits before it could play to the end', () => {
	it('is nothing once what is missing comes faster than it is played', () => {
		expect(waitFor(0, 0, 100, Infinity)).toBe(0);
		expect(waitFor(100 * MB, 2 * MB, 60, Infinity)).toBe(0);
	});
	it('is what downloading takes beyond the playing time', () => {
		expect(waitFor(100 * MB, MB, 60, Infinity)).toBe(40);
	});
	it('cannot be told before any rate is measured', () => {
		expect(waitFor(100 * MB, 0, 60, Infinity)).toBeNull();
	});
	it('never ends when more would have to be held ahead than memory keeps', () => {
		expect(waitFor(100 * MB, MB, 60, 32 * MB)).toBe(Infinity);
		expect(waitFor(100 * MB, MB, 60, 64 * MB)).toBe(40);
	});
});
