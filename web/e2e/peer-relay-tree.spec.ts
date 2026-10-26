import { test, expect, type Browser, type Page } from '@playwright/test';
import type { Swarm } from '../src/lib/cowatch/tree/swarm';
import type { Signal } from '../src/lib/cowatch/webrtc';

// Every peer has a separate browser context: neither disk caches nor data channels can be faked by sharing a tab.
type Fixture = Window & { swarm: Swarm; release: () => void; gated: boolean; errors: string[];
	fixtureSignal: (to: string, signal: Signal) => Promise<void> };
const base = () => process.env.PLAYWRIGHT_TEST_BASE_URL ?? 'http://127.0.0.1:5173';
const LENGTH = (3 << 20) + 57;

function network(browser: Browser, film: string, blockedOfferer?: string) {
	const pages = new Map<string, Page>(), errors: string[] = [];
	return {
		errors,
		async peer(id: string, source = false, gate = false): Promise<Page> {
			const page = await (await browser.newContext()).newPage();
			pages.set(id, page);
			await page.exposeBinding('fixtureSignal', async (_binding, to: string, signal: Signal) => {
				const target = pages.get(to);
				if (!target || target.isClosed()) return;
				if (id === blockedOfferer && signal.k === 'offer') {
					// A failed initial ICE path, rather than waiting out a real external NAT in a deterministic regression.
					await page.evaluate(({ from, s }) => {
						void (window as Fixture).swarm.onSignal(from, { film: s.film, link: s.link, k: 'error', stage: 'ice' });
					}, { from: to, s: signal });
					return;
				}
				await target.evaluate(({ from, s }) => {
					const w = window as Fixture;
					void w.swarm.onSignal(from, s).catch((e: unknown) => w.errors.push(e instanceof Error ? e.name : 'unknown'));
				}, { from: id, s: signal }).catch((e: unknown) => {
					if (!target.isClosed()) errors.push(e instanceof Error ? e.message : 'unknown');
				});
			});
			await page.goto(`${base()}/watch`);
			await page.evaluate(async ({ film, source, gate, length }) => {
				const path = '/src/lib/cowatch/tree/swarm.ts';
				const { Swarm, VIDEO } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/tree/swarm');
				const w = window as Fixture;
				w.errors = [];
				const bytes = new Uint8Array(length).map((_, i) => i % 251);
				w.swarm = new Swarm(film, (to, s) => w.fixtureSignal(to, s), source ? {
					meta: new TextEncoder().encode('{"fixture":true}'), file: new File([bytes], 'fixture.mp4', { type: 'video/mp4' })
				} : null, async () => ({ iceServers: [] }));
				if (gate) {
					// Every link this peer sends on, the further lanes to each child included.
					const released = new Promise<void>((resolve) => { w.release = resolve; });
					const transport = '/src/lib/cowatch/tree/transport.ts';
					const { Link } = await import(/* @vite-ignore */ transport) as typeof import('../src/lib/cowatch/tree/transport');
					const send = Link.prototype.sendBlock;
					Link.prototype.sendBlock = async function (r, i, off, data) {
						if (r === VIDEO && i === 1) { w.gated = true; await released; }
						return send.call(this, r, i, off, data);
					};
				}
				await w.swarm.ready;
			}, { film, source, gate, length: LENGTH });
			return page;
		},
		async close() {
			for (const page of pages.values()) if (!page.isClosed()) {
				await page.evaluate(() => { const w = window as Fixture; w.release?.(); w.swarm?.close(); });
				await page.context().close();
			}
		}
	};
}

async function attach(page: Page, supplier: string) {
	return page.evaluate(async (supplier) => {
		const s = (window as Fixture).swarm, link = await s.attach([supplier]);
		if (!link) throw new Error(JSON.stringify([...s.diagnostics.values()]));
		return { role: link.role, transfer: link.transfer, reports: [...s.diagnostics.values()] };
	}, supplier);
}

async function exact(page: Page) {
	return page.evaluate(async (length) => {
		const s = (window as Fixture).swarm;
		const meta = await s.piece(0, 0);
		const pieces = await Promise.all(Array.from({ length: s.count(1) }, (_, i) => s.piece(1, i)));
		const received = new Uint8Array(length);
		pieces.forEach((piece, i) => received.set(piece, i * (1 << 20)));
		return { meta: new TextDecoder().decode(meta), exact: received.every((v, i) => v === i % 251),
			length: pieces.reduce((sum, p) => sum + p.length, 0), errors: (window as Fixture).errors };
	}, LENGTH);
}

for (const supplier of ['left', 'right']) test(`the ${supplier} file supplier offers after the viewer's initial ICE attempt fails`, async ({ browser }) => {
	test.setTimeout(45_000);
	const viewer = supplier === 'left' ? 'right' : 'left';
	const net = network(browser, `reverse-${crypto.randomUUID()}`, viewer);
	try {
		const host = await net.peer(supplier, true), guest = await net.peer(viewer);
		const result = await attach(guest, supplier);
		expect(result.role).toBe('answerer');
		expect(result.transfer).toBe('download');
		expect(result.reports.some((r) => r.role === 'offerer' && r.failure?.stage === 'ice')).toBe(true);
		expect(await exact(guest)).toEqual({ exact: true, meta: '{"fixture":true}', length: LENGTH, errors: [] });
		expect(await host.evaluate(() => [...(window as Fixture).swarm.kids].map((k) => ({ role: k.role, transfer: k.transfer })))).toEqual([{ role: 'offerer', transfer: 'upload' }]);
		expect(net.errors).toEqual([]);
	} finally { await net.close(); }
});

test('a partial peer forwards pieces, becomes an independent seed, and restores after the original supplier leaves', async ({ browser }) => {
	test.setTimeout(60_000);
	const film = `bridge-${crypto.randomUUID()}`, net = network(browser, film, 'bridge');
	try {
		const host = await net.peer('source', true, true), bridge = await net.peer('bridge');
		await attach(bridge, 'source'); // Forced reverse negotiation: the source offers, the bridge answers.
		await expect.poll(() => host.evaluate(() => (window as Fixture).gated)).toBe(true);
		const guest = await net.peer('viewer');
		await attach(guest, 'bridge');
		expect(await bridge.evaluate(() => (window as Fixture).swarm.complete())).toBe(false);
		await host.evaluate(() => (window as Fixture).release());
		expect(await exact(guest)).toEqual({ exact: true, meta: '{"fixture":true}', length: LENGTH, errors: [] });
		expect(await exact(bridge)).toEqual({ exact: true, meta: '{"fixture":true}', length: LENGTH, errors: [] });
		await expect.poll(() => bridge.evaluate(() => (window as Fixture).swarm.complete())).toBe(true);
		await host.evaluate(() => (window as Fixture).swarm.close());
		await expect.poll(() => bridge.evaluate(() => (window as Fixture).swarm.parent === null)).toBe(true);
		const late = await net.peer('late');
		await attach(late, 'bridge');
		expect(await exact(late)).toEqual({ exact: true, meta: '{"fixture":true}', length: LENGTH, errors: [] });

		// A new instance in the same browser must recover its descriptor and committed pieces without its source.
		await bridge.evaluate(async () => {
			const w = window as Fixture;
			w.swarm.close();
			const path = '/src/lib/cowatch/tree/swarm.ts';
			const { Swarm } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/tree/swarm');
			w.swarm = new Swarm(w.swarm.film, (to, s) => w.fixtureSignal(to, s), null, async () => ({ iceServers: [] }));
			await w.swarm.ready;
		});
		expect(await bridge.evaluate(() => (window as Fixture).swarm.complete())).toBe(true);
		const after = await net.peer('after-restart');
		await attach(after, 'bridge');
		expect(await exact(after)).toEqual({ exact: true, meta: '{"fixture":true}', length: LENGTH, errors: [] });
		expect(net.errors).toEqual([]);
	} finally { await net.close(); }
});

test('incomplete, truncated and unavailable disk caches never advertise an independent seed', async ({ browser }) => {
	const net = network(browser, `cache-${crypto.randomUUID()}`);
	try {
		const page = await net.peer('cached');
		const result = await page.evaluate(async () => {
			const w = window as Fixture, film = w.swarm.film;
			w.swarm.close();
			const path = '/src/lib/cowatch/tree/swarm.ts';
			const { Swarm } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/tree/swarm');
			const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(`cowatch-${film}`);
			const write = async (name: string, data: string | Uint8Array<ArrayBuffer>) => {
				const stream = await (await dir.getFileHandle(name, { create: true })).createWritable();
				await stream.write(data); await stream.close();
			};
			const restore = async () => {
				w.swarm.close();
				w.swarm = new Swarm(film, async () => {}, null, async () => ({ iceServers: [] }));
				await w.swarm.ready;
				return w.swarm.complete();
			};
			await write('info', JSON.stringify({ t: 'welcome', sizes: [3, 4], video: { type: 'video/mp4', name: 'fixture' } }));
			await write('1:0', new Uint8Array(4));
			const missingMeta = await restore();
			await write('0:0', new Uint8Array(2));
			const truncatedMeta = await restore();
			await write('0:0', new Uint8Array(3));
			const complete = await restore();
			await dir.removeEntry('1:0');
			const missingVideo = await restore();
			w.swarm.close();
			const original = navigator.storage.getDirectory.bind(navigator.storage);
			navigator.storage.getDirectory = async () => { throw new DOMException('Fixture quota failure', 'QuotaExceededError'); };
			try {
				w.swarm = new Swarm(`${film}-no-disk`, async () => {}, null);
				await w.swarm.ready;
				return { missingMeta, truncatedMeta, complete, missingVideo, memoryOnlySeed: w.swarm.complete(), persistent: w.swarm.persistent };
			} finally { navigator.storage.getDirectory = original; }
		});
		expect(result).toEqual({ missingMeta: false, truncatedMeta: false, complete: true, missingVideo: false, memoryOnlySeed: false, persistent: false });
	} finally { await net.close(); }
});

for (const descriptor of ['missing', 'malformed']) test(`a fresh welcome revalidates old cached pieces with a ${descriptor} descriptor`, async ({ browser }) => {
	const net = network(browser, `revalidate-${crypto.randomUUID()}`);
	try {
		await net.peer('source', true);
		const page = await net.peer('cached');
		await page.evaluate(async (descriptor) => {
			const w = window as Fixture, film = w.swarm.film;
			w.swarm.close();
			const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(`cowatch-${film}`);
			for (const name of ['0:0', '1:0', ...(descriptor === 'malformed' ? ['info'] : [])]) {
				const stream = await (await dir.getFileHandle(name, { create: true })).createWritable();
				await stream.write(new Uint8Array(2)); await stream.close();
			}
			const path = '/src/lib/cowatch/tree/swarm.ts';
			const { Swarm } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/tree/swarm');
			w.swarm = new Swarm(film, (to, s) => w.fixtureSignal(to, s), null, async () => ({ iceServers: [] }));
			await w.swarm.ready;
		}, descriptor);
		await attach(page, 'source');
		expect(await exact(page)).toEqual({ exact: true, meta: '{"fixture":true}', length: LENGTH, errors: [] });
		await expect.poll(() => page.evaluate(() => (window as Fixture).swarm.complete())).toBe(true);
	} finally { await net.close(); }
});

for (const outcome of ['null', 'throw']) test(`a ${outcome} replacement dial cannot hide a cache completed while it was pending`, async ({ page }) => {
	await page.goto(`${base()}/watch`);
	const result = await page.evaluate(async (outcome) => {
		const path = '/src/lib/cowatch/session.svelte.ts';
		const { Session } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/session.svelte');
		type SessionType = import('../src/lib/cowatch/session.svelte').Session;
		const Constructor = Session as unknown as { new(client: unknown, token: string): SessionType };
		const updates: { unreachable?: boolean; seed?: boolean }[] = [];
		const session = new Constructor({ mutation: async (_ref: unknown, args: { unreachable?: boolean; seed?: boolean }) => {
			updates.push({ unreachable: args.unreachable, seed: args.seed }); return null;
		} }, 'fixture');
		session.me = 'viewer' as NonNullable<SessionType['me']>;
		session.room = { mode: 'tree', film: { id: 'film', source: 'source' }, peers: [
			{ _id: 'viewer', film: 'film', have: 0, unreachable: false },
			{ _id: 'source', film: 'film', seed: true, unreachable: false }
		] } as unknown as NonNullable<SessionType['room']>;
		let complete = false, drops = 0, finish: () => void = () => {};
		const pending = new Promise<null>((resolve, reject) => {
			finish = () => outcome === 'null' ? resolve(null) : reject(new Error('Injected replacement failure'));
		});
		const callbacks = { onpiece: () => {} };
		const swarm = Object.assign(callbacks, { film: 'film', parent: null, readyState: true, persistent: true,
			complete: () => complete, progress: () => complete ? 1 : 0.9, attach: () => pending,
			dropKids: () => { drops++; }, diagnostics: new Map(), lastFailure: null, close: () => {} }) as unknown as Swarm;
		const network = '/src/lib/cowatch/tree/network.ts';
		const { TreeNetwork } = await import(/* @vite-ignore */ network) as typeof import('../src/lib/cowatch/tree/network');
		type Net = InstanceType<typeof TreeNetwork>;
		const internal = session as unknown as { net: Net; host: () => ConstructorParameters<typeof TreeNetwork>[0]; loadFilm: () => void };
		internal.loadFilm = () => {}; // This regression isolates lifecycle decisions, not metadata/service-worker IO.
		const net = internal.net = new TreeNetwork(internal.host(), swarm, false);
		const attaching = (net as unknown as { attach: () => Promise<void> }).attach();
		complete = true;
		callbacks.onpiece();
		finish();
		await attaching;
		net.close();
		return { link: session.link, drops, hidden: updates.some((u) => u.unreachable === true), announced: updates.some((u) => u.seed === true) };
	}, outcome);
	expect(result).toEqual({ link: 'connected', drops: 0, hidden: false, announced: true });
});
