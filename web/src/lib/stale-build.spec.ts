import { describe, expect, it, vi } from 'vitest';
import { RELOAD_GAP, reloadForNewBuild } from './stale-build';

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
	const items = new Map<string, string>();
	return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => void items.set(k, v) };
}

describe('reloadForNewBuild', () => {
	it('reloads when the site answers', async () => {
		const reload = vi.fn();
		expect(await reloadForNewBuild({ reachable: async () => true, storage: memory(), now: 1000, reload })).toBe(true);
		expect(reload).toHaveBeenCalledOnce();
	});

	it('stays when the site does not answer (offline): reloading would lose the page', async () => {
		const reload = vi.fn();
		expect(await reloadForNewBuild({ reachable: async () => false, storage: memory(), now: 1000, reload })).toBe(false);
		expect(reload).not.toHaveBeenCalled();
	});

	it('reloads at most once in RELOAD_GAP, so a file missing from the new build too cannot loop', async () => {
		const storage = memory(), reload = vi.fn();
		await reloadForNewBuild({ reachable: async () => true, storage, now: 1000, reload });
		expect(await reloadForNewBuild({ reachable: async () => true, storage, now: 1000 + RELOAD_GAP - 1, reload })).toBe(false);
		expect(await reloadForNewBuild({ reachable: async () => true, storage, now: 1000 + RELOAD_GAP, reload })).toBe(true);
		expect(reload).toHaveBeenCalledTimes(2);
	});

	it('still reloads when storage is unavailable', async () => {
		const reload = vi.fn();
		const storage = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
		expect(await reloadForNewBuild({ reachable: async () => true, storage, now: 1000, reload })).toBe(true);
		expect(reload).toHaveBeenCalledOnce();
	});
});
