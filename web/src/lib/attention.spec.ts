import { describe, expect, it } from 'vitest';
import { IDLE_MS, isAwake } from './attention.svelte.ts';

describe('the console page being seen and used', () => {
	const lastInput = 1_000_000;
	it('lasts IDLE_MS after the last input while the page is visible', () => {
		expect(isAwake(lastInput, lastInput, true)).toBe(true);
		expect(isAwake(lastInput + IDLE_MS - 1, lastInput, true)).toBe(true);
		expect(isAwake(lastInput + IDLE_MS, lastInput, true)).toBe(false);
	});
	it('is over whenever the page is hidden', () => {
		expect(isAwake(lastInput, lastInput, false)).toBe(false);
		expect(isAwake(lastInput + IDLE_MS - 1, lastInput, false)).toBe(false);
	});
	it('takes another idle time', () => {
		expect(isAwake(lastInput + 9, lastInput, true, 10)).toBe(true);
		expect(isAwake(lastInput + 10, lastInput, true, 10)).toBe(false);
	});
	it('is ten minutes by default', () => {
		expect(IDLE_MS).toBe(600_000);
	});
});
