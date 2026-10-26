import { describe, expect, it } from 'vitest';
import { waitFor, waitForPieces } from './wait';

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

describe('how long a peer waits, on the film’s own schedule (its index)', () => {
	// 30 MB missing in 3 pieces, needed at 0, 5 and 30 s; 2 MB/s. Spread evenly over 60 s it would be no wait at all.
	const pieces = [[10 * MB, 0], [10 * MB, 5], [10 * MB, 30]] as const;
	it('is the most any piece, with all those before it, comes after it is needed', () => {
		expect(waitForPieces(pieces, 2 * MB, Infinity)).toBe(5);
		expect(waitForPieces(pieces, 6 * MB, Infinity)).toBeCloseTo(10 / 6);
		expect(waitForPieces([[10 * MB, 20]], 2 * MB, Infinity)).toBe(0);
		expect(waitFor(30 * MB, 2 * MB, 60, Infinity)).toBe(0);
	});
	it('is nothing with nothing missing, unknown without a rate, and never with more to hold ahead than memory keeps', () => {
		expect(waitForPieces([], 0, Infinity)).toBe(0);
		expect(waitForPieces(pieces, 0, Infinity)).toBeNull();
		expect(waitForPieces(pieces, 2 * MB, 8 * MB)).toBe(Infinity);
		expect(waitForPieces(pieces, 2 * MB, 16 * MB)).toBe(5);
	});
});
