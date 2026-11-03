import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row, Rows } from './store';
import { roomHash, sign, verify, type Rec } from './wire';

const TOKEN = 'session-token';

/** What IndexedDB does to what it's given: rows are stored as structured clones, and come back apart from what went in. */
function disk(): Rows & { saved: Map<string, Row> } {
	const saved = new Map<string, Row>();
	return {
		saved,
		get: async (token) => structuredClone(saved.get(token)),
		change: async (token, f) => { saved.set(token, structuredClone(f(structuredClone(saved.get(token))))); },
		tokens: async () => [...saved].sort(([, a], [, b]) => a.at - b.at).map(([token]) => token),
		drop: async (tokens) => { for (const token of tokens) saved.delete(token); }
	};
}
/** A page load: nothing in memory survives, what's on `rows` does. */
async function page(rows?: Rows) {
	vi.resetModules();
	const store = await import('./store');
	if (rows) store.useRows(rows);
	return store;
}
const works = async ({ pair }: { pair: CryptoKeyPair }) => {
	const data = new Uint8Array([1, 2, 3]);
	return crypto.subtle.verify('Ed25519', pair.publicKey, await crypto.subtle.sign('Ed25519', pair.privateKey, data), data);
};
const signed = async (token: string, signer: CryptoKey, author: string, seq: number): Promise<Rec> =>
	sign(await roomHash(token), signer, { author, seq, at: 1_790_000_000_000, body: { kind: 'chat', film: 'abcd1234', t: 12.5, text: 'hello' } });

let releases: (() => void)[] = [];
afterEach(async () => {
	vi.unstubAllGlobals();
	await Promise.all(releases.map(released));
	releases = [];
});
const holding = async (store: Awaited<ReturnType<typeof page>>, token: string, key: string) => {
	const release = await store.holdTab(token, key);
	if (!release) throw new Error('not held');
	releases.push(release);
	return release;
};

/** A release lets the lock go a moment later. */
const released = async (release: () => void) => {
	release();
	await vi.waitFor(async () => expect((await navigator.locks.query()).held).toEqual([]));
};

describe('keysFor', () => {
	it('the same token gets the same key', async () => {
		const store = await page(disk());
		expect((await store.keysFor(TOKEN, 'tab')).key).toBe((await store.keysFor(TOKEN, 'tab')).key);
	});

	it('another token gets another key', async () => {
		const store = await page(disk());
		expect((await store.keysFor(TOKEN, 'tab')).key).not.toBe((await store.keysFor('other', 'tab')).key);
	});

	it("a key isn't extractable", async () => {
		const rows = disk();
		const { pair } = await (await page(rows)).keysFor(TOKEN, 'tab');
		expect(pair.privateKey.extractable).toBe(false);
		await expect(crypto.subtle.exportKey('pkcs8', pair.privateKey)).rejects.toThrow();
		const restored = await (await page(rows)).keysFor(TOKEN, 'tab');
		expect(restored.pair.privateKey.extractable).toBe(false);
	});

	it('a reload reuses its key, and the key still signs', async () => {
		const rows = disk();
		const before = await page(rows), { key } = await before.keysFor(TOKEN, 'tab');
		await holding(before, TOKEN, key); // a page's locks may outlast it for a moment
		const again = await (await page(rows)).keysFor(TOKEN, 'tab');
		expect(again.key).toBe(key);
		expect(await works(again)).toBe(true);
	});

	it('a second tab gets a new key', async () => {
		const rows = disk();
		const first = await page(rows), { key } = await first.keysFor(TOKEN, 'one');
		await holding(first, TOKEN, key);
		const second = await page(rows);
		const other = await second.keysFor(TOKEN, 'two');
		expect(other.key).not.toBe(key);
		await holding(second, TOKEN, other.key);
		// and each keeps its own on reload
		expect((await (await page(rows)).keysFor(TOKEN, 'one')).key).toBe(key);
		expect((await (await page(rows)).keysFor(TOKEN, 'two')).key).toBe(other.key);
	});

	it('a new tab takes back a key no tab is holding', async () => {
		const rows = disk();
		const first = await page(rows), { key } = await first.keysFor(TOKEN, 'closed');
		await released(await holding(first, TOKEN, key));
		expect((await (await page(rows)).keysFor(TOKEN, 'new')).key).toBe(key);
	});

	it('a tab whose name was copied, as Duplicate Tab does, gets a new key under a new name', async () => {
		const rows = disk();
		const first = await page(rows), { key } = await first.keysFor(TOKEN, 'copied');
		await holding(first, TOKEN, key);
		const copy = await page(rows);
		expect((await copy.keysFor(TOKEN, 'copied')).key).toBe(key);
		expect(await copy.holdTab(TOKEN, key)).toBe(false);
		expect((await copy.keysFor(TOKEN, 'fresh')).key).not.toBe(key);
	});

	it('without Web Locks a new tab name never shares a key', async () => {
		vi.stubGlobal('navigator', {});
		const rows = disk(), { key } = await (await page(rows)).keysFor(TOKEN, 'one');
		expect((await (await page(rows)).keysFor(TOKEN, 'two')).key).not.toBe(key);
		expect((await (await page(rows)).keysFor(TOKEN, 'one')).key).toBe(key);
	});

	it(`a session keeps at most KEEP_ROWS keys, the latest used`, async () => {
		const rows = disk(), { KEEP_ROWS } = await page(rows);
		const keys: string[] = [];
		for (let i = 0; i <= KEEP_ROWS; i++) {
			const store = await page(rows), { key } = await store.keysFor(TOKEN, `tab${i}`);
			keys.push(key);
			await holding(store, TOKEN, key);
		}
		expect(rows.saved.get(TOKEN)?.keys.map((k) => k.key)).toEqual(keys.slice(1).reverse());
	});
});

describe('nextSeq', () => {
	beforeEach(() => vi.useFakeTimers({ now: 1_790_000_000_000 }));
	afterEach(() => vi.useRealTimers());

	it('nextSeq rises every call, and is at least Date.now()', async () => {
		const { nextSeq } = await page();
		const a = nextSeq(), b = nextSeq();
		expect(a).toBe(Date.now());
		expect(b).toBe(a + 1);
		vi.advanceTimersByTime(1000);
		expect(nextSeq()).toBe(Date.now());
		vi.setSystemTime(Date.now() - 60_000); // the clock goes back
		const c = nextSeq();
		expect(c).toBe(a + 1001);
		expect(nextSeq()).toBe(c + 1);
	});
});

describe('saved state', () => {
	it('records saved are loaded and still verify', async () => {
		const rows = disk(), store = await page(rows), { pair, key } = await store.keysFor(TOKEN, 'tab');
		const records = [await signed(TOKEN, pair.privateKey, key, 1), await signed(TOKEN, pair.privateKey, key, 2)];
		await store.saveState(TOKEN, records);
		const loaded = await (await page(rows)).loadState(TOKEN);
		expect(loaded).toEqual(records);
		const room = await roomHash(TOKEN);
		for (const r of loaded!) expect(await verify(room, r)).toBe(true);
	});

	it('saving keeps the keys, and a new key keeps the records', async () => {
		const rows = disk(), store = await page(rows), { pair, key } = await store.keysFor(TOKEN, 'one');
		const records = [await signed(TOKEN, pair.privateKey, key, 1)];
		await store.saveState(TOKEN, records);
		expect((await (await page(rows)).keysFor(TOKEN, 'one')).key).toBe(key);
		await holding(store, TOKEN, key);
		await (await page(rows)).keysFor(TOKEN, 'two');
		expect(await (await page(rows)).loadState(TOKEN)).toEqual(records);
	});

	it('nothing saved loads as nothing', async () => {
		expect(await (await page(disk())).loadState(TOKEN)).toEqual([]);
	});

	it('only the last KEEP_SESSIONS sessions are kept', async () => {
		const rows = disk(), store = await page(rows), { KEEP_SESSIONS } = store;
		const { pair, key } = await store.keysFor('s0', 'tab');
		const records = [await signed('s0', pair.privateKey, key, 1)];
		for (let i = 0; i < KEEP_SESSIONS; i++) await store.saveState(`s${i}`, records);
		await store.saveState('s0', records); // back to the oldest: now s1 is
		await store.saveState(`s${KEEP_SESSIONS}`, records);
		expect(rows.saved.size).toBe(KEEP_SESSIONS);
		expect(await store.loadState('s1')).toEqual([]);
		expect(await store.loadState('s0')).toEqual(records);
		await store.keysFor(`s${KEEP_SESSIONS + 1}`, 'tab'); // a key counts as use
		expect(rows.saved.size).toBe(KEEP_SESSIONS);
		expect(await store.loadState('s2')).toEqual([]);
	});

	it('what a page stashes as it goes comes back once, to the next page in the tab, and still verifies', async () => {
		const store = await page(disk()), { pair, key } = await store.keysFor(TOKEN, 'tab'), room = await roomHash(TOKEN);
		const pause = await sign(room, pair.privateKey, { author: key, seq: 3, at: 1_790_000_000_500, body: { kind: 'playback', paused: true, pos: 3, rate: 1, seek: true, start: 1_790_000_000_500 } });
		const records = [await signed(TOKEN, pair.privateKey, key, 1), pause];
		store.stashState(TOKEN, records);
		const next = await page(disk()); // a reload: IndexedDB's transaction begun on pagehide didn't finish
		const back = next.takeStash(TOKEN);
		expect(back).toEqual(records);
		for (const r of back) expect(await verify(room, r)).toBe(true);
		expect(next.takeStash(TOKEN)).toEqual([]);
		expect(next.takeStash('other')).toEqual([]);
	});

	it('with nothing to forget, a save opens no transaction to drop', async () => {
		const rows = disk(), drop = vi.spyOn(rows, 'drop'), store = await page(rows);
		await store.saveState(TOKEN, []);
		await store.saveState(TOKEN, []);
		expect(drop).not.toHaveBeenCalled();
	});
});

describe('holdTab', () => {
	it("holds until released; false while it's held", async () => {
		const store = await page(disk()), { key } = await store.keysFor(TOKEN, 'tab');
		const release = await holding(store, TOKEN, key);
		expect(await store.holdTab(TOKEN, key)).toBe(false);
		await released(release);
		const again = await store.holdTab(TOKEN, key);
		expect(again).toBeInstanceOf(Function);
		if (again) again();
	});

	it('waits up to `wait` ms for the lock to be let go of: a reloaded page may not have yet', async () => {
		const store = await page(disk()), { key } = await store.keysFor(TOKEN, 'tab');
		const first = await store.holdTab(TOKEN, key);
		if (!first) throw new Error('not held');
		setTimeout(first, 100);
		const second = await store.holdTab(TOKEN, key, 2000);
		expect(second).toBeInstanceOf(Function);
		const started = Date.now();
		expect(await store.holdTab(TOKEN, key, 200)).toBe(false);
		expect(Date.now() - started).toBeGreaterThanOrEqual(150);
		if (second) await released(second);
	});

	it("a session's lock is only its own", async () => {
		const store = await page(disk()), { key } = await store.keysFor(TOKEN, 'tab');
		await holding(store, TOKEN, key);
		await holding(store, 'other', key);
		expect(releases).toHaveLength(2);
	});

	it('without Web Locks, or with them failing, it is a release that does nothing', async () => {
		vi.stubGlobal('navigator', {});
		const release = await (await page()).holdTab(TOKEN, 'k');
		expect(release).toBeInstanceOf(Function);
		if (release) release();
		vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new Error('SecurityError')) } });
		expect(await (await page()).holdTab(TOKEN, 'k')).toBeInstanceOf(Function);
		vi.stubGlobal('navigator', { locks: { request: () => { throw new Error('SecurityError'); } } });
		expect(await (await page()).holdTab(TOKEN, 'k')).toBeInstanceOf(Function);
	});
});

describe('with IndexedDB unavailable', () => {
	const failed = () => {
		const open = { error: new Error('blocked'), onerror: null as (() => void) | null };
		queueMicrotask(() => open.onerror?.());
		return open;
	};
	const broken: [string, () => void][] = [
		['absent', () => vi.stubGlobal('indexedDB', undefined)],
		['throwing', () => vi.stubGlobal('indexedDB', { open() { throw new Error('SecurityError'); } })],
		['failing to open', () => vi.stubGlobal('indexedDB', { open: failed })]
	];
	it.each(broken)('with IndexedDB %s, keysFor still returns a working key, and saving and loading do nothing', async (_, breakIt) => {
		breakIt();
		const store = await page();
		const k = await store.keysFor(TOKEN, 'tab');
		expect(await works(k)).toBe(true);
		expect((await store.keysFor(TOKEN, 'tab')).key).toBe(k.key); // lasts as long as the tab
		expect((await store.keysFor(TOKEN, 'other')).key).not.toBe(k.key);
		await expect(store.saveState(TOKEN, [await signed(TOKEN, k.pair.privateKey, k.key, 1)])).resolves.toBeUndefined();
		expect(await store.loadState(TOKEN)).toBeNull();
	});

	it('rows that throw at each step leave a working key too', async () => {
		const fail = async () => { throw new Error('quota'); };
		for (const part of ['get', 'change', 'tokens', 'drop'] as const) {
			const full = disk(), { KEEP_SESSIONS } = await page();
			for (let i = 0; i < KEEP_SESSIONS; i++) full.saved.set(`s${i}`, { at: i, keys: [], records: [] }); // so there's one to drop
			const store = await page({ ...full, [part]: fail });
			const k = await store.keysFor(TOKEN, 'tab');
			expect(await works(k)).toBe(true);
			expect((await store.keysFor(TOKEN, 'tab')).key).toBe(k.key);
			await expect(store.saveState(TOKEN, [])).resolves.toBeUndefined();
			await expect(store.loadState(TOKEN)).resolves.toEqual(part === 'get' ? null : []);
		}
	});

	describe('never answering', () => {
		const realTimeout = setTimeout;
		const never = () => new Promise<never>(() => {});
		beforeEach(() => vi.useFakeTimers({ now: 1_790_000_000_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
		afterEach(() => vi.useRealTimers());
		/** How long, on the fake clock, until `p` settles. Key generation runs on the real one, so both move. */
		const took = async (p: Promise<unknown>) => {
			const from = Date.now();
			let settled = false;
			void p.finally(() => { settled = true; });
			for (let i = 0; !settled && i < 300; i++) {
				await vi.advanceTimersByTimeAsync(100);
				await new Promise((res) => realTimeout(res, 1));
			}
			expect(settled).toBe(true);
			return Date.now() - from;
		};

		it('a get that never settles waits WAIT_MS, then is no row: a new key, nothing loaded', async () => {
			const store = await page({ ...disk(), get: never });
			const keys = store.keysFor(TOKEN, 'tab');
			expect(await took(keys)).toBeGreaterThanOrEqual(store.WAIT_MS);
			expect(await works(await keys)).toBe(true);
			const loaded = store.loadState(TOKEN);
			expect(await took(loaded)).toBeGreaterThanOrEqual(store.WAIT_MS);
			expect(await loaded).toBeNull();
		});

		it('a change that never settles waits WAIT_MS, and the key still works', async () => {
			const store = await page({ ...disk(), change: never });
			const keys = store.keysFor(TOKEN, 'tab');
			expect(await took(keys)).toBeGreaterThanOrEqual(store.WAIT_MS);
			expect(await works(await keys)).toBe(true);
			const saved = store.saveState(TOKEN, []);
			expect(await took(saved)).toBeGreaterThanOrEqual(store.WAIT_MS);
			expect(await saved).toBeUndefined();
		});

		it('with both, the join still goes on', async () => {
			const store = await page({ ...disk(), get: never, change: never });
			const keys = store.keysFor(TOKEN, 'tab');
			await took(keys);
			expect(await works(await keys)).toBe(true);
		});

		it('an IndexedDB open that never fires an event does the same', async () => {
			vi.stubGlobal('indexedDB', { open: () => ({}) });
			const store = await page();
			const keys = store.keysFor(TOKEN, 'tab');
			await took(keys);
			expect(await works(await keys)).toBe(true);
			const loaded = store.loadState(TOKEN);
			await took(loaded);
			expect(await loaded).toBeNull();
		});

		it('an IndexedDB open that is blocked fails at once', async () => {
			vi.stubGlobal('indexedDB', { open: () => {
				const open = { onblocked: null as (() => void) | null };
				queueMicrotask(() => open.onblocked?.());
				return open;
			} });
			const store = await page();
			expect(await store.loadState(TOKEN)).toBeNull();
			expect(Date.now()).toBe(1_790_000_000_000);
		});
	});
});
