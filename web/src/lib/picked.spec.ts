import { afterEach, describe, expect, it, vi } from 'vitest';

/** picked.svelte.ts with this browser storage: an object of what is kept, `null` for none at all, or 'throws' for a
 * private window, where reading and writing throw. */
async function picked(storage: Record<string, string> | null | 'throws') {
	vi.resetModules();
	if (storage === 'throws') vi.stubGlobal('localStorage', { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } });
	else if (storage) vi.stubGlobal('localStorage', { getItem: (k: string) => storage[k] ?? null, setItem: (k: string, v: string) => { storage[k] = v; }, removeItem: (k: string) => { delete storage[k]; } });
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

describe('the Chinese script choice', () => {
	it('is unset until the viewer touches it', async () => {
		expect((await picked({})).chosenChineseScript()).toBeUndefined();
		expect((await picked({ chineseScript: 'maybe' })).chosenChineseScript()).toBeUndefined();
	});
	it('is kept in this browser and read back', async () => {
		const kept: Record<string, string> = {};
		(await picked(kept)).setChineseScript('Hant');
		expect(kept).toEqual({ chineseScript: 'Hant' });
		expect((await picked(kept)).chosenChineseScript()).toBe('Hant');
	});
	it('is cleared by setting none, and reads as unset again', async () => {
		const kept: Record<string, string> = { chineseScript: 'Hant' };
		const p = await picked(kept);
		p.setChineseScript(null);
		expect(p.chosenChineseScript()).toBeUndefined();
		expect(kept).toEqual({});
		expect((await picked(kept)).chosenChineseScript()).toBeUndefined();
	});
	it.each([['no storage', null], ['a private window', 'throws' as const]])('still switches with %s', async (_, storage) => {
		const p = await picked(storage);
		p.setChineseScript('Hans');
		expect(p.chosenChineseScript()).toBe('Hans');
	});
});

describe('the spoken line\'s Chinese script choice', () => {
	it('is unset until the viewer touches it, whatever else was kept there', async () => {
		expect((await picked({})).chosenSpokenChineseScript()).toBeUndefined();
		expect((await picked({ spokenChineseScript: 'maybe' })).chosenSpokenChineseScript()).toBeUndefined();
		expect((await picked({ chineseScript: 'Hant' })).chosenSpokenChineseScript()).toBeUndefined();
	});
	it('is kept in this browser apart from the reader\'s, and read back', async () => {
		const kept: Record<string, string> = { chineseScript: 'Hans' };
		const p = await picked(kept);
		p.setSpokenChineseScript('Hant');
		expect(p.chosenSpokenChineseScript()).toBe('Hant');
		expect(p.chosenChineseScript()).toBe('Hans');
		expect(kept).toEqual({ chineseScript: 'Hans', spokenChineseScript: 'Hant' });
		const again = await picked(kept);
		expect(again.chosenSpokenChineseScript()).toBe('Hant');
		expect(again.chosenChineseScript()).toBe('Hans');
	});
	it('is cleared by setting none, and reads as unset again', async () => {
		const kept: Record<string, string> = { spokenChineseScript: 'Hant' };
		const p = await picked(kept);
		p.setSpokenChineseScript(null);
		expect(p.chosenSpokenChineseScript()).toBeUndefined();
		expect(kept).toEqual({});
		expect((await picked(kept)).chosenSpokenChineseScript()).toBeUndefined();
	});
	it.each([['no storage', null], ['a private window', 'throws' as const]])('still switches with %s', async (_, storage) => {
		const p = await picked(storage);
		p.setSpokenChineseScript('Hans');
		expect(p.chosenSpokenChineseScript()).toBe('Hans');
		expect(p.chosenChineseScript()).toBeUndefined();
	});
});

describe('the reading-aid switches', () => {
	it('are unset until the viewer touches them, and go by whether the language is their own', async () => {
		const p = await picked({});
		expect(p.readings).toEqual({ above: undefined, below: undefined });
		expect(p.readingsFor('ja', 'en')).toEqual({ above: true, below: true });
		expect(p.readingsFor('ja', 'ja')).toEqual({ above: false, below: false });
	});
	it('are read from the names they were kept under before they were called above and below', async () => {
		const p = await picked({ readings: '{"furigana":false,"romaji":true}' });
		expect(p.readings).toEqual({ above: false, below: true });
		expect(p.readingsFor('ja', 'en')).toEqual({ above: false, below: true });
	});
	it('take the new names first, and keep only those', async () => {
		const kept = { readings: '{"above":true,"furigana":false}' };
		const p = await picked(kept);
		expect(p.readings).toEqual({ above: true, below: undefined });
		p.readings.below = false;
		p.keepReadings();
		expect(JSON.parse(kept.readings)).toEqual({ above: true, below: false });
	});
});

describe('the preference for the best version', () => {
	it('is off unless kept on', async () => {
		expect((await picked({})).bestVersion.on).toBe(false);
		expect((await picked({ 'best-version': 'maybe' })).bestVersion.on).toBe(false);
		expect((await picked('throws')).bestVersion.on).toBe(false);
	});
	it('is kept in this browser and read back', async () => {
		const kept: Record<string, string> = {};
		const p = await picked(kept);
		p.bestVersion.on = true;
		p.keepBestVersion();
		expect(kept).toEqual({ 'best-version': 'true' });
		expect((await picked(kept)).bestVersion.on).toBe(true);
	});
	it('still switches in a private window', async () => {
		const p = await picked('throws');
		p.bestVersion.on = true;
		expect(() => p.keepBestVersion()).not.toThrow();
		expect(p.bestVersion.on).toBe(true);
	});
});
