import { test, expect, type Browser, type Page } from '@playwright/test';
import type { Swarm } from '../src/lib/cowatch/swarm';
import type { Signal } from '../src/lib/cowatch/webrtc';
import { filmRef } from '../src/lib/cowatch/room/wire';

// Every peer has a separate browser context: neither disk caches nor data channels can be faked by sharing a tab.
type Fixture = Window & { swarm: Swarm; release: () => void; gated: boolean; errors: string[];
	fixtureSignal: (to: string, signal: Signal) => Promise<void> };
type Internal = { store: { mem: Map<string, unknown> } };
/** `gate`: the source holds back its blocks of this video piece, to every peer or to `remote` only. `noDisk`: the peer
 * can't open the origin private file system. `limit`: its neighbour limit. `length`: the film's, if not LENGTH. */
type Options = { source?: boolean; gate?: { piece: number; remote?: string }; noDisk?: boolean; limit?: number; length?: number };
const base = () => process.env.PLAYWRIGHT_TEST_BASE_URL ?? 'http://127.0.0.1:5173';
const LENGTH = (3 << 20) + 57;

function network(browser: Browser, film: string, blockedOfferer?: string) {
	const pages = new Map<string, Page>(), errors: string[] = [];
	return {
		errors,
		async peer(id: string, options: Options = {}): Promise<Page> {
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
			await page.evaluate(async ({ film, id, options, length }) => {
				const path = '/src/lib/cowatch/swarm.ts';
				const { Swarm, VIDEO } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/swarm');
				const w = window as Fixture;
				w.errors = [];
				if (options.noDisk) navigator.storage.getDirectory = async () => { throw new DOMException('Fixture quota failure', 'QuotaExceededError'); };
				const bytes = new Uint8Array(length).map((_, i) => i % 251);
				w.swarm = new Swarm(film, id, (to, s) => w.fixtureSignal(to, s), options.source ? {
					meta: new TextEncoder().encode('{"fixture":true}'), file: new File([bytes], 'fixture.mp4', { type: 'video/mp4' })
				} : null, async () => ({ iceServers: [] }));
				if (options.limit) w.swarm.forceLimit = options.limit;
				const gate = options.gate;
				if (gate) {
					// Every link this peer sends on, every lane to each neighbour included.
					const released = new Promise<void>((resolve) => { w.release = resolve; });
					const transport = '/src/lib/cowatch/transport.ts';
					const { Link } = await import(/* @vite-ignore */ transport) as typeof import('../src/lib/cowatch/transport');
					// Its frames of the piece go only once released (a lane sends frame by frame: the others go meanwhile).
					const send = Link.prototype.sendFrame;
					Link.prototype.sendFrame = function (r, i, off, part) {
						if (r === VIDEO && i === gate.piece && (!gate.remote || this.remote === gate.remote)) {
							w.gated = true;
							void released.then(() => { if (!this.closed) try { send.call(this, r, i, off, part); } catch { /* closed */ } });
							return;
						}
						return send.call(this, r, i, off, part);
					};
				}
				await w.swarm.ready;
			}, { film, id, options, length: options.length ?? LENGTH });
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

/** Bootstrap through the fixture's stand-in for Convex; the neighbours it then has, and its connection reports. */
async function join(page: Page, candidates: string[]) {
	return page.evaluate(async (candidates) => {
		const s = (window as Fixture).swarm;
		if (!await s.join(candidates)) throw new Error(JSON.stringify([...s.diagnostics.values()]));
		return { neighbours: [...s.neighbours.values()].map((n) => ({ id: n.id, role: n.link.role })), reports: [...s.diagnostics.values()] };
	}, candidates);
}

const neighbours = (page: Page) => page.evaluate(() => [...(window as Fixture).swarm.neighbours.keys()].sort());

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
const EXACT = { exact: true, meta: '{"fixture":true}', length: LENGTH, errors: [] };

for (const supplier of ['left', 'right']) test(`the ${supplier} file supplier offers after the viewer's initial ICE attempt fails`, async ({ browser }) => {
	test.setTimeout(45_000);
	const viewer = supplier === 'left' ? 'right' : 'left';
	const net = network(browser, `reverse-${crypto.randomUUID()}`, viewer);
	try {
		const host = await net.peer(supplier, { source: true }), guest = await net.peer(viewer);
		const result = await join(guest, [supplier]);
		expect(result.neighbours).toEqual([{ id: supplier, role: 'answerer' }]);
		expect(result.reports.some((r) => r.role === 'offerer' && r.failure?.stage === 'ice')).toBe(true);
		expect(await exact(guest)).toEqual(EXACT);
		expect(await host.evaluate(() => [...(window as Fixture).swarm.neighbours.values()].map((n) => ({ id: n.id, role: n.link.role }))))
			.toEqual([{ id: viewer, role: 'offerer' }]);
		expect(net.errors).toEqual([]);
	} finally { await net.close(); }
});

// A lone viewer has its 20 s start buffer of an 8 MiB film about as fast as one link can bring it on loopback (0.17-0.19 s,
// connection included), whichever end offers.
for (const offerer of ['viewer', 'source']) test(`a lone viewer has its start buffer within 600 ms, the ${offerer} offering, over all 8 lanes`, async ({ browser }) => {
	test.setTimeout(45_000);
	const net = network(browser, `start-${crypto.randomUUID()}`), length = 8 << 20;
	try {
		await net.peer('source', { source: true, length });
		const viewer = await net.peer('viewer', { length });
		const started = await viewer.evaluate(async ({ reverse, length }) => {
			const s = (window as Fixture).swarm, seconds = 40; // 0.2 MiB/s: 20 s is half the film
			if (reverse) (s as unknown as { preferred: Map<string, boolean> }).preferred.set('source', true);
			s.duration(seconds);
			s.playhead(0, true);
			const t0 = performance.now();
			if (!await s.join(['source'])) throw new Error('no join');
			// As the bench's player: read from the start until JOIN_BUFFER seconds of it are in.
			for (let pos = 0; pos < length * 20 / seconds;) pos += (await s.read(1, pos, length - 1)).length;
			return { ms: performance.now() - t0, role: [...s.neighbours.values()][0].link.role };
		}, { reverse: offerer === 'source', length });
		expect(started.role).toBe(offerer === 'source' ? 'answerer' : 'offerer');
		expect(started.ms).toBeLessThan(600);
		await expect.poll(() => viewer.evaluate(() => [...(window as Fixture).swarm.neighbours.values()][0].lanes.length)).toBe(8);
	} finally { await net.close(); }
});

test('source and two viewers: each gets exact bytes and the viewers are neighbours of each other', async ({ browser }) => {
	test.setTimeout(45_000);
	const net = network(browser, `mesh-${crypto.randomUUID()}`);
	try {
		// b keeps no disk, so never completes: a complete peer leaves complete neighbours such as the source.
		await net.peer('source', { source: true });
		const a = await net.peer('a'), b = await net.peer('b', { noDisk: true });
		await join(a, ['source']);
		await join(b, ['a']); // only through a: b finds the source by peer exchange and dials it through a
		await b.evaluate(() => (window as Fixture).swarm.roster(['source', 'a', 'b'].map((id) => ({ id, lag: 0 }))));
		await expect.poll(() => neighbours(b), { timeout: 10_000 }).toEqual(['a', 'source']);
		expect(await b.evaluate(() => (window as Fixture).swarm.relayed)).toBeGreaterThan(0);
		expect(await exact(a)).toEqual(EXACT);
		expect(await exact(b)).toEqual(EXACT);
		expect(net.errors).toEqual([]);
	} finally { await net.close(); }
});

test('viewers that are neighbours of each other dial the source back through Convex when it returns, and complete', async ({ browser }) => {
	test.setTimeout(60_000);
	const net = network(browser, `back-${crypto.randomUUID()}`);
	try {
		// The source holds piece 2 back: neither viewer can complete without it.
		const source = await net.peer('source', { source: true, gate: { piece: 2 } });
		const a = await net.peer('a'), b = await net.peer('b');
		await join(a, ['source']);
		await join(b, ['source']);
		await join(b, ['a']);
		const room = (ids: string[]) => (page: Page) => page.evaluate((ids) => (window as Fixture).swarm.roster(ids.map((id) => ({ id, lag: 0 })), 'source'), ids);
		for (const v of [a, b]) await room(['source', 'a', 'b'])(v);
		await expect.poll(() => neighbours(a)).toEqual(['b', 'source']);
		await expect.poll(() => source.evaluate(() => (window as Fixture).gated)).toBe(true);
		// It leaves (a reload, a network out): out of the room for 10 s, every link gone.
		for (const v of [a, b]) await room(['a', 'b'])(v);
		await source.evaluate(() => { for (const n of [...(window as Fixture).swarm.neighbours.values()]) n.close(); });
		await expect.poll(() => neighbours(a)).toEqual(['b']);
		await expect.poll(() => neighbours(b)).toEqual(['a']);
		await new Promise((res) => setTimeout(res, 10_000));
		await source.evaluate(() => (window as Fixture).release());
		const back = Date.now();
		for (const v of [a, b]) await room(['source', 'a', 'b'])(v);
		// The first dial back goes within a second, and a failed one 2 s later; the other viewer may then reach the source
		// through the first, its neighbour, rather than through Convex.
		await expect.poll(async () => (await neighbours(a)).includes('source') || (await neighbours(b)).includes('source'), { timeout: 5000 }).toBe(true);
		expect(Date.now() - back).toBeLessThan(5000);
		expect(await exact(a)).toEqual(EXACT);
		expect(await exact(b)).toEqual(EXACT);
	} finally { await net.close(); }
});

test("a viewer's blocks come from another viewer when the source is slow", async ({ browser }) => {
	test.setTimeout(45_000);
	const net = network(browser, `slow-${crypto.randomUUID()}`);
	try {
		await net.peer('source', { source: true, gate: { piece: 2, remote: 'b' } });
		const a = await net.peer('a'), b = await net.peer('b');
		await join(a, ['source']);
		expect(await exact(a)).toEqual(EXACT);
		await join(b, ['source']);
		await join(b, ['a']);
		expect(await exact(b)).toEqual(EXACT); // piece 2 while the source still holds it back from b
		expect(await a.evaluate(() => (window as Fixture).swarm.uploaded)).toBeGreaterThan(0);
	} finally { await net.close(); }
});

test('several joiners at once all complete, and the source comes back to its limit', async ({ browser }) => {
	test.setTimeout(90_000);
	const net = network(browser, `joiners-${crypto.randomUUID()}`);
	try {
		const source = await net.peer('source', { source: true, limit: 1 });
		const viewers = ['x', 'y', 'z'], pages = await Promise.all(viewers.map((id) => net.peer(id)));
		await Promise.all(pages.map((page, k) => join(page, ['source', ...viewers.filter((_, j) => j !== k)])));
		for (const page of pages) expect(await exact(page)).toEqual(EXACT);
		// It took every bootstrap, over its limit; complete viewers leave it, and a refresh trims what is left over.
		for (const page of pages) expect(await page.evaluate(() => (window as Fixture).swarm.complete())).toBe(true);
		await expect.poll(async () => (await neighbours(source)).length, { timeout: 45_000 }).toBeLessThanOrEqual(1);
		expect(net.errors).toEqual([]);
	} finally { await net.close(); }
});

test('a peer at its limit takes a bootstrap and lets a neighbour go only then, and only an idle one', async ({ browser }) => {
	test.setTimeout(90_000);
	const net = network(browser, `room-${crypto.randomUUID()}`);
	try {
		// a and b keep no disk, so never complete: a complete peer would leave the source of its own accord.
		const source = await net.peer('source', { source: true, limit: 2 });
		const a = await net.peer('a', { noDisk: true }), b = await net.peer('b', { noDisk: true }), c = await net.peer('c');
		await join(a, ['source']);
		await join(b, ['source', 'a']);
		await expect.poll(() => neighbours(source), { timeout: 10_000 }).toEqual(['a', 'b']);
		expect(await exact(a)).toEqual(EXACT);
		expect(await exact(b)).toEqual(EXACT);
		await new Promise((resolve) => setTimeout(resolve, 11_000)); // a and b are no longer new, and idle
		await source.evaluate(() => { (window as Fixture).swarm.forceLimit = 1; });
		await new Promise((resolve) => setTimeout(resolve, 3000));
		expect(await neighbours(source)).toEqual(['a', 'b']); // a limit that falls lets nobody go
		await source.evaluate(() => { (window as Fixture).swarm.forceLimit = 2; });
		const started = Date.now();
		await join(c, ['source']); // the source alone: before, it said it was full
		expect(Date.now() - started).toBeLessThan(5000);
		await expect.poll(async () => { const ids = await neighbours(source); return ids.length === 2 && ids.includes('c'); }, { timeout: 10_000 }).toBe(true);
		expect(await exact(c)).toEqual(EXACT);
		expect(net.errors).toEqual([]);
	} finally { await net.close(); }
});

test('simultaneous dials leave one link', async ({ browser }) => {
	test.setTimeout(45_000);
	const net = network(browser, `both-${crypto.randomUUID()}`);
	try {
		const a = await net.peer('a', { source: true }), b = await net.peer('b');
		await Promise.all([join(a, ['b']), join(b, ['a'])]);
		await new Promise((resolve) => setTimeout(resolve, 5000));
		const links = (page: Page) => page.evaluate(() => [...(window as Fixture).swarm.neighbours.values()].map((n) => ({ id: n.id, link: n.link.id, closed: n.link.closed })));
		const [la, lb] = [await links(a), await links(b)];
		expect(la).toEqual([{ id: 'b', link: lb[0]?.link, closed: false }]);
		expect(lb).toEqual([{ id: 'a', link: la[0]?.link, closed: false }]);
		expect(await exact(b)).toEqual(EXACT);
	} finally { await net.close(); }
});

test('a memory-only neighbour serves a piece it no longer holds', async ({ browser }) => {
	test.setTimeout(45_000);
	const net = network(browser, `evicted-${crypto.randomUUID()}`);
	try {
		await net.peer('source', { source: true });
		const c = await net.peer('c', { noDisk: true }), d = await net.peer('d', { noDisk: true });
		await join(c, ['source']);
		expect(await exact(c)).toEqual(EXACT);
		await join(d, ['c']);
		expect(await exact(d)).toEqual(EXACT);
		// Memory holds the latest pieces only: c lets piece 0 go, as it would after 200 more; d, which only has c, still
		// thinks c has it.
		const evict = () => ((window as Fixture).swarm as unknown as Internal).store.mem.delete('1:0');
		expect(await c.evaluate(evict)).toBe(true);
		expect(await d.evaluate(evict)).toBe(true);
		expect(await neighbours(d)).toEqual(['c']);
		expect(await exact(d)).toEqual(EXACT);
		expect(await c.evaluate(() => (window as Fixture).swarm.persistent)).toBe(false);
	} finally { await net.close(); }
});

test('a partial peer forwards pieces, becomes an independent seed, and a viewer keeps supplying after the source leaves', async ({ browser }) => {
	test.setTimeout(60_000);
	const film = `bridge-${crypto.randomUUID()}`, net = network(browser, film, 'bridge');
	try {
		const host = await net.peer('source', { source: true, gate: { piece: 1 } }), bridge = await net.peer('bridge');
		await join(bridge, ['source']); // Forced reverse negotiation: the source offers, the bridge answers.
		await expect.poll(() => host.evaluate(() => (window as Fixture).gated)).toBe(true);
		const guest = await net.peer('viewer');
		await join(guest, ['bridge']);
		expect(await bridge.evaluate(() => (window as Fixture).swarm.complete())).toBe(false);
		await host.evaluate(() => (window as Fixture).release());
		expect(await exact(guest)).toEqual(EXACT);
		expect(await exact(bridge)).toEqual(EXACT);
		await expect.poll(() => bridge.evaluate(() => (window as Fixture).swarm.complete())).toBe(true);
		await host.evaluate(() => (window as Fixture).swarm.close());
		await expect.poll(() => neighbours(bridge)).toEqual(['viewer']);
		const late = await net.peer('late');
		await join(late, ['bridge']);
		expect(await exact(late)).toEqual(EXACT);

		// A new instance in the same browser must recover its descriptor and committed pieces without its source.
		await bridge.evaluate(async () => {
			const w = window as Fixture;
			w.swarm.close();
			const path = '/src/lib/cowatch/swarm.ts';
			const { Swarm } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/swarm');
			w.swarm = new Swarm(w.swarm.film, 'bridge', (to, s) => w.fixtureSignal(to, s), null, async () => ({ iceServers: [] }));
			await w.swarm.ready;
		});
		expect(await bridge.evaluate(() => (window as Fixture).swarm.complete())).toBe(true);
		const after = await net.peer('after-restart');
		await join(after, ['bridge']);
		expect(await exact(after)).toEqual(EXACT);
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
			const path = '/src/lib/cowatch/swarm.ts';
			const { Swarm } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/swarm');
			const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(`cowatch-${film}`);
			const write = async (name: string, data: string | Uint8Array<ArrayBuffer>) => {
				const stream = await (await dir.getFileHandle(name, { create: true })).createWritable();
				await stream.write(data); await stream.close();
			};
			const restore = async () => {
				w.swarm.close();
				w.swarm = new Swarm(film, 'cached', async () => {}, null, async () => ({ iceServers: [] }));
				await w.swarm.ready;
				return w.swarm.complete();
			};
			await write('info', JSON.stringify({ sizes: [3, 4], video: { type: 'video/mp4', name: 'fixture' } }));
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
				w.swarm = new Swarm(`${film}-no-disk`, 'cached', async () => {}, null);
				await w.swarm.ready;
				return { missingMeta, truncatedMeta, complete, missingVideo, memoryOnlySeed: w.swarm.complete(), persistent: w.swarm.persistent };
			} finally { navigator.storage.getDirectory = original; }
		});
		expect(result).toEqual({ missingMeta: false, truncatedMeta: false, complete: true, missingVideo: false, memoryOnlySeed: false, persistent: false });
	} finally { await net.close(); }
});

for (const descriptor of ['missing', 'malformed']) test(`a fresh hello revalidates old cached pieces with a ${descriptor} descriptor`, async ({ browser }) => {
	const net = network(browser, `revalidate-${crypto.randomUUID()}`);
	try {
		await net.peer('source', { source: true });
		const page = await net.peer('cached');
		await page.evaluate(async (descriptor) => {
			const w = window as Fixture, film = w.swarm.film;
			w.swarm.close();
			const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(`cowatch-${film}`);
			for (const name of ['0:0', '1:0', ...(descriptor === 'malformed' ? ['info'] : [])]) {
				const stream = await (await dir.getFileHandle(name, { create: true })).createWritable();
				await stream.write(new Uint8Array(2)); await stream.close();
			}
			const path = '/src/lib/cowatch/swarm.ts';
			const { Swarm } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/swarm');
			w.swarm = new Swarm(film, 'cached', (to, s) => w.fixtureSignal(to, s), null, async () => ({ iceServers: [] }));
			await w.swarm.ready;
		}, descriptor);
		await join(page, ['source']);
		expect(await exact(page)).toEqual(EXACT);
		await expect.poll(() => page.evaluate(() => (window as Fixture).swarm.complete())).toBe(true);
	} finally { await net.close(); }
});

type SessionType = import('../src/lib/cowatch/session.svelte').Session;
/** What the session tests below see of a session driven by a stand-in swarm and Convex client. */
/** `film`: the id of the film the peer watches; its status names it by `filmRef`. */
type RoomPeer = { _id: string; film?: string; unreachable?: boolean; lag?: number };
// Longer than a filmRef, so a film id compared with a peer's film where its ref is meant fails.
const FILM = 'the-film-0123456789ab', NEXT = 'the-next-film-012345', OLD = 'an-old-film-01234567';
type SessionFixture = Window & { session: SessionType; joins: string[][]; updates: Record<string, unknown>[]; statuses: { film?: string; unreachable: boolean }[];
	answer: 'joined' | 'failed' | 'throw' | (() => Promise<boolean>); isolate: () => void; attach: () => Promise<void>;
	/** A room update with these other peers, this peer's row on `mine` (null: on none), and the room on `film`. */
	update: (peers: RoomPeer[], mine?: string | null, film?: string) => void };
/** What this peer's status said each time it changed: the film it watches, and whether it's unreachable. */
const statuses = (page: Page) => page.evaluate(() => (window as unknown as SessionFixture).statuses);
const watched = async (page: Page) => (await statuses(page)).map((s) => s.film);
const unreachable = async (page: Page) => (await statuses(page)).map((s) => s.unreachable);
const settle = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 20)));

/** A viewer's session in the room `peers` (the source first), its swarm a stand-in: `join` gets a neighbour or not as
 * `answer` says. Its client records the mutations' arguments; its room links, its status each time it changes. Who's
 * here comes from the room's state, a stand-in too. */
async function sessionFixture(page: Page, peers: RoomPeer[]) {
	await page.goto(`${base()}/watch`);
	await page.evaluate(async ({ peers, LENGTH, FILM }) => {
		const path = '/src/lib/cowatch/session.svelte.ts', wire = '/src/lib/cowatch/room/wire.ts';
		const { filmRef } = await import(/* @vite-ignore */ wire) as typeof import('../src/lib/cowatch/room/wire');
		const { Session } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/session.svelte');
		const w = window as unknown as SessionFixture;
		const Constructor = Session as unknown as { new(client: unknown, token: string): SessionType };
		w.joins = [];
		w.updates = [];
		w.statuses = [];
		w.answer = 'joined';
		w.session = new Constructor({ mutation: async (_ref: unknown, args: Record<string, unknown>) => { w.updates.push({ ...args }); return null; },
			action: async () => [] }, 'fixture');
		w.session.me = 'viewer' as NonNullable<SessionType['me']>;
		const room = (peers: RoomPeer[], mine: string | null = FILM, film = FILM) => ({ film: { id: film, source: 'source', size: LENGTH, type: 'video/mp4' },
			ctrlTs: 0, peers: [{ _id: 'viewer', film: mine ?? undefined }, ...peers].map((p) => ({ unreachable: false, lag: 0, ...p, film: p.film && filmRef(p.film) })) }) as unknown as NonNullable<SessionType['room']>;
		w.session.room = room(peers);
		const here = { peers: w.session.room.peers };
		const inside = w.session as unknown as { state: unknown; links: unknown; status: () => { film?: string; unreachable: boolean } };
		inside.state = { view: () => ({ peers: here.peers, gone: [] }) };
		inside.links = { neighbours: new Set(['someone']), statusChanged: () => { const { film, unreachable } = inside.status(); w.statuses.push({ film, unreachable }); } };
		const neighbours = new Map<string, unknown>();
		const swarm = { film: FILM, readyState: true, ready: Promise.resolve(), neighbours, diagnostics: new Map(), lastFailure: null,
			complete: () => false, shares: () => new Map(), aheads: () => new Map(), roster: () => {}, duration: () => {}, close: () => {},
			onpiece: () => {}, onchange: () => {}, onisolated: () => {},
			join: async (candidates: string[]) => {
				w.joins.push(candidates);
				const answer = w.answer;
				if (typeof answer === 'function') return answer();
				if (answer === 'throw') throw new Error('Injected join failure');
				if (answer === 'failed') return false;
				neighbours.set(candidates[0], {});
				swarm.onchange();
				return true;
			} } as unknown as Swarm;
		const network = '/src/lib/cowatch/mesh-network.svelte.ts';
		const { MeshNetwork } = await import(/* @vite-ignore */ network) as typeof import('../src/lib/cowatch/mesh-network.svelte');
		const internal = w.session as unknown as { net: InstanceType<typeof MeshNetwork>; host: () => ConstructorParameters<typeof MeshNetwork>[0];
			loadFilm: () => void; update: (r: NonNullable<SessionType['room']>) => void };
		internal.loadFilm = () => {}; // These isolate lifecycle decisions, not metadata/service-worker IO.
		const net = internal.net = new MeshNetwork(internal.host(), swarm);
		w.attach = () => (net as unknown as { attach: () => Promise<void> }).attach(); // as each room update does
		w.isolate = () => { neighbours.clear(); swarm.onisolated(); };
		w.update = (peers, mine, film) => {
			const r = room(peers, mine, film);
			here.peers = r.peers;
			internal.update(r);
		};
	}, { peers, LENGTH, FILM });
	return {
		state: () => page.evaluate(() => { const w = window as unknown as SessionFixture; return { link: w.session.link, joins: w.joins.length }; }),
		joins: () => page.evaluate(() => (window as unknown as SessionFixture).joins)
	};
}

test('the session bootstraps a viewer into the mesh, the source first, and again with backoff once it is isolated', async ({ page }) => {
	await page.clock.install({ time: new Date('2026-10-25T12:00:00Z') });
	const s = await sessionFixture(page, [{ _id: 'a', film: FILM }, { _id: 'b', film: FILM }, { _id: 'source', film: FILM },
		{ _id: 'elsewhere', film: OLD }, { _id: 'failed', film: FILM, unreachable: true }]);
	await page.clock.pauseAt(new Date('2026-10-25T13:00:00Z')); // from here time moves only as the test says
	await page.evaluate(() => (window as unknown as SessionFixture).attach());
	const [first] = await s.joins();
	expect(first[0]).toBe('source'); // only peers watching this film that a connection reached, and never itself
	expect([...first].sort()).toEqual(['a', 'b', 'source']);
	expect(await s.state()).toEqual({ link: 'connected', joins: 1 });

	// The last neighbour goes. Room updates don't dial at once; the backoff does, 2 s, then 4 s while joining fails.
	await page.evaluate(() => { const w = window as unknown as SessionFixture; w.answer = 'failed'; w.isolate(); return w.attach(); });
	expect(await s.state()).toEqual({ link: 'connecting', joins: 1 });
	await page.clock.runFor(1990);
	expect((await s.state()).joins).toBe(1);
	await page.clock.runFor(20);
	await expect.poll(s.state).toEqual({ link: 'unreachable', joins: 2 });
	expect(await unreachable(page)).toContain(true);
	await page.evaluate(() => { const w = window as unknown as SessionFixture; w.answer = 'joined'; return w.attach(); });
	await page.clock.runFor(3980); // 10 ms short of 4 s after the failed try
	expect((await s.state()).joins).toBe(2);
	await page.clock.runFor(20);
	await expect.poll(s.state).toEqual({ link: 'connected', joins: 3 });

	// A neighbour connecting resets the backoff.
	await page.evaluate(() => (window as unknown as SessionFixture).isolate());
	await page.clock.runFor(2010);
	await expect.poll(s.state).toEqual({ link: 'connected', joins: 4 });
});

for (const outcome of ['failed', 'throw'] as const) test(`a ${outcome} bootstrap cannot hide a cache completed while it was pending`, async ({ page }) => {
	await sessionFixture(page, [{ _id: 'source', film: FILM }]);
	const result = await page.evaluate(async (outcome) => {
		const w = window as unknown as SessionFixture;
		const swarm = (w.session as unknown as { net: { swarm: Swarm & { complete: () => boolean } } }).net.swarm;
		let finish: () => void = () => {};
		w.answer = () => new Promise<boolean>((resolve, reject) => {
			finish = () => outcome === 'failed' ? resolve(false) : reject(new Error('Injected bootstrap failure'));
		});
		const attaching = w.attach();
		while (!w.joins.length) await new Promise((resolve) => setTimeout(resolve));
		swarm.complete = () => true;
		swarm.onpiece();
		finish();
		await attaching;
		return { link: w.session.link, hidden: w.statuses.some((s) => s.unreachable) };
	}, outcome);
	expect(result).toEqual({ link: 'connected', hidden: false });
});

test('a viewer that could not reach a peer dials it again once it has left and come back, without Retry', async ({ page }) => {
	const s = await sessionFixture(page, [{ _id: 'source', film: FILM }]);
	const S = [{ _id: 'source', film: FILM }];
	await page.evaluate((S) => { const w = window as unknown as SessionFixture; w.answer = 'failed'; w.update(S); }, S);
	await expect.poll(s.state).toEqual({ link: 'unreachable', joins: 1 });
	await page.evaluate((S) => (window as unknown as SessionFixture).update(S.map((p) => ({ ...p, lag: 1 }))), S);
	await settle(page);
	expect(await s.state()).toEqual({ link: 'unreachable', joins: 1 }); // still here: not dialled on every room update
	await page.evaluate(() => { const w = window as unknown as SessionFixture; w.answer = 'joined'; w.update([]); });
	await settle(page);
	await page.evaluate((S) => (window as unknown as SessionFixture).update(S), S);
	await expect.poll(s.state).toEqual({ link: 'connected', joins: 2 });
	expect(await unreachable(page)).toEqual([false, true, false]); // once each way, after saying which film it watches
});

test('a backoff try with nobody to ask goes on backing off', async ({ page }) => {
	await page.clock.install({ time: new Date('2026-10-25T12:00:00Z') });
	const s = await sessionFixture(page, [{ _id: 'source', film: FILM }]);
	await page.clock.pauseAt(new Date('2026-10-25T13:00:00Z'));
	await page.evaluate(() => (window as unknown as SessionFixture).attach());
	await expect.poll(s.state).toEqual({ link: 'connected', joins: 1 });
	await page.evaluate(() => { const w = window as unknown as SessionFixture; w.isolate(); w.update([]); });
	await page.clock.runFor(2010); // nobody: the next try is 4 s on
	await page.evaluate((FILM) => (window as unknown as SessionFixture).update([{ _id: 'source', film: FILM }]), FILM);
	await page.clock.runFor(3980);
	expect(await s.state()).toEqual({ link: 'connecting', joins: 1 });
	await page.clock.runFor(20);
	await expect.poll(s.state).toEqual({ link: 'connected', joins: 2 });
});

test('a viewer\'s status says once which film it watches, however many room updates come, and then the next film', async ({ page }) => {
	await sessionFixture(page, [{ _id: 'source', film: FILM }]);
	const S = [{ _id: 'source', film: FILM }];
	await page.evaluate((S) => { const w = window as unknown as SessionFixture; w.update(S); w.update(S.map((p) => ({ ...p, lag: 2 }))); w.update(S, null); }, S);
	await settle(page);
	expect(await watched(page)).toEqual([filmRef(FILM)]);
	await page.evaluate(({ S, FILM, NEXT }) => (window as unknown as SessionFixture).update(S, FILM, NEXT), { S, FILM, NEXT }); // a new film: a new swarm
	await expect.poll(() => watched(page)).toEqual([filmRef(FILM), filmRef(NEXT)]);
});
