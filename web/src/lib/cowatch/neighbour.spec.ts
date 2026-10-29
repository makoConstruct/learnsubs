import { describe, expect, it, vi } from 'vitest';
import { Neighbour, nextAsk, STUCK_MS, stuckAfter, Unavailable, type Lane, type NeighbourHost } from './neighbour';
import { bitmap, BLOCK, META, pack, PIECE, VIDEO, type Hello, type Msg } from './protocol';
import { CRITICAL, eec } from './picker';
import { tuning } from './pace';
import { meter } from './rates';
import { Link, type FrameView } from './transport';
import { FRAME, type SignalBody } from './webrtc';

type Ask = { r: number; i: number; b: number; p: number };
const ask = (i: number, p: number, b = 0): Ask => ({ r: VIDEO, i, b, p });

describe('nextAsk', () => {
	it('serves the highest priority first, servable or not', () => {
		const asks = [ask(1, 1), ask(2, 3)];
		expect(nextAsk(asks, (_r, i) => i === 1, () => 0)).toBe(1);
	});
	it('serves what it has before what it is still fetching', () => {
		expect(nextAsk([ask(1, 0), ask(2, 0)], (_r, i) => i === 2, () => 0)).toBe(1);
	});
	it('serves the rarer of two servable asks first', () => {
		const asks = [ask(1, 0), ask(2, 0)];
		expect(nextAsk(asks, () => true, (_r, i) => (i === 1 ? 3 : 1))).toBe(1);
	});
	it('keeps ties in the order asked', () => {
		expect(nextAsk([ask(1, 2), ask(2, 2), ask(3, 2)], () => true, () => 2)).toBe(0);
	});
	it('serves urgent asks in the order asked, what it can send at once first', () => {
		const asks = [ask(1, 3), ask(2, 3)], given = (_r: number, i: number) => (i === 1 ? 1 : 0);
		expect(nextAsk(asks, () => true, (_r, i) => (i === 2 ? 0 : 5), given)).toBe(0);
		expect(nextAsk(asks, (_r, i) => i === 2, () => 0, given)).toBe(1);
	});
	it('serves a piece it has given to nobody before one it has given, before rarity', () => {
		const asks = [ask(1, 0), ask(2, 0)], given = (_r: number, i: number) => (i === 1 ? 1 : 0);
		expect(nextAsk(asks, () => true, (_r, i) => (i === 2 ? 3 : 0), given)).toBe(1);
		expect(nextAsk([ask(1, 1), ask(2, 0)], () => true, () => 0, given)).toBe(0); // priority first
		expect(nextAsk(asks, (_r, i) => i === 1, () => 0, given)).toBe(0); // then what it can send at once
	});
});

/** A Link with only what a Neighbour reads and calls: no WebRTC. */
function fakeLink(id = 'first') {
	const sent: unknown[] = [];
	const link = {
		remote: 'peer-b', id, closed: false, stage: 'welcome', transfer: undefined,
		asks: [] as Ask[], sending: null as string | null, dropped: null as string | null,
		urgentSince: 0, lastSent: 0, rate: 0, bytesIn: 0, bytesOut: 0, blocked: false, blockedSince: 0, dc: null as { bufferedAmount: number } | null, queued: 0, fell: 0,
		problem: undefined as { stage: string; message: string } | undefined,
		fallen(now: number): number { return Link.prototype.fallen.call(this as unknown as Link, now); },
		onjson: (_v: unknown) => {}, onbinary: (_b: ArrayBuffer) => {}, onclose: () => {},
		setStage: vi.fn(), refreshRtt: vi.fn(async () => {}), send: vi.fn((m: unknown) => { sent.push(m); }), sendPacked: vi.fn((b: Uint8Array) => { sent.push(b); }),
		sendBlock: vi.fn(async (_r: number, _i: number, _off: number, _data: Uint8Array, _dropped?: () => boolean, _back?: boolean) => {}),
		room: vi.fn(async () => {}), sendFrame: vi.fn((_r: number, _i: number, _off: number, _part: Uint8Array) => {}), serving: false,
		fail: vi.fn((e?: { failure: { stage: string; message: string } }) => { link.problem ??= e?.failure; link.close(); }), // as Link.fail
		close: vi.fn(() => { if (link.closed) return; link.closed = true; link.onclose(); })
	};
	return { link, sent, asLink: link as unknown as Link };
}

const sizes: [number, number] = [10, 20 * PIECE];
const hello = (meta: number[], video: number[], lanes = 8): Hello => ({
	t: 'hello', id: 'peer-b', film: 'film-1', sizes, video: { type: 'video/mp4', name: 'a.mp4' }, nat: 'cone', capacity: 1e6, spare: true, source: false, lanes,
	have: [bitmap(1, (i) => meta.includes(i)), bitmap(20, (i) => video.includes(i))]
});

/** A host that keeps what it is handed. Its nudge wakes the neighbour's waits, as the swarm's wakes every neighbour's. */
function host(over: Partial<NeighbourHost> = {}) {
	const h = {
		frames: [] as ArrayBuffer[], messages: [] as Msg[], closed: 0, n: undefined as Neighbour | undefined,
		connect: vi.fn(async (): Promise<Link> => { throw new Error('no WebRTC in tests'); }),
		frame: (_n: Neighbour, _l: unknown, b: ArrayBuffer) => { h.frames.push(b); },
		message: (_n: Neighbour, m: Msg) => { h.messages.push(m); },
		view: vi.fn(async (): Promise<FrameView> => ({ bytes: new Uint8Array(BLOCK), has: () => true, next: () => new Promise<void>(() => {}) })),
		ready: (): boolean => true, rarity: () => 0, given: () => 0, gave: () => {}, none: () => {}, changed: vi.fn(), outranked: () => false, fair: () => true,
		nudge: () => h.n?.nudge(),
		onclose: () => { h.closed++; },
		stalled: vi.fn(), lost: vi.fn(),
		...over
	};
	return h;
}

function neighbour(meta: number[] = [], video: number[] = [], over: Partial<NeighbourHost> = {}) {
	const first = fakeLink(), h = host(over);
	const n = h.n = new Neighbour('peer-b', first.asLink, hello(meta, video), false, h);
	return { n, h, first };
}

describe('Neighbour: what it has', () => {
	it('reads its hello bitmaps and what it says it has since', () => {
		const { n } = neighbour([0], [3, 17]);
		expect([n.has(META, 0), n.has(VIDEO, 3), n.has(VIDEO, 17), n.has(VIDEO, 4), n.has(VIDEO, 20)]).toEqual([true, true, true, false, false]);
		expect(n.info).toEqual({ nat: 'cone', capacity: 1e6, spare: true, source: false });
		n.learn({ t: 'have', pieces: [[VIDEO, 4], [VIDEO, 99]] });
		expect([n.has(VIDEO, 4), n.has(VIDEO, 99)]).toEqual([true, false]);
	});
	it('takes each fetching list as everything it is fetching now', () => {
		const { n } = neighbour();
		n.learn({ t: 'fetching', pieces: [[VIDEO, 1], [VIDEO, 2]] });
		expect([n.fetching(VIDEO, 1), n.fetching(VIDEO, 2)]).toEqual([true, true]);
		n.learn({ t: 'fetching', pieces: [[VIDEO, 2], [VIDEO, 20]] });
		expect([n.fetching(VIDEO, 1), n.fetching(VIDEO, 2), n.fetching(VIDEO, 20)]).toEqual([false, true, false]);
		n.learn({ t: 'have', pieces: [[VIDEO, 2]] });
		expect([n.has(VIDEO, 2), n.fetching(VIDEO, 2)]).toEqual([true, false]);
	});
	it('tells the host which pieces it newly has, starts or stops fetching, or asks for', () => {
		const changed = vi.fn();
		const { n, first } = neighbour([], [3], { changed });
		n.learn({ t: 'fetching', pieces: [[VIDEO, 1], [VIDEO, 2]] });
		n.learn({ t: 'fetching', pieces: [[VIDEO, 2], [VIDEO, 5]] });
		n.learn({ t: 'have', pieces: [[VIDEO, 3], [VIDEO, 5]] }); // 3 it had already
		n.learn({ t: 'fetching', pieces: [[VIDEO, 2]] }); // unchanged
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 7, b: 0, p: 0 });
		expect(changed.mock.calls.slice(0, 4)).toEqual([[[[VIDEO, 1], [VIDEO, 2]]], [[[VIDEO, 1], [VIDEO, 5]]], [[[VIDEO, 5]]], [[[VIDEO, 7]]]]);
	});
	it('keeps the blocks it says it has of pieces it fetches, until it has the piece or stops fetching it', () => {
		const { n } = neighbour();
		n.learn({ t: 'fetching', pieces: [[VIDEO, 4], [VIDEO, 6]] });
		n.learn({ t: 'blocks', blocks: [[VIDEO, 4, 1], [VIDEO, 6, 0], [VIDEO, 99, 0], [VIDEO, 19, 3]] });
		expect([n.hasBlock(VIDEO, 4, 1), n.hasBlock(VIDEO, 4, 0), n.hasBlock(VIDEO, 6, 0), n.hasBlock(VIDEO, 99, 0)]).toEqual([true, false, true, false]);
		n.learn({ t: 'have', pieces: [[VIDEO, 4]] });
		n.learn({ t: 'fetching', pieces: [] });
		expect([n.hasBlock(VIDEO, 4, 1), n.has(VIDEO, 4), n.hasBlock(VIDEO, 6, 0)]).toEqual([false, true, false]);
	});
	it('routes have and fetching from any lane to itself, other messages to the host', () => {
		const { n, h, first } = neighbour();
		first.link.onjson({ t: 'have', pieces: [[VIDEO, 5]] });
		first.link.onjson({ t: 'full' });
		expect(n.has(VIDEO, 5)).toBe(true);
		expect(h.messages).toEqual([{ t: 'full' }]);
		expect(() => first.link.onjson({ t: 'nope' })).toThrow();
	});
	it('sends pex packed only to a neighbour whose hello said it takes it', () => {
		const pex: Msg = { t: 'pex', peers: [], failed: [['a', 'b', 1]] };
		const { n, first } = neighbour();
		n.send(pex);
		n.send({ t: 'ping' });
		expect(first.sent).toEqual([pex, { t: 'ping' }]);
		const packed = fakeLink(), m = new Neighbour('peer-b', packed.asLink, { ...hello([], []), packed: true }, false, host());
		m.send(pex);
		m.send({ t: 'ping' });
		expect(packed.sent).toEqual([pack(pex as Extract<Msg, { t: 'pex' }>), { t: 'ping' }]);
	});
});

describe('Neighbour: lanes', () => {
	/** A host whose further lanes open (`open`: at once, else never), and the fake links they are. */
	function lanes(open = true) {
		const ids: string[] = [], links: ReturnType<typeof fakeLink>[] = [];
		const connect = vi.fn(async (_remote: string, id: string) => {
			ids.push(id);
			const l = fakeLink(id);
			links.push(l);
			Object.assign(l.link, { pc: { createDataChannel: () => ({}) }, channel: vi.fn(), describe: vi.fn(async () => {}),
				ready: open ? async () => {} : () => new Promise(() => {}) });
			return l.asLink;
		});
		return { h: host({ connect }), connect, ids, links };
	}
	/** A neighbour this side dialled: this peer allows `own` lanes a neighbour, the other end `remote`. */
	function dialled(own: number, remote: number, open = true, video: number[] = []) {
		const first = fakeLink(), t = lanes(open);
		const n = t.h.n = new Neighbour('peer-b', first.asLink, hello([], video, remote), true, t.h, own);
		return { n, first, ...t };
	}
	it('opens, having dialled, as many lanes as both ends allow, all at once; the other side none', async () => {
		expect(dialled(8, 8).connect).toHaveBeenCalledTimes(7); // one neighbour each: 8 lanes
		expect(dialled(8, 4).connect).toHaveBeenCalledTimes(3); // the other end has 16 neighbours: 4
		expect(dialled(2, 8).connect).toHaveBeenCalledTimes(1);
		const { n, connect } = dialled(8, 8);
		await vi.waitFor(() => expect(n.lanes.length).toBe(8));
		const other = lanes(), m = other.h.n = new Neighbour('peer-b', fakeLink().asLink, hello([], []), false, other.h, 8);
		m.allow(8);
		expect([other.connect.mock.calls.length, connect.mock.calls.length]).toEqual([0, 7]);
	});
	it('opens the lanes missing at once when the allowance rises, and closes the surplus as each owes nothing, never part way', async () => {
		vi.useFakeTimers();
		try {
			const { n, first, connect, links } = dialled(8, 8);
			await vi.advanceTimersByTimeAsync(0);
			expect(n.lanes.length).toBe(8);
			for (let k = 2; k < 8; k++) n.ask(VIDEO, k, 0, 2, n.lanes[k]); // every further lane but one owes a block
			first.link.onjson({ t: 'allow', lanes: 4 }); // the other end has more neighbours now
			expect(links.filter((l) => l.link.closed).length).toBe(1); // the idle one at once
			expect(n.lanes.length).toBe(7);
			expect(n.room()).toBe(2 + 3); // the surplus three take no asks: the first lane, and room for one more on three others
			n.drop(VIDEO, 7, 0);
			n.drop(VIDEO, 6, 0);
			n.tick(performance.now());
			expect(n.lanes.length).toBe(5);
			const begun = { r: VIDEO, i: 9, b: 0, p: 1, sent: 1 }, fresh = { r: VIDEO, i: 9, b: 1, p: 1 };
			n.lanes.at(-1)!.link.asks.push(begun, fresh); // the other end's: one begun, one not (asked after it began shedding)
			n.drop(VIDEO, 5, 0);
			n.tick(performance.now());
			expect(n.lanes.length).toBe(5);
			expect(n.lanes.at(-1)!.link.asks).toEqual([begun, fresh]);
			n.lanes.at(-1)!.link.asks.length = 0; // sent whole
			n.tick(performance.now());
			expect(n.lanes.length).toBe(4);
			await vi.advanceTimersByTimeAsync(10_000);
			expect([connect.mock.calls.length, n.lanes.length]).toEqual([7, 4]); // not replaced
			first.link.onjson({ t: 'allow', lanes: 8 });
			expect(connect).toHaveBeenCalledTimes(11);
			n.allow(6); // this peer has more neighbours now
			await vi.advanceTimersByTimeAsync(0);
			expect(n.lanes.length).toBe(6);
		} finally { vi.useRealTimers(); }
	});
	/** A dialled neighbour whose other end takes 7 further lanes and no more, freeing a place only when told `cancel`
	 * (a close alone may never reach it: the association is what is stuck). */
	async function full() {
		const first = fakeLink(), ids: string[] = [], links: ReturnType<typeof fakeLink>[] = [], opens = new Map<string, () => void>(), taken = new Set<string>();
		let used = 0;
		const connect = vi.fn(async (_remote: string, id: string, _role: string, publish: (s: SignalBody) => Promise<unknown>) => {
			ids.push(id);
			const l = fakeLink(id);
			links.push(l);
			Object.assign(l.link, { pc: { createDataChannel: () => ({}) }, channel: vi.fn(), describe: vi.fn(async () => { await publish({ k: 'offer', sdp: 'v=0' }); }),
				ready: () => new Promise<void>((res) => { if (taken.has(id)) res(); else opens.set(id, res); }) });
			return l.asLink;
		});
		first.link.send.mockImplementation((m: unknown) => {
			first.sent.push(m);
			const x = m as Msg;
			if (x.t !== 'lane') return;
			if (x.s.k === 'cancel') used--;
			else if (x.s.k === 'offer') {
				if (used < 7) { used++; taken.add(x.lane); opens.get(x.lane)?.(); }
				else queueMicrotask(() => first.link.onjson({ t: 'lane', lane: x.lane, s: { k: 'cancel' } }));
			}
		});
		const h = host({ connect });
		const n = h.n = new Neighbour('peer-b', first.asLink, hello([], [4]), true, h, 8);
		await vi.advanceTimersByTimeAsync(0);
		return { n, first, ids, links, used: () => used };
	}
	it('tells the other end before it closes a further lane, so a fresh one finds its place: after a stall, and after shedding surplus', async () => {
		vi.useFakeTimers();
		try {
			const f = await full();
			expect([f.n.lanes.length, f.used()]).toEqual([8, 7]);
			const lanes = [...f.n.lanes];
			f.n.ask(VIDEO, 4, 0, 2, lanes[3]);
			for (let t = 0; t < 6000; t += 200) {
				await vi.advanceTimersByTimeAsync(200);
				for (const k of [1, 2, 4, 5, 6, 7]) lanes[k].link.onbinary(new ArrayBuffer(FRAME + 12));
				f.n.tick(performance.now());
			}
			expect(lanes[3].link.closed).toBe(true);
			expect([f.n.lanes.length, f.used()]).toEqual([8, 7]); // opened afresh at once, and taken
			f.first.link.onjson({ t: 'allow', lanes: 4 });
			expect(f.used()).toBe(3);
			f.first.link.onjson({ t: 'allow', lanes: 8 });
			await vi.advanceTimersByTimeAsync(0);
			expect([f.n.lanes.length, f.used()]).toEqual([8, 7]);
		} finally { vi.useRealTimers(); }
	});
	it('tells the dialler when it turns a lane away after making it', async () => {
		let ready!: () => void;
		const first = fakeLink(), wait = new Promise<void>((res) => { ready = res; });
		const h = host({ connect: vi.fn(async (_remote: string, id: string) => {
			await wait; // both offers are past the first check before either is made
			const l = fakeLink(id);
			Object.assign(l.link, { pc: {}, description: vi.fn(async () => {}), describe: vi.fn(async () => {}), ready: () => new Promise(() => {}) });
			return l.asLink;
		}) });
		h.n = new Neighbour('peer-b', first.asLink, hello([], []), false, h, 2);
		first.link.onjson({ t: 'lane', lane: 'x', s: { k: 'offer', sdp: 'v=0' } });
		first.link.onjson({ t: 'lane', lane: 'y', s: { k: 'offer', sdp: 'v=0' } });
		ready();
		await vi.waitFor(() => expect(first.sent).toContainEqual({ t: 'lane', lane: 'y', s: { k: 'cancel' } }));
		expect(first.sent).not.toContainEqual({ t: 'lane', lane: 'x', s: { k: 'cancel' } });
	});
	it('answers the other end’s asks queued on a lane it sheds with none, and any asked there while it drains', async () => {
		vi.useFakeTimers();
		try {
			const { n, first, links } = dialled(8, 8);
			await vi.advanceTimersByTimeAsync(0);
			const lanes = [...n.lanes], last = links.find((l) => l.asLink === lanes[7].link)!, next = links.find((l) => l.asLink === lanes[6].link)!;
			lanes[7].link.asks.push({ r: VIDEO, i: 3, b: 0, p: 1 }, { r: VIDEO, i: 3, b: 1, p: 1 });
			for (let k = 1; k <= 6; k++) n.ask(VIDEO, 5, k % 4, 2, lanes[k]); // owed: the second shed drains before it closes
			first.link.onjson({ t: 'allow', lanes: 6 });
			expect(last.sent).toEqual([{ t: 'none', r: VIDEO, i: 3, b: 0 }, { t: 'none', r: VIDEO, i: 3, b: 1 }]);
			expect([lanes[7].link.closed, lanes[6].link.closed]).toEqual([true, false]);
			lanes[6].link.onjson({ t: 'req', r: VIDEO, i: 9, b: 2, p: 2 });
			expect(next.sent.at(-1)).toEqual({ t: 'none', r: VIDEO, i: 9, b: 2 });
			expect(lanes[6].link.asks).toEqual([]);
		} finally { vi.useRealTimers(); }
	});
	it('finishes, on a lane it sheds, a block it has begun for the other end, declining only what it hasn’t begun', async () => {
		vi.useFakeTimers();
		try {
			const { n, first, links } = dialled(8, 8);
			await vi.advanceTimersByTimeAsync(0);
			const lanes = [...n.lanes], last = links.find((l) => l.asLink === lanes[7].link)!;
			const begun = { r: VIDEO, i: 3, b: 0, p: 1, sent: 3 };
			lanes[7].link.asks.push(begun, { r: VIDEO, i: 3, b: 1, p: 1 });
			for (let k = 1; k <= 6; k++) n.ask(VIDEO, 5, k % 4, 2, lanes[k]); // the others owe: lane 7 is the one shed
			first.link.onjson({ t: 'allow', lanes: 7 });
			expect(last.sent).toEqual([{ t: 'none', r: VIDEO, i: 3, b: 1 }]);
			expect([lanes[7].link.closed, lanes[7].link.asks]).toEqual([false, [begun]]);
			lanes[7].link.asks.length = 0; // sent whole
			n.tick(performance.now());
			expect(lanes[7].link.closed).toBe(true);
		} finally { vi.useRealTimers(); }
	});
	it('tells the dialler of a lane that failed here before it opened as an error, not a cancel (no room), and the dialler opens one again after a second', async () => {
		const first = fakeLink();
		const h = host({ connect: vi.fn(async (_remote: string, id: string) => {
			const l = fakeLink(id);
			Object.assign(l.link, { pc: {}, description: vi.fn(async () => {}), describe: vi.fn(async () => { throw new Error('no answer'); }), ready: () => new Promise(() => {}) });
			return l.asLink;
		}) });
		h.n = new Neighbour('peer-b', first.asLink, hello([], []), false, h, 8);
		first.link.onjson({ t: 'lane', lane: 'x', s: { k: 'offer', sdp: 'v=0' } });
		await vi.waitFor(() => expect(first.sent.length).toBeGreaterThan(0));
		expect(first.sent).toEqual([{ t: 'lane', lane: 'x', s: { k: 'error', stage: 'answer' } }]);
		vi.useFakeTimers();
		try {
			const { n, first: f, ids } = dialled(2, 8, false);
			await vi.advanceTimersByTimeAsync(0);
			f.link.onjson({ t: 'lane', lane: ids[0], s: { k: 'error', stage: 'answer' } });
			await vi.advanceTimersByTimeAsync(1200);
			n.tick(performance.now());
			await vi.advanceTimersByTimeAsync(0);
			expect(ids.length).toBe(2);
		} finally { vi.useRealTimers(); }
	});
	it('doesn’t take a lane the other end let go of while it was still making it', async () => {
		let made!: () => void;
		const first = fakeLink(), wait = new Promise<void>((res) => { made = res; }), links: ReturnType<typeof fakeLink>[] = [];
		const h = host({ connect: vi.fn(async (_remote: string, id: string) => {
			await wait;
			const l = fakeLink(id);
			links.push(l);
			Object.assign(l.link, { pc: {}, description: vi.fn(async () => {}), describe: vi.fn(async () => {}), ready: () => new Promise(() => {}) });
			return l.asLink;
		}) });
		const n = h.n = new Neighbour('peer-b', first.asLink, hello([], []), false, h, 8);
		first.link.onjson({ t: 'lane', lane: 'x', s: { k: 'offer', sdp: 'v=0' } });
		first.link.onjson({ t: 'lane', lane: 'x', s: { k: 'cancel' } }); // before this side has made it
		made();
		await vi.waitFor(() => expect(links.length).toBe(1));
		await vi.waitFor(() => expect(links[0].link.closed).toBe(true));
		expect(n.furtherLanes).toBe(0);
	});
	it('tells the other end of a further lane it closes however it closes, and not of one the other end closed', async () => {
		const { n, first, links } = dialled(8, 8);
		await vi.waitFor(() => expect(n.lanes.length).toBe(8));
		links[0].link.fail(); // e.g. its queue stopped draining
		expect(first.sent).toContainEqual({ t: 'lane', lane: links[0].link.id, s: { k: 'cancel' } });
		first.link.onjson({ t: 'lane', lane: links[1].link.id, s: { k: 'cancel' } }); // the other end let it go
		expect(links[1].link.closed).toBe(true);
		expect(first.sent).not.toContainEqual({ t: 'lane', lane: links[1].link.id, s: { k: 'cancel' } });
	});
	it('refuses a further lane beyond what it allows a neighbour, and the neighbour keeps what it has', () => {
		const first = fakeLink(), h = host();
		const n = h.n = new Neighbour('peer-b', first.asLink, hello([], []), false, h, 1);
		first.link.onjson({ t: 'lane', lane: 'x', s: { k: 'offer', sdp: 'v=0' } });
		expect(first.sent).toContainEqual({ t: 'lane', lane: 'x', s: { k: 'cancel' } });
		expect(h.connect).not.toHaveBeenCalled();
		expect([n.lanes.length, first.link.closed]).toEqual([1, false]);
	});
	it('tells a neighbour that dialled it what it allows, when that changes', () => {
		const first = fakeLink(), h = host();
		const n = h.n = new Neighbour('peer-b', first.asLink, hello([], []), false, h, 8);
		n.allow(8);
		n.allow(4);
		n.allow(4);
		expect(first.sent).toEqual([{ t: 'allow', lanes: 4 }]);
		const d = dialled(8, 8);
		d.n.allow(4);
		expect(d.first.sent.filter((m) => (m as Msg).t === 'allow')).toEqual([]);
	});
	it('asks for no more lanes once one was refused for want of room, without failing', async () => {
		vi.useFakeTimers();
		try {
			const { n, first, ids, links } = dialled(8, 8, false);
			await vi.advanceTimersByTimeAsync(0);
			expect(ids.length).toBe(7);
			for (const id of ids.slice(3)) first.link.onjson({ t: 'lane', lane: id, s: { k: 'cancel' } }); // no room for four
			for (let t = 0; t < 9000; t += 200) { await vi.advanceTimersByTimeAsync(200); n.tick(performance.now()); }
			expect(ids.length).toBe(7); // none opened again
			expect(links.slice(3).every((l) => l.link.closed)).toBe(true);
			expect([first.link.closed, first.link.fail.mock.calls.length, n.furtherLanes]).toEqual([false, 0, 3]);
		} finally { vi.useRealTimers(); }
	});
	it('after a lane is refused for want of room, asks for none for 10 s, then for those missing again', async () => {
		vi.useFakeTimers();
		try {
			const { n, first, ids } = dialled(2, 8, false);
			await vi.advanceTimersByTimeAsync(0);
			expect(ids.length).toBe(1);
			first.link.onjson({ t: 'lane', lane: ids[0], s: { k: 'cancel' } }); // no room
			for (let t = 0; t < 9800; t += 200) { await vi.advanceTimersByTimeAsync(200); n.tick(performance.now()); }
			expect(ids.length).toBe(1);
			await vi.advanceTimersByTimeAsync(400);
			n.tick(performance.now());
			await vi.advanceTimersByTimeAsync(0);
			expect(ids.length).toBe(2);
			first.link.onjson({ t: 'lane', lane: ids[1], s: { k: 'cancel' } }); // refused again: another 10 s
			await vi.advanceTimersByTimeAsync(1000);
			n.tick(performance.now());
			expect(ids.length).toBe(2);
		} finally { vi.useRealTimers(); }
	});
	it('opens a further lane that closed again after a second', async () => {
		vi.useFakeTimers();
		try {
			const { n, links } = dialled(8, 8);
			await vi.advanceTimersByTimeAsync(0);
			links[2].link.close(); // its path dropped
			const tick = async (ms: number) => { for (let t = 0; t < ms; t += 200) { await vi.advanceTimersByTimeAsync(200); n.tick(performance.now()); } };
			await tick(800);
			expect(links.length).toBe(7);
			await tick(400);
			expect(links.length).toBe(8);
			expect(n.lanes.length).toBe(8);
		} finally { vi.useRealTimers(); }
	});
	it('measures one lane’s round trip every 5 s, in turn, on its own phase from adoption', () => {
		const clock = vi.spyOn(performance, 'now');
		try {
			clock.mockReturnValue(2000);
			const { n, first } = neighbour(), second = fakeLink('second');
			n.lanes.push({ link: second.asLink, owed: new Map(), last: 0, since: 0, stuck: false, window: [], ...meter() });
			const at: [number, string][] = [];
			first.link.refreshRtt.mockImplementation(async () => { at.push([t, 'first']); });
			second.link.refreshRtt.mockImplementation(async () => { at.push([t, 'second']); });
			let t = 2000;
			for (; t <= 18_000; t += 200) n.tick(t);
			expect(at).toEqual([[7000, 'second'], [12_000, 'first'], [17_000, 'second']]);
		} finally { clock.mockRestore(); }
	});
	/** A neighbour with a second lane, both open and with the given rates in bytes/s. */
	function twoLanes(rates: [number, number]) {
		const t = neighbour(), second = fakeLink('second');
		const lane: Lane = { link: second.asLink, owed: new Map(), last: 0, since: 0, stuck: false, window: [], ...meter() };
		t.n.lanes.push(lane);
		Object.assign(t.n.lanes[0], { rate: rates[0], first: rates[0] ? -1e9 : NaN }); // measured long since, or never
		Object.assign(lane, { rate: rates[1], first: rates[1] ? -1e9 : NaN });
		return { ...t, second };
	}
	it('keeps a lane under a second old at 2 blocks, however fast it seems', () => {
		const { n } = twoLanes([0, 10 * BLOCK]);
		n.lanes[1].first = performance.now() - 500;
		expect(n.room()).toBe(2 + 2);
		n.lanes[1].first = performance.now() - 1500;
		expect(n.room()).toBe(2 + 10);
	});
	it('has room for what each usable lane delivers in a second, at least 2 and at most 64 blocks, less what it owes', () => {
		const { n } = twoLanes([0, 10 * BLOCK]);
		expect(n.room()).toBe(2 + 10);
		n.lanes[1].rate = 1000 * BLOCK;
		expect(n.room()).toBe(2 + 64);
		n.lanes[1].rate = 2.5 * BLOCK;
		n.lanes[1].owed.set('1:0:0', { at: 0, p: 0 });
		expect(n.room()).toBe(2 + 3 - 1);
		n.lanes[1].stuck = true;
		expect(n.room()).toBe(2);
	});
	it('asks on the lane with most room and drops on the lanes that owe the block', () => {
		const { n, first, second } = twoLanes([0, 4 * BLOCK]);
		const lane = n.ask(VIDEO, 7, 1, 2)!;
		expect(lane).toBe(n.lanes[1]);
		expect(second.sent).toEqual([{ t: 'req', r: VIDEO, i: 7, b: 1, p: 2 }]);
		expect([...lane.owed.keys()]).toEqual(['1:7:1']);
		expect(n.room()).toBe(2 + 4 - 1);
		n.ask(VIDEO, 7, 1, 3, n.lanes[0]);
		n.drop(VIDEO, 7, 1);
		expect(first.sent.at(-1)).toEqual({ t: 'drop', r: VIDEO, i: 7, b: 1 });
		expect(second.sent.at(-1)).toEqual({ t: 'drop', r: VIDEO, i: 7, b: 1 });
		expect(n.lanes.map((l) => l.owed.size)).toEqual([0, 0]);
	});
	it('asks on the lane that would bring the block soonest: what it owes at that priority or above, at its rate', () => {
		const { n } = twoLanes([4 * BLOCK, 2 * BLOCK]);
		expect(n.ask(VIDEO, 1, 0, 2)).toBe(n.lanes[0]); // 0.25 s against 0.5 s
		expect(n.ask(VIDEO, 1, 1, 2)).toBe(n.lanes[0]); // 0.5 s, a tie: the first
		expect(n.ask(VIDEO, 1, 2, 2)).toBe(n.lanes[1]); // 0.75 s against 0.5 s
		n.lanes[0].owed.clear();
		n.lanes[0].owed.set('1:9:0', { at: 0, p: 0 }); // a later block it owes doesn't hold up a critical one
		expect(n.eta(n.lanes[0], 2)).toBe(0.25);
		expect(n.eta(n.lanes[0], 0)).toBe(0.5);
	});
	it('leaves a lane delivering under a quarter of its siblings’ median out of all but the lowest asks', () => {
		const { n } = neighbour(), now = performance.now();
		for (const id of ['b', 'c']) n.lanes.push({ link: fakeLink(id).asLink, owed: new Map(), last: 0, since: 0, stuck: false, window: [], ...meter() });
		n.lanes.forEach((l, k) => Object.assign(l, { rate: [0.1, 4, 4][k] * BLOCK, first: now - 5000 }));
		expect(n.slow(n.lanes[0])).toBe(true);
		expect(n.slow(n.lanes[1])).toBe(false);
		expect(n.room(2)).toBe(4 + 4);
		expect(n.room(0)).toBe(2 + 4 + 4);
		for (let b = 0; b < 8; b++) expect(n.ask(VIDEO, 1 + (b >> 2), b % 4, 2)).not.toBe(n.lanes[0]);
		n.lanes[1].owed.clear(); n.lanes[2].owed.clear();
		n.lanes[1].stuck = n.lanes[2].stuck = true;
		expect(n.ask(VIDEO, 2, 0, 3)).toBe(n.lanes[0]); // an urgent ask with only the slow lane left goes there
		n.lanes[0].first = now - 500; // young again: a first estimate isn't judged
		expect(n.slow(n.lanes[0])).toBe(false);
	});
	it('has room for an urgent block among the urgent ones a lane owes: the rest it owes are sent after', () => {
		const { n } = twoLanes([0, 2 * BLOCK]);
		for (const l of n.lanes) for (let b = 0; b < 2; b++) l.owed.set(`1:9:${b}`, { at: 0, p: 2 });
		expect([n.room(2), n.room(3)]).toEqual([0, 4]);
		n.lanes[0].owed.set('0:1:0', { at: 0, p: 3 });
		expect(n.room(3)).toBe(3);
	});
	it('takes a lane not yet measured to deliver what its measured siblings do (their median), else its share of the prior', () => {
		const { n } = twoLanes([0, 3 * BLOCK]);
		expect(n.laneRate(n.lanes[0])).toBe(3 * BLOCK);
		n.lanes[1].rate = 0;
		expect(n.laneRate(n.lanes[0])).toBe(125_000 / 2);
	});
	it('lets a slow lane idle for a second take one ask of any priority, and it returns once it delivers', () => {
		const clock = vi.spyOn(performance, 'now');
		try {
			clock.mockReturnValue(10_000);
			const { n } = neighbour();
			for (const id of ['b', 'c']) n.lanes.push({ link: fakeLink(id).asLink, owed: new Map(), last: 0, since: 0, stuck: false, window: [], ...meter() });
			n.lanes.forEach((l, k) => Object.assign(l, { rate: [0.1, 4, 4][k] * BLOCK, first: 5000, last: 9500, since: 9500 }));
			expect(n.ask(VIDEO, 1, 0, 2, undefined, { probe: true })).not.toBe(n.lanes[0]); // slow, and idle under a second
			n.lanes.forEach((l) => l.owed.clear());
			n.lanes[0].last = n.lanes[0].since = 8900;
			const slow = n.lanes[0];
			expect(n.ask(VIDEO, 1, 1, 2, undefined, { probe: true })).toBe(slow); // the probe: one critical ask
			expect(n.ask(VIDEO, 1, 2, 2, undefined, { probe: true })).not.toBe(slow); // only one
			// It delivers the block fast: measured again, it is no longer slow.
			for (let t = 10_000; t <= 10_400; t += 50) { clock.mockReturnValue(t); slow.link.onbinary(new ArrayBuffer(32 << 10)); n.tick(t); }
			expect(n.slow(slow)).toBe(false);
		} finally { clock.mockRestore(); }
	});
	it('probes a slow lane only with a first ask (or a re-ask) below urgent: best() goes by eta, so a reroute, move or hedge, or an urgent ask, never lands on it', () => {
		const clock = vi.spyOn(performance, 'now');
		try {
			clock.mockReturnValue(10_000);
			const { n } = neighbour();
			for (const id of ['b', 'c']) n.lanes.push({ link: fakeLink(id).asLink, owed: new Map(), last: 0, since: 0, stuck: false, window: [], ...meter() });
			n.lanes.forEach((l, k) => Object.assign(l, { rate: [0.1, 4, 4][k] * BLOCK, first: 5000, last: 8900, since: 8900 })); // idle a second
			const slow = n.lanes[0];
			expect(n.best(2)).not.toBe(slow);
			expect(n.best(3)).not.toBe(slow);
			expect(n.best(2, (l) => l === n.lanes[1])).not.toBe(slow);
			expect(n.ask(VIDEO, 1, 0, 3, undefined, { probe: true })).not.toBe(slow); // urgent: no probe
			expect(n.ask(VIDEO, 1, 1, 2, undefined, { back: true })).not.toBe(slow); // critical, default lane, a hedge: no probe
			expect(n.ask(VIDEO, 1, 2, 2)).not.toBe(slow); // nor anything else not a first ask
			expect(n.ask(VIDEO, 1, 3, 2, undefined, { probe: true })).toBe(slow); // a first ask: the probe
		} finally { clock.mockRestore(); }
	});
	it('asks nothing when no lane is usable', () => {
		const { n, first, second } = twoLanes([0, 0]);
		n.lanes.forEach((l) => (l.stuck = true));
		expect(n.ask(VIDEO, 7, 1, 3)).toBe(null);
		second.link.closed = true;
		expect(n.ask(VIDEO, 7, 1, 3, n.lanes[1])).toBe(null);
		expect([first.sent, second.sent]).toEqual([[], []]);
	});
	it('waits longer for a slow lane before it calls it stuck', () => {
		expect(stuckAfter(4 * BLOCK)).toBe(2500);
		expect(stuckAfter(BLOCK / 2)).toBe(8000);
		expect(stuckAfter(0)).toBe(Infinity); // unknown: only silence makes it stuck
	});
	it('calls a lane that owes and sends nothing for 2.5 s stuck', () => {
		const { n } = neighbour();
		const lane = n.lanes[0];
		lane.rate = 100 * BLOCK;
		lane.since = 1000;
		lane.last = 0;
		lane.owed.set('1:0:0', { at: 1000, p: 2 });
		n.tick(3400);
		expect(lane.stuck).toBe(false);
		n.tick(3600); // silent for over 2.5 s while it owes
		expect(lane.stuck).toBe(true);
	});
	/** A dialled neighbour with its 8 lanes open, on fake timers: `run(ms, each)` ticks it every 200 ms for `ms`, calling
	 * `each(t)` (ms since the start) before every tick; `deliver(k)` gives lane k a frame it needed. `answers`: the other
	 * end replies to pings. */
	async function stalls(answers = true) {
		const d = dialled(8, 8, true, Array.from({ length: 19 }, (_, i) => i)); // it has every piece but the last
		await vi.advanceTimersByTimeAsync(0);
		d.first.link.send.mockImplementation((m: unknown) => {
			d.first.sent.push(m);
			if (answers && (m as Msg).t === 'ping') queueMicrotask(() => d.first.link.onjson({ t: 'pong' }));
		});
		const t0 = performance.now(), lanes = [...d.n.lanes];
		const deliver = (k: number) => lanes[k].link.onbinary(new ArrayBuffer(FRAME + 12));
		const run = async (ms: number, each: (t: number) => void = () => {}) => {
			for (const end = performance.now() + ms; performance.now() < end;) {
				await vi.advanceTimersByTimeAsync(200);
				each(performance.now() - t0);
				d.n.tick(performance.now());
			}
		};
		const owe = (k: number, p = 2) => d.n.ask(VIDEO, 1 + k, 0, p as 0 | 1 | 2 | 3, lanes[k]);
		return { ...d, t0, lanes, deliver, run, owe, closed: () => lanes.map((l, k) => (l.link.closed ? k : -1)).filter((k) => k >= 0) };
	}
	it('closes no lane of a sender holding all of them for others’ urgent blocks: every lane owing critical, all silent', async () => {
		vi.useFakeTimers();
		try {
			const s = await stalls();
			for (let k = 0; k < 8; k++) s.owe(k);
			await s.run(6000);
			expect([s.closed(), s.first.link.fail.mock.calls.length]).toEqual([[], 0]);
		} finally { vi.useRealTimers(); }
	});
	it('closes a lane silent over 5 s owing a critical block while its siblings deliver, and opens a fresh one at once', async () => {
		vi.useFakeTimers();
		try {
			const s = await stalls();
			s.owe(3);
			let at = 0;
			await s.run(6000, (t) => { for (const k of [1, 2, 4, 5, 6, 7]) s.deliver(k); if (!at && s.lanes[3].link.closed) at = t; });
			expect(s.closed()).toEqual([3]);
			expect(vi.mocked(s.h.stalled).mock.calls).toEqual([['lane']]);
			expect(at).toBeGreaterThan(5000);
			expect(s.connect).toHaveBeenCalledTimes(8);
		} finally { vi.useRealTimers(); }
	});
	it('waits three frames’ time at each lane’s share of a thin neighbour’s rate before calling one stuck', async () => {
		vi.useFakeTimers();
		try {
			const s = await stalls();
			s.owe(3);
			// One frame every 5.8 s on each sibling, in turn: 7 × 32 KiB / 5.8 s over 8 lanes, 3 frames' time ≈ 20 s.
			const siblings = [0, 1, 2, 4, 5, 6, 7];
			await s.run(8000, (t) => { if (Math.round(t / 200) % 4 === 0) s.deliver(siblings[Math.round(t / 800) % 7]); });
			expect(s.closed()).toEqual([]);
		} finally { vi.useRealTimers(); }
	});
	it('closes two stuck lanes 5 s apart, not together', async () => {
		vi.useFakeTimers();
		try {
			const s = await stalls();
			s.owe(3);
			s.owe(5);
			const at: number[] = [];
			await s.run(12_000, (t) => {
				for (const k of [1, 2, 4, 6, 7]) s.deliver(k);
				for (const k of [3, 5]) if (s.lanes[k].link.closed && !at[k]) at[k] = t;
			});
			expect(s.closed()).toEqual([3, 5]);
			expect(Math.abs(at[5] - at[3])).toBeGreaterThanOrEqual(5000);
		} finally { vi.useRealTimers(); }
	});
	it('closes no lane, and keeps the neighbour, for soon or later blocks a sender holds back while it answers pings', async () => {
		vi.useFakeTimers();
		try {
			const s = await stalls();
			for (let k = 0; k < 8; k++) s.owe(k, 1);
			await s.run(12_000);
			expect([s.closed(), s.first.link.fail.mock.calls.length]).toEqual([[], 0]);
			const pings = s.first.sent.filter((m) => (m as Msg).t === 'ping').length;
			expect(pings).toBeGreaterThan(0);
			expect(pings).toBeLessThanOrEqual(10); // quiet 2 s, then at most one a second
		} finally { vi.useRealTimers(); }
	});
	it('drops a neighbour from which nothing at all has come for 10 s while it owes, pinged and silent', async () => {
		vi.useFakeTimers();
		try {
			const s = await stalls(false);
			s.owe(0, 1);
			let at = 0;
			await s.run(12_000, (t) => { if (!at && s.first.link.fail.mock.calls.length) at = t; });
			expect(at).toBeGreaterThan(9800);
			expect(at).toBeLessThan(10_500);
			expect(vi.mocked(s.h.stalled).mock.calls).toEqual([['neighbour']]);
			const [[by, state]] = vi.mocked(s.h.lost).mock.calls as unknown as [[string, { first: { sending: unknown }; lanes: unknown[]; heard: number }]];
			expect([by, state.lanes.length, state.heard > 9800]).toEqual(['here', 8, true]); // the drop's diagnostic
			expect(vi.mocked(s.h.lost)).toHaveBeenCalledTimes(1); // once, not again as its first lane closes
			expect(s.first.sent.filter((m) => (m as Msg).t === 'ping').length).toBeGreaterThan(5);
		} finally { vi.useRealTimers(); }
	});
	it('leaves a neighbour whose first lane waits for room, its queue not falling, to room()’s 30 s, whatever its other lanes do', async () => {
		vi.useFakeTimers();
		try {
			const s = await stalls();
			const t = performance.now();
			Object.assign(s.first.link, { blocked: true, blockedSince: t, lastSent: t, dc: { bufferedAmount: 75_000 }, queued: 75_000, fell: t });
			// This side sends on another lane, and frames come on a third: a thin uplink's association can stay silent past
			// 20 s in retransmission backoff and come back (S6 pre-ship: given up on at 20 s, 4 drops in an uneven run).
			await s.run(26_000, () => { s.lanes[2].link.lastSent = performance.now(); s.deliver(3); });
			expect([s.first.link.fail.mock.calls.length, vi.mocked(s.h.stalled).mock.calls.length]).toEqual([0, 0]);
		} finally { vi.useRealTimers(); }
	});
	it('keeps a neighbour whose first lane is silent owing a critical block while another delivers', async () => {
		vi.useFakeTimers();
		try {
			const s = await stalls(false);
			s.owe(0);
			await s.run(20_000, () => s.deliver(1));
			expect(s.first.link.fail).not.toHaveBeenCalled();
			expect(s.lanes[0].stuck).toBe(true); // it isn't asked, though
		} finally { vi.useRealTimers(); }
	});
	it('times a lane’s silence from when its block was raised to critical', async () => {
		vi.useFakeTimers();
		try {
			const s = await stalls();
			s.owe(3, 1); // soon: held back, maybe
			let at = 0;
			await s.run(8400, (t) => {
				for (const k of [1, 2, 4, 5, 6, 7]) s.deliver(k);
				if (Math.abs(t - 3000) < 100) s.n.up(VIDEO, 4, 0, 2); // critical now
				if (!at && s.lanes[3].link.closed) at = t;
			});
			expect(at).toBeGreaterThan(8000);
		} finally { vi.useRealTimers(); }
	});
	it('doesn’t count, for a lane’s stall, the time it waits on a block the neighbour is still fetching itself', async () => {
		vi.useFakeTimers();
		try {
			const s = await stalls();
			s.n.learn({ t: 'fetching', pieces: [[VIDEO, 19]] });
			s.n.ask(VIDEO, 19, 0, 2, s.lanes[3]); // critical, of a piece it doesn't have yet
			await s.run(8000, () => { for (const k of [1, 2, 4, 5, 6, 7]) s.deliver(k); });
			expect(s.closed()).toEqual([]);
			s.n.learn({ t: 'blocks', blocks: [[VIDEO, 19, 0]] }); // it has the block now: from here its silence counts
			await s.run(4000, () => { for (const k of [1, 2, 4, 5, 6, 7]) s.deliver(k); });
			expect(s.closed()).toEqual([]);
			await s.run(2000, () => { for (const k of [1, 2, 4, 5, 6, 7]) s.deliver(k); });
			expect(s.closed()).toEqual([3]);
		} finally { vi.useRealTimers(); }
	});
	it('answers a ping with a pong', () => {
		const { first } = neighbour();
		first.link.onjson({ t: 'ping' });
		expect(first.sent).toEqual([{ t: 'pong' }]);
	});
	/** A neighbour whose one lane trickles a frame every 500 ms, ticked every 100 ms up to `until`: whether it was stuck
	 * at `check`, and at the end. Its rate is held at `rate` (0: unmeasured). Times are from a base well past 0. */
	function trickle(rate: number, owing: { at: number; p: number }[], check: number, until: number, prior?: number) {
		const clock = vi.spyOn(performance, 'now'), base = 10_000;
		try {
			const { n, first } = neighbour();
			const lane = n.lanes[0];
			Object.assign(lane, { rate, first: -1e9, at: 1e12, last: base, since: base }); // measured long ago, and held where it is
			owing.forEach((o, k) => lane.owed.set(`1:${k}:0`, { at: base + o.at, p: o.p as 0 }));
			let then = false;
			for (let t = 100; t <= until; t += 100) {
				clock.mockReturnValue(base + t);
				if (t % 500 === 0) first.link.onbinary(new ArrayBuffer(32 << 10));
				n.tick(base + t, prior);
				if (t === check) then = lane.stuck;
			}
			return [then, lane.stuck];
		} finally { clock.mockRestore(); }
	}
	it('calls a lane stuck by its oldest owed urgent or critical block, though it trickles frames of others', () => {
		expect(trickle(4 * BLOCK, [{ at: 0, p: 2 }], 2400, 2600)).toEqual([false, true]);
		expect(trickle(4 * BLOCK, [{ at: 0, p: 3 }], 2400, 2600)).toEqual([false, true]);
	});
	it('doesn’t call a lane stuck by soon or later asks waiting behind newer urgent ones', () => {
		expect(trickle(4 * BLOCK, [{ at: 0, p: 1 }, { at: 0, p: 0 }, { at: 2000, p: 3 }], 2400, 4000)).toEqual([false, false]);
	});
	it('measures a lane in 250 ms windows: a young lane at once, a step within 500 ms', () => {
		const clock = vi.spyOn(performance, 'now');
		try {
			const { n, first } = neighbour();
			const lane = n.lanes[0];
			lane.owed.set('1:0:0', { at: 0, p: 2 });
			const frames = (from: number, to: number, gap: number) => {
				for (let t = from; t < to; t += gap) { clock.mockReturnValue(t); first.link.onbinary(new ArrayBuffer(32 << 10)); if (t % 200 < gap) n.tick(t); }
			};
			frames(0, 300, 32.768); // 1 MB/s
			n.tick(300);
			expect(lane.rate / 1e6).toBeGreaterThan(0.8);
			expect(lane.rate / 1e6).toBeLessThan(1.2);
			for (let t = 400; t <= 2000; t += 200) n.tick(t); // owed, and silent
			expect(lane.rate).toBeLessThan(1e5);
			frames(2000, 2500, 16.384); // 2 MB/s
			n.tick(2500);
			expect(lane.rate / 2e6).toBeGreaterThan(0.7);
		} finally { clock.mockRestore(); }
	});
	it('gives what a lane owing 2 s delivered over them as its rate, for the choice of holder as for the time left of a block', () => {
		const { n } = neighbour(), lane = n.lanes[0], now = performance.now();
		Object.assign(lane, { rate: 100 * BLOCK, first: now - 10_000, got: 50_000, since: now - 3000, window: [[now - 2000, 40_000]] });
		lane.owed.set('1:0:0', { at: now - 3000, p: 2 });
		expect(n.recent(lane, now)).toBeCloseTo(5000, -1);
		expect(n.rate()).toBeCloseTo(5000, -1); // not the 100 blocks a second of its moving average
		expect(n.fastest()).toBeCloseTo(5000, -1);
		lane.since = now - 1000; // owing for under 2 s: its moving average
		expect(n.rate()).toBe(100 * BLOCK);
	});
	it('reads a lane that has owed 2 s and delivered nothing over them as bringing nothing, not as unmeasured (the prior)', () => {
		const { n } = neighbour(), lane = n.lanes[0], now = performance.now();
		Object.assign(lane, { rate: 100 * BLOCK, first: now - 10_000, got: 50_000, since: now - 3000, window: [[now - 2000, 50_000]] });
		lane.owed.set('1:0:0', { at: now - 3000, p: 2 });
		expect(n.recent(lane, now)).toBe(0);
		const at = eec({ owed: () => 0, rate: n.rate(), prior: 100 * BLOCK, lane: n.fastest() }, CRITICAL);
		expect(at).toBeGreaterThan(1e6); // seconds: as remaining() has it, it doesn't come
		lane.window = [[now - 2000, 40_000]];
		expect(eec({ owed: () => 0, rate: n.rate(), prior: 100 * BLOCK, lane: n.fastest() }, CRITICAL)).toBeCloseTo(BLOCK / 5000, 0);
	});
	it('takes an unmeasured lane at its share of the neighbour’s prior, not a fixed floor', () => {
		// One lane, prior one block a second: four blocks' time is 4 s.
		expect(trickle(0, [{ at: 0, p: 2 }], 3900, 4200, BLOCK)).toEqual([false, true]);
		expect(trickle(0, [{ at: 0, p: 2 }], 2600, 8000, 0)).toEqual([false, false]); // nothing known: silence only
	});
	it('asks a stuck lane again once what it owed has come another way', () => {
		const { n } = neighbour();
		const lane = n.lanes[0];
		lane.last = lane.since = 0;
		lane.owed.set('1:0:0', { at: 0, p: 2 });
		n.tick(STUCK_MS + 100);
		expect([lane.stuck, n.room()]).toEqual([true, 0]);
		n.drop(VIDEO, 0, 0);
		n.tick(STUCK_MS + 300);
		expect(lane.stuck).toBe(false);
		expect(n.room()).toBe(2);
		expect(n.ask(VIDEO, 1, 0, 0)).toBe(lane);
	});
	it('keeps what it owes by priority until an ask, drop, raise or arrival changes it', () => {
		const { n, first } = neighbour([], [], { frame: (_n, lane) => { (lane as Lane).owed.delete('1:4:1'); } });
		n.ask(VIDEO, 4, 1, 2);
		expect([n.owedBytes(0), n.owedBytes(3)]).toEqual([BLOCK, 0]);
		n.up(VIDEO, 4, 1, 3);
		expect(n.owedBytes(3)).toBe(BLOCK);
		first.link.onbinary(new ArrayBuffer(64)); // the host takes it as the block's last frame
		expect(n.owedBytes(0)).toBe(0);
		n.ask(VIDEO, 5, 0, 0);
		n.drop(VIDEO, 5, 0);
		expect(n.owedBytes(0)).toBe(0);
	});
	it('counts only frames it needed as the lane delivering: one that came twice moves neither its clock nor its rate', () => {
		const clock = vi.spyOn(performance, 'now');
		try {
			let dup = false;
			clock.mockReturnValue(1000);
			const { n, first } = neighbour([], [], { frame: () => !dup });
			const lane = n.lanes[0];
			first.link.onbinary(new ArrayBuffer(32 << 10));
			expect([lane.last, lane.got]).toEqual([1000, 32 << 10]);
			dup = true;
			clock.mockReturnValue(1500);
			first.link.onbinary(new ArrayBuffer(32 << 10));
			expect([lane.last, lane.got]).toEqual([1000, 32 << 10]);
		} finally { clock.mockRestore(); }
	});
	it('keeps the highest priority a block was asked or raised at', () => {
		const { n } = neighbour();
		const lane = n.ask(VIDEO, 4, 1, 1)!;
		n.ask(VIDEO, 4, 1, 0, lane);
		expect(lane.owed.get('1:4:1')?.p).toBe(1);
		n.up(VIDEO, 4, 1, 3);
		expect(lane.owed.get('1:4:1')?.p).toBe(3);
		n.ask(VIDEO, 5, 0, 0);
		expect([n.owedBytes(0), n.owedBytes(1), n.owedBytes(3)]).toEqual([2 * BLOCK, BLOCK, BLOCK]);
	});
	it('closes every lane and tells the host once when the first lane closes', () => {
		const { n, h, second } = twoLanes([0, 0]);
		n.close();
		n.close();
		expect(second.link.closed).toBe(true);
		expect(h.closed).toBe(1);
	});
});

describe('Neighbour: serving', () => {
	/** The frames sent on a link, as piece:offset; and the blocks, as piece:block, in the order their first frames went. */
	const frames = (l: ReturnType<typeof fakeLink>) => l.link.sendFrame.mock.calls.map((c) => `${c[1]}:${c[2]}`);
	const blocks = (l: ReturnType<typeof fakeLink>) => [...new Set(l.link.sendFrame.mock.calls.map((c) => `${c[1]}:${Math.floor(c[2] / BLOCK)}`))];
	/** Hold the link's next wait for room until released. */
	const hold = (l: ReturnType<typeof fakeLink>) => {
		let release!: () => void;
		l.link.room.mockImplementationOnce(() => new Promise<void>((res) => { release = res; }));
		return () => release();
	};
	const PER = BLOCK / FRAME;
	it('serves a lane frame by frame, the highest priority ask first, each block at its offset, a second copy from its end', async () => {
		const { n, first } = neighbour();
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 0 });
		expect(n.idle()).toBe(false);
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 2, b: 0, p: 0 });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 3, b: 2, p: 1 });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 2, b: 0, p: 3 }); // upgraded where it waits
		n.upload(first.asLink, { t: 'drop', r: VIDEO, i: 3, b: 2 });
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		// The urgent block goes as soon as it is looked up; until then the one at hand does (it isn't waited for).
		const all = frames(first), urgent = all.map((f, k) => (f.startsWith('2:') ? k : -1)).filter((k) => k >= 0);
		expect(urgent.length).toBe(PER);
		expect(urgent.at(-1)! - urgent[0]).toBe(PER - 1); // all together
		expect(all.slice(0, urgent[0]).every((f) => f.startsWith('1:'))).toBe(true);
		expect(all.length).toBe(2 * PER);
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 3, b: 2, p: 0 });
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(frames(first).at(-PER)).toBe(`3:${2 * BLOCK}`);
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 4, b: 1, p: 2, e: true }); // a second copy: sent from its end
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(frames(first).slice(-PER)).toEqual(Array.from({ length: PER }, (_, k) => `4:${BLOCK + (PER - 1 - k) * FRAME}`));
	});
	it('serves in the order asked when what it gave went to this same neighbour', async () => {
		const given = vi.fn((_r: number, _i: number, to: string) => (to === 'peer-b' ? 0 : 1));
		const { n, first } = neighbour([], [], { given });
		for (const i of [1, 2, 3]) n.upload(first.asLink, { t: 'req', r: VIDEO, i, b: 0, p: 1 });
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(blocks(first)).toEqual(['1:0', '2:0', '3:0']);
		expect(given.mock.calls.every((c) => c[2] === 'peer-b')).toBe(true);
	});
	it('tells the host each block it has sent whole, and not one dropped part way', async () => {
		const gave = vi.fn();
		const { n, first } = neighbour([], [], { gave });
		first.link.sendFrame.mockImplementationOnce(() => n.upload(first.asLink, { t: 'drop', r: VIDEO, i: 2, b: 0 }));
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 2, b: 0, p: 0 });
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 3, b: 1, p: 0 });
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(gave.mock.calls).toEqual([[VIDEO, 3, 'peer-b']]);
		expect(frames(first).filter((f) => f.startsWith('2:'))).toEqual(['2:0']); // stopped part way
	});
	it('sends a block again when it is asked for again after it went', async () => {
		const { n, first } = neighbour();
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 0 });
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 0 }); // let go since, and wanted again
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(first.link.sendFrame).toHaveBeenCalledTimes(2 * PER);
	});
	it('raises an ask asked for again while it is being sent, and sends it once', async () => {
		const { n, first } = neighbour(), release = hold(first);
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 0 });
		await vi.waitFor(() => expect(first.link.room).toHaveBeenCalled());
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 3 }); // more urgent, for the one on its way
		expect(first.link.asks.map((a) => [a.i, a.p])).toEqual([[1, 3]]);
		release();
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(first.link.sendFrame).toHaveBeenCalledTimes(PER);
	});
	it('raises an ask on up, queued or being sent, and does nothing for one not asked', async () => {
		const { n, first } = neighbour(), release = hold(first);
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 0 });
		await vi.waitFor(() => expect(first.link.room).toHaveBeenCalled());
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 2, b: 0, p: 0 });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 3, b: 0, p: 1 });
		first.link.onjson({ t: 'up', r: VIDEO, i: 2, b: 0, p: 3 });
		first.link.onjson({ t: 'up', r: VIDEO, i: 1, b: 0, p: 3 });
		first.link.onjson({ t: 'up', r: VIDEO, i: 9, b: 0, p: 3 }); // never asked: not queued
		expect(first.link.asks.map((a) => [a.i, a.p])).toEqual([[1, 3], [2, 3], [3, 1]]);
		release();
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(blocks(first)).toEqual(['1:0', '2:0', '3:0']); // urgent ones in the order asked
	});
	it('sends a critical block it holds while a soon one asked first waits for its own fetch, then resumes that one as its frames come', async () => {
		const have = [true, false, false, false, false, false, false, false];
		let more!: () => void;
		const view = vi.fn(async (_r: number, i: number): Promise<FrameView> => (i === 5
			? { bytes: new Uint8Array(BLOCK), has: (f) => have[f], next: () => new Promise<void>((res) => { more = res; }) }
			: { bytes: new Uint8Array(BLOCK), has: () => true, next: () => new Promise<void>(() => {}) }));
		const ready = (_r: number, i: number, _b: number, f: number) => i !== 5 || have[f];
		const { n, first } = neighbour([], [], { view, ready });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 5, b: 0, p: 1 }); // soon, cut-through: one frame here so far
		await vi.waitFor(() => expect(frames(first)).toEqual(['5:0']));
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 6, b: 0, p: 2 }); // critical, held
		await vi.waitFor(() => expect(frames(first).length).toBe(1 + PER));
		expect(n.idle()).toBe(false);
		have.fill(true);
		more();
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(frames(first)).toEqual(['5:0', ...Array.from({ length: PER }, (_, k) => `6:${k * FRAME}`), ...Array.from({ length: PER - 1 }, (_, k) => `5:${(k + 1) * FRAME}`)]);
	});
	it('finishes a block it has begun before it begins another of the same priority', async () => {
		const given = vi.fn((_r: number, i: number) => (i === 1 ? 5 : 0)); // block 1:0 given widely, so 2:0 would go first
		const { n, first } = neighbour([], [], { given });
		let release!: () => void;
		first.link.room.mockImplementationOnce(async () => {}).mockImplementationOnce(() => new Promise<void>((res) => { release = res; }));
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 1 });
		await vi.waitFor(() => expect(frames(first).length).toBe(1)); // one frame of it gone, then it waits for room
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 2, b: 0, p: 1 });
		release();
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(blocks(first)).toEqual(['1:0', '2:0']);
		expect(frames(first).slice(0, PER).every((f) => f.startsWith('1:'))).toBe(true);
	});
	it('marks a lane as sending an urgent block from its first frame until it is sent, and not after', async () => {
		const { n, first } = neighbour(), at: number[] = [];
		first.link.sendFrame.mockImplementation((_r, i) => { at.push(i === 1 ? first.link.urgentSince : -first.link.urgentSince); });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 3 });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 2, b: 0, p: 2 });
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(at.slice(0, PER).every((x) => x > 0 && x === at[0])).toBe(true); // the urgent block's frames: one start
		expect(at.slice(PER).every((x) => x === 0)).toBe(true); // the critical one after it: not urgent
		expect(first.link.urgentSince).toBe(0);
	});
	it('looks again as soon as a block it doesn’t hold is looked up: frames already come go at once', async () => {
		vi.useFakeTimers();
		try {
			const view = vi.fn(() => new Promise<FrameView>((res) => setTimeout(() => res({ bytes: new Uint8Array(BLOCK), has: () => true, next: () => new Promise<void>(() => {}) }), 5)));
			const { n, first } = neighbour([], [], { view, ready: () => false }); // not held: its frames came while it was looked up (5 ms)
			n.upload(first.asLink, { t: 'req', r: VIDEO, i: 5, b: 0, p: 2 });
			await vi.advanceTimersByTimeAsync(10);
			expect(first.link.sendFrame).toHaveBeenCalledTimes(PER); // not after WAIT_MS
		} finally { vi.useRealTimers(); }
	});
	it('never idles while an ask has a frame it can send: a later block it holds goes while a critical one waits for its fetch', async () => {
		let more!: () => void;
		const have = Array(8).fill(false);
		const view = vi.fn(async (_r: number, i: number): Promise<FrameView> => (i === 5
			? { bytes: new Uint8Array(BLOCK), has: (f) => have[f], next: () => new Promise<void>((res) => { more = res; }) }
			: { bytes: new Uint8Array(BLOCK), has: () => true, next: () => new Promise<void>(() => {}) }));
		const ready = (_r: number, i: number, _b: number, f: number) => i !== 5 || have[f];
		const { n, first } = neighbour([], [], { view, ready });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 5, b: 0, p: 2 });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 7, b: 0, p: 0 });
		await vi.waitFor(() => expect(frames(first).length).toBe(PER));
		expect(blocks(first)).toEqual(['7:0']);
		have.fill(true);
		more();
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(blocks(first)).toEqual(['7:0', '5:0']);
	});
	it('tells the lanes that owe a block when it becomes urgent', () => {
		const { n, first } = neighbour();
		n.ask(VIDEO, 4, 1, 1);
		first.link.send.mockClear();
		n.up(VIDEO, 4, 1, 3);
		n.up(VIDEO, 5, 0, 3); // owed nowhere
		expect(first.link.send.mock.calls).toEqual([[{ t: 'up', r: VIDEO, i: 4, b: 1, p: 3 }]]);
	});
	it('answers none for a block of a piece nobody can bring it, without failing the lane, and serves the next', async () => {
		const view = vi.fn(async (_r: number, i: number): Promise<FrameView> => {
			if (i === 1) throw new Unavailable();
			return { bytes: new Uint8Array(BLOCK), has: () => true, next: () => new Promise<void>(() => {}) };
		});
		const { n, first } = neighbour([], [], { view });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 2, p: 2 });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 3, b: 0, p: 0 });
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(first.sent).toContainEqual({ t: 'none', r: VIDEO, i: 1, b: 2 });
		expect(blocks(first)).toEqual(['3:0']);
		expect(first.link.fail).not.toHaveBeenCalled();
	});
	it('on none, stops waiting for the block on that lane, forgets the piece as fetching there, and tells the host', () => {
		const none = vi.fn();
		const { n, first } = neighbour([], [], { none });
		n.learn({ t: 'fetching', pieces: [[VIDEO, 4]] });
		const lane = n.ask(VIDEO, 4, 1, 2)!;
		first.link.onjson({ t: 'none', r: VIDEO, i: 4, b: 1 });
		expect([lane.owed.size, n.fetching(VIDEO, 4)]).toEqual([0, false]);
		expect(none).toHaveBeenCalledWith(n, lane, VIDEO, 4, 1);
	});
	it('stops a block part way when it is dropped', async () => {
		const { n, first } = neighbour();
		first.link.sendFrame.mockImplementationOnce(() => {}).mockImplementationOnce(() => n.upload(first.asLink, { t: 'drop', r: VIDEO, i: 1, b: 0 }));
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 0 });
		await vi.waitFor(() => expect(n.idle()).toBe(true));
		expect(first.link.sendFrame).toHaveBeenCalledTimes(2);
		expect(first.link.dropped).toBe(null);
	});
	it('wakes the waiting sends of every neighbour when it is asked for a block', () => {
		const nudge = vi.fn();
		const { n, first } = neighbour([], [], { nudge });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 3 });
		expect(nudge).toHaveBeenCalled();
	});
	it('holds back a frame while another link has one of higher priority', async () => {
		let urgent = true;
		const { n, first } = neighbour([], [], { outranked: () => urgent });
		n.upload(first.asLink, { t: 'req', r: VIDEO, i: 1, b: 0, p: 2 });
		await new Promise((r) => setTimeout(r, 150));
		expect(first.link.sendFrame).not.toHaveBeenCalled();
		urgent = false;
		n.nudge();
		await vi.waitFor(() => expect(first.link.sendFrame).toHaveBeenCalledTimes(PER));
	});
	it('fails on an ask past the end of the film', () => {
		const { n, first } = neighbour();
		expect(() => n.upload(first.asLink, { t: 'req', r: VIDEO, i: 20, b: 0, p: 0 })).toThrow();
		expect(() => n.upload(first.asLink, { t: 'req', r: META, i: 0, b: 1, p: 0 })).toThrow();
	});
});

describe('Neighbour: got reports and pacing (pace.ts)', () => {
	const helloGot = (): Hello => ({ ...hello([], []), got: true });
	it('reports what came, every 50 ms while frames come, on one lane, only on a path of 80 ms or more and to one whose hello said got', async () => {
		vi.useFakeTimers();
		try {
			const run = async (rtt: number, got: boolean) => {
				const first = fakeLink(), h = host();
				Object.assign(first.link, { rtt });
				const n = h.n = new Neighbour('peer-b', first.asLink, got ? helloGot() : hello([], []), false, h, 1);
				for (let k = 0; k < 10; k++) { first.link.onbinary(new ArrayBuffer(FRAME + 12)); await vi.advanceTimersByTimeAsync(50); }
				await vi.advanceTimersByTimeAsync(500); // nothing more came: nothing more said
				n.close();
				return first.sent.filter((m) => (m as Msg).t === 'got') as Extract<Msg, { t: 'got' }>[];
			};
			const reports = await run(200, true);
			expect(reports.length).toBe(10);
			expect(reports.at(-1)!.n).toBe(10 * (FRAME + 12));
			expect([(await run(60, true)).length, (await run(200, false)).length]).toEqual([0, 0]);
		} finally { vi.useRealTimers(); }
	});
	it('with pace, writes frames to a neighbour that reports, on a long path, no faster than its pacer lets through', async () => {
		vi.useFakeTimers();
		const was = tuning.pace;
		tuning.pace = true;
		try {
			const first = fakeLink(), h = host();
			Object.assign(first.link, { rtt: 200 });
			const n = h.n = new Neighbour('peer-b', first.asLink, helloGot(), false, h, 1);
			first.link.onjson({ t: 'got', n: 0, at: 1 }); // its round trip is measured: 200 ms
			for (let i = 0; i < 5; i++) for (let b = 0; b < 4; b++) first.link.onjson({ t: 'req', r: VIDEO, i, b, p: 2 }); // 5 MiB
			await vi.advanceTimersByTimeAsync(1000);
			const sent = first.link.sendFrame.mock.calls.length * FRAME, allowed = n.pacer.rate() * (1000 + 60); // and a burst
			expect(sent).toBeGreaterThan(0);
			expect(sent).toBeLessThanOrEqual(allowed + 2 * FRAME);
			expect(sent).toBeLessThan(5 << 20);
		} finally { tuning.pace = was; vi.useRealTimers(); }
	});
	it('with wake, wakes a send waiting for its pacer on a report, and on a lane’s queue running low, not only on its timer (hidden tabs)', async () => {
		const was = tuning.wake;
		tuning.wake = true;
		const first = fakeLink(), h = host();
		Object.assign(first.link, { rtt: 200 });
		const n = h.n = new Neighbour('peer-b', first.asLink, helloGot(), false, h, 1), nudge = vi.spyOn(n, 'nudge');
		first.link.onjson({ t: 'got', n: 0, at: 1 });
		expect(nudge).toHaveBeenCalledTimes(1);
		first.asLink.onlow();
		expect(nudge).toHaveBeenCalledTimes(2);
		n.close();
		tuning.wake = was;
	});
	it('without wake, doesn’t pace while its tab is hidden, and paces afresh from starting once it is visible again (C1)', async () => {
		vi.useFakeTimers();
		const was = tuning.pace, wake = tuning.wake, doc = (globalThis as { document?: unknown }).document;
		const tab = { visibilityState: 'hidden' };
		(globalThis as { document?: unknown }).document = tab;
		tuning.pace = true;
		tuning.wake = false;
		try {
			const first = fakeLink(), h = host();
			Object.assign(first.link, { rtt: 200 });
			const n = h.n = new Neighbour('peer-b', first.asLink, helloGot(), false, h, 1);
			first.link.onjson({ t: 'got', n: 0, at: 1 });
			for (let i = 0; i < 5; i++) for (let b = 0; b < 4; b++) first.link.onjson({ t: 'req', r: VIDEO, i, b, p: 2 }); // 5 MiB
			await vi.advanceTimersByTimeAsync(1000);
			expect(first.link.sendFrame.mock.calls.length * FRAME).toBeGreaterThanOrEqual(5 << 20); // all of it, unpaced
			expect((first.link as unknown as Link).lean).toBe(false);
			tab.visibilityState = 'visible';
			first.link.onjson({ t: 'got', n: 4 << 20, at: 500 });
			Object.assign(n.pacer, { cap: 1000 }); // as if it had been cruising
			first.link.onjson({ t: 'req', r: VIDEO, i: 6, b: 0, p: 2 });
			await vi.advanceTimersByTimeAsync(10);
			expect([n.pacer.starting, (first.link as unknown as Link).lean]).toEqual([true, true]);
		} finally {
			tuning.pace = was;
			tuning.wake = wake;
			(globalThis as { document?: unknown }).document = doc;
			vi.useRealTimers();
		}
	});
	it('with wake, paces on while its tab is hidden and reports come on time: its sends are woken by them and its lanes’ queues, not only its timers', async () => {
		vi.useFakeTimers();
		const was = tuning.pace, wake = tuning.wake, doc = (globalThis as { document?: unknown }).document;
		(globalThis as { document?: unknown }).document = { visibilityState: 'hidden' };
		tuning.pace = tuning.wake = true;
		try {
			const first = fakeLink(), h = host();
			Object.assign(first.link, { rtt: 200 });
			const n = h.n = new Neighbour('peer-b', first.asLink, helloGot(), false, h, 1);
			first.link.onjson({ t: 'got', n: 0, at: 1 });
			for (let i = 0; i < 5; i++) for (let b = 0; b < 4; b++) first.link.onjson({ t: 'req', r: VIDEO, i, b, p: 2 }); // 5 MiB
			for (let k = 1; k <= 20; k++) {
				await vi.advanceTimersByTimeAsync(50);
				first.link.onjson({ t: 'got', n: first.link.sendFrame.mock.calls.length * FRAME, at: 1 + 50 * k });
			}
			const sent = first.link.sendFrame.mock.calls.length * FRAME;
			expect(sent).toBeLessThanOrEqual(n.pacer.rate() * (1000 + 60) + 2 * FRAME); // a second, and a burst
			expect((first.link as unknown as Link).lean).toBe(true);
		} finally {
			tuning.pace = was;
			tuning.wake = wake;
			(globalThis as { document?: unknown }).document = doc;
			vi.useRealTimers();
		}
	});
	/** Two neighbours over a path of `mbit` and `rtt` with a queue that never drops, both tabs hidden: every timer of
	 * theirs fires at the next whole second at the earliest (as Chrome throttles a hidden tab), while what crosses the
	 * path comes on time (network events aren't throttled). `late`: the receiver reports only from its timer, as one
	 * before frame-driven reports did. What arrived over each second, B. */
	async function hiddenPath(seconds: number, mbit: number, rtt: number, late = false): Promise<{ arrived: number[]; sender: Neighbour; lean: boolean[]; queued: number[] }> {
		vi.useFakeTimers();
		const doc = (globalThis as { document?: unknown }).document, timers = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
		const pass = timers.setTimeout;
		(globalThis as { document?: unknown }).document = { visibilityState: 'hidden' };
		const clamp = (ms = 0) => { const now = performance.now(); return Math.max(ms, Math.ceil((now + ms) / 1000) * 1000 - now); };
		globalThis.setTimeout = ((fn: () => void, ms?: number) => pass(fn, clamp(ms))) as typeof setTimeout;
		globalThis.setInterval = ((fn: () => void, ms?: number) => timers.setInterval(fn, Math.max(ms ?? 0, 1000))) as typeof setInterval;
		try {
			const pieces = 400, film = (): Hello => ({ ...hello([], []), sizes: [10, pieces * PIECE], have: [bitmap(1, () => false), bitmap(pieces, () => false)], got: true });
			const bytes = new Uint8Array(BLOCK), view: FrameView = { bytes, has: () => true, next: () => new Promise<void>(() => {}) };
			const arrived: number[] = [], lean: boolean[] = [], queued: number[] = [], start = performance.now();
			const a = fakeLink(), b = fakeLink(), ha = host({ view: vi.fn(async () => view) }), hb = host({
				frame: (_n, _l, buf) => { const k = Math.floor((performance.now() - start) / 1000); arrived[k] = (arrived[k] ?? 0) + buf.byteLength - 12; }
			});
			Object.assign(a.link, { rtt }); Object.assign(b.link, { rtt });
			const perMs = mbit * 125;
			let free = 0;
			a.link.sendFrame.mockImplementation((_r, _i, _off, part) => { // across the path, in turn, at its rate
				const now = performance.now(), leave = Math.max(now, free) + (part.byteLength + 12) / perMs;
				free = leave;
				const k = Math.floor((now - start) / 1000);
				queued[k] = Math.max(queued[k] ?? 0, leave - now); // the most its queue held, in ms of the path
				pass(() => b.link.onbinary(new ArrayBuffer(part.byteLength + 12)), leave + rtt / 2 - now);
			});
			// The channel's queue: a send waits for room while a second of the path is queued, woken as it drains (a
			// network event, on time).
			a.link.room.mockImplementation(async () => {
				for (let now = performance.now(); (free - now) * perMs > perMs * 1000; now = performance.now())
					await new Promise<void>((res) => pass(res, free - now - 500));
			});
			b.link.send.mockImplementation((m: unknown) => { if ((m as Msg).t === 'got') pass(() => a.link.onjson(m), rtt / 2); });
			const sender = ha.n = new Neighbour('peer-b', a.asLink, film(), false, ha, 1);
			const receiver = hb.n = new Neighbour('peer-a', b.asLink, film(), false, hb, 1);
			if (late) Object.assign(receiver as unknown as { frameReport: () => void }, { frameReport: () => {} });
			a.link.onjson({ t: 'got', n: 0, at: 1 }); // its round trip is measured
			for (let i = 0; i < pieces; i++) for (let k = 0; k < PIECE / BLOCK; k++) a.link.onjson({ t: 'req', r: VIDEO, i, b: k, p: 2 });
			for (let k = 0; k < seconds * 10; k++) { await vi.advanceTimersByTimeAsync(100); lean.push((a.link as unknown as Link).lean); }
			sender.close(); receiver.close();
			return { arrived: Array.from({ length: seconds }, (_, k) => arrived[k] ?? 0), sender, lean, queued };
		} finally {
			Object.assign(globalThis, timers);
			(globalThis as { document?: unknown }).document = doc;
			vi.useRealTimers();
		}
	}
	it('paces on near the path’s rate with both tabs hidden: reports come as frames do, and wake the sends they let through (I1)', async () => {
		const path = 40 * 125_000, mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
		const { arrived, sender, lean, queued } = await hiddenPath(12, 40, 200);
		// The floor, 1.25 × 256 KiB a round trip, is 13 Mbit/s: a third of the path. Before frame-driven reports and
		// report-sized bursts, it held here, at under 2 Mbit/s.
		expect(mean(arrived.slice(6))).toBeGreaterThan(0.8 * path);
		expect(Math.max(...arrived)).toBeLessThanOrEqual(1.01 * path);
		// Once cruising, its bursts queue about what a wake may write (a report's worth: 50–60 ms), not more. (Starting
		// overshoots, a queue that never drops lets it: as much visible.)
		expect(Math.max(...queued.slice(8))).toBeLessThan(80);
		expect([sender.pacer.active, sender.pacer.starting, lean.slice(10).every(Boolean)]).toEqual([true, false, true]);
		// A receiver that reports only by its timer, once a second in its hidden tab: the sender writes unpaced.
		const old = await hiddenPath(6, 40, 200, true);
		expect(mean(old.arrived.slice(3))).toBeGreaterThan(0.8 * path);
		expect(old.lean.slice(10).some(Boolean)).toBe(false);
	});
	it('with wake, writes unpaced while its tab is hidden and reports come late, and paces afresh from starting once they are on time (I1)', async () => {
		vi.useFakeTimers();
		const was = tuning.pace, wake = tuning.wake, doc = (globalThis as { document?: unknown }).document;
		(globalThis as { document?: unknown }).document = { visibilityState: 'hidden' };
		tuning.pace = tuning.wake = true;
		try {
			const first = fakeLink(), h = host();
			Object.assign(first.link, { rtt: 200 });
			const n = h.n = new Neighbour('peer-b', first.asLink, helloGot(), false, h, 1);
			const lean = () => (first.link as unknown as Link).lean, sent = () => first.link.sendFrame.mock.calls.length * FRAME;
			first.link.onjson({ t: 'got', n: 0, at: 1 });
			for (let i = 0; i < 20; i++) for (let b = 0; b < 4; b++) first.link.onjson({ t: 'req', r: VIDEO, i, b, p: 2 }); // 20 MiB
			await vi.advanceTimersByTimeAsync(300);
			expect(lean()).toBe(true); // paced, as it hasn't been 2 round trips since the report
			const before = sent();
			await vi.advanceTimersByTimeAsync(200); // none for 400 ms (2 round trips) since it wrote: late, so unpaced
			expect([lean(), n.pacer.late(), sent() - before > (4 << 20)]).toEqual([false, true, true]);
			// A receiver whose reports come once a second (its timer, in a hidden tab): still late.
			await vi.advanceTimersByTimeAsync(500);
			first.link.onjson({ t: 'got', n: sent(), at: 1001 });
			first.link.onjson({ t: 'req', r: VIDEO, i: 18, b: 0, p: 2 });
			await vi.advanceTimersByTimeAsync(10);
			expect([lean(), n.pacer.late()]).toEqual([false, true]);
			// Reports on time again: two within 2 round trips. It paces afresh, from starting.
			Object.assign(n.pacer, { cap: 1000 }); // as if it had been cruising
			first.link.onjson({ t: 'got', n: sent(), at: 1051 });
			first.link.onjson({ t: 'req', r: VIDEO, i: 19, b: 0, p: 2 });
			await vi.advanceTimersByTimeAsync(10);
			expect([lean(), n.pacer.late(), n.pacer.starting]).toEqual([true, false, true]);
			n.close();
		} finally {
			tuning.pace = was;
			tuning.wake = wake;
			(globalThis as { document?: unknown }).document = doc;
			vi.useRealTimers();
		}
	});
	it('gates reports and pacing on the least round trip its lanes measured, at both ends: a queue doesn’t make a short path long (I1)', async () => {
		vi.useFakeTimers();
		try {
			const first = fakeLink(), h = host();
			Object.assign(first.link, { rtt: 60 }); // measured unloaded
			const n = h.n = new Neighbour('peer-b', first.asLink, helloGot(), false, h, 1);
			n.tick(performance.now());
			Object.assign(first.link, { rtt: 210 }); // then through a full queue
			for (let k = 0; k < 10; k++) { first.link.onbinary(new ArrayBuffer(FRAME + 12)); await vi.advanceTimersByTimeAsync(50); n.tick(performance.now()); }
			first.link.onjson({ t: 'got', n: 0, at: 1 });
			expect([first.sent.filter((m) => (m as Msg).t === 'got').length, n.pacer.rtt, n.pacer.active]).toEqual([0, 60, false]);
			n.close();
		} finally { vi.useRealTimers(); }
	});
});
