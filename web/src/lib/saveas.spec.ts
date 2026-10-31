import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REFERENCE_RULES } from './media/compatibility';
import { referenceRefused, rememberReferenceRefused } from './saveas';

describe('a refused reference', () => {
	let items: Record<string, string>;
	beforeEach(() => {
		items = {};
		vi.stubGlobal('localStorage', { getItem: (k: string) => items[k] ?? null, setItem: (k: string, v: string) => { items[k] = v; } });
	});
	afterEach(() => { vi.unstubAllGlobals(); });

	it('is remembered for its entry and file', () => {
		rememberReferenceRefused('entry', 'fp');
		expect(referenceRefused('entry', 'fp')).toBe(true);
		expect(referenceRefused('entry', 'other')).toBe(false);
		expect(referenceRefused('other', 'fp')).toBe(false);
	});
	it('is forgotten under other rules, including the refusals kept before rules were recorded', () => {
		items['no-reference:entry:fp'] = '1';
		items[`no-reference:${REFERENCE_RULES - 1}:entry:fp`] = '1';
		expect(referenceRefused('entry', 'fp')).toBe(false);
	});
});
