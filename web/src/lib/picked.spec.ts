import { afterEach, describe, expect, it, vi } from 'vitest';

/** picked.svelte.ts with this browser storage: an object of what is kept, `null` for none at all, or 'throws' for a
 * private window, where reading and writing throw. */
async function picked(storage: Record<string, string> | null | 'throws') {
	vi.resetModules();
	if (storage === 'throws') vi.stubGlobal('localStorage', { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } });
	else if (storage) vi.stubGlobal('localStorage', { getItem: (k: string) => storage[k] ?? null, setItem: (k: string, v: string) => { storage[k] = v; } });
	else vi.stubGlobal('localStorage', undefined);
	return import('./picked.svelte.ts');
}
afterEach(() => vi.unstubAllGlobals());

describe('the Latin script choice', () => {
	it('is on until the viewer touches it', async () => {
		expect((await picked({})).latinScript()).toBe(true);
	});
	it('is kept in this browser and read back', async () => {
		const kept: Record<string, string> = {};
		const first = await picked(kept);
		first.setLatinScript(false);
		expect(first.latinScript()).toBe(false);
		expect(kept).toEqual({ latinScript: 'false' });
		expect((await picked(kept)).latinScript()).toBe(false);
		(await picked(kept)).setLatinScript(true);
		expect((await picked(kept)).latinScript()).toBe(true);
	});
	it('takes anything else that was kept there as untouched', async () => {
		expect((await picked({ latinScript: 'maybe' })).latinScript()).toBe(true);
	});
	it.each([['no storage', null], ['a private window', 'throws' as const]])('still answers and switches with %s', async (_, storage) => {
		const p = await picked(storage);
		expect(p.latinScript()).toBe(true);
		p.setLatinScript(false);
		expect(p.latinScript()).toBe(false);
	});
});
