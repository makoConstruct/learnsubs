import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Unavailable, type Neighbour, type NeighbourHost } from './neighbour';
import { bitmap, BLOCK, message, PIECE, unpack, VIDEO, type Hello } from './protocol';
import type { Card, CardLink } from './cards';
import type { Pending } from './scheduler';
import { rank, Swarm } from './swarm';
import { Link } from './transport';
import type { DialHost } from './dialler';
import { AutoPc, joinPcs, type FakePc } from './testing/fake-rtc';
import { failure, FRAME, HEADER } from './webrtc';

/** A Link with only what a Neighbour and the swarm read and call: no WebRTC. It keeps what is sent on it. */
function fakeLink(remote: string, id = `${remote}-first`) {
	const sent: { t: string; r?: number; i?: number; b?: number; p?: number }[] = [];
	const link = {
		remote, id, closed: false, relay: false, relayed: vi.fn(() => false), stage: 'welcome', rtt: undefined as number | undefined,
		asks: [] as { r: number; i: number; b: number; p: number }[], sending: null as string | null, dropped: null as string | null,
		path: undefined as unknown, measure: vi.fn(async () => {}),
		lastSent: 0, rate: 0, bytesIn: 0, bytesOut: 0, blocked: false, blockedSince: 0, dc: null as { bufferedAmount: number } | null, queued: 0, fell: 0,
		fallen(now: number): number { return Link.prototype.fallen.call(this as unknown as Link, now); },
		onjson: (_v: unknown) => {}, onbinary: (_b: ArrayBuffer) => {}, onclose: () => {},
		setStage: vi.fn(), refreshRtt: vi.fn(async () => {}), send: vi.fn((m: { t: string }) => { sent.push(m); }), sendPacked: vi.fn((b: Uint8Array) => { sent.push(message(unpack(b.slice().buffer))); }),
		sendBlock: vi.fn(async () => {}), room: vi.fn(async () => {}), sendFrame: vi.fn((_r: number, _i: number, _off: number, _part: Uint8Array) => {}), serving: false,
		fail: vi.fn(() => link.close()),
		close: vi.fn(() => { if (link.closed) return; link.closed = true; link.onclose(); })
	};
	return { link, sent, asLink: link as unknown as Link };
}

const SIZE = 8 * PIECE, SECONDS = 80; // 0.1 MiB a second: the 20 s start buffer is two pieces
/** A VBR film's index: its first 40 s in 1 MiB, the other 40 s in 7 (to the film's end). */
const VBR = [[0, 0], [40, PIECE]] as const;
const hello = (id: string, o: { source?: boolean; have?: number[]; capacity?: number; lanes?: number; cards?: boolean } = {}): Hello => ({
	t: 'hello', id, film: 'film-1', sizes: [10, SIZE], video: { type: 'video/mp4' }, nat: 'cone', capacity: o.capacity ?? 0,
	spare: false, source: !!o.source, lanes: o.lanes ?? 8, have: [bitmap(1, () => !!o.source), bitmap(8, (i) => !!o.source || !!o.have?.includes(i))],
	...(o.cards && { cards: true as const })
});
type Inside = { adopt(link: Link, hello: Hello, dialled: boolean, bootstrap?: boolean): Neighbour; pending: Map<string, Pending>; host: NeighbourHost };

/** A viewer's swarm, with the film's details known, and a way to give it neighbours. */
async function viewer() {
	const sw = new Swarm('film-1', 'me', async () => {}, null);
	await sw.ready;
	sw.welcome = { sizes: [10, SIZE], video: { type: 'video/mp4' } };
	sw.duration(SECONDS);
	(sw as unknown as { tie: Uint32Array }).tie = Uint32Array.from({ length: 8 }, (_, i) => i); // its own order: film order
	const add = (id: string, o: Parameters<typeof hello>[1] = {}) => {
		const l = fakeLink(id), n = (sw as unknown as Inside).adopt(l.asLink, hello(id, o), false);
		return { ...l, n };
	};
	return { sw, add };
}
/** The frames of block `b` of video piece `i`, from `from` on. */
function frames(i: number, b: number, from = 0, count = BLOCK / FRAME) {
	return Array.from({ length: count - from }, (_, k) => {
		const f = new ArrayBuffer(HEADER + FRAME), dv = new DataView(f);
		dv.setUint32(0, VIDEO);
		dv.setUint32(4, i);
		dv.setUint32(8, b * BLOCK + (from + k) * FRAME);
		return f;
	});
}
/** The blocks of video asked for (or dropped, ...), as piece:block. */
const reqs = (sent: { t: string; r?: number; i?: number; b?: number }[], t = 'req') => sent.filter((m) => m.t === t && m.r === VIDEO).map((m) => `${m.i}:${m.b}`);

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] }); });
afterEach(() => { vi.useRealTimers(); });

/** A neighbour's id after this viewer's (`me`) in `rank` for piece `i`, or before it: which of them fetches it. */
const after = (i: number) => ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].find((x) => rank(x, i) > rank('me', i))!;
const before = (i: number) => ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].find((x) => rank(x, i) < rank('me', i))!;

describe('Swarm: re-routing asks (I4)', () => {
	it('moves an ask queued at the source to a faster neighbour that comes to have the piece, never one already arriving', async () => {
		const { sw, add } = await viewer();
		const source = add('source', { source: true }), fast = add(after(0), { capacity: 10e6 });
		sw.playhead(0, true);
		Object.assign(source.n.lanes[0], { rate: 8 * BLOCK, first: -1e9 }); // 2 MiB/s for long: room for eight blocks
		vi.advanceTimersByTime(200);
		expect(reqs(source.sent).slice(0, 4)).toEqual(['0:0', '0:1', '0:2', '0:3']);
		expect(reqs(fast.sent)).toEqual([]);
		source.link.onbinary(frames(0, 0, 0, 1)[0]); // block 0 has started to arrive
		fast.link.onjson({ t: 'have', pieces: [[VIDEO, 0]] });
		vi.advanceTimersByTime(200);
		expect(reqs(source.sent, 'drop')).toContain('0:1');
		expect(reqs(source.sent, 'drop')).not.toContain('0:0');
		expect(reqs(fast.sent)).toContain('0:1');
		expect(reqs(fast.sent)).not.toContain('0:0');
		expect([...source.n.lanes[0].owed.keys()]).not.toContain('1:0:1');
		sw.close();
	});
	it('moves a block at most twice', async () => {
		const { sw, add } = await viewer();
		const source = add('source', { source: true }), fast = add(after(0), { capacity: 10e6 });
		sw.playhead(0, true);
		Object.assign(source.n.lanes[0], { rate: 8 * BLOCK, first: -1e9 });
		vi.advanceTimersByTime(200);
		(sw as unknown as Inside).pending.get(`${VIDEO}:0`)!.moved.fill(2);
		fast.link.onjson({ t: 'have', pieces: [[VIDEO, 0]] });
		vi.advanceTimersByTime(200);
		expect(reqs(source.sent, 'drop')).toEqual([]); // fast may be asked too (hedged), but nothing moves off the source
		expect([...source.n.lanes[0].owed.keys()].filter((k) => k.startsWith('1:0:'))).toEqual(['1:0:0', '1:0:1', '1:0:2', '1:0:3']);
		sw.close();
	});
});

describe('Swarm: duplicates', () => {
	type Asking = { ask(n: Neighbour, p: Pending, b: number, priority: number, lane?: unknown, why?: string): void };
	it('once one copy of a block asked twice starts arriving, drops the other that has brought none, and counts what still comes by why', async () => {
		const { sw, add } = await viewer();
		const source = add('source', { source: true });
		sw.playhead(0, true);
		Object.assign(source.n.lanes[0], { rate: 8 * BLOCK, first: -1e9 });
		vi.advanceTimersByTime(200);
		const b = add('b', { have: [0] }), p = (sw as unknown as Inside).pending.get(`${VIDEO}:0`)!;
		(sw as unknown as Asking).ask(b.n, p, 0, 2, undefined, 'hedge');
		expect(b.sent.find((m) => m.t === 'req' && m.i === 0 && m.b === 0)).toMatchObject({ e: true, s: true }); // a copy: from its end; buffering to start
		b.link.onbinary(frames(0, 0, 0, 1)[0]); // the hedge comes first
		expect(reqs(source.sent, 'drop')).toContain('0:0');
		expect(reqs(b.sent, 'drop')).not.toContain('0:0');
		expect(p.asked[0].map((a) => a.n.id)).toEqual(['b']);
		source.link.onbinary(frames(0, 0, 0, 1)[0]); // the dropped one's frame, already on its way
		expect(sw.dupBy).toEqual({ 'late:start': FRAME + HEADER });
		sw.close();
	});
	it('keeps the copy already arriving when a later one starts arriving too', async () => {
		const { sw, add } = await viewer();
		const source = add('source', { source: true });
		sw.playhead(0, true);
		Object.assign(source.n.lanes[0], { rate: 8 * BLOCK, first: -1e9 });
		vi.advanceTimersByTime(200);
		const b = add('b', { have: [0] }), p = (sw as unknown as Inside).pending.get(`${VIDEO}:0`)!;
		(sw as unknown as Asking).ask(b.n, p, 0, 2, undefined, 'hedge');
		b.link.onbinary(frames(0, 0, 0, 1)[0]); // b's copy first: the source's dropped
		(sw as unknown as Asking).ask(source.n, p, 0, 2, undefined, 'hedge'); // b goes quiet: hedged on the source again
		source.link.onbinary(frames(0, 0, 1, 2)[0]);
		expect(reqs(b.sent, 'drop')).not.toContain('0:0'); // b's has come in part: both may finish it
		expect(p.asked[0].map((a) => a.n.id)).toEqual(['b', 'source']);
		sw.close();
	});
	it('asking a block again, its lane stuck, drops it there first if none of it has come', async () => {
		const { sw, add } = await viewer();
		const source = add('source', { source: true });
		sw.playhead(0, true);
		Object.assign(source.n.lanes[0], { rate: 8 * BLOCK, first: -1e9 });
		vi.advanceTimersByTime(200);
		source.link.onbinary(frames(0, 1, 0, 1)[0]); // block 1 has started
		vi.advanceTimersByTime(2600); // nothing more: the lane goes stuck
		expect(source.n.lanes[0].stuck).toBe(true);
		const b = add('b', { have: [0] });
		expect(reqs(b.sent)).toEqual(['0:0', '0:1']); // b's young lane: room for two
		expect(reqs(source.sent, 'drop')).toEqual(['0:0']);
		expect([...source.n.lanes[0].owed.keys()]).toContain('1:0:1'); // some of it came: it may still come whole
		sw.close();
	});
});

describe('Swarm: lanes by budget', () => {
	it('allows each neighbour 14 lanes shared among them, 2 to 8, says so in its hello, and tells those that dialled it when it changes', async () => {
		const { sw, add } = await viewer();
		const inside = sw as unknown as Inside & { hello(remote: string): Hello };
		expect(inside.hello('x').lanes).toBe(8);
		const ns = Array.from({ length: 16 }, (_, k) => add(`p${k}`));
		expect(inside.hello('x').lanes).toBe(2);
		expect(ns[0].sent.filter((m) => m.t === 'allow')).toEqual([7, 4, 3, 2].map((lanes) => ({ t: 'allow', lanes }))); // at 2, 3, 4 and 5
		expect(ns[15].sent.filter((m) => m.t === 'allow')).toEqual([]); // its hello said 2
		for (let k = 15; k >= 5; k--) ns[k].link.close();
		expect(ns[0].sent.filter((m) => m.t === 'allow').at(-1)).toEqual({ t: 'allow', lanes: 2 }); // 5: still 2
		ns[4].link.close();
		expect(ns[0].sent.filter((m) => m.t === 'allow').at(-1)).toEqual({ t: 'allow', lanes: 3 }); // 4
		sw.close();
	});
	it('opens every lane at once to its one neighbour, and 2 to each of 16', async () => {
		const { sw, add } = await viewer();
		const inside = sw as unknown as Inside, connect = vi.spyOn(inside.host, 'connect');
		const opened = (id: string, o: Parameters<typeof hello>[1] = {}) => {
			connect.mockClear();
			inside.adopt(fakeLink(id).asLink, hello(id, o), true);
			return connect.mock.calls.length;
		};
		expect(opened('a')).toBe(7);
		for (let k = 0; k < 14; k++) add(`p${k}`);
		expect(opened('b')).toBe(1);
		expect(opened('c', { lanes: 1 })).toBe(0); // what the other end allows
		sw.close();
	});
});

/** The source's swarm, and a way to give it viewers that ask for blocks. */
async function source() {
	const sw = new Swarm('film-1', 'src', async () => {}, { meta: new Uint8Array(10), file: new File([new Uint8Array(SIZE)], 'a.mp4', { type: 'video/mp4' }) });
	await sw.ready;
	const add = (id: string) => {
		const l = fakeLink(id), n = (sw as unknown as Inside).adopt(l.asLink, hello(id), false);
		return { ...l, n, ask: (i: number, p: number, r = VIDEO) => l.link.onjson({ t: 'req', r, i, b: 0, p }) };
	};
	return { sw, add };
}
/** Make a link's next send hang, flowing (it sent just now), until released. */
/** Make a link hang after its next frame, waiting for room (it sent just now), until released. */
function hang(l: ReturnType<typeof fakeLink>) {
	let release!: () => void;
	l.link.room.mockImplementationOnce(async () => {}).mockImplementationOnce(() => {
		Object.assign(l.link, { lastSent: performance.now(), blocked: true, blockedSince: performance.now() }); // waiting for room, as Link.room
		return new Promise<void>((res) => { release = () => { Object.assign(l.link, { blocked: false }); res(); }; });
	});
	return () => release();
}
/** The pieces whose blocks a link began to send, in order; and how many blocks of resource `r` it began. */
const sends = (l: ReturnType<typeof fakeLink>) => [...new Set(l.link.sendFrame.mock.calls.map((c) => `${c[0]}:${c[1]}:${Math.floor(c[2] / BLOCK)}`))].map((k) => Number(k.split(':')[1]));
const sendsOf = (l: ReturnType<typeof fakeLink>, r: number) => new Set(l.link.sendFrame.mock.calls.filter((c) => c[0] === r).map((c) => `${c[1]}:${Math.floor(c[2] / BLOCK)}`)).size;

describe('Swarm: the source sends the blocks with the fewest copies out first', () => {
	const sent = (l: ReturnType<typeof fakeLink>) => [...new Set(l.link.sendFrame.mock.calls.map((c) => (c as unknown as number[])[1]))];
	const ask = (v: { link: { onjson(m: unknown): void } }, i: number, p = 2) => v.link.onjson({ t: 'req', r: VIDEO, i, b: 0, p });
	it('sends a block with copies out rather than sit idle', async () => {
		const { sw, add } = await source();
		const [a, b, c, d] = [add('a'), add('b'), add('c'), add('d')];
		for (const v of [a, b, c, d]) { ask(v, 0); await vi.advanceTimersByTimeAsync(50); }
		for (const v of [a, b, c, d]) expect(sent(v)).toEqual([0]);
		sw.close();
	});
	it('on one lane, sends the fresher block first, whichever was asked first', async () => {
		const { sw, add } = await source();
		const [a, c] = [add('a'), add('c')];
		ask(a, 0);
		await vi.advanceTimersByTimeAsync(50);
		ask(c, 0);
		ask(c, 1);
		await vi.advanceTimersByTimeAsync(5);
		expect(sent(c)[0]).toBe(1);
		await vi.advanceTimersByTimeAsync(50);
		expect(sent(c)).toEqual([1, 0]);
		sw.close();
	});
	it('with one slot left, it goes to the fresher block of a priority, and to a block of higher priority before either', async () => {
		const { sw, add } = await source();
		const [a, b, c, d] = [add('a'), add('b'), add('c'), add('d')];
		ask(a, 0);
		await vi.advanceTimersByTimeAsync(50);
		const host = (sw as unknown as Inside).host;
		a.link.asks.push(...[5, 6, 7].map((i) => ({ r: VIDEO, i, b: 0, p: 2, sent: 1 }))); // three being sent
		const fresh = { r: VIDEO, i: 1, b: 0, p: 2 }, copied = { r: VIDEO, i: 0, b: 0, p: 2 }, urgent = { r: VIDEO, i: 2, b: 0, p: 3 };
		const outranked = (l: typeof b, x: object, p: number) => { (sw as unknown as { rank: { at: number } }).rank.at = -Infinity; return host.outranked(l.asLink, p, x as never); };
		b.link.asks.push(fresh);
		c.link.asks.push(copied);
		expect(outranked(c, copied, 2)).toBe(true);
		expect(outranked(b, fresh, 2)).toBe(false);
		d.link.asks.push(urgent);
		expect(outranked(d, urgent, 3)).toBe(false);
		expect(outranked(b, fresh, 2)).toBe(true);
		for (const x of [a, b, c, d]) x.link.asks.length = 0;
		sw.close();
	});
	it('holds back what is less wanted for a block going well, not one that has crawled past its time', async () => {
		const { sw, add } = await source();
		const [a, b] = [add('a'), add('b')];
		const host = (sw as unknown as Inside).host, rank = sw as unknown as { rank: { at: number } };
		await vi.advanceTimersByTimeAsync(10);
		const urgent = { r: VIDEO, i: 1, b: 0, p: 3, sent: 1, began: performance.now() };
		a.link.asks.push(urgent);
		rank.rank.at = -Infinity;
		expect(host.outranked(b.asLink, 1)).toBe(true);
		await vi.advanceTimersByTimeAsync(1001); // no rate yet: a second
		rank.rank.at = -Infinity;
		expect(host.outranked(b.asLink, 1)).toBe(false);
		expect(host.outranked(a.asLink, 3, urgent as never)).toBe(false);
		a.link.asks.length = 0;
		sw.close();
	});
	it('counts blocks being sent against one more wanted no longer than they are sent: they wait for it, and it would wait for them', async () => {
		const { sw, add } = await source();
		const [a, b] = [add('a'), add('b')];
		const host = (sw as unknown as Inside).host;
		a.link.asks.push(...[1, 2, 3, 4].map((i) => ({ r: VIDEO, i, b: 0, p: 0, sent: 1 }))); // every slot, later blocks
		const soon = { r: VIDEO, i: 5, b: 0, p: 1 };
		b.link.asks.push(soon);
		(sw as unknown as { rank: { at: number } }).rank.at = -Infinity;
		expect(host.outranked(b.asLink, 1, soon as never)).toBe(false);
		expect(host.outranked(a.asLink, 0, a.link.asks[0] as never)).toBe(true); // what is begun waits for it
		a.link.asks.length = b.link.asks.length = 0;
		sw.close();
	});
	it('counts only on the source: a viewer passes on whatever is asked', async () => {
		const { sw } = await viewer();
		const inside = sw as unknown as { copiesOf(r: number, i: number, b: number, to: string): number };
		expect(inside.copiesOf(VIDEO, 0, 0, 'a')).toBe(0);
		sw.close();
	});
});

describe('Swarm: strict priority across links', () => {
	it('holds a soon block on one link while another has a critical one queued, until that one starts', async () => {
		const { sw, add } = await source();
		const a = add('a'), b = add('b'), release = hang(a);
		a.ask(1, 0); // later: being sent, and hanging
		await vi.waitFor(() => expect(sends(a)).toEqual([1]));
		a.ask(2, 2); // critical, queued behind it
		b.ask(3, 1); // soon
		await vi.advanceTimersByTimeAsync(300);
		expect(sends(b)).toEqual([]);
		release();
		await vi.waitFor(() => expect(sends(a)).toEqual([1, 2]));
		await vi.waitFor(() => expect(sends(b)).toEqual([3]));
		sw.close();
	});
	it('sends at once with nothing above it, and isn’t held by a stalled link', async () => {
		const { sw, add } = await source();
		const a = add('a'), b = add('b');
		b.ask(3, 1);
		await vi.waitFor(() => expect(sends(b)).toEqual([3]));
		hang(a);
		a.ask(1, 0);
		await vi.waitFor(() => expect(sends(a)).toEqual([1]));
		a.ask(2, 2);
		await vi.advanceTimersByTimeAsync(600); // a's association has sent nothing since
		b.ask(4, 1);
		await vi.waitFor(() => expect(sends(b)).toEqual([3, 4]));
		sw.close();
	});
});

describe('Swarm: the start window', () => {
	/** A viewer with the source as its one neighbour, on a lane measured fast enough to take 64 blocks. */
	async function starting() {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		return { sw, src };
	}
	const pieces = (sent: { t: string; r?: number; i?: number }[]) => [...new Set(sent.filter((m) => m.t === 'req' && m.r === VIDEO).map((m) => m.i))].sort((a, b) => a! - b!);
	it('while buffering to start, asks only inside the start window, though there is room for more', async () => {
		const { sw, src } = await starting();
		sw.playhead(0, true);
		vi.advanceTimersByTime(400);
		expect(pieces(src.sent)).toEqual([0, 1, 2]); // 30 s at 0.1 MiB/s
		expect(src.sent.some((m) => m.t === 'req' && m.r === 0)).toBe(true); // and the meta
		sw.close();
	});
	it('alone with the source, asks the start window in film order, whatever its own order', async () => {
		const { sw, src } = await starting();
		(sw as unknown as { tie: Uint32Array }).tie = Uint32Array.from({ length: 8 }, (_, i) => 8 - i);
		sw.playhead(0, true);
		vi.advanceTimersByTime(400);
		const first = src.sent.filter((m) => m.t === 'req' && m.r === VIDEO).map((m) => m.i);
		expect(first[0]).toBe(0);
		sw.close();
	});
	it('doesn’t make the start window extra critical when the playhead moves while buffering', async () => {
		const { sw, add } = await viewer();
		sw.playhead(20, true); // pieces 2 and 3
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		vi.advanceTimersByTime(400);
		sw.playhead(10, true); // a new head estimate, a piece earlier, still buffering: what is on its way is ahead of it
		vi.advanceTimersByTime(200);
		expect(src.sent.some((m) => m.t === 'up' && m.p === 3)).toBe(false);
		sw.close();
	});
	it('covers every byte the player waits for from a playhead part way into a piece', async () => {
		const { sw, src } = await starting();
		sw.playhead(5, true); // half way into piece 0: the 30 s it buffers end half way into piece 3
		vi.advanceTimersByTime(400);
		expect(pieces(src.sent)).toEqual([0, 1, 2, 3]);
		sw.close();
	});
	it('asks the start window the film’s index gives: the bytes its seconds take there', async () => {
		const { sw, add } = await viewer();
		sw.index(VBR); // 40 s is at 1 MiB, and 30 s there take 5.25 MiB
		sw.playhead(40, true);
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		vi.advanceTimersByTime(400);
		expect(pieces(src.sent)).toEqual([1, 2, 3, 4, 5, 6]); // at the average bitrate: 4, 5 and 6
		sw.close();
	});
	it('asks further once the start window is whole', async () => {
		const { sw, src } = await starting();
		sw.playhead(0, true);
		vi.advanceTimersByTime(400);
		for (const i of [0, 1, 2]) for (let b = 0; b < 4; b++) for (const f of frames(i, b)) src.link.onbinary(f);
		vi.advanceTimersByTime(400);
		expect(pieces(src.sent).length).toBeGreaterThan(3);
		sw.close();
	});
	it('asks further as soon as it plays', async () => {
		const { sw, src } = await starting();
		sw.playhead(0, true);
		vi.advanceTimersByTime(400);
		sw.playhead(0, false);
		vi.advanceTimersByTime(200);
		expect(pieces(src.sent).length).toBeGreaterThan(2);
		sw.close();
	});
});

describe('Swarm: what holds a send', () => {
	it('leaves out a link that has waited for room past FLOWING_MS, whatever it last marked as sending, but not one whose queue drains', async () => {
		const { sw, add } = await source();
		const a = add('a'), b = add('b'), host = (sw as unknown as Inside).host;
		await vi.advanceTimersByTimeAsync(1000);
		// Idle, then asked an extra critical block: it waits for room on an association that sends nothing.
		Object.assign(a.link, { sending: null, blocked: true, blockedSince: 100, lastSent: 0, asks: [{ r: VIDEO, i: 2, b: 0, p: 3 }] });
		expect(host.outranked(b.asLink, 2)).toBe(false);
		Object.assign(a.link, { blockedSince: performance.now() - 100, lastSent: performance.now() - 100 }); // full, but draining
		vi.advanceTimersByTime(10);
		expect(host.outranked(b.asLink, 2)).toBe(true);
		sw.close();
	});
	it('with stallByDrain, counts a link waiting for room as stalled only once its queue hasn’t fallen for FLOWING_MS: a 0.5 Mbit/s lane draining keeps its place', async () => {
		const { sw, add } = await source();
		const a = add('a'), b = add('b'), host = (sw as unknown as Inside).host;
		sw.stallByDrain = true; // off as it ships
		await vi.advanceTimersByTimeAsync(1000);
		const dc = { bufferedAmount: 200_000 }, t = performance.now();
		Object.assign(a.link, { sending: '1:2:0', blocked: true, blockedSince: t, lastSent: t, dc, queued: dc.bufferedAmount, fell: t, asks: [{ r: VIDEO, i: 2, b: 0, p: 3 }] });
		const held: boolean[] = [];
		for (let k = 0; k < 15; k++) { // 1.5 s draining at 0.5 Mbit/s, nothing sent meanwhile (it waits for room)
			vi.advanceTimersByTime(100);
			dc.bufferedAmount -= 6250;
			held.push(host.outranked(b.asLink, 2));
		}
		expect(held.every(Boolean)).toBe(true);
		const after: boolean[] = [];
		for (let k = 0; k < 7; k++) { // its queue stops falling
			vi.advanceTimersByTime(100);
			after.push(host.outranked(b.asLink, 2));
		}
		expect(after).toEqual([true, true, true, true, true, false, false]); // stalled once over 500 ms
		sw.close();
	});
	it('works out who may send afresh on a nudge (a block sent, an ask come), not only every 5 ms', async () => {
		const { sw, add } = await source();
		const a = add('a'), b = add('b'), host = (sw as unknown as Inside).host;
		Object.assign(a.link, { sending: 'waiting', asks: [{ r: VIDEO, i: 2, b: 0, p: 3 }] });
		expect(host.outranked(b.asLink, 2)).toBe(true);
		a.link.asks = []; // sent whole
		host.nudge();
		expect(host.outranked(b.asLink, 2)).toBe(false); // within the 5 ms
		sw.close();
	});
	it('counts a link waiting its turn as flowing, and only one waiting for room on an association that sends nothing as stalled', async () => {
		const { sw, add } = await source();
		const a = add('a'), b = add('b'), host = (sw as unknown as Inside).host;
		await vi.advanceTimersByTimeAsync(1000);
		Object.assign(a.link, { sending: 'waiting', lastSent: 0, asks: [{ r: VIDEO, i: 2, b: 0, p: 2 }] });
		expect(host.outranked(b.asLink, 1)).toBe(true); // idle with a critical block to send
		Object.assign(a.link, { sending: '1:5:0', blocked: true, blockedSince: 0 });
		vi.advanceTimersByTime(10); // worked out again (it is kept for 5 ms)
		expect(host.outranked(b.asLink, 1)).toBe(false); // waiting for room, and nothing for a second: stalled
		Object.assign(a.link, { lastSent: performance.now() });
		vi.advanceTimersByTime(10);
		expect(host.outranked(b.asLink, 1)).toBe(true); // its queue is full, but it still sends: the uplink is full
		sw.close();
	});
});

describe('Swarm: the video’s reads', () => {
	it('while buffering to start, asks the read the video waits on as extra critical, and the rest of the start window as critical', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(0, true);
		void sw.read(VIDEO, 0, 10, true).catch(() => {});
		vi.advanceTimersByTime(200);
		const asked = (i: number) => src.sent.filter((m) => (m.t === 'req' || m.t === 'up') && m.r === VIDEO && m.i === i).map((m) => m.p);
		expect(asked(0)).toContain(3); // the video waits for it: it plays as soon as it has it
		expect(new Set(asked(1))).toEqual(new Set([2]));
		sw.close();
	});
});

describe('Swarm: a read the video starts a request with', () => {
	it('while buffering to start, is asked as extra critical wherever it is: Matroska’s Cues, read at the film’s end to seek', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(0, true);
		void sw.read(VIDEO, 0, SIZE - 1, true).catch(() => {}); // the header, and on
		vi.advanceTimersByTime(200);
		sw.playhead(1, true); // the join seek, close enough to be the playhead moving on
		void sw.read(VIDEO, SIZE - 100, SIZE - 1, true).catch(() => {}); // the Cues: the seek waits for them
		vi.advanceTimersByTime(200);
		expect(src.sent.some((m) => (m.t === 'req' || m.t === 'up') && m.r === VIDEO && m.i === 7 && m.p === 3)).toBe(true);
		void sw.read(VIDEO, 2 * PIECE, SIZE - 1, false).catch(() => {}); // the stream from the header reading on: not waited for yet
		expect((sw as unknown as { pending: Map<string, Pending> }).pending.get(`${VIDEO}:2`)?.extraCritical).toBe(false);
		sw.close();
	});
});

describe('Swarm: a Matroska film’s Cues', () => {
	const asked = (sent: { t: string; r?: number; i?: number; p?: number }[], i: number) => sent.some((m) => (m.t === 'req' || m.t === 'up') && m.r === VIDEO && m.i === i && m.p === 3);
	const store = (sw: Swarm) => (sw as unknown as { store: { mem: Map<string, Uint8Array> } }).store;
	const pending = (sw: Swarm) => (sw as unknown as { pending: Map<string, Pending> }).pending;
	/** A viewer of a film whose Cues are in pieces 6 and 7 (its meta says so, whatever its MIME type), with the source. */
	async function cued(cues: [number, number] | null = [6 * PIECE + 10, 7 * PIECE + 20]) {
		const { sw, add } = await viewer();
		sw.index([[0, 100], [70, 7 * PIECE + 5]], cues);
		expect(sw.holdsCues()).toBe(true); // nothing to ask with no neighbour, nor any to ask it of
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(0, true);
		vi.advanceTimersByTime(200);
		const bring = (i: number) => { for (let b = 0; b < 4; b++) for (const f of frames(i, b)) src.link.onbinary(f); vi.advanceTimersByTime(200); };
		return { sw, src, bring };
	}
	it('are asked for as extra critical as soon as the film’s details and meta are known, only the pieces they are in, and the video may seek once they are held', async () => {
		const { sw, src, bring } = await cued();
		expect([5, 6, 7].map((i) => asked(src.sent, i))).toEqual([false, true, true]);
		expect(sw.holdsCues()).toBe(false);
		bring(6);
		expect(sw.holdsCues()).toBe(false);
		bring(7);
		expect(sw.holdsCues()).toBe(true);
		sw.close();
	});
	it('without a Cues range in the meta (an MP4), nothing is asked and nothing waits', async () => {
		const { sw, src } = await cued(null);
		expect(asked(src.sent, 7)).toBe(false);
		expect(sw.holdsCues()).toBe(true);
		sw.close();
	});
	it('held once and let go from memory, aren’t asked again, and the video doesn’t wait for them', async () => {
		const { sw, src, bring } = await cued([7 * PIECE + 10, 7 * PIECE + 20]);
		bring(7);
		store(sw).mem.delete(`${VIDEO}:7`);
		src.sent.length = 0;
		vi.advanceTimersByTime(400);
		expect(pending(sw).has(`${VIDEO}:7`)).toBe(false);
		expect(asked(src.sent, 7)).toBe(false);
		expect(sw.holdsCues()).toBe(true);
		sw.close();
	});
	it('once the video has read them, aren’t asked for, and nothing waits', async () => {
		const { sw, src, bring } = await cued([6 * PIECE + 10, 7 * PIECE + 20]);
		bring(6);
		bring(7);
		void sw.read(VIDEO, 6 * PIECE + 10, 7 * PIECE + 19, true).catch(() => {}); // to the end of piece 6, then on
		void sw.read(VIDEO, 7 * PIECE, 7 * PIECE + 19, false).catch(() => {});
		await vi.advanceTimersByTimeAsync(10);
		for (const i of [6, 7]) store(sw).mem.delete(`${VIDEO}:${i}`);
		(sw as unknown as { cues: { held: Set<number> } }).cues.held.clear(); // not even held once: read is enough
		src.sent.length = 0;
		vi.advanceTimersByTime(400);
		expect(asked(src.sent, 6) || asked(src.sent, 7)).toBe(false);
		expect(sw.holdsCues()).toBe(true);
		sw.close();
	});
	it('count as read only by a read that reaches their end', async () => {
		const { sw, bring } = await cued([7 * PIECE + 10, 7 * PIECE + 20]);
		bring(7);
		const cues = (sw as unknown as { cues: { read: boolean } }).cues;
		void sw.read(VIDEO, 7 * PIECE, 7 * PIECE + 15, true).catch(() => {}); // into them, not through
		await vi.advanceTimersByTimeAsync(10);
		expect(cues.read).toBe(false);
		void sw.read(VIDEO, 7 * PIECE + 10, 7 * PIECE + 19, true).catch(() => {});
		await vi.advanceTimersByTimeAsync(10);
		expect(cues.read).toBe(true);
		sw.close();
	});
	it('that nobody can bring don’t hold the video’s seek', async () => {
		const { sw, src } = await cued([7 * PIECE + 10, 7 * PIECE + 20]);
		expect(sw.holdsCues()).toBe(false);
		src.link.close(); // the source goes: nobody has them
		vi.advanceTimersByTime(200);
		expect(sw.holdsCues()).toBe(true);
		sw.close();
	});
});

describe('Swarm: a read behind the head', () => {
	it('while buffering to start, starts the window at the keyframe the video reads first, before the estimate', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(40, true); // piece 4 of 8, at the average bitrate
		vi.advanceTimersByTime(200);
		void sw.read(VIDEO, 3 * PIECE, 3 * PIECE + 10, true).catch(() => {}); // the keyframe before: the head now
		vi.advanceTimersByTime(200);
		const asked = src.sent.filter((m) => (m.t === 'req' || m.t === 'up') && m.r === VIDEO && m.i === 3).map((m) => m.p);
		expect(asked).toContain(3); // the video waits for it
		expect(sw.covers(40, 20)).toBe(false);
		sw.close();
	});
	it('playing, asks a read behind the head as extra critical however far back (a seek back)', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(70, false); // piece 7 of 8; critical 10 s is two pieces
		vi.advanceTimersByTime(200);
		void sw.read(VIDEO, 1 * PIECE, 1 * PIECE + 10, true).catch(() => {});
		// Asked already (the film is fetched whole, what is played last) or not: extra critical now.
		expect(src.sent.some((m) => (m.t === 'req' || m.t === 'up') && m.r === VIDEO && m.i === 1 && m.p === 3)).toBe(true);
		sw.close();
	});
});

describe('Swarm: a piece the video no longer waits on', () => {
	const setup = async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		return { sw, src, pending: (sw as unknown as Inside).pending };
	};
	it('goes back to its place’s priority once its read is given up and the playhead has left: its blocks not yet coming are dropped where they were asked', async () => {
		const { sw, src, pending } = await setup();
		sw.playhead(0, true, true); // coming in at the start, its video seeking
		const read = new AbortController();
		void sw.read(VIDEO, 0, 10, true, read.signal).catch(() => {});
		vi.advanceTimersByTime(200);
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(true);
		const asked = reqs(src.sent).filter((k) => k.startsWith('0:'));
		expect(asked.length).toBeGreaterThan(0);
		sw.playhead(30, true, true); // the next aim, piece 3 (piece 0 is five on, round the film's end: later): the video's seek gives the read up
		read.abort();
		void sw.read(VIDEO, 3 * PIECE, 3 * PIECE + 10, true).catch(() => {});
		const from = src.sent.length;
		vi.advanceTimersByTime(200);
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(false);
		expect(pending.get(`${VIDEO}:3`)?.extraCritical).toBe(true);
		expect(reqs(src.sent, 'drop').filter((k) => k.startsWith('0:')).sort()).toEqual([...asked].sort());
		// Not asked again while the start window at the new aim isn't whole: it would share the link with it.
		expect(reqs(src.sent.slice(from)).filter((k) => k.startsWith('0:'))).toEqual([]);
		sw.close();
	});
	it('keeps the blocks of it that have begun to come', async () => {
		const { sw, src, pending } = await setup();
		sw.playhead(0, true, true);
		const read = new AbortController();
		void sw.read(VIDEO, 0, 10, true, read.signal).catch(() => {});
		vi.advanceTimersByTime(200);
		src.link.onbinary(frames(0, 0, 0, 1)[0]); // the first frame of its first block
		sw.playhead(30, true, true);
		read.abort();
		void sw.read(VIDEO, 3 * PIECE, 3 * PIECE + 10, true).catch(() => {});
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(false);
		expect(reqs(src.sent, 'drop')).not.toContain('0:0');
		expect(reqs(src.sent, 'drop')).toContain('0:1');
		sw.close();
	});
	it('stays extra critical while its read still waits, wherever the playhead goes', async () => {
		const { sw, src, pending } = await setup();
		sw.playhead(0, true, true);
		void sw.read(VIDEO, 0, 10, true, new AbortController().signal).catch(() => {});
		vi.advanceTimersByTime(200);
		sw.playhead(60, true, true);
		vi.advanceTimersByTime(200);
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(true);
		expect(reqs(src.sent, 'drop').filter((k) => k.startsWith('0:'))).toEqual([]);
		sw.close();
	});
	it('stays extra critical with one of two reads of it given up', async () => {
		const { sw, pending } = await setup();
		sw.playhead(0, true, true);
		const first = new AbortController();
		void sw.read(VIDEO, 0, 10, true, first.signal).catch(() => {});
		void sw.read(VIDEO, 20, 30, true).catch(() => {});
		sw.playhead(60, true, true);
		first.abort();
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(true);
		sw.close();
	});
	it('playing, stays extra critical at the playhead though its read is given up', async () => {
		const { sw, pending } = await setup();
		sw.playhead(0, false, true); // playing and starved at the start
		const read = new AbortController();
		void sw.read(VIDEO, 0, 10, true, read.signal).catch(() => {});
		vi.advanceTimersByTime(200);
		read.abort();
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(true);
		sw.close();
	});
	it('while it buffers to start, isn’t kept extra critical for being just behind the playhead: the video starts at the playhead, and waits on what it reads', async () => {
		const { sw, pending } = await setup();
		sw.playhead(0, true, true);
		const read = new AbortController();
		void sw.read(VIDEO, 0, 10, true, read.signal).catch(() => {});
		vi.advanceTimersByTime(200);
		sw.playhead(10, true, true); // the next aim is the next piece: the start window (20 s, two pieces) reaches back over piece 0
		read.abort();
		void sw.read(VIDEO, PIECE, PIECE + 10, true).catch(() => {});
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(false);
		expect(pending.get(`${VIDEO}:1`)?.extraCritical).toBe(true);
		sw.close();
	});
	it('stays extra critical while a neighbour’s video waits on a block of it, passed on as it comes', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true }), v = add('v');
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		const pending = (sw as unknown as Inside).pending;
		sw.playhead(0, true, true);
		void sw.read(VIDEO, 0, 10, true).catch(() => {});
		vi.advanceTimersByTime(200);
		expect(pending.get(`${VIDEO}:1`)?.extraCritical).toBe(false); // in the start window: critical
		v.link.onjson({ t: 'req', r: VIDEO, i: 1, b: 0, p: 3 }); // v's video waits on it, and this peer is fetching it
		await vi.advanceTimersByTimeAsync(50);
		expect(pending.get(`${VIDEO}:1`)?.extraCritical).toBe(true);
		sw.playhead(0, true, false); // this peer's own video no longer starved: nothing here waits on piece 1
		expect(pending.get(`${VIDEO}:1`)?.extraCritical).toBe(true);
		expect(reqs(src.sent, 'drop')).toEqual([]);
		v.link.onjson({ t: 'drop', r: VIDEO, i: 1, b: 0 }); // v gave it up
		sw.playhead(0, true, true);
		expect(pending.get(`${VIDEO}:1`)?.extraCritical).toBe(false);
		sw.close();
	});
	it('isn’t let down while a neighbour has asked for a block of it at any priority: its fetch isn’t pulled from under them', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true }), v = add('v');
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		const pending = (sw as unknown as Inside).pending;
		sw.playhead(0, true, true);
		const read = new AbortController();
		void sw.read(VIDEO, 0, 10, true, read.signal).catch(() => {});
		vi.advanceTimersByTime(200);
		v.link.onjson({ t: 'req', r: VIDEO, i: 0, b: 1, p: 2 }); // in v's start window: it counts on this peer's fetch
		await vi.advanceTimersByTimeAsync(50);
		sw.playhead(60, true, true);
		read.abort();
		void sw.read(VIDEO, 6 * PIECE, 6 * PIECE + 10, true).catch(() => {});
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(true);
		expect(reqs(src.sent, 'drop').filter((k) => k.startsWith('0:'))).toEqual([]);
		v.link.onjson({ t: 'drop', r: VIDEO, i: 0, b: 1 });
		sw.playhead(61, true, false);
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(false);
		sw.close();
	});
	it('keeps its asks where they are when its place still makes it critical: only one that would wait is dropped', async () => {
		const { sw, src, pending } = await setup();
		sw.playhead(0, true, false); // buffering to start at piece 0, its video not starved
		const read = new AbortController();
		void sw.read(VIDEO, 0, 10, true, read.signal).catch(() => {});
		vi.advanceTimersByTime(200);
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(true);
		read.abort(); // given up, the playhead still there: piece 0 is in the start window
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(false);
		expect(reqs(src.sent, 'drop')).toEqual([]);
		sw.close();
	});
	it('keeps a Matroska film’s Cues extra critical until the video has read them', async () => {
		const { sw, add } = await viewer();
		sw.index(null, [SIZE - 100, SIZE]);
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		const pending = (sw as unknown as Inside).pending;
		sw.playhead(0, true, true);
		vi.advanceTimersByTime(200);
		expect(pending.get(`${VIDEO}:7`)?.extraCritical).toBe(true);
		sw.playhead(30, true, true);
		vi.advanceTimersByTime(200);
		expect(pending.get(`${VIDEO}:7`)?.extraCritical).toBe(true);
		sw.close();
	});
});

describe('Swarm: the start window in a room that already holds it', () => {
	it('is asked from its start on, whatever this peer’s own order, of a viewer that has it', async () => {
		const { sw, add } = await viewer();
		(sw as unknown as { tie: Uint32Array }).tie = Uint32Array.from({ length: 8 }, (_, i) => 7 - i); // its own order: the film backwards
		const src = add('source', { source: true }), v = add('v', { have: [0, 1, 2, 3, 4, 5, 6, 7] });
		Object.assign(src.n.lanes[0], { rate: 2 * BLOCK, first: -1e9 });
		Object.assign(v.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(0, true); // buffering to start: the window is the film's first pieces
		vi.advanceTimersByTime(200);
		const pieces = reqs(v.sent).map((k) => Number(k.split(':')[0]));
		expect(pieces.filter((i, k) => i !== pieces[k - 1])).toEqual([0, 1, 2]); // piece by piece, in the film's order
		sw.close();
	});
});

describe('Swarm: asks made before it began to buffer to start', () => {
	const of = (sent: Parameters<typeof reqs>[0], t: string, i: number) => reqs(sent, t).filter((k) => k.startsWith(`${i}:`));
	async function playingThenSeeks() {
		const { sw, add } = await viewer();
		const src = add('source', { source: true }), v = add('v');
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(0, false); // playing at the start: the film beyond is asked too, to come when it can
		vi.advanceTimersByTime(400);
		return { sw, src, v };
	}
	it('are dropped where nothing of them has come, once the film they ask for is held back: they would share the link with the start window', async () => {
		const { sw, src } = await playingThenSeeks();
		const before = of(src.sent, 'req', 7);
		expect(before.length).toBeGreaterThan(0);
		src.link.onbinary(frames(7, 0, 0, 1)[0]); // one block of piece 7 has begun to come
		sw.playhead(40, true); // the room seeks to piece 4: the start window is from there, and piece 7 is past it
		vi.advanceTimersByTime(200);
		expect(of(src.sent, 'drop', 7).sort()).toEqual(before.filter((k) => k !== '7:0').sort());
		const from = src.sent.length;
		vi.advanceTimersByTime(1000);
		expect(of(src.sent.slice(from), 'req', 7)).toEqual([]); // and not asked again while the window isn't whole
		sw.close();
	});
	it('are kept for a piece a neighbour has asked this peer for', async () => {
		const { sw, src, v } = await playingThenSeeks();
		v.link.onjson({ t: 'req', r: VIDEO, i: 7, b: 1, p: 1 });
		await vi.advanceTimersByTimeAsync(50);
		sw.playhead(40, true);
		vi.advanceTimersByTime(200);
		expect(of(src.sent, 'drop', 7)).toEqual([]);
		sw.close();
	});
});

describe('Swarm: two viewers starting together', () => {
	/** A viewer with the source, which has room for `room` blocks (one that has been sending long), and another viewer. */
	const pair = async (id: string, room = 64) => {
		const { sw, add } = await viewer();
		const b = add(id), src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: room * BLOCK, first: -1e9, last: performance.now() });
		return { sw, b, src };
	};
	const piece = (sent: Parameters<typeof reqs>[0], i: number) => reqs(sent).filter((k) => k.startsWith(`${i}:`));
	it('asks the source for a piece only if it comes first of the viewers lacking it, however little they have said', async () => {
		const first = await pair(after(0), 1); // this viewer comes first: nothing leaves room to spare
		first.sw.playhead(0, true);
		vi.advanceTimersByTime(200);
		expect(piece(first.src.sent, 0).length).toBeGreaterThan(0);
		first.sw.close();
		const other = await pair(before(0), 1);
		other.sw.playhead(0, true);
		vi.advanceTimersByTime(200);
		expect(piece(other.src.sent, 0)).toEqual([]);
		expect(reqs(other.src.sent).length).toBeGreaterThan(0); // it fetches one of its own instead
		other.sw.close();
	});
	it('asks a viewer that has a block, rather than the source, as soon as it hears', async () => {
		const { sw, b, src } = await pair(before(0), 1);
		sw.playhead(0, true);
		vi.advanceTimersByTime(200);
		b.link.onjson({ t: 'blocks', blocks: [[VIDEO, 0, 2]] });
		vi.advanceTimersByTime(20); // not waiting for the next tick
		expect(reqs(b.sent)).toContain('0:2');
		expect(piece(src.sent, 0)).not.toContain('0:2');
		sw.close();
	});
	it('with room at the source and nothing of its own to fetch, asks it for another copy rather than leave its upload idle', async () => {
		const { sw, src } = await pair(before(0));
		sw.playhead(0, true);
		vi.advanceTimersByTime(200);
		expect(piece(src.sent, 0).length).toBe(4);
		sw.close();
	});
	it('playing, leaves the source a block due within seconds only DEFER_MS, and what the video waits for less', async () => {
		for (const [starved, wait] of [[false, 1000], [true, 300]] as const) {
			const { sw, src } = await pair(before(0), 1);
			Object.assign(src.n.lanes[0], { owed: new Map() });
			sw.playhead(0, false, starved);
			if (starved) void sw.read(VIDEO, 0, 10, false).catch(() => {});
			const inside = sw as unknown as { pending: Map<string, Pending>; defers(p: Pending, priority: number, hs: unknown[], now: number, starting: boolean, buffering: boolean): boolean; holders(x: boolean): unknown[]; expect(r: number, i: number, u: boolean): Pending };
			const p = inside.pending.get(`${VIDEO}:0`) ?? inside.expect(VIDEO, 0, starved), born = p.born;
			const priority = starved ? 3 : 2;
			expect(inside.defers(p, priority, inside.holders(starved), born + wait - 1, false, false)).toBe(true);
			expect(inside.defers(p, priority, inside.holders(starved), born + wait, false, false)).toBe(false);
			sw.close();
		}
	});
	it('buffering to start, reads only the first of the start window as extra critical: all the viewers would ask for each next piece, in step', async () => {
		const { sw, src } = await pair(after(3));
		sw.playhead(0, true);
		vi.advanceTimersByTime(200);
		void sw.read(VIDEO, 0, 10, true).catch(() => {});
		void sw.read(VIDEO, 3 * PIECE, 3 * PIECE + 10, false).catch(() => {});
		const pending = (sw as unknown as { pending: Map<string, Pending> }).pending;
		expect(pending.get(`${VIDEO}:0`)?.extraCritical).toBe(true);
		expect(pending.get(`${VIDEO}:3`)?.extraCritical).toBe(false);
		expect(src.sent.length).toBeGreaterThan(0);
		sw.close();
	});
	it('tells its neighbours the blocks it has completed of pieces not yet whole, as they complete', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true }), b = add('zz');
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(0, true);
		vi.advanceTimersByTime(200);
		for (const f of frames(0, 1)) src.link.onbinary(f);
		expect(b.sent.filter((m) => m.t === 'blocks')).toEqual([{ t: 'blocks', blocks: [[VIDEO, 0, 1]] }]);
		sw.close();
	});
	it('takes a neighbour it hasn’t measured to deliver what the best one it has measured does, or its capacity if more', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true }), b = add('zz');
		Object.assign(src.n.lanes[0], { rate: 8 * BLOCK, first: -1e9 });
		const prior = (n: Neighbour) => (sw as unknown as { prior(n: Neighbour): number }).prior(n);
		expect(prior(b.n)).toBe(8 * BLOCK);
		expect(prior(src.n)).toBe(125_000); // the source keeps its own (its capacity, or the floor)
		b.n.info.capacity = 2 * BLOCK; // a smaller one it has told is what it was asked, not what it can send
		expect(prior(b.n)).toBe(8 * BLOCK);
		b.n.info.capacity = 16 * BLOCK;
		expect(prior(b.n)).toBe(16 * BLOCK);
		sw.close();
	});
	it('of two viewers asking each other for one block each is fetching, the one with the smaller id says it can’t send it', async () => {
		const { sw, add } = await viewer(); // 'me'
		const zz = add('zz', { have: [] }), aa = add('aa', { have: [] });
		const p = (sw as unknown as { expect(r: number, i: number, u: boolean): Pending }).expect(VIDEO, 3, false);
		p.asked[0].push({ n: zz.n, lane: zz.n.lanes[0], at: 0 });
		p.asked[1].push({ n: aa.n, lane: aa.n.lanes[0], at: 0 });
		const view = (to: Neighbour, b: number) => (sw as unknown as Inside).host.view(VIDEO, 3, b, false, to);
		await expect(view(zz.n, 0)).rejects.toBeInstanceOf(Unavailable); // 'me' < 'zz': it refuses
		const v = await view(aa.n, 1); // 'aa' < 'me': it sends it on as its frames come
		expect(v.has(0)).toBe(false);
		sw.close();
	});
});

describe('Swarm: the meta', () => {
	it('is asked for as extra critical: the player waits for it before anything', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		sw.playhead(0, true);
		vi.advanceTimersByTime(200);
		expect(src.sent.filter((m) => m.t === 'req' && m.r === 0).map((m) => m.p)).toEqual([3]);
		sw.close();
	});
	it('is served before another link’s critical block', async () => {
		const { sw, add } = await source();
		const a = add('a'), b = add('b'), release = hang(a);
		a.ask(1, 0);
		await vi.waitFor(() => expect(sends(a)).toEqual([1]));
		a.ask(2, 2); // critical, queued
		b.ask(0, 3, 0); // the meta, as a viewer now asks for it
		await vi.waitFor(() => expect(sendsOf(b, 0)).toBe(1));
		release();
		sw.close();
	});
});

describe('Swarm: extra critical and critical blocks don’t wait on a forwarder’s own fetch', () => {
	type Expecting = { expect(r: number, i: number, extraCritical: boolean): Pending };
	/** Piece 0 asked of the source (room for its four blocks only), piece 1 of `f` at soon, then room at the source. */
	async function forwarded(o: { has?: boolean; p?: number } = {}) {
		const { sw, add } = await viewer();
		const source = add('source', { source: true }), f = add('f', { have: o.has ? [1] : [] });
		if (!o.has) f.link.onjson({ t: 'fetching', pieces: [[VIDEO, 1]] });
		Object.assign(source.n.lanes[0], { rate: 4 * BLOCK, first: -1e9 });
		Object.assign(f.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(0, false);
		vi.advanceTimersByTime(200);
		const inside = sw as unknown as Inside & Expecting & { ask(n: Neighbour, p: Pending, b: number, priority: number, lane?: unknown, why?: string): void };
		const p = inside.pending.get(`${VIDEO}:1`) ?? inside.expect(VIDEO, 1, false);
		for (let b = 0; b < 4; b++) if (!p.asked[b].length) inside.ask(f.n, p, b, o.p ?? 1);
		Object.assign(source.n.lanes[0], { rate: 64 * BLOCK });
		return { sw, source, f, p };
	}
	it('moves a soon ask at a forwarder still fetching its piece to a holder that has it, when it becomes critical', async () => {
		const { sw, source, f } = await forwarded();
		expect(reqs(f.sent).filter((k) => k.startsWith('1:'))).toEqual(['1:0', '1:1', '1:2', '1:3']);
		sw.playhead(0, true); // buffering: piece 1 is in the start window now
		vi.advanceTimersByTime(200);
		expect(reqs(f.sent, 'drop').filter((k) => k.startsWith('1:'))).toEqual(['1:0', '1:1', '1:2', '1:3']);
		expect(f.sent.filter((m) => m.t === 'up' && m.i === 1)).toEqual([]);
		expect(source.sent.filter((m) => m.t === 'req' && m.i === 1).map((m) => [m.b, m.p])).toEqual([[0, 2], [1, 2], [2, 2], [3, 2]]);
		expect(sw.waits.moves).toBe(4);
		const p = (sw as unknown as Inside).pending.get(`${VIDEO}:1`)!;
		expect(p.asked.map((x) => x.map((a) => a.why))).toEqual([['escalate'], ['escalate'], ['escalate'], ['escalate']]); // its own label
		expect([...p.moved]).toEqual([0, 0, 0, 0]); // escalate's one raise-or-move isn't counted toward the cap
		sw.close();
	});
	it('moves a soon ask at a forwarder that brings nothing to one that has it, before it is critical', async () => {
		const { sw, source, f } = await forwarded();
		expect(reqs(f.sent).filter((k) => k.startsWith('1:'))).toEqual(['1:0', '1:1', '1:2', '1:3']);
		const before = source.sent.filter((m) => m.t === 'req' && m.i === 1).length;
		vi.advanceTimersByTime(1500); // past DEFER_MS, before its lane would count as stuck
		source.n.lanes[0].owed.clear(); // what it was asked has come: it has room
		vi.advanceTimersByTime(300);
		const moved = source.sent.filter((m) => m.t === 'req' && m.i === 1).slice(before);
		expect(moved[0]).toMatchObject({ b: 0, p: 1 }); // still soon; as many as it has room for
		expect(sw.waits.moves).toBe(moved.length);
		sw.close();
	});
	it('raises it in place at a holder that has the block', async () => {
		const { sw, f } = await forwarded({ has: true });
		const soon = f.sent.filter((m) => m.t === 'req' && m.i === 1 && m.p === 1).map((m) => m.b);
		expect(soon.length).toBeGreaterThan(0);
		sw.playhead(0, true);
		vi.advanceTimersByTime(200);
		expect(f.sent.filter((m) => m.t === 'up' && m.i === 1).map((m) => [m.b, m.p])).toEqual(soon.map((b) => [b, 2]));
		expect(sw.waits.moves).toBe(0);
		sw.close();
	});
	it('hedges once, on a holder that has it, a critical block part delivered by a forwarder that stalls on its own fetch, after a second', async () => {
		const { sw, source, f } = await forwarded();
		f.link.onbinary(frames(1, 0, 0, 1)[0]); // one frame of block 0, then nothing: it waits for the rest itself
		sw.playhead(0, true); // critical now: begun, it stays where it is
		// The source keeps delivering what it owes (its measured rate held), so it has room.
		const run = (ms: number) => { for (let t = 0; t < ms; t += 200) { Object.assign(source.n.lanes[0], { rate: 64 * BLOCK }); vi.advanceTimersByTime(200); } };
		run(800);
		expect(source.sent.filter((m) => m.t === 'req' && m.i === 1 && m.b === 0)).toEqual([]);
		run(600);
		expect(source.sent.filter((m) => m.t === 'req' && m.i === 1 && m.b === 0)).toMatchObject([{ e: true, p: 2 }]);
		run(3000);
		expect(source.sent.filter((m) => m.t === 'req' && m.i === 1 && m.b === 0).length).toBe(1);
		expect(reqs(f.sent, 'drop')).not.toContain('1:0'); // what it has begun may still come
		sw.close();
	});
});

describe('Swarm: extra critical and critical blocks don’t wait on a forwarder’s own fetch, while playing', () => {
	it('hedges once, after a second, a block the video soon needs that a forwarder stalls on, part delivered', async () => {
		const { sw, add } = await viewer();
		const source = add('source', { source: true }), f = add('f');
		f.link.onjson({ t: 'fetching', pieces: [[VIDEO, 1]] });
		Object.assign(source.n.lanes[0], { rate: 4 * BLOCK, first: -1e9 });
		Object.assign(f.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(0, false);
		vi.advanceTimersByTime(200);
		expect(reqs(f.sent).filter((k) => k.startsWith('1:'))).toEqual(['1:0', '1:1', '1:2', '1:3']); // soon, of the forwarder
		f.link.onbinary(frames(1, 3, 0, 1)[0]); // one frame of block 3, then nothing: it waits for the rest itself
		const run = (ms: number) => { for (let t = 0; t < ms; t += 200) { Object.assign(source.n.lanes[0], { rate: 64 * BLOCK }); vi.advanceTimersByTime(200); } };
		Object.assign(source.n.lanes[0], { rate: 64 * BLOCK });
		sw.playhead(10.2, false); // the video is in piece 1 now: extra critical; block 3 is 7 s off
		expect(sw.waits.moves).toBe(3); // the blocks of which nothing had come go to the source at once
		run(800);
		expect(source.sent.filter((m) => m.t === 'req' && m.i === 1 && m.b === 3)).toEqual([]);
		run(600);
		expect(source.sent.filter((m) => m.t === 'req' && m.i === 1 && m.b === 3)).toMatchObject([{ e: true }]);
		run(3000);
		expect(source.sent.filter((m) => m.t === 'req' && m.i === 1 && m.b === 3).length).toBe(1);
		expect(sw.waits.hedges).toBe(1);
		sw.close();
	});
});

describe('Swarm: a forwarder’s lanes, frame by frame', () => {
	/** A viewer with piece 0 whole and one frame of piece 1, both from the source, and a neighbour that asks it. */
	async function forwarder() {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(0, true);
		vi.advanceTimersByTime(200);
		for (let b = 0; b < 4; b++) for (const f of frames(0, b)) src.link.onbinary(f);
		src.link.onbinary(frames(1, 0, 0, 1)[0]);
		const a = add('a'), b = add('b');
		// What it began to send each: by either way a link sends (whole blocks or frames).
		const began = (l: ReturnType<typeof fakeLink>) => [...l.link.sendBlock.mock.calls.map((c) => (c as unknown as number[])[1]), ...l.link.sendFrame.mock.calls.map((c) => c[1])];
		return { sw, src, a, b, began };
	}
	it('sends a critical block it holds before a soon one it is still fetching, asked first on the same lane, and the soon one’s frame it has', async () => {
		const { sw, a, began } = await forwarder();
		a.link.onjson({ t: 'req', r: VIDEO, i: 1, b: 0, p: 1 }); // cut-through: one frame of it here
		a.link.onjson({ t: 'req', r: VIDEO, i: 0, b: 0, p: 2 }); // held
		await vi.waitFor(() => expect(began(a)).toContain(1));
		await vi.advanceTimersByTimeAsync(300);
		expect(began(a)).toEqual([...Array(BLOCK / FRAME).fill(0), 1]); // the critical block first, then the one frame it has of the other
		sw.close();
	});
	it('keeps strict priority across links among frames that can go: a critical ask waiting for its fetch doesn’t hold another link’s held block', async () => {
		const { sw, src, a, b, began } = await forwarder();
		a.link.onjson({ t: 'req', r: VIDEO, i: 1, b: 1, p: 2 }); // critical, none of it here
		b.link.onjson({ t: 'req', r: VIDEO, i: 0, b: 1, p: 0 }); // later, held
		await vi.waitFor(() => expect(began(b)).toContain(0));
		expect(began(a)).toEqual([]);
		b.link.sendFrame.mockClear();
		b.link.onjson({ t: 'req', r: VIDEO, i: 0, b: 2, p: 0 });
		const release = hang(a); // a sends its first frame, then hangs flowing
		for (const f of frames(1, 1)) src.link.onbinary(f); // a's block comes: a's critical frames can go
		await vi.waitFor(() => expect(began(a)).toContain(1));
		await vi.advanceTimersByTimeAsync(300);
		expect(b.link.sendFrame.mock.calls.filter((c) => c[1] === 0 && Math.floor(c[2] / BLOCK) === 2).length).toBeLessThanOrEqual(1);
		release();
		await vi.waitFor(() => expect(b.link.sendFrame.mock.calls.filter((c) => c[1] === 0 && Math.floor(c[2] / BLOCK) === 2).length).toBe(BLOCK / FRAME));
		sw.close();
	});
});

describe('Swarm: an extra critical or critical ask that sends nothing', () => {
	type Unsticking = Inside & { unstick(now: number): void; expect(r: number, i: number, extraCritical: boolean): Pending };
	/** Piece 0 critical (playing), its block 0 owed by `f`, which has it, asked at `at` and expected in 1 s; `g` has it
	 * too, with room. The tick's pass is called directly, at the times given: nothing else moves the ask meanwhile. */
	async function queued(moved = 0) {
		const { sw, add } = await viewer();
		const f = add('f', { have: [0] }), g = add('g', { have: [0] }), inside = sw as unknown as Unsticking;
		Object.assign(g.n.lanes[0], { rate: 1e6, first: -1e9 });
		sw.playhead(0, false);
		const p = inside.pending.get(`${VIDEO}:0`) ?? inside.expect(VIDEO, 0, false);
		for (const n of [f.n, g.n]) for (const l of n.lanes) l.owed.clear();
		for (let b = 0; b < 4; b++) p.asked[b] = [];
		const at = performance.now(), lane = f.n.lanes[0];
		lane.owed.set(`${VIDEO}:0:0`, { at, p: 2 });
		p.asked[0] = [{ n: f.n, lane, at, why: 'ask', eta: 1 }];
		p.moved[0] = moved;
		return { sw, f, g, p, at, unstick: (t: number) => inside.unstick(at + t) };
	}
	it('moves to a holder that has it once max(5 s, twice its expected arrival) has passed with none of its frames, whatever its lane delivers of others', async () => {
		const { sw, g, p, unstick } = await queued();
		unstick(4900);
		expect(p.asked[0].map((a) => a.n.id)).toEqual(['f']);
		unstick(5100);
		expect(p.asked[0].map((a) => [a.n.id, a.why])).toEqual([['g', 'quiet']]);
		expect(reqs(g.sent)).toContain('0:0');
		expect([p.moved[0], sw.waits.quiet]).toEqual([1, 1]); // counted toward the cap
		sw.close();
	});
	it('waits twice the expected arrival when that is longer', async () => {
		const { sw, p, unstick } = await queued();
		p.asked[0][0].eta = 4;
		unstick(7900);
		expect(p.asked[0].map((a) => a.n.id)).toEqual(['f']);
		unstick(8100);
		expect(p.asked[0].map((a) => a.n.id)).toEqual(['g']);
		sw.close();
	});
	it('doesn’t move one already moved twice', async () => {
		const { sw, p, unstick } = await queued(2);
		unstick(20_000);
		expect(p.asked[0].map((a) => a.n.id)).toEqual(['f']);
		expect(sw.waits.quiet).toBe(0);
		sw.close();
	});
});

describe('Swarm: priorities follow the windows', () => {
	it('raises an ask once its piece comes into the critical window, once', async () => {
		const { sw, add } = await viewer();
		const source = add('source', { source: true });
		Object.assign(source.n.lanes[0], { rate: 8 * BLOCK, first: -1e9 });
		sw.playhead(0, false); // playing: critical is the next 10 s, a piece
		vi.advanceTimersByTime(200);
		const soon = source.sent.filter((m) => m.t === 'req' && m.i === 1);
		expect(soon.length).toBeGreaterThan(0);
		expect(soon.every((m) => m.p === 1)).toBe(true);
		sw.playhead(0, true); // buffering again: critical covers the 20 s start buffer, two pieces
		vi.advanceTimersByTime(1000);
		expect(source.sent.filter((m) => m.t === 'up' && m.i === 1)).toEqual(soon.map(({ b }) => ({ t: 'up', r: VIDEO, i: 1, b, p: 2 })));
		sw.close();
	});
});

describe('Swarm: which links ask for relays', () => {
	/** A viewer whose ice records whether each connection asked for relays, and gives none: each fails at setup. */
	async function asking() {
		const asked: boolean[] = [];
		const sw = new Swarm('film-1', 'me', async () => {}, null, async (relay: boolean) => { asked.push(relay); throw new Error('no config'); });
		await sw.ready;
		sw.welcome = { sizes: [10, SIZE], video: { type: 'video/mp4' } };
		return { sw, asked, inside: sw as unknown as Inside & { dial(remote: string, join: boolean): Promise<Neighbour> } };
	}
	it('gathers its NAT class without asking for ICE servers', async () => {
		const { sw, asked } = await asking();
		expect(asked).toEqual([]);
		sw.close();
	});
	// The dial itself (its second try, its relays, its timeouts, crossing dials) is the dialler's: dialler.spec.ts.
	type Dialled = { dialler: { dial: (remote: string, how: Record<string, unknown>) => Promise<unknown>; host: DialHost }; second(): void; backToSource(now: number): void };
	it('a bootstrap and the dial back to the source are joins; a further neighbour\'s dial is not', async () => {
		const { sw, add } = await viewer();
		const inside = sw as unknown as Dialled, dials: [string, unknown][] = [];
		inside.dialler.dial = async (remote, how) => { dials.push([remote, how.join]); throw failure('ice', 'iceNoPath'); };
		await sw.join(['x']);
		add('n');
		sw.roster([{ id: 'me', lag: 0 }, { id: 'n', lag: 0 }, { id: 'far', lag: 0 }, { id: 'src', lag: 0 }], 'src');
		inside.second(); // below its limit: a further neighbour, and the source it has no link to
		await vi.advanceTimersByTimeAsync(0);
		expect(dials).toEqual(expect.arrayContaining([['x', true], ['src', true]]));
		expect(dials.filter(([, join]) => !join).length).toBeGreaterThan(0);
		expect(dials.filter(([, join]) => !join).every(([to]) => to !== 'x')).toBe(true);
		sw.close();
	});
	it('only dials as a further neighbour a peer the session can signal without Convex', async () => {
		const { sw, add } = await viewer();
		const inside = sw as unknown as Dialled, dials: string[] = [];
		inside.dialler.dial = async (remote) => { dials.push(remote); throw failure('ice', 'iceNoPath'); };
		add('n');
		sw.roster([{ id: 'me', lag: 0 }, { id: 'n', lag: 0 }, { id: 'far', lag: 0 }]);
		sw.reachable = () => false;
		inside.second();
		await vi.advanceTimersByTimeAsync(0);
		expect(dials).toEqual([]);
		sw.reachable = (to) => to === 'far';
		inside.second();
		await vi.advanceTimersByTimeAsync(0);
		expect(dials).toEqual(['far']);
		sw.close();
	});
	it('doesn\'t dial as a further neighbour a peer whose link to it is already being made, by either end', async () => {
		const { sw, add } = await viewer();
		const inside = sw as unknown as Dialled & { dialler: { dialling(remote: string): boolean } }, dials: string[] = [];
		inside.dialler.dial = async (remote) => { dials.push(remote); throw failure('ice', 'iceNoPath'); };
		inside.dialler.dialling = (remote) => remote === 'far';
		add('n');
		sw.roster([{ id: 'me', lag: 0 }, { id: 'n', lag: 0 }, { id: 'far', lag: 0 }]);
		inside.second();
		await vi.advanceTimersByTimeAsync(0);
		expect(dials).toEqual([]);
		sw.close();
	});
	it('its signals go by the session, with what the dial is; those of the link that replaces a relayed one go over the link it replaces', async () => {
		const sent: unknown[][] = [];
		const sw = new Swarm('film-1', 'me', async (...a) => { sent.push(a); }, null);
		await sw.ready;
		sw.welcome = { sizes: [10, SIZE], video: { type: 'video/mp4' } };
		const host = (sw as unknown as Dialled).dialler.host;
		const join = { join: true, extra: false, sure: false }, more = { join: false, extra: false, sure: false }, extra = { join: false, extra: true, sure: false };
		await host.send('x', 'L1', { k: 'cancel' }, join);
		await host.send('x', 'L2', { k: 'cancel' }, more);
		expect(sent).toEqual([['x', { k: 'cancel', film: 'film-1', link: 'L1' }, join], ['x', { k: 'cancel', film: 'film-1', link: 'L2' }, more]]);
		await expect(host.send('x', 'L3', { k: 'cancel' }, extra)).rejects.toMatchObject({ failure: { stage: 'signalling', code: 'noPeer' } }); // no link to carry it
		const l = fakeLink('x'), n = (sw as unknown as Inside).adopt(l.asLink, hello('x'), false);
		await host.send('x', 'L3', { k: 'cancel' }, extra);
		expect(l.sent.at(-1)).toEqual({ t: 'signal', s: { k: 'cancel', film: 'film-1', link: 'L3' } });
		expect(sent.length).toBe(2);
		n.close();
		sw.close();
	});
	// Through Convex each signal is a call: a description goes with its candidates in it, and none after (transport.ts).
	it('a dial\'s descriptions go whole when the session says its signals go through Convex; an extra link\'s never', async () => {
		const sw = new Swarm('film-1', 'me', async () => {}, null), said: unknown[][] = [];
		sw.throughConvex = (to, link, how) => { said.push([to, link, how.join, how.sure]); return to === 'far' || how.sure; };
		const host = (sw as unknown as Dialled).dialler.host;
		expect(host.throughConvex('far', 'a', { join: true, extra: false, sure: false })).toBe(true);
		expect(host.throughConvex('near', 'b', { join: true, extra: false, sure: false })).toBe(false);
		expect(host.throughConvex('near', 'c', { join: true, extra: false, sure: true })).toBe(true);
		expect(host.throughConvex('far', 'd', { join: false, extra: true, sure: false })).toBe(false);
		expect(said).toEqual([['far', 'a', true, false], ['near', 'b', true, false], ['near', 'c', true, true]]);
		sw.close();
	});
	it('a signal a neighbour carries is for a link beside its own: the dialler gets it, and one for another film is dropped', async () => {
		const { sw, add } = await viewer();
		const got: unknown[][] = [];
		(sw as unknown as { dialler: { onSignal: (...a: unknown[]) => Promise<void> } }).dialler.onSignal = async (...a) => { got.push(a); };
		const n = add('n');
		n.link.onjson({ t: 'signal', s: { film: 'film-1', link: 'L9', k: 'cancel' } });
		n.link.onjson({ t: 'signal', s: { film: 'another', link: 'L9', k: 'cancel' } });
		// A dial for the main link comes signed, by the session: one that comes this way is not taken.
		n.link.onjson({ t: 'signal', s: { film: 'film-1', link: 'L8', k: 'offer', sdp: 'o' } });
		n.link.onjson({ t: 'signal', s: { film: 'film-1', link: 'L8', k: 'reverse' } });
		n.link.onjson({ t: 'signal', s: { film: 'film-1', link: 'L7', k: 'offer', sdp: 'o', extra: true } });
		await vi.advanceTimersByTimeAsync(0);
		expect(got).toEqual([['n', 'L9', { film: 'film-1', link: 'L9', k: 'cancel' }, undefined, false],
			['n', 'L7', { film: 'film-1', link: 'L7', k: 'offer', sdp: 'o', extra: true }, undefined, false]]);
		sw.close();
	});
	it('two peers dialling each other for a film make one connection, and each has the other as its neighbour', async () => {
		const wire = { gathering: false, pcs: new Map<string, FakePc>(), join(offerer: FakePc) { joinPcs(wire, offerer); } };
		const swarms = new Map<string, Swarm>();
		const make = async (me: string) => {
			const sw = new Swarm('film-1', me, async (to, s) => { await Promise.resolve(); void swarms.get(to)?.onSignal(me, s); }, null);
			await sw.ready;
			sw.welcome = { sizes: [10, SIZE], video: { type: 'video/mp4' } };
			sw.duration(SECONDS);
			swarms.set(me, sw);
			return sw as unknown as { dial(remote: string, join: boolean): Promise<Neighbour>; peers: Map<string, Neighbour>; close(): void };
		};
		const a = await make('a'), b = await make('b');
		AutoPc.wire = wire;
		vi.stubGlobal('RTCPeerConnection', AutoPc);
		try {
			const [x, y] = await Promise.all([a.dial('b', true), b.dial('a', true)]);
			expect([x.id, y.id]).toEqual(['b', 'a']);
			expect(x.link.id).toBe(y.link.id); // the two ends of one connection: the lower key's offer
			await vi.advanceTimersByTimeAsync(5000);
			expect([x.link.closed, y.link.closed]).toEqual([false, false]);
			expect([a.peers.get('b'), b.peers.get('a')]).toEqual([x, y]);
		} finally {
			a.close(); b.close();
			vi.unstubAllGlobals();
		}
	});
	it('carries a room signal to a neighbour over its first link, and hands one that comes to whoever listens: the room mending itself', async () => {
		const { sw, add } = await viewer();
		const got: [string, string][] = [];
		sw.onroom = (from, data) => { got.push([from, data]); };
		expect(sw.carry('n', 'c2lnbmVk')).toBe(false); // no link to it
		const n = add('n');
		expect(sw.carry('n', 'c2lnbmVk')).toBe(true);
		expect(n.sent.at(-1)).toEqual({ t: 'room', data: 'c2lnbmVk' });
		n.link.onjson({ t: 'room', data: 'YW5zd2Vy' });
		expect(got).toEqual([['n', 'YW5zd2Vy']]);
		sw.close();
	});
	it('its dialler closes with it', async () => {
		const { sw } = await viewer();
		const close = vi.spyOn((sw as unknown as { dialler: { close(): void } }).dialler, 'close');
		sw.close();
		expect(close).toHaveBeenCalled();
	});
	it('a neighbour that dials again, its old link let go, takes over at once, and the old link closes with its lanes', async () => {
		const { sw, add } = await viewer();
		const inside = sw as unknown as Inside & { peers: Map<string, Neighbour> };
		const old = add('p');
		const l = fakeLink('p', 'after-reload'), n = inside.adopt(l.asLink, hello('p'), false);
		expect(inside.peers.get('p')).toBe(n);
		await vi.advanceTimersByTimeAsync(0);
		expect(old.link.closed).toBe(true);
		expect(l.link.closed).toBe(false);
		expect(inside.peers.get('p')).toBe(n); // the old one's leaving didn't take the new one with it
		sw.close();
	});
	it('takes an incoming link without relays', async () => {
		const { sw, asked } = await asking();
		asked.length = 0;
		await sw.onSignal('x', { k: 'offer', film: 'film-1', link: 'L1', sdp: 'v=0' }).catch(() => {});
		expect(asked).toEqual([false]);
		sw.close();
	});
	it('opens lanes with relays when the first link asked for them, on either end', async () => {
		const { sw, asked, inside } = await asking();
		for (const relay of [true, false]) {
			asked.length = 0;
			const l = fakeLink(`d${relay}`);
			l.link.relay = relay;
			inside.adopt(l.asLink, hello(l.link.remote), true); // it dialled: it opens the lanes
			await vi.advanceTimersByTimeAsync(0);
			expect(asked).toEqual(Array(asked.length).fill(relay));
			expect(asked.length).toBeGreaterThan(0);
			asked.length = 0;
			const a = fakeLink(`a${relay}`);
			a.link.relay = relay;
			inside.adopt(a.asLink, hello(a.link.remote), false); // dialled: it accepts them
			a.link.onjson({ t: 'lane', lane: 'L1', s: { k: 'offer', sdp: 'v=0' } });
			await vi.advanceTimersByTimeAsync(0);
			expect(asked).toEqual([relay]);
		}
		sw.close();
	});
});

describe('Swarm: a relayed neighbour', () => {
	type Direct = Inside & { dialler: { dial: (...a: unknown[]) => Promise<unknown> }; second(): void; toDirect(now: number): void; peers: Map<string, Neighbour>; handshake(link: Link, dialled: boolean, about: { join: boolean; extra: boolean }): Promise<Neighbour> };
	const dialled = (sw: Swarm) => {
		const attempt = vi.fn(async (..._a: unknown[]): Promise<unknown> => { throw new Error('no path'); });
		(sw as unknown as Direct).dialler.dial = attempt;
		return attempt;
	};
	it('is tried without relays after 30 s, as an extra link made once, the other way each time, doubling; the end with the larger id leaves it', async () => {
		const { sw, add } = await viewer(); // 'me'
		const attempt = dialled(sw);
		const near = add('z'), far = add('a');
		near.link.relayed.mockReturnValue(true);
		far.link.relayed.mockReturnValue(true);
		const go = (ms: number) => vi.advanceTimersByTimeAsync(ms); // its own second tick looks
		await go(28_000);
		expect(attempt).toHaveBeenCalledTimes(0);
		await go(4000);
		expect(attempt.mock.calls).toEqual([['z', { extra: true, once: true, ask: false }]]);
		await go(55_000);
		expect(attempt).toHaveBeenCalledTimes(1);
		await go(8000);
		expect(attempt.mock.calls[1]).toEqual(['z', { extra: true, once: true, ask: true }]);
		sw.close();
	});
	it('is left alone when not relayed, or with a symmetric NAT at either end', async () => {
		const { sw, add } = await viewer();
		const attempt = dialled(sw), inside = sw as unknown as Direct;
		add('x');
		const sym = add('y');
		sym.link.relayed.mockReturnValue(true);
		sym.n.info.nat = 'symmetric';
		for (let k = 0; k < 2; k++) { inside.toDirect(performance.now()); await vi.advanceTimersByTimeAsync(40_000); }
		expect(attempt).not.toHaveBeenCalled();
		sw.close();
	});
	it('is replaced by a link saying direct, at either end, whichever the link ids would have kept', async () => {
		for (const by of ['hello', 'dialler']) {
			const { sw, add } = await viewer();
			const inside = sw as unknown as { adopt(link: Link, hello: Hello, dialled: boolean, told?: number, direct?: boolean): Neighbour; peers: Map<string, Neighbour> };
			const old = add('p');
			const l = fakeLink('p', 'zzz'); // loses on its id: the smaller id's dial, of the two, is kept
			const n = by === 'hello' ? inside.adopt(l.asLink, { ...hello('p'), direct: true }, false) : inside.adopt(l.asLink, hello('p'), true, undefined, true);
			expect(inside.peers.get('p')).toBe(n);
			expect(n.link).toBe(l.asLink);
			await vi.advanceTimersByTimeAsync(3000);
			expect(old.link.closed).toBe(true);
			expect(l.link.closed).toBe(false);
			sw.close();
		}
	});
	it('stays on its link if the new one is relayed too', async () => {
		const { sw } = await viewer();
		const l = fakeLink('p');
		Object.assign(l.link, { ready: async () => {} });
		l.link.relayed.mockReturnValue(true);
		await expect((sw as unknown as Direct).handshake(l.asLink, true, { join: false, extra: true })).rejects.toThrow();
		expect(l.sent.some((m) => m.t === 'hello')).toBe(false);
		sw.close();
	});
	it('takes the new link at its limit: it is no extra neighbour', async () => {
		const { sw, add } = await viewer();
		sw.forceLimit = 1;
		add('p');
		const l = fakeLink('p', 'new');
		Object.assign(l.link, { ready: async () => {}, wait: async () => { throw new Error('stop'); } });
		await (sw as unknown as Direct).handshake(l.asLink, false, { join: false, extra: true }).catch(() => {});
		expect(l.sent.some((m) => m.t === 'full')).toBe(false);
		sw.close();
	});
});

describe('Swarm: timers', () => {
	it('gives the other end 3 s to say hello once the channel is open', async () => {
		const { sw } = await viewer();
		const inside = sw as unknown as { handshake(link: Link, dialled: boolean, about: { join: boolean; extra: boolean }): Promise<Neighbour> };
		const l = fakeLink('x'), wait = vi.fn(async (_ms: number) => { throw new Error('no hello'); });
		Object.assign(l.link, { wait });
		await expect(inside.handshake(l.asLink, true, { join: false, extra: false })).rejects.toThrow();
		expect(wait.mock.calls[0][0]).toBe(3000);
		sw.close();
	});
	it('rests a peer that was full, or was let go, for 10 s', async () => {
		const { sw } = await viewer();
		const inside = sw as unknown as { rest(id: string): void; resting(id: string): boolean };
		inside.rest('p');
		vi.advanceTimersByTime(9900);
		expect(inside.resting('p')).toBe(true);
		vi.advanceTimersByTime(200);
		expect(inside.resting('p')).toBe(false);
		sw.close();
	});
	it('turns away a peer it let go, but not one that was full when it dialled: the two would refuse each other in turn for good', async () => {
		const { sw } = await viewer();
		const inside = sw as unknown as { rest(id: string, letGo?: boolean): void; handshake(link: Link, dialled: boolean, about: { join: boolean; extra: boolean }): Promise<Neighbour> };
		const refused = async (id: string, join = false) => {
			const l = fakeLink(id);
			Object.assign(l.link, { ready: async () => {}, wait: async () => { throw new Error('no hello'); } });
			const shook = inside.handshake(l.asLink, false, { join, extra: false }).catch(() => {});
			await vi.advanceTimersByTimeAsync(500);
			await shook;
			return l.sent.some((m) => m.t === 'full');
		};
		inside.rest('was-full');
		inside.rest('let-go', true);
		expect(await refused('was-full')).toBe(false);
		expect(await refused('let-go')).toBe(true);
		// At its limit, by what the offer says: another's way into the film is taken, a further neighbour's dial is not.
		sw.forceLimit = 0;
		expect(await refused('more')).toBe(true);
		expect(await refused('joining', true)).toBe(false);
		sw.close();
	});
});

describe('Swarm: telemetry', () => {
	it('gives each neighbour as its links show it, with every NAT class it has been told, and measures paths when asked', async () => {
		const { sw, add } = await viewer();
		const b = add('b');
		b.link.bytesIn = 1000;
		b.link.bytesOut = 10;
		b.link.path = { local: 'srflx', remote: 'relay', protocol: 'udp', rttMs: 40 };
		const entry = { id: 'c', neighbours: [], share: 0.3, nat: 'symmetric', capacity: 0, spare: false, saturated: false, want: false, hops: 1, at: Date.now() };
		(sw as unknown as { overlay: { merge(e: unknown[], f: unknown[]): void } }).overlay.merge([entry], []);
		const t = sw.telemetry(true);
		expect(t.links).toEqual([{ peer: 'b', lanes: 1, bytesIn: 1000, bytesOut: 10, path: { local: 'srflx', remote: 'relay', protocol: 'udp', rttMs: 40 } }]);
		expect(t.nats).toEqual({ b: 'cone', c: 'symmetric' });
		expect(b.link.measure).toHaveBeenCalledTimes(1);
		sw.telemetry();
		expect(b.link.measure).toHaveBeenCalledTimes(1);
		sw.close();
	});
});

describe('Swarm: telemetry buffers', () => {
	it('gives a neighbour’s gapless seconds from where it plays (this playhead shifted by their lags), and its own', async () => {
		const { sw, add } = await viewer(); // 8 pieces over 80 s, no index: piece i holds seconds 10i to 10i + 10
		const b = add('b', { have: [1, 2, 4] });
		Object.assign(b.link, { ip: 'v4+v6' });
		sw.roster([{ id: 'me', lag: 0 }, { id: 'b', lag: 10 }]);
		sw.playhead(25, false); // b plays at 15: pieces 1 and 2 held, 3 missing
		const t = sw.telemetry();
		expect(t.links[0]).toMatchObject({ peer: 'b', ip: 'v4+v6', buffer: 15 });
		expect(t.buffer).toBe(0); // this peer has nothing at 25
		sw.close();
	});
});

describe('Swarm: telemetry cards', () => {
	const card = (id: string, at: number, links: Partial<CardLink>[]): Card =>
		({ id, at, links: links.map((l) => ({ peer: 'x', relayed: false, down: 0, up: 0, lanes: 1, ...l })) });
	/** The ids of the cards in the cards messages sent, each checked as a receiver would. */
	const cardsSent = (sent: { t: string }[]) => sent.filter((m) => m.t === 'cards').flatMap((m) => {
		const got = message(JSON.parse(JSON.stringify(m)));
		return got.t === 'cards' ? got.cards.map((c) => c.id) : [];
	});
	async function gossip() {
		const { sw, add } = await viewer();
		sw.self = { me: 'me', member: () => true, about: () => ({ mapping: 'stable', ip: 'v4' }) };
		const b = add('b', { cards: true }), d = add('d', { cards: true }), e = add('e');
		b.link.onjson({ t: 'cards', cards: [card('c', Date.now(), [{ peer: 'b' }])] });
		vi.advanceTimersByTime(5000);
		return { sw, add, b, d, e };
	}
	it('passes a far peer’s card on, not back where it came from, and only to neighbours that take cards', async () => {
		const { sw, b, d, e } = await gossip();
		expect(sw.telemetry().cards.map((c) => c.id)).toEqual(['c']);
		expect(cardsSent(d.sent).sort()).toEqual(['c', 'me']);
		expect(cardsSent(b.sent)).toEqual(['me']);
		expect(e.sent.filter((m) => m.t === 'cards')).toEqual([]);
		sw.close();
	});
	it('sends a new neighbour that takes cards every card at once', async () => {
		const { sw, add } = await gossip();
		const f = add('f', { cards: true });
		expect(cardsSent(f.sent).sort()).toEqual(['c', 'me']);
		sw.close();
	});
});

describe('Swarm: brought relays', () => {
	it('tells the overlay whether the room has a relay, so symmetric pairs are dialled last instead of never', async () => {
		const { sw } = await viewer();
		const inside = sw as unknown as { next(): string | undefined; overlay: { candidates(...a: unknown[]): string[] } };
		const candidates = vi.spyOn(inside.overlay, 'candidates');
		const roster = [{ id: 'b', lag: 0 }, { id: 'me', lag: 0 }];
		sw.roster(roster, null);
		inside.next();
		sw.roster(roster, null, true);
		inside.next();
		expect(candidates.mock.calls.map((c) => (c[2] as { relay?: boolean }).relay)).toEqual([false, true]);
		sw.close();
	});
});

describe('Swarm: a source that comes back', () => {
	type Dialling = { dial(remote: string, join: boolean): Promise<Neighbour>; overlay: { merge(e: unknown[], f: unknown[]): void; failed(a: string, b: string): boolean } };
	it('dials the source through Convex while it is online and not a neighbour, with other neighbours, 2 s doubling to 10 s', async () => {
		const { sw, add } = await viewer();
		const inside = sw as unknown as Dialling;
		const src = add('src', { source: true });
		add('b');
		// What pex would have told: the source's neighbours are me and b (stale: a route to it through b); b's, now, me.
		const entry = (id: string, neighbours: string[], share: number) => ({ id, neighbours, share, nat: 'cone', capacity: 1e6, spare: false, saturated: false, want: false, hops: 0, at: Date.now() });
		inside.overlay.merge([entry('src', ['me', 'b'], 1), entry('b', ['me'], 0)], []);
		sw.roster([{ id: 'src', lag: 0 }, { id: 'b', lag: 0 }, { id: 'me', lag: 0 }], 'src');
		sw.playhead(0, false);
		const at: number[] = [];
		const dial = vi.spyOn(inside, 'dial').mockImplementation(async (remote: string, join: boolean) => {
			if (remote === 'src' && join) at.push(performance.now());
			throw new Error('no answer');
		});
		const t0 = performance.now();
		src.link.close(); // its network dropped, or it reloaded
		await vi.advanceTimersByTimeAsync(100_000);
		expect(at[0] - t0).toBeLessThanOrEqual(1000);
		const gaps = at.slice(1).map((t, k) => t - at[k]);
		expect(gaps.slice(0, 6).map((g) => Math.ceil(g / 1000) * 1000)).toEqual([2000, 4000, 8000, 10_000, 10_000, 10_000]);
		expect(inside.overlay.failed('me', 'src')).toBe(false); // no Convex dial says the pair can't connect
		const before = at.length;
		sw.roster([{ id: 'b', lag: 0 }, { id: 'me', lag: 0 }], 'src'); // gone from the room: not dialled
		await vi.advanceTimersByTimeAsync(60_000);
		expect(at.length).toBe(before);
		dial.mockRestore();
		sw.close();
	});
	it('once it is a neighbour again, dials it 2 s after the next loss', async () => {
		const { sw, add } = await viewer();
		const inside = sw as unknown as Dialling;
		add('b');
		sw.roster([{ id: 'src', lag: 0 }, { id: 'b', lag: 0 }, { id: 'me', lag: 0 }], 'src');
		const at: number[] = [];
		const dial = vi.spyOn(inside, 'dial').mockImplementation(async (remote: string, join: boolean) => {
			if (remote === 'src' && join) at.push(performance.now());
			throw new Error('no answer');
		});
		await vi.advanceTimersByTimeAsync(40_000); // it failed for a while: the backoff is long
		const src = add('src', { source: true });
		await vi.advanceTimersByTimeAsync(5000);
		const before = at.length, t0 = performance.now();
		src.link.close();
		await vi.advanceTimersByTimeAsync(4000);
		expect(at.length).toBe(before + 2); // at once, then 2 s later
		expect(at[before] - t0).toBeLessThanOrEqual(1000);
		dial.mockRestore();
		sw.close();
	});
	it('a lone viewer whose only neighbour, the source, failed in transfer is told it is isolated and dials the source back within 1 s, then 2 s doubling to 10 s', async () => {
		const { sw, add } = await viewer();
		const inside = sw as unknown as Dialling;
		const src = add('src', { source: true });
		sw.roster([{ id: 'src', lag: 0 }, { id: 'me', lag: 0 }], 'src');
		sw.playhead(0, false);
		await vi.advanceTimersByTimeAsync(5000);
		const isolated = vi.fn();
		sw.onisolated = isolated;
		const at: number[] = [];
		const dial = vi.spyOn(inside, 'dial').mockImplementation(async (remote: string, join: boolean) => {
			if (remote === 'src' && join) at.push(performance.now());
			throw new Error('no answer');
		});
		const t0 = performance.now();
		src.link.fail(); // its first lane stopped accepting film data: the link failed in transfer
		expect(isolated).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(at[0] - t0).toBeLessThanOrEqual(1000);
		const gaps = at.slice(1).map((t, k) => t - at[k]);
		expect(gaps.slice(0, 4).map((g) => Math.ceil(g / 1000) * 1000)).toEqual([2000, 4000, 8000, 10_000]);
		expect(inside.overlay.failed('me', 'src')).toBe(false); // a transfer failure isn't a pair that can't connect
		dial.mockRestore();
		sw.close();
	});
	it('leaves the source be while a neighbour says it is one of its own', async () => {
		const { sw, add } = await viewer();
		const inside = sw as unknown as Dialling;
		add('b');
		inside.overlay.merge([{ id: 'b', neighbours: ['me', 'src'], share: 0, nat: 'cone', capacity: 0, spare: false, saturated: false, want: false, hops: 0, at: Date.now() }], []);
		sw.roster([{ id: 'src', lag: 0 }, { id: 'b', lag: 0 }, { id: 'me', lag: 0 }], 'src');
		const dial = vi.spyOn(inside, 'dial').mockRejectedValue(new Error('no answer'));
		await vi.advanceTimersByTimeAsync(10_000);
		expect(dial.mock.calls.filter(([r, v]) => r === 'src' && v === true)).toEqual([]);
		sw.close();
	});
	it('a complete viewer leaves the source be', async () => {
		const { sw, add } = await viewer();
		add('b');
		sw.roster([{ id: 'src', lag: 0 }, { id: 'b', lag: 0 }, { id: 'me', lag: 0 }], 'src');
		vi.spyOn(sw, 'complete').mockReturnValue(true);
		const dial = vi.spyOn(sw as unknown as Dialling, 'dial').mockRejectedValue(new Error('no answer'));
		await vi.advanceTimersByTimeAsync(10_000);
		expect(dial.mock.calls.filter(([r, v]) => r === 'src' && v === true)).toEqual([]);
		sw.close();
	});
});

describe('Swarm: saturated', () => {
	type Fake = ReturnType<typeof fakeLink>['link'] & { blocked: boolean };
	/** Two links, sending for 2 s in the states given (`stalled`: nothing sent for longer than FLOWING_MS); the verdict. */
	async function verdict(states: { blocked: boolean; stalled?: boolean; sending?: boolean }[]) {
		const { sw, add } = await viewer();
		const links = states.map((_, k) => add(`p${k}`).link as Fake);
		for (const l of links) (sw as unknown as { links: Map<string, unknown> }).links.set(l.id, l);
		for (let t = 0; t < 2400; t += 200) {
			states.forEach((s, k) => Object.assign(links[k], { blocked: s.blocked, sending: s.sending === false ? null : '1:0:0', lastSent: s.stalled ? -1e9 : performance.now() }));
			vi.advanceTimersByTime(200);
		}
		const saturated = (sw as unknown as { saturated: boolean }).saturated;
		sw.close();
		return saturated;
	}
	it('is every link sending, and not stalled, waiting for its queue to drain', async () => {
		expect(await verdict([{ blocked: true }, { blocked: true }])).toBe(true);
		expect(await verdict([{ blocked: true }, { blocked: false }])).toBe(false); // one sends freely: the uplink isn't full
		expect(await verdict([{ blocked: true }, { blocked: false, stalled: true }])).toBe(true); // a stalled one doesn't count
		expect(await verdict([{ blocked: true }, { blocked: false, sending: false }])).toBe(true); // nor one with nothing to send
		expect(await verdict([{ blocked: false }, { blocked: false }])).toBe(false);
	});
});

describe('Swarm: forwarding capacity', () => {
	it('is its upload over the last 2 s while saturated; while not, at least what it sends, flagged min: in its hello, its own entry, and every second to each neighbour', async () => {
		const { sw, add } = await viewer();
		const a = add('a'), b = add('b'), links = [a.link, b.link] as (typeof a.link & { blocked: boolean })[];
		for (const l of links) (sw as unknown as { links: Map<string, unknown> }).links.set(l.id, l);
		const inside = sw as unknown as { hello(remote: string): Hello; overlay: { get(id: string): { capacity: number; min?: true } | undefined } };
		/** `ms` of sending `rate` B/s over the two links, waiting for room (`blocked`) or not. */
		const send = (ms: number, rate: number, blocked: boolean) => {
			for (let t = 0; t < ms; t += 200) {
				for (const l of links) Object.assign(l, { blocked, sending: '1:0:0', lastSent: performance.now(), bytesOut: l.bytesOut + rate * 0.1 });
				vi.advanceTimersByTime(200);
			}
		};
		const last = () => a.sent.filter((m) => m.t === 'rate').at(-1) as unknown as { capacity: number; min?: true };
		send(1000, 200_000, false);
		expect(last()).toMatchObject({ min: true }); // nobody has seen it saturated
		send(3000, 500_000, true);
		expect(last().capacity).toBeCloseTo(500_000, -4);
		expect(last().min).toBeUndefined();
		expect([inside.hello('c').capacity, inside.hello('c').min]).toEqual([last().capacity, undefined]);
		expect(inside.overlay.get('me')?.capacity).toBe(last().capacity);
		send(3000, 250_000, false); // asked less: what it can is still what it was seen to send
		expect(last().capacity).toBeCloseTo(500_000, -4);
		expect(last().min).toBeUndefined();
		send(3000, 1_000_000, false); // more than that, not saturated: a lower bound
		expect(last().capacity).toBeCloseTo(1_000_000, -4);
		expect(last().min).toBe(true);
		expect(inside.overlay.get('me')?.min).toBe(true);
		sw.close();
	});
	it('says, while buffering to start, what it has received over the last 2 s, once it has been 2 s at it', async () => {
		const { sw, add } = await viewer();
		sw.playhead(0, true);
		const a = add('a', { source: true });
		const rx = () => (a.sent.filter((m) => m.t === 'rate').at(-1) as unknown as { rx?: number } | undefined)?.rx;
		await vi.advanceTimersByTimeAsync(1100);
		expect(rx()).toBeUndefined();
		await vi.advanceTimersByTimeAsync(400);
		for (const f of frames(0, 0)) a.link.onbinary(f); // a block, at 1.5 s
		await vi.advanceTimersByTimeAsync(1600);
		expect(rx()).toBeCloseTo(BLOCK / 2, -2); // over the 2 s to 3 s
		sw.playhead(0, false);
		await vi.advanceTimersByTimeAsync(1000);
		expect(rx()).toBeUndefined(); // playing: no floor
		sw.close();
	});
	it('takes a neighbour’s capacity, flag and what it receives from its rate message', async () => {
		const { sw, add } = await viewer();
		const a = add('a', { capacity: 1000 });
		a.link.onjson({ t: 'rate', capacity: 160_000, min: true, rx: 90_000 });
		expect([a.n.info.capacity, a.n.info.min, a.n.rx()]).toEqual([160_000, true, 90_000]);
		a.link.onjson({ t: 'rate', capacity: 170_000 });
		expect([a.n.info.capacity, a.n.info.min, a.n.rx()]).toEqual([170_000, undefined, null]);
		sw.close();
	});
});

describe('Swarm: a saturated uplink shared by forwarding capacity', () => {
	/** The source, its uplink saturated at 800 kB/s or not, with `big` (forwards 8 MB/s) and `small` (160 kB/s) each asking
	 * every block at `p`: the neighbour each frame went to, in order. */
	async function share(saturated: boolean, p = 2, o: { rx?: number; off?: boolean } = {}) {
		const { sw, add } = await source();
		const inside = sw as unknown as { saturated: boolean; forward: object; measure(): void };
		Object.assign(inside, { saturated, forward: { c: 800_000, min: false, seen: 800_000 }, measure: () => {} });
		sw.split.off = o.off ?? false;
		const big = add('big'), small = add('small'), order: string[] = [];
		big.n.info.capacity = 8e6;
		small.n.info.capacity = 160_000;
		if (o.rx !== undefined) small.link.onjson({ t: 'rate', capacity: 160_000, rx: o.rx });
		for (const [name, l] of [['big', big], ['small', small]] as const) l.link.sendFrame.mockImplementation(() => { order.push(name); });
		for (let i = 0; i < 8; i++) for (let b = 0; b < 4; b++) for (const l of [big, small]) l.link.onjson({ t: 'req', r: VIDEO, i, b, p });
		await vi.waitFor(() => expect(order.filter((x) => x === 'big').length).toBe(256));
		const before = order.slice(0, order.lastIndexOf('big')).filter((x) => x === 'small').length; // small's frames while big had some to send
		sw.close();
		return before;
	}
	it('gives each neighbour wanting start blocks frames in proportion to its target: here 50 to 1', async () => {
		expect(await share(true)).toBeLessThanOrEqual(256 / 50 + 2);
		expect(await share(true, 3)).toBeLessThanOrEqual(256 / 50 + 2); // extra critical ones too
	});
	it('shares nothing while the uplink isn’t saturated, nor below critical, nor while off: each gets what it asks', async () => {
		expect(await share(false)).toBeGreaterThan(100);
		expect(await share(true, 1)).toBeGreaterThan(100);
		expect(await share(true, 2, { off: true })).toBeGreaterThan(100);
		const { sw } = await source();
		expect(sw.split.off).toBe(true); // it ships off
		sw.close();
	});
	it('gives one receiving under an even share in all at least that (I1)', async () => {
		const starved = await share(true, 2, { rx: 100_000 }); // under 800 kB/s / 2
		expect(starved).toBeGreaterThan(256 * 0.7); // block by block, the fresher first: the second copy of each to one of them
	});
});

describe('Swarm: pex at 40 neighbours', () => {
	it('sends only pex its receivers take: at most 32 neighbours an entry, 64 peers a message', async () => {
		const { sw, add } = await viewer();
		const all = Array.from({ length: 40 }, (_, k) => add(`p${k}`));
		(sw as unknown as { overlay: { merge(e: unknown[], f: unknown[]): void } }).overlay.merge(Array.from({ length: 80 }, (_, k) => (
			{ id: `far${k}`, neighbours: ['p0'], share: 0, nat: 'cone', capacity: 0, spare: false, saturated: false, want: false, hops: 0, at: Date.now() })), []);
		vi.advanceTimersByTime(5000); // a peer exchange
		const late = add('late'); // and a full digest to a new neighbour
		vi.advanceTimersByTime(250);
		for (const { sent } of [...all, late]) {
			const pex = sent.filter((m) => m.t === 'pex');
			expect(pex.length).toBeGreaterThan(0);
			for (const m of pex) expect(() => message(JSON.parse(JSON.stringify(m)))).not.toThrow();
		}
		const told = late.sent.filter((m) => m.t === 'pex').flatMap((m) => (m as unknown as { peers: { id: string }[] }).peers.map((p) => p.id));
		expect(told).toEqual(expect.arrayContaining(['me', 'far0', 'far79']));
		sw.close();
	});
});

describe('Swarm: departed peers', () => {
	it('forgets a peer that left the room, and one not heard of for 60 s: no route goes through either', async () => {
		const { sw, add } = await viewer();
		const overlay = (sw as unknown as { overlay: { merge(e: unknown[], f: unknown[]): void; route(to: string, neighbours: Set<string>): string | null } }).overlay;
		const inside = { overlay, hop: (to: string) => overlay.route(to, new Set(['b'])) };
		add('b');
		const entry = (id: string, neighbours: string[]) => ({ id, neighbours, share: 0, nat: 'cone', capacity: 0, spare: false, saturated: false, want: false, hops: 0, at: Date.now() });
		inside.overlay.merge([entry('src', ['me', 'b']), entry('far', ['b'])], []);
		expect([inside.hop('src'), inside.hop('far')]).toEqual(['b', 'b']);
		sw.roster([{ id: 'b', lag: 0 }, { id: 'me', lag: 0 }, { id: 'far', lag: 0 }]);
		expect([inside.hop('src'), inside.hop('far')]).toEqual([null, 'b']);
		const t0 = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(t0 + 65_000); // the overlay's clock
		vi.advanceTimersByTime(5000); // a peer exchange, 65 s after far's entry stopped coming
		expect(inside.hop('far')).toBeNull();
		clock.mockRestore();
		sw.close();
	});
});

describe('Swarm: the later order', () => {
	it('is kept while where it starts and the windows stay, and rebuilt at most once a second as what neighbours have changes', async () => {
		const { sw, add } = await viewer();
		const b = add('b', { have: [5, 6, 7] });
		type Later = { later(n: number, at: number, soon: number, reach: number, hs: unknown[], now: number): number[]; holders(u: boolean): unknown[] };
		const inside = sw as unknown as Later, hs = inside.holders(false);
		const first = inside.later(8, 0, 4, 8, hs, 0);
		expect(first).toEqual([5, 6, 7]); // past the soon window, and held by someone
		expect(inside.later(8, 0, 4, 8, hs, 10)).toBe(first);
		b.link.onjson({ t: 'have', pieces: [[VIDEO, 4]] });
		expect(inside.later(8, 0, 4, 8, inside.holders(false), 500)).toBe(first); // changed, but built under a second ago
		expect(inside.later(8, 0, 4, 8, inside.holders(false), 1000)).toEqual([4, 5, 6, 7]);
		expect(inside.later(8, 1, 4, 8, inside.holders(false), 1001)).toEqual([5, 6, 7]); // the playhead moved: at once
		sw.close();
	});
});

describe('Swarm: a film whose bytes aren’t where the average bitrate puts them', () => {
	it('asks the reads at the real position after a jump as extra critical, not those behind it at the estimate', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(40, false); // a seek: piece 4 at the average bitrate; the video's bytes are really at 6
		void sw.read(VIDEO, 6 * PIECE, 6 * PIECE + 10, true).catch(() => {});
		void sw.read(VIDEO, 4 * PIECE, 4 * PIECE + 10, false).catch(() => {});
		vi.advanceTimersByTime(200);
		const extraCritical = (i: number) => src.sent.some((m) => (m.t === 'req' || m.t === 'up') && m.r === VIDEO && m.i === i && m.p === 3);
		expect(extraCritical(6)).toBe(true);
		expect(extraCritical(4)).toBe(false);
		sw.close();
	});
	it('asks a starved video’s reads as extra critical', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		Object.assign(src.n.lanes[0], { rate: 64 * BLOCK, first: -1e9 });
		sw.playhead(10, false);
		void sw.read(VIDEO, 1 * PIECE, 1 * PIECE + 10, true).catch(() => {});
		void sw.read(VIDEO, 5 * PIECE, 5 * PIECE + 10, false).catch(() => {}); // read ahead
		vi.advanceTimersByTime(200);
		const extraCritical = (i: number) => src.sent.some((m) => (m.t === 'req' || m.t === 'up') && m.r === VIDEO && m.i === i && m.p === 3);
		expect(extraCritical(5)).toBe(false);
		sw.playhead(10.1, false, true);
		void sw.read(VIDEO, 5 * PIECE, 5 * PIECE + 10, false).catch(() => {});
		vi.advanceTimersByTime(200);
		expect(extraCritical(5)).toBe(true);
		sw.close();
	});
	it('counts what it holds from the anchored head', async () => {
		const { sw } = await viewer(); // 0.1 MiB a second
		const store = (sw as unknown as { store: { put(k: string, b: Uint8Array): void } }).store;
		for (const i of [6, 7]) store.put(`${VIDEO}:${i}`, new Uint8Array(PIECE));
		sw.playhead(40, true);
		expect(sw.covers(40, 20)).toBe(false); // the estimate: pieces 4 to 6
		void sw.read(VIDEO, 6 * PIECE, 6 * PIECE + 10, true).catch(() => {});
		expect(sw.covers(40, 20)).toBe(true);
		sw.close();
	});
});

describe('Swarm: what it holds of the film', () => {
	it('is the pieces the next seconds take where the film’s index puts them, when it has one within the film', async () => {
		const { sw } = await viewer();
		const store = (sw as unknown as { store: { put(k: string, b: Uint8Array): void } }).store;
		sw.index(VBR); // 20 s from 40 s are 1 MiB to 4.5 MiB; from 0 s, 0 to 0.5 MiB
		for (const i of [0, 1, 2, 3]) store.put(`${VIDEO}:${i}`, new Uint8Array(PIECE));
		expect(sw.covers(0, 20)).toBe(true);
		expect(sw.covers(40, 20)).toBe(false);
		store.put(`${VIDEO}:4`, new Uint8Array(PIECE));
		expect(sw.covers(40, 20)).toBe(true);
		sw.index([[0, 0], [40, SIZE]]); // past the film's end: not this film's, so the average bitrate (4 to 6 MiB)
		expect(sw.covers(40, 20)).toBe(false);
		sw.close();
	});
	it('waits, with the film’s index, until each piece comes before the playhead needs it, not the film spread evenly', async () => {
		const { sw, add } = await viewer();
		(sw as unknown as { loaded: boolean }).loaded = true;
		const src = add('source', { source: true });
		src.n.rate = () => PIECE / 8; // 8 s a piece
		// Nothing held: spread evenly, 64 s of fetching over 80 s of film is no wait.
		expect(sw.wait(0, SECONDS, 1)).toBe(0);
		// The first 40 s are in piece 0, then 7 pieces in 40 s: piece 0 comes at 8 s, needed at once; piece 1 at 16 s,
		// needed at 40 s; piece 7 at 64 s, needed at 40 + 6 × 40/7 s.
		sw.index(VBR);
		expect(sw.wait(0, SECONDS, 1)).toBe(8);
		expect(sw.wait(0, SECONDS, 2)).toBeCloseTo(64 - (40 + 6 * 40 / 7) / 2); // at twice the speed, piece 7 is the latest
		const store = (sw as unknown as { store: { put(k: string, b: Uint8Array): void } }).store;
		store.put(`${VIDEO}:0`, new Uint8Array(PIECE));
		expect(sw.wait(0, SECONDS, 1)).toBe(0);
		expect(sw.wait(0, SECONDS, 2)).toBeCloseTo(56 - (40 + 6 * 40 / 7) / 2);
		sw.close();
	});
	it('takes the film’s index told before the film’s details came', async () => {
		const sw = new Swarm('film-1', 'me', async () => {}, null);
		await sw.ready;
		sw.index(VBR);
		sw.welcome = { sizes: [10, SIZE], video: { type: 'video/mp4' } };
		sw.duration(SECONDS);
		const store = (sw as unknown as { store: { put(k: string, b: Uint8Array): void } }).store;
		store.put(`${VIDEO}:0`, new Uint8Array(PIECE));
		expect(sw.covers(0, 20)).toBe(true);
		sw.close();
	});

	it('gives a picture of the film elsewhere only what is here: the pieces around a keyframe, by the film’s index, and their bytes, asking nobody', async () => {
		const { sw, add } = await viewer();
		const src = add('source', { source: true });
		const store = (sw as unknown as { store: { put(k: string, b: Uint8Array): void } }).store;
		const piece = (i: number) => Uint8Array.from({ length: PIECE }, (_, k) => (i * 31 + k) % 251);
		expect(sw.holdsAt(50)).toBe(false); // no index: nothing says where a keyframe is
		sw.index([[0, 100], [20, PIECE + 5], [40, 2 * PIECE + 5], [60, 5 * PIECE], [70, 6 * PIECE]]);
		for (const i of [1, 2]) store.put(`${VIDEO}:${i}`, piece(i));
		expect(sw.holdsAt(30)).toBe(false); // the entry at 20 s to the one at 60 s: pieces 1 to 5
		expect(sw.holdsAt(10)).toBe(false); // from the film's first entry: piece 0 too
		store.put(`${VIDEO}:0`, piece(0));
		expect(sw.holdsAt(10)).toBe(true); // to the entry at 40 s: pieces 0 to 2
		expect(sw.holdsAt(20.2)).toBe(false); // an entry within half a second: from the one before it, to 60 s
		expect(sw.holdsAt(30)).toBe(false);
		const sent = src.sent.length, pending = (sw as unknown as { pending: Map<string, Pending> }).pending.size;
		const bytes = await sw.held(PIECE - 2, 2 * PIECE + 3); // across pieces 0, 1 and 2
		expect(bytes && [...bytes.slice(0, 4)]).toEqual([...piece(0).slice(-2), ...piece(1).slice(0, 2)]);
		expect(bytes && [...bytes.slice(-4)]).toEqual([...piece(1).slice(-1), ...piece(2).slice(0, 3)]);
		expect(bytes?.length).toBe(PIECE + 5);
		expect(await sw.held(2 * PIECE, 3 * PIECE + 1)).toBeNull(); // piece 3 isn't here
		expect(await sw.held(0, SIZE + 1)).toBeNull();
		vi.advanceTimersByTime(200);
		expect(src.sent.length).toBe(sent); // nothing asked for ...
		expect((sw as unknown as { pending: Map<string, Pending> }).pending.size).toBe(pending);
		const head = (sw as unknown as { head: { last: number | null; byte0: number | null } }).head;
		expect([head.last, head.byte0]).toEqual([null, null]); // ... and the head has seen no read
		sw.close();
		const file = new File([piece(0), piece(1)], 'a.mp4', { type: 'video/mp4' });
		const source = new Swarm('film-1', 'src', async () => {}, { meta: new Uint8Array(10), file });
		await source.ready;
		expect(source.holdsAt(50)).toBe(true);
		expect([...(await source.held(PIECE - 1, PIECE + 1))!]).toEqual([piece(0)[PIECE - 1], piece(1)[0]]);
		source.close();
	});

	it('is the pieces the next seconds take at the film’s average bitrate, all of them on the source', async () => {
		const { sw } = await viewer(); // 0.1 MiB a second: 20 s from 20 s is pieces 2 to 4
		const store = (sw as unknown as { store: { put(k: string, b: Uint8Array): void } }).store;
		for (const i of [2, 3]) store.put(`${VIDEO}:${i}`, new Uint8Array(PIECE));
		expect(sw.covers(20, 20)).toBe(false);
		store.put(`${VIDEO}:4`, new Uint8Array(PIECE));
		expect(sw.covers(20, 20)).toBe(true);
		expect(sw.covers(10, 20)).toBe(false);
		sw.close();
		const source = new Swarm('film-1', 'src', async () => {}, { meta: new Uint8Array(10), file: new File([new Uint8Array(SIZE)], 'a.mp4', { type: 'video/mp4' }) });
		expect(source.covers(0, 20)).toBe(true);
		source.close();
	});
});

describe('Swarm: leaving complete neighbours', () => {
	it('tells the one it leaves its own entry, whole, before the link closes', async () => {
		const { sw, add } = await viewer();
		const all = [0, 1, 2, 3, 4, 5, 6, 7];
		const a = add('a', { source: true }), b = add('b', { have: all });
		const inside = sw as unknown as { complete: () => boolean; leaveSeeds: () => void; progress: () => number;
			overlay: { merge(e: { id: string; share: number; at: number; hops: number; neighbours: string[]; nat: string; capacity: number; spare: boolean }[], f: never[]): void } };
		inside.complete = () => true;
		inside.progress = () => 1;
		const entry = (id: string, neighbours: string[]) => ({ id, share: 1, at: Date.now(), hops: 0, neighbours, nat: 'cone', capacity: 0, spare: false });
		inside.overlay.merge([entry('a', ['me', 'b']), entry('b', ['me', 'a'])], []);
		const before = new Map([a, b].map((n) => [n, n.sent.length]));
		const since = (n: typeof a) => n.sent.slice(before.get(n)).filter((m) => m.t === 'pex');
		inside.leaveSeeds();
		const left = [a, b].find((n) => since(n).length)!;
		expect(left).toBeDefined();
		expect((since(left)[0] as unknown as { peers: unknown[] }).peers).toEqual([expect.objectContaining({ id: 'me', share: 1 })]);
		expect(left.link.closed).toBe(false);
		inside.leaveSeeds(); // a second later: not again
		expect(since(left)).toHaveLength(1);
		vi.advanceTimersByTime(1000);
		expect(left.link.closed).toBe(true);
		sw.close();
	});
});
