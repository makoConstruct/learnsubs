import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STALE_MS } from '../../../../convex/cowatchRules';
import { PACKED } from '../protocol';
import { Link } from '../transport';
import { Channel, FakePc, type Wire } from '../testing/fake-rtc';
import type { Signal } from '../webrtc';
import { repair, surplus, type Graph } from './graph';
import { MEND_MS, ROOM_CHANNEL, RoomLinks, type RoomLinksHost } from './links';
import { compareKeys, RoomState } from './state';
import { newKeys, Packer, roomHash, sign, type Body, type Key, type Rec, type Sync } from './wire';

const AT = 1_790_000_000_000, TICK = 15_000, DOOR = 300_000, JITTER = 30_000, BAN = 600_000;
const KINDS = ['chat', 'status', 'look', 'film', 'playback', 'grant', 'signal', 'sync'];
const FILM_ID = 'film-id-long-enough-for-a-film';

/** Signing and verifying take real time, in a thread pool, under fake timers: what `settle` waits for. */
let crypting = 0;
async function settle() {
	for (let quiet = 0; quiet < 5;) {
		await new Promise((r) => setImmediate(r));
		quiet = crypting ? 0 : quiet + 1;
	}
}
async function pass(ms: number, by = 1000) {
	for (let t = 0; t < ms; t += by) {
		await vi.advanceTimersByTimeAsync(Math.min(by, ms - t));
		await settle();
	}
}

const STATUS = { kind: 'status', lag: 0, joining: false, unreachable: false, relay: false, leaving: false } as const;

/** A neighbour written by hand, that says whatever a test wants, on its own Packer. */
type Stranger = { key: Key; signer: CryptoKey; dc: Channel; packer: Packer; heard: (Rec | Sync | null)[]; seq: number;
	rec(body: Body, at?: number, seq?: number): Promise<Rec>; send(m: Rec | Sync): void; raw(b: Uint8Array | string): void };

class Net implements Wire {
	frames: { from: Key; to: Key; kind: string; size: number }[] = [];
	frame(from: Key, to: Key, data: Uint8Array) { this.frames.push({ from, to, kind: KINDS[(data[0] & 0x7f) - 1] ?? 'junk', size: data.length }); }
	dials: { from: Key; to: Key; role: string; relay: boolean }[] = [];
	convex: { from: Key; to: Key }[] = [];
	film = new Set<string>(); // pairs with a film link between them
	carried: { from: Key; to: Key }[] = []; // room signals that went over one
	blocked = new Set<string>(); // pairs whose channel never opens
	gathering = false; // candidates are never all gathered
	described: { from: Key; k: string; whole?: true }[] = []; // offers, answers and candidates sent
	pcs = new Map<string, FakePc>();
	nodes = new Map<Key, Node>();
	listeners = new Map<Key, (r: Rec) => void>();
	root!: Awaited<ReturnType<typeof newKeys>>;
	room!: Uint8Array;
	door: Key[] = [];

	async setUp() {
		this.root = await newKeys();
		this.room = await roomHash('token');
	}
	join(offerer: FakePc) {
		const answerer = this.pcs.get(`answerer ${offerer.id}`), dc = offerer.dc!;
		if (!answerer || [offerer.me, offerer.remote].sort().join() === [...this.blocked].find((b) => b === [offerer.me, offerer.remote].sort().join())) return;
		const end = new Channel(dc.label, answerer.me, answerer.remote, this);
		end.other = dc; dc.other = end;
		answerer.dc = end;
		end.readyState = dc.readyState = 'open';
		answerer.ondatachannel?.({ channel: end });
		dc.onopen?.(new Event('open'));
	}
	block(a: Key, b: Key) { this.blocked.add([a, b].sort().join()); }
	sent(kind: string) { return this.frames.filter((f) => f.kind === kind); }

	async node(pair: Awaited<ReturnType<typeof newKeys>>) {
		const seqs: Record<string, number> = {}, net = this, me = pair.key;
		const state = new RoomState({ root: this.root.key, me, now: () => Date.now() });
		const host: RoomLinksHost = {
			me, room: this.room, state, signer: pair.pair.privateKey, now: () => Date.now(),
			next: (kind) => seqs[kind] = (seqs[kind] ?? 0) + 1,
			async make(remote, id, role, send, relay) {
				net.dials.push({ from: me, to: remote, role, relay });
				const pc = new FakePc(net, me, remote, id);
				net.pcs.set(`${role} ${id}`, pc);
				const sent: typeof send = (s) => {
					if (s.k === 'offer' || s.k === 'answer' || s.k === 'ice') net.described.push({ from: me, k: s.k, ...('whole' in s && s.whole && { whole: s.whole }) });
					return send(s);
				};
				return new Link(remote, id, pc as unknown as RTCPeerConnection, role, sent, () => {}, relay, ROOM_CHANNEL);
			},
			async convexSignal(to, r) {
				net.convex.push({ from: me, to });
				await Promise.resolve();
				net.listeners.get(to)?.(r);
				net.nodes.get(to)?.links.onConvexSignal(me, r);
			},
			carry(to, r) {
				if (!net.film.has([me, to].sort().join())) return false;
				net.carried.push({ from: me, to });
				void Promise.resolve().then(() => net.nodes.get(to)?.links.onCarried(me, r));
				return true;
			},
			door: vi.fn(async () => net.door),
			changed: vi.fn(),
			filmSignal: vi.fn(),
			status: () => STATUS
		};
		const n = { key: me, state, host, links: new RoomLinks(host), films: host.filmSignal as ReturnType<typeof vi.fn>, doors: host.door as ReturnType<typeof vi.fn> };
		this.nodes.set(me, n);
		return n;
	}
	/** `n` of them, lowest key first. */
	async peers(n: number) {
		const pairs = (await Promise.all(Array.from({ length: n }, () => newKeys()))).sort((a, b) => compareKeys(a.key, b.key));
		const out: Node[] = [];
		for (const p of pairs) out.push(await this.node(p));
		return out;
	}
	async link(a: Node, b: Node) {
		await a.links.bootstrap([b.key]);
		await settle();
	}
	closeAll() { for (const n of this.nodes.values()) n.links.close(); }

	/** A hand-written neighbour that dials `target` through Convex. */
	async stranger(target: Node, offerSeq = 1, above?: Key): Promise<Stranger> {
		let { pair, key } = await newKeys();
		while (above && compareKeys(key, above) < 0) ({ pair, key } = await newKeys());
		const s = await this.strangerAs(key, pair.privateKey, target, offerSeq);
		await settle();
		return s;
	}
	async strangerAs(key: Key, signer: CryptoKey, target: Node, offerSeq: number): Promise<Stranger> {
		const net = this, id = `stranger${offerSeq}`;
		const pc = new FakePc(this, key, target.key, id), dc = pc.createDataChannel(ROOM_CHANNEL), packer = new Packer(), heard: (Rec | Sync | null)[] = [];
		dc.onmessage = (e) => heard.push(packer.unpack(e.data as ArrayBuffer));
		this.listeners.set(key, () => void pc.setRemoteDescription({ type: 'answer', sdp: 'x' }));
		const s: Stranger = {
			key, signer, dc, packer, heard, seq: 100,
			rec: (body, at = Date.now(), seq = ++s.seq) => sign(net.room, signer, { author: key, seq, at, body }),
			send(m) { dc.send(packer.pack(m)); },
			raw(b) { dc.send(b); }
		};
		const offer = await sign(this.room, signer, { author: key, seq: offerSeq, at: Date.now(), body: signalTo(target.key, { film: ROOM_CHANNEL, link: id, k: 'offer', sdp: 'o' }) });
		target.links.onConvexSignal(key, offer);
		return s;
	}
}
type Node = { key: Key; state: RoomState; host: RoomLinksHost; links: RoomLinks; films: ReturnType<typeof vi.fn>; doors: ReturnType<typeof vi.fn> };

const signalTo = (to: Key, s: Signal): Body => ({ kind: 'signal', to, signal: JSON.stringify(s) });
const texts = (n: Node) => n.state.chat().map((m) => m.text);
const say = (text: string): Body => ({ kind: 'chat', text });
const filmSignal: Signal = { film: FILM_ID, link: 'l1', k: 'cancel' };
const playback = (at: number, pos = 5): Body => ({ kind: 'playback', paused: true, pos, rate: 1, seek: false, start: at });
const seek = (at: number, pos: number): Body => ({ kind: 'playback', paused: true, pos, rate: 1, seek: true, start: at });
const film = (source: Key, id = FILM_ID): Body => ({ kind: 'film', id, title: 'A Film', size: 1000, type: 'video/mp4', fp: 'fingerprint', duration: 60, source, paused: true, pos: 0, rate: 1 });
const open = (s: Stranger) => s.dc.readyState === 'open';
const dialsTo = (net: Net, from: Node, to: Key) => net.dials.filter((d) => d.from === from.key && d.to === to && d.role === 'offerer').length;
/** The controller's grant for `key`. */
const grantFor = (net: Net, key: Key) => sign(net.room, net.root.pair.privateKey, { author: net.root.key, seq: 1, at: Date.now() - 60_000, body: { kind: 'grant', subject: key, on: true } });

let net: Net;
beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
	vi.setSystemTime(AT);
	crypting = 0;
	for (const method of ['sign', 'verify', 'importKey'] as const) {
		const real = crypto.subtle[method] as (...a: unknown[]) => Promise<unknown>;
		vi.spyOn(crypto.subtle, method).mockImplementation(((...a: unknown[]) => {
			crypting++;
			return real.apply(crypto.subtle, a).finally(() => { crypting--; });
		}) as never);
	}
	net = new Net();
	await net.setUp();
});
afterEach(async () => {
	net.closeAll();
	await settle();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('flooding', () => {
	it('a record floods to every peer once, not back the way it came', async () => {
		const [a, b, c, d, e] = await net.peers(5);
		await net.link(a, b); await net.link(b, c); await net.link(c, d); await net.link(d, e); await net.link(e, a);
		net.frames = [];
		await a.links.publish(say('hello'));
		await settle();
		for (const n of [a, b, c, d, e]) expect(texts(n)).toEqual(['hello']);
		const sent = net.sent('chat');
		expect(new Set(sent.map((f) => `${f.from} ${f.to}`)).size).toBe(sent.length); // each way along a link at most once
		expect(sent.filter((f) => f.from === a.key).length).toBe(2);
		for (const n of [b, c, d, e]) expect(sent.filter((f) => f.from === n.key).length).toBe(1); // on all its links but the one it came on, and only for the first copy
	});

	it('a link opening sends snapshot and vector; the other side fills the gap in chat', async () => {
		const [a, b] = await net.peers(2);
		await a.links.publish(say('from a'));
		await a.links.publish({ kind: 'look', name: 'Alice', hue: 10, angle: 90, sat: 0, shift: 0, info: '' });
		await pass(600);
		await a.links.publish(say('from a again'));
		await b.links.publish(say('from b'));
		await settle();
		net.frames = [];
		await net.link(a, b);
		expect(net.sent('sync').length).toBe(2);
		expect(texts(a).sort()).toEqual(['from a', 'from a again', 'from b']);
		expect(texts(b).sort()).toEqual(['from a', 'from a again', 'from b']);
		expect(b.state.records().some((r) => r.body.kind === 'look')).toBe(true);
	});

	it('a second sync on a link gets nothing: it would make this peer send its chat again and again', async () => {
		const [a] = await net.peers(1);
		await a.links.publish(say('once'));
		const s = await net.stranger(a);
		await settle();
		s.send({ kind: 'sync', chat: [] });
		await settle();
		const chats = () => s.heard.filter((m) => m && 'body' in m && m.body.kind === 'chat').length;
		expect(chats()).toBe(1);
		s.send({ kind: 'sync', chat: [] });
		await settle();
		expect(chats()).toBe(1);
	});

	it('a record with a bad signature isn\'t applied or forwarded, and the link stays open', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		const s = await net.stranger(a);
		const good = await s.rec(say('good'));
		net.frames = [];
		s.send({ ...good, sig: new Uint8Array(64).fill(7), body: say('forged') });
		await settle();
		expect(texts(a)).toEqual([]);
		expect(net.sent('chat').filter((f) => f.from === a.key).length).toBe(0);
		expect(open(s)).toBe(true);
		s.send(good); // not poisoned by the forgery with its author and sequence
		await settle();
		expect(texts(a)).toEqual(['good']);
		expect(texts(b)).toEqual(['good']);
	});

	it('malformed bytes are dropped and the link stays open', async () => {
		const [a] = await net.peers(1);
		const s = await net.stranger(a);
		for (const junk of [new Uint8Array(0), new Uint8Array([0]), new Uint8Array([PACKED, 1, 2, 3]), new Uint8Array([0xff, 1, 2]), new Uint8Array([1, 0xff]), new Uint8Array(70_000).fill(0x81)]) s.raw(junk);
		s.raw('not json');
		s.raw(JSON.stringify({ t: 'error', stage: 'transfer' }));
		await settle();
		expect(open(s)).toBe(true);
		expect(a.links.neighbours.has(s.key)).toBe(true);
		s.send(await s.rec(say('still here'))); // the key tables stayed in step
		s.send(await s.rec(say('and again'), Date.now() + 600));
		await settle();
		expect(texts(a)).toEqual(['still here', 'and again']);
	});

	it('a record that doesn\'t pack is that record lost, not the link', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		await expect(a.links.publish(say('x'.repeat(501)))).rejects.toThrow();
		await a.links.publish(say('fine'));
		await settle();
		expect(texts(b)).toEqual(['fine']);
	});

	it('forwards released records on every link, the one that freed them too, and after expire', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		const s = await net.stranger(a);
		s.send(await grantFor(net, s.key));
		const early = Date.now() + 5000;
		s.send(await s.rec(playback(early), early)); // ahead of the clock: held
		await settle();
		net.frames = [];
		await pass(TICK); // nothing but the tick frees it
		const to = net.sent('playback').filter((f) => f.from === a.key).map((f) => f.to).sort();
		expect(to).toEqual([b.key, s.key].sort());
		expect((b.host.changed as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0);
	});

	it('over the limit on a link, the latest per author and kind waits for the window: a neighbour ends where the controller did', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		const s = await net.stranger(a);
		s.send(await grantFor(net, s.key));
		await settle();
		net.frames = [];
		const forwarded = (kind: string) => net.sent(kind).filter((f) => f.from === a.key && f.to === b.key).length;
		for (let i = 0; i < 6; i++) {
			s.send(await s.rec(seek(Date.now(), i * 10)));
			await pass(100);
		}
		expect(forwarded('playback')).toBe(4); // 4 in a second; what's between them may go
		await pass(1000);
		expect(forwarded('playback')).toBe(5);
		for (const n of [a, b]) expect(n.state.view().pos).toBe(50);
		await pass(5000);
		expect(forwarded('playback')).toBe(5);

		const at = Date.now();
		s.send(await s.rec(film(s.key), at));
		s.send(await s.rec(film(s.key, `${FILM_ID}-two`), at + 1));
		await settle();
		expect(forwarded('film')).toBe(1);
		await pass(1000);
		for (const n of [a, b]) expect(n.state.view().film?.id).toBe(`${FILM_ID}-two`);
	});

	// Arrow keys five times, or a drag, then play: the play doesn't take the last seek's place.
	it('a seek waiting over the limit isn\'t replaced by the play after it: a neighbour ends on the last seek', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		const s = await net.stranger(a);
		s.send(await grantFor(net, s.key));
		await settle();
		const at = Date.now() - 500;
		for (let i = 0; i < 5; i++) s.send(await s.rec(seek(at + i, 10 * (i + 1)), at + i));
		s.send(await s.rec({ kind: 'playback', paused: false, pos: 50, rate: 1, seek: false, start: at + 10 }, at + 10));
		await settle();
		await pass(2000);
		for (const n of [a, b]) expect(n.state.view()).toMatchObject({ epoch: at + 4, ctrlTs: at + 10, paused: false });
	});

	it('an older record over the limit doesn\'t replace a later one waiting; nothing waits once the link has ended', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		const s = await net.stranger(a);
		s.send(await grantFor(net, s.key));
		await settle();
		const at = Date.now() - 500;
		for (let i = 0; i < 5; i++) s.send(await s.rec(seek(at + i, i), at + i));
		s.send(await s.rec(seek(at + 100, 70), at + 100));
		s.send(await s.rec(seek(at + 50, 60), at + 50));
		await settle();
		await pass(1000);
		for (const n of [a, b]) expect(n.state.view().pos).toBe(70);

		await pass(1100);
		for (let i = 0; i < 5; i++) s.send(await s.rec(seek(Date.now() + i, 80 + i), Date.now() + i));
		await settle();
		s.dc.close();
		await settle();
		await pass(2000);
		expect(a.state.view().pos).toBe(83);
	});
});

describe('the byte budget', () => {
	it('a neighbour over its byte budget, three times in a minute, is disconnected and not redialled for 10 minutes', async () => {
		const [a] = await net.peers(1);
		const s = await net.stranger(a);
		const flood = () => { for (let i = 0; i < 12; i++) if (open(s)) s.raw(new Uint8Array(60 << 10).fill(0xff)); };
		for (const stillOpen of [true, true, false]) {
			flood();
			await settle();
			expect(open(s)).toBe(stillOpen);
			if (stillOpen) await pass(1100);
		}
		expect(a.links.neighbours.size).toBe(0);
		net.door = [s.key];
		net.dials = [];
		await pass(BAN - 60_000, 5000);
		expect(a.doors.mock.calls.length).toBeGreaterThan(0);
		expect(dialsTo(net, a, s.key)).toBe(0);
		// Nor taken back when it dials.
		const again = await net.strangerAs(s.key, s.signer, a, 500);
		await settle();
		expect(net.dials.filter((d) => d.to === s.key).length).toBe(0);
		expect(open(again)).toBe(false);
		await pass(60_000 + 2 * DOOR, 5000);
		expect(dialsTo(net, a, s.key)).toBeGreaterThan(0);
	});

	it('takes a whole sync of a full room without complaint', async () => {
		const [a] = await net.peers(1);
		const s = await net.stranger(a);
		for (let i = 0; i < 300; i++) s.send(await s.rec(say(`message ${i}`), Date.now() - 600_000 + i * 600));
		await settle();
		expect(open(s)).toBe(true);
		expect(texts(a).length).toBe(150); // the author's limit: all were read
	});

	it('a sync of a full room of the longest multibyte chat reaches the peer intact', async () => {
		const [a, b] = await net.peers(2), authors = await Promise.all([newKeys(), newKeys()]);
		const start = Date.now() - 200_000;
		for (let i = 0; i < 300; i++) {
			const who = authors[i % 2];
			expect(a.state.apply(await sign(net.room, who.pair.privateKey, { author: who.key, seq: i + 1, at: start + i * 300, body: say(`${i}`.padEnd(500, '漢')) }))).toBe(true);
		}
		net.frames = [];
		await net.link(a, b);
		expect(net.sent('chat').reduce((n, f) => n + f.size, 0)).toBeGreaterThan(450_000);
		expect(texts(b).sort()).toEqual(texts(a).sort());
		expect(texts(b).length).toBe(300);
		expect(b.links.neighbours.has(a.key)).toBe(true);
	});

	it('closes a link whose key table passes 1,024 entries', async () => {
		const [a] = await net.peers(1);
		const s = await net.stranger(a);
		const key = (i: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(i % 256).map((x, j) => (j < 2 ? (i >> (8 * j)) & 255 : x)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
		s.send({ kind: 'sync', chat: Array.from({ length: 1000 }, (_, i): [Key, number] => [key(i), 1]) });
		await settle();
		expect(open(s)).toBe(true);
		s.send({ kind: 'sync', chat: Array.from({ length: 30 }, (_, i): [Key, number] => [key(i + 1000), 1]) });
		await settle();
		expect(open(s)).toBe(false);
	});

	it('closes a link when a send fails: an undelivered frame puts its key tables out of step', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		const pc = [...net.pcs.values()].find((p) => p.me === a.key)!;
		pc.dc!.broken = true;
		await a.links.publish(say('lost'));
		await settle();
		expect(a.links.neighbours.size).toBe(0);
		expect(b.links.neighbours.size).toBe(0);
	});
});

describe('signals', () => {
	async function chain() {
		const [a, b, c, d] = await net.peers(4); // a-b-c, and d off b
		await net.link(a, b); await net.link(b, c); await net.link(b, d);
		await pass(1100); // statuses, with each one's neighbours, reach everyone
		return { a, b, c, d };
	}

	it('a relayed signal reaches a non-neighbour along the graph and isn\'t flooded; a second sight of it, or one over 30 s old by its signed at, is dropped', async () => {
		const { a, b, c, d } = await chain();
		const before = net.convex.length;
		net.frames = [];
		await a.links.sendFilmSignal(c.key, filmSignal);
		await settle();
		expect(c.films.mock.calls).toEqual([[a.key, filmSignal, expect.any(Number)]]); // and its place among a's signals
		expect(b.films).not.toHaveBeenCalled();
		expect(net.sent('signal').map((f) => [f.from, f.to])).toEqual([[a.key, b.key], [b.key, c.key]]);
		expect(net.convex.length).toBe(before);
		expect(d.films).not.toHaveBeenCalled();
		expect(b.state.records().some((r) => r.body.kind === 'signal')).toBe(false);

		// Past c, which has seen it, and on to d by another neighbour.
		const s = await net.stranger(d);
		const once = await s.rec(signalTo(c.key, filmSignal));
		await pass(1100);
		s.send(once);
		await settle();
		expect(c.films.mock.calls.length).toBe(2);
		s.send(once);
		await settle();
		expect(c.films.mock.calls.length).toBe(2);
		s.send(await s.rec(signalTo(c.key, filmSignal), Date.now() - 30_001));
		await settle();
		expect(c.films.mock.calls.length).toBe(2);
		s.send(await s.rec(signalTo(c.key, filmSignal), Date.now() + 30_001));
		await settle();
		expect(c.films.mock.calls.length).toBe(2);
	});

	it('a film signal the swarm is slow to take holds up its author\'s film signals, not their room signals', async () => {
		const { a, c } = await chain();
		a.host.filmSignal = vi.fn(() => new Promise<void>(() => {})); // never taken
		await c.links.sendFilmSignal(a.key, filmSignal);
		await c.links.sendFilmSignal(a.key, { ...filmSignal, link: 'l2' });
		await settle();
		expect(a.host.filmSignal).toHaveBeenCalledOnce();
		void c.links.bootstrap([a.key]); // over the mesh, through b
		await settle();
		expect(a.links.neighbours.has(c.key)).toBe(true);
	});

	it('an unsigned or wrongly signed offer is dropped', async () => {
		const [a] = await net.peers(1);
		const s = await net.stranger(a), other = await newKeys();
		const offer = (link: string) => signalTo(a.key, { film: ROOM_CHANNEL, link, k: 'offer', sdp: 'o' });
		net.dials = [];
		const signed = await s.rec(offer('l2'));
		s.send({ ...signed, sig: new Uint8Array(64) }); // unsigned
		const wrong = await sign(net.room, other.pair.privateKey, { author: s.key, seq: 200, at: Date.now(), body: offer('l3') });
		s.send(wrong); // in the name of someone else
		a.links.onConvexSignal(s.key, { ...signed, seq: 201, sig: new Uint8Array(64) });
		a.links.onConvexSignal(other.key, signed); // from isn't its author
		const elsewhere = await sign(net.room, s.signer, { author: s.key, seq: 202, at: Date.now(), body: signalTo(other.key, { film: ROOM_CHANNEL, link: 'l4', k: 'offer', sdp: 'o' }) });
		a.links.onConvexSignal(s.key, elsewhere); // for someone else
		await settle();
		expect(net.dials).toEqual([]);
		expect(open(s)).toBe(true);
	});

	it('sendFilmSignal throws when there\'s no route', async () => {
		const [a, b, c] = await net.peers(3);
		await net.link(a, b);
		await expect(a.links.sendFilmSignal(c.key, filmSignal)).rejects.toThrow();
		await a.links.sendFilmSignal(b.key, filmSignal);
		await settle();
		expect(b.films).toHaveBeenCalledOnce();
	});

	it('further neighbours are dialled over the mesh, not Convex, their candidates trickling', async () => {
		const { a, c } = await chain();
		net.convex = [];
		net.described = [];
		await a.links.bootstrap([c.key]);
		await settle();
		expect(a.links.neighbours.has(c.key)).toBe(true);
		expect(net.convex).toEqual([]);
		expect(net.described).toEqual([{ from: a.key, k: 'offer' }, { from: c.key, k: 'answer' }]);
		const pc = [...net.pcs.values()].find((p) => p.me === a.key && p.remote === c.key)! as unknown as { onicecandidate: (e: { candidate: null }) => void };
		pc.onicecandidate({ candidate: null });
		await pass(200);
		expect(net.described.at(-1)).toEqual({ from: a.key, k: 'ice' });
		expect(net.convex).toEqual([]);
	});
});

describe('dials', () => {
	it('simultaneous dials end with one link: the lower key\'s offer wins', async () => {
		const [a, b] = await net.peers(2);
		const both = Promise.all([a.links.bootstrap([b.key]), b.links.bootstrap([a.key])]);
		expect(await both).toEqual([true, true]);
		await settle();
		expect([...a.links.neighbours]).toEqual([b.key]);
		expect([...b.links.neighbours]).toEqual([a.key]);
		const opened = [...net.pcs.values()].filter((p) => p.dc?.readyState === 'open');
		expect(opened.map((p) => p.me).sort()).toEqual([a.key, b.key].sort());
		expect(opened.every((p) => p.id === opened[0].id)).toBe(true);
		expect(net.pcs.get(`offerer ${opened[0].id}`)?.me).toBe(a.key);
		await a.links.publish(say('one link'));
		await settle();
		expect(texts(b)).toEqual(['one link']);
		expect(net.sent('chat').length).toBe(1);
	});

	// As after a reload: the lower key dials the page that went before Convex has the new one, then the new page dials it.
	it('a dial Convex didn\'t take ends at once, so the other end\'s offer gets through, not after the dial times out', async () => {
		const [a, b] = await net.peers(2);
		const real = a.host.convexSignal.bind(a.host);
		let taken = false;
		a.host.convexSignal = async (to, r) => (taken ? real(to, r) : false);
		expect(await a.links.bootstrap([b.key])).toBe(false);
		taken = true;
		expect(await b.links.bootstrap([a.key])).toBe(true);
		await settle();
		expect([...a.links.neighbours]).toEqual([b.key]);
		expect([...b.links.neighbours]).toEqual([a.key]);
	});

	it('an offer older than the link\'s own signals is dropped; a newer one, a peer that reloaded, replaces the link', async () => {
		const [a] = await net.peers(1);
		const s = await net.stranger(a, 5);
		net.dials = [];
		const stale = await net.strangerAs(s.key, s.signer, a, 3);
		await settle();
		expect(net.dials).toEqual([]);
		expect(open(s)).toBe(true);
		expect(open(stale)).toBe(false);
		const reloaded = await net.strangerAs(s.key, s.signer, a, 9);
		await settle();
		expect(open(s)).toBe(false);
		expect(open(reloaded)).toBe(true);
		expect([...a.links.neighbours]).toEqual([s.key]);
	});

	it('bootstrap goes on through the list until one answers', async () => {
		const [a, b, c, d, e] = await net.peers(5);
		for (const x of [b, c, d]) net.block(a.key, x.key);
		const joined = a.links.bootstrap([b.key, c.key, d.key, e.key]);
		await pass(30_000); // a try each way
		expect(await joined).toBe(true);
		expect([...a.links.neighbours]).toEqual([e.key]);
	});

	it('bootstrap says so if none does', async () => {
		const [a, b] = await net.peers(2);
		net.block(a.key, b.key);
		const joined = a.links.bootstrap([b.key]);
		await pass(30_000);
		expect(await joined).toBe(false);
	});

	it('once one of a bootstrap\'s dials has won, the others that fail aren\'t tried again: the relays would open an allocation', async () => {
		const [a, b, c] = await net.peers(3);
		net.block(a.key, b.key);
		expect(await a.links.bootstrap([b.key, c.key])).toBe(true);
		await pass(30_000);
		expect(net.dials.filter((d) => d.from === a.key && d.to === b.key)).toEqual([{ from: a.key, to: b.key, role: 'offerer', relay: false }]);
		expect([...a.links.neighbours]).toEqual([c.key]);
	});

	it('a second try under way when another dial wins goes no further', async () => {
		const [a, b, c] = await net.peers(3);
		net.block(a.key, b.key);
		const make = a.host.make, hold = () => { let go!: () => void; return { at: new Promise<void>((res) => { go = res; }), go: () => go() }; };
		const toC = hold(), relays = hold(); // c's dial, and the relays for b's second try, are slow to come
		a.host.make = async (...args) => { await (args[0] === c.key ? toC.at : args[4] ? relays.at : null); return make(...args); };
		const joined = a.links.bootstrap([b.key, c.key]);
		await pass(15_000); // b's first try fails at ice: its second, with the relays, begins
		toC.go();
		expect(await joined).toBe(true);
		relays.go();
		await pass(1000);
		expect(net.dials.filter((d) => d.from === b.key && d.to === a.key && d.role === 'offerer')).toEqual([]); // b wasn't asked to offer
	});

	it('a later dial to a peer starts the way that worked with it before', async () => {
		const [a, b] = await net.peers(2);
		net.block(a.key, b.key);
		const joined = a.links.bootstrap([b.key]);
		await pass(14_900);
		net.blocked.clear(); // the first try, a's offer, never opens; the second, b's offer, does
		await pass(200);
		expect(await joined).toBe(true);
		[...net.pcs.values()].find((pc) => pc.me === a.key && pc.dc?.readyState === 'open')!.dc!.close();
		await settle();
		expect(a.links.neighbours.size).toBe(0);
		net.dials = [];
		expect(await a.links.bootstrap([b.key])).toBe(true);
		expect(net.dials.filter((d) => d.from === a.key).map((d) => d.role)).toEqual(['answerer']);
	});

	it('a dial that finds no path tries the other way, with the relays; only then does it back off', async () => {
		const [a, b] = await net.peers(2);
		net.block(a.key, b.key);
		const joined = a.links.bootstrap([b.key]);
		await settle();
		expect(net.dials).toEqual([{ from: a.key, to: b.key, role: 'offerer', relay: false }, { from: b.key, to: a.key, role: 'answerer', relay: false }]);
		await pass(15_000);
		expect(net.dials.slice(2)).toEqual(expect.arrayContaining([{ from: a.key, to: b.key, role: 'answerer', relay: true }, { from: b.key, to: a.key, role: 'offerer', relay: false }]));
		expect(net.dials.length).toBe(4);
		await pass(15_000);
		expect(await joined).toBe(false);
		expect(net.dials.length).toBe(4);
		void a.links.bootstrap([b.key]); // forced
		await settle();
		expect(net.dials.length).toBe(6);
	});

	it('a first dial that failed some other way tries the other way without the relays, and that link is the dial\'s', async () => {
		const [a, b] = await net.peers(2);
		const make = a.host.make;
		a.host.make = async (...args) => {
			const link = await make(...args);
			if (args[2] === 'offerer') link.pc.createOffer = async () => { throw new Error('this browser can\'t offer'); };
			return link;
		};
		expect(await a.links.bootstrap([b.key])).toBe(true);
		await settle();
		expect(net.dials.filter((d) => d.from === a.key)).toEqual([{ from: a.key, to: b.key, role: 'offerer', relay: false }, { from: a.key, to: b.key, role: 'answerer', relay: false }]);
		expect([...a.links.neighbours]).toEqual([b.key]);
		expect([...b.links.neighbours]).toEqual([a.key]);
		await a.links.publish(say('the other way'));
		await settle();
		expect(texts(b)).toEqual(['the other way']);
	});

	it('an offer that gets no answer is tried the other way without the relays', async () => {
		const [a, b] = await net.peers(2);
		a.host.convexSignal = async () => {}; // never arrives
		const joined = a.links.bootstrap([b.key]);
		await pass(15_000);
		expect(net.dials).toEqual([{ from: a.key, to: b.key, role: 'offerer', relay: false }, { from: a.key, to: b.key, role: 'answerer', relay: false }]);
		await pass(15_000);
		expect(await joined).toBe(false);
	});

	it('the other end giving up on a dial, at a stage it names, counts as the dial failing there', async () => {
		const [a, b] = await net.peers(2);
		net.block(a.key, b.key);
		void a.links.bootstrap([b.key]);
		await settle();
		const answerer = [...net.pcs.values()].find((p) => p.me === b.key)!;
		const id = answerer.id;
		const given = await sign(net.room, b.host.signer, { author: b.key, seq: Date.now(), at: Date.now(), body: signalTo(a.key, { film: ROOM_CHANNEL, link: id, k: 'error', stage: 'ice' }) });
		a.links.onConvexSignal(b.key, given);
		await settle();
		expect(net.dials.filter((d) => d.from === a.key).at(-1)).toEqual({ from: a.key, to: b.key, role: 'answerer', relay: true });
	});

	// Through Convex each signal is a call.
	it('a dial through Convex sends one offer and one answer, each with its candidates and their end', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		expect(a.links.neighbours.has(b.key)).toBe(true);
		expect(net.described).toEqual([{ from: a.key, k: 'offer', whole: true }, { from: b.key, k: 'answer', whole: true }]);
		expect(net.convex).toEqual([{ from: a.key, to: b.key }, { from: b.key, to: a.key }]);
		for (const pc of net.pcs.values()) expect(pc.added).toEqual([undefined]); // the end of the other's candidates
	});

	it('a whole description waits for its candidates, 2 s at most', async () => {
		const [a, b] = await net.peers(2);
		net.gathering = true;
		void a.links.bootstrap([b.key]);
		await pass(1900, 100);
		expect(net.described).toEqual([]);
		await pass(200, 100);
		expect(net.described[0]).toEqual({ from: a.key, k: 'offer', whole: true });
	});

	// Its answer went whole, through Convex: the other end has had the end of its candidates.
	it('a link signalled through Convex sends no ICE after its description, over the link or Convex', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		const pc = [...net.pcs.values()].find((p) => p.me === b.key)! as unknown as { onicecandidate: (e: { candidate: null }) => void };
		net.convex = [];
		net.frames = [];
		pc.onicecandidate({ candidate: null });
		await settle();
		expect(net.convex).toEqual([]);
		expect(net.sent('signal')).toEqual([]);
	});

	it('Link takes its channel label from its option, and only binary on a room channel', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		const pc = [...net.pcs.values()].find((p) => p.me === a.key)!;
		expect(pc.dc!.label).toBe(ROOM_CHANNEL);
		expect(pc.dc!.binaryType).toBe('arraybuffer');
	});

	it('goes on working when its neighbour\'s channel opens before signalling finishes', async () => {
		const [a, b] = await net.peers(2);
		// b's answer is on its way: its channel is open, and a's first frames reach it, while b is still in `describe`.
		const realSignal = b.host.convexSignal;
		let release = () => {};
		const held = new Promise<void>((r) => { release = r; });
		b.host.convexSignal = async (to, r) => { const done = realSignal(to, r); await done; await held; };
		await a.links.publish(say('before it had finished'));
		const joined = a.links.bootstrap([b.key]);
		await settle();
		expect(texts(b)).toEqual(['before it had finished']);
		release();
		expect(await joined).toBe(true);
		await settle();
		expect(a.links.neighbours.has(b.key) && b.links.neighbours.has(a.key)).toBe(true);
	});
});

describe('the door', () => {
	const allKnown = async () => {
		const peers = await net.peers(5), [a, b, c, d, e] = peers;
		await net.link(a, b); await net.link(b, c); await net.link(c, d); await net.link(d, e); await net.link(e, a);
		await pass(1100);
		return peers;
	};

	it('a door holder refreshes every 5 minutes with jitter and dials an unknown peer it returns; others don\'t refresh', async () => {
		const peers = await allKnown(), holders = peers.slice(0, 3), others = peers.slice(3);
		await pass(TICK); // becoming one, at the first look
		for (const h of holders) expect(h.doors.mock.calls.length).toBe(1);
		await pass(DOOR - TICK, 5000);
		for (const h of holders) expect(h.doors.mock.calls.length).toBe(1);
		await pass(TICK + JITTER, 5000);
		for (const h of holders) expect(h.doors.mock.calls.length).toBe(2);
		for (const o of others) expect(o.doors).not.toHaveBeenCalled();

		const [newcomer] = await net.peers(1);
		net.door = [newcomer.key];
		await pass(DOOR + JITTER, 5000);
		const dialled = holders.filter((h) => h.links.neighbours.has(newcomer.key));
		expect(dialled.length).toBeGreaterThan(0);
		for (const o of others) expect(o.doors).not.toHaveBeenCalled();
	});

	it('a peer bringing a relay refreshes on the door holders\' schedule, though not one; and stops when it stops bringing', async () => {
		const peers = await allKnown(), bringer = peers[4];
		let relay = true;
		bringer.host.status = () => ({ ...STATUS, relay });
		await pass(TICK);
		expect(bringer.doors.mock.calls.length).toBe(1);
		await pass(DOOR + JITTER, 5000);
		expect(bringer.doors.mock.calls.length).toBe(2);
		relay = false;
		await pass(TICK);
		await pass(DOOR + JITTER, 5000);
		expect(bringer.doors.mock.calls.length).toBe(2);
		expect(peers[3].doors).not.toHaveBeenCalled();
	});

	it('a peer becomes a door holder at once when a holder says goodbye', async () => {
		const peers = await allKnown(), fourth = peers[3];
		await pass(TICK);
		expect(fourth.doors).not.toHaveBeenCalled();
		peers[0].links.close();
		await settle();
		expect(fourth.doors.mock.calls.length).toBe(1);
	});

	it('alone, what it dials from the door backs off with its asking', async () => {
		const [a, b] = await net.peers(2);
		net.block(a.key, b.key);
		net.door = [b.key];
		const times: number[] = [], make = a.host.make;
		a.host.make = (remote, id, role, ...rest) => {
			if (role === 'offerer') times.push(Date.now()); // not its second try at each
			return make(remote, id, role, ...rest);
		};
		await pass(300_000, 5000);
		const gaps = times.slice(1).map((t, i) => t - times[i]);
		expect(gaps.length).toBeGreaterThan(2);
		expect(gaps.length).toBeLessThan(8);
		for (let i = 1; i < gaps.length; i++) expect(gaps[i]).toBeGreaterThanOrEqual(gaps[i - 1]);
	});

	it('with a dial under way but no neighbour, it is alone: the door list is dialled as a joiner does', async () => {
		const [a, b, c] = await net.peers(3);
		await net.link(a, c);
		await pass(1100);
		net.block(a.key, b.key);
		net.door = [c.key]; // known, by its status
		void a.links.bootstrap([b.key]);
		for (const pc of [...net.pcs.values()]) if (pc.me === a.key && pc.remote === c.key) pc.close();
		await settle();
		expect(a.links.neighbours.size).toBe(0);
		const joining = vi.spyOn(a.links, 'bootstrap');
		await pass(TICK);
		expect(joining).toHaveBeenCalledWith([c.key]);
	});

	it('a live neighbour ends the wait for the next door refresh, not just its length', async () => {
		const [a, b] = await net.peers(2);
		net.door = [];
		await pass(TICK * 4, TICK); // alone: asked three times, and it won't ask again for a minute
		a.doors.mockClear();
		await net.link(a, b);
		await pass(TICK); // a tick with a live neighbour
		a.doors.mockClear();
		for (const pc of [...net.pcs.values()]) pc.close();
		await settle();
		expect(a.doors).toHaveBeenCalledOnce();
	});

	it('a peer with no neighbours, or with suspicious silence, refreshes at once with backoff, even if not a holder', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		await pass(1100);
		expect(b.doors).not.toHaveBeenCalled();
		a.links.close();
		await settle();
		expect(b.links.neighbours.size).toBe(0);
		expect(b.doors.mock.calls.length).toBe(1); // at once
		await pass(5000);
		expect(b.doors.mock.calls.length).toBe(1); // backing off
		const times: number[] = [];
		b.doors.mockImplementation(async () => { times.push(Date.now()); return []; });
		await pass(240_000, 5000);
		const gaps = times.slice(1).map((t, i) => t - times[i]);
		expect(gaps.length).toBeGreaterThan(1);
		for (let i = 1; i < gaps.length; i++) expect(gaps[i]).toBeGreaterThan(gaps[i - 1]);

		// Alone, it dials from the list as a joiner does, though it still knows them all by their statuses.
		const [x, y, z] = await net.peers(3);
		await net.link(x, y); await net.link(y, z); await net.link(z, x);
		await pass(1100);
		net.door = [x.key, z.key];
		net.dials = [];
		for (const pc of [...net.pcs.values()]) if (pc.me === y.key) pc.close();
		await settle();
		expect(y.links.neighbours.size).toBeGreaterThan(0); // not 40 s on, when their statuses have gone
		expect(net.dials.filter((d) => d.from === y.key && d.role === 'offerer').length).toBeGreaterThan(0);
		expect(y.doors.mock.calls.length).toBe(1);
	});

	it('suspicious silence: 2 peers and a quarter of those known gone quiet at once, with neighbours left', async () => {
		const peers = await net.peers(6), last = peers[5], [a, b] = peers;
		for (let i = 1; i < peers.length; i++) await net.link(peers[i - 1], peers[i]);
		await pass(1100);
		await pass(TICK);
		expect(last.doors).not.toHaveBeenCalled();
		// a and b's status stops, with no goodbye and no link closed.
		for (const n of [a, b]) {
			n.host.next = () => { throw new Error('silent'); };
		}
		await pass(STALE_MS + TICK, 5000);
		expect(last.links.neighbours.size).toBeGreaterThan(0);
		expect(last.doors).toHaveBeenCalled();
	});

	it('silence of one peer isn\'t suspicious', async () => {
		const peers = await net.peers(6), last = peers[5];
		for (let i = 1; i < peers.length; i++) await net.link(peers[i - 1], peers[i]);
		await pass(1100);
		peers[0].host.next = () => { throw new Error('silent'); };
		await pass(STALE_MS + TICK, 5000);
		expect(last.doors).not.toHaveBeenCalled();
	});
});

describe('keeping the mesh whole', () => {
	const statuses = (n: Node): Graph => {
		const g: Graph = new Map();
		for (const r of n.state.records()) if (r.body.kind === 'status') g.set(r.author, r.body.neighbours);
		return g;
	};

	it('repair dials what graph.ts says', async () => {
		const [a, b, c] = await net.peers(3);
		await net.link(a, b); await net.link(b, c);
		await pass(1100);
		expect(repair(statuses(a), a.key, () => false)).toBe(c.key);
		expect(repair(statuses(c), c.key, () => false)).toBe(null);
		await pass(TICK);
		expect(a.links.neighbours.has(c.key)).toBe(true);
		expect(dialsTo(net, c, a.key)).toBe(0);
	});

	it('a failed dial is a failed pair, given a backoff', async () => {
		const [a, b, c] = await net.peers(3);
		await net.link(a, b); await net.link(b, c);
		net.block(a.key, c.key);
		await pass(1100);
		await pass(TICK - 1100 + 15_000); // the dial times out
		expect(dialsTo(net, a, c.key)).toBe(1);
		await pass(14_000);
		expect(dialsTo(net, a, c.key)).toBe(1); // repair says no: that pair failed
		await pass(120_000, 5000);
		const later = dialsTo(net, a, c.key);
		expect(later).toBeGreaterThan(1);
		expect(later).toBeLessThan(5); // backing off, not a dial a tick
	});

	it('a neighbour disconnected for its budget is a failed pair for repair', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		const flooder = await net.stranger(a, 1, a.key); // above a, which is then the one to dial
		for (let round = 0; round < 3; round++) {
			for (let i = 0; i < 12; i++) if (open(flooder)) flooder.raw(new Uint8Array(60 << 10).fill(0xff));
			await settle();
			await pass(1100);
		}
		expect(open(flooder)).toBe(false);
		// Then a-b-it, a line, which a would mend if it could.
		const s = await net.strangerAs(flooder.key, flooder.signer, b, 2);
		await settle();
		s.send(await s.rec({ ...STATUS, neighbours: [b.key] }));
		await pass(1100);
		net.dials = [];
		expect(repair(statuses(a), a.key, () => false)).toBe(s.key);
		for (let t = 0; t < TICK * 2; t += 5000) {
			s.send(await s.rec({ ...STATUS, neighbours: [b.key] }));
			await pass(5000);
		}
		expect(dialsTo(net, a, s.key)).toBe(0);
	});

	it('surplus drops what graph.ts says', async () => {
		const peers = await net.peers(5);
		for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) await net.link(peers[i], peers[j]);
		await pass(1100);
		const answers = peers.flatMap((p) => { const to = surplus(statuses(p), p.key); return to ? [[p, to] as const] : []; });
		expect(answers.length).toBe(1);
		const [dropper, dropped] = answers[0];
		await vi.advanceTimersByTimeAsync(TICK - 1100);
		await settle();
		expect(dropper.links.neighbours.has(dropped)).toBe(false);
		expect(peers.find((p) => p.key === dropped)!.links.neighbours.has(dropper.key)).toBe(false);
		expect(peers.flatMap((p) => [...p.links.neighbours]).length).toBe(2 * 9);
	});

	it('a peer under 3 neighbours dials a known peer that also has room, and no further', async () => {
		const peers = await net.peers(6);
		for (let i = 0; i < 6; i++) await net.link(peers[i], peers[(i + 1) % 6]); // a ring: 2 each
		await pass(1100);
		await pass(TICK * 8, 5000);
		const counts = peers.map((p) => p.links.neighbours.size);
		expect(counts.every((n) => n === 2 || n === 3)).toBe(true); // 2 where those left with room are neighbours already
		expect(counts.filter((n) => n === 3).length).toBeGreaterThan(1);
	});

	it('an odd room settles, without dialling for ever', async () => {
		const peers = await net.peers(5);
		for (let i = 0; i < 5; i++) await net.link(peers[i], peers[(i + 1) % 5]);
		await pass(TICK * 10, 5000);
		net.dials = [];
		await pass(TICK * 8, 5000);
		expect(net.dials).toEqual([]);
	});
});

describe('status', () => {
	it('status goes out every 15 s and at once on change, at most 1 per second', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		await pass(1100);
		const from = () => net.sent('status').filter((f) => f.from === a.key).length;
		net.frames = [];
		await pass(TICK - 2000);
		expect(from()).toBe(0);
		await pass(2000);
		expect(from()).toBe(1);
		await pass(1100);
		net.frames = [];
		a.links.statusChanged();
		await settle();
		expect(from()).toBe(1); // at once
		a.links.statusChanged();
		a.links.statusChanged();
		await settle();
		expect(from()).toBe(1);
		await pass(999);
		expect(from()).toBe(1);
		await pass(20);
		expect(from()).toBe(2); // the rest, as one
		await pass(5000);
		expect(from()).toBe(2);
	});

	it('a status timer firing a little early by the clock isn\'t refused by this peer\'s own limit', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		await pass(1100);
		const from = () => net.sent('status').filter((f) => f.from === a.key).length;
		net.frames = [];
		a.links.statusChanged();
		await settle();
		a.links.statusChanged();
		vi.setSystemTime(Date.now() - 1);
		await pass(1100);
		expect(from()).toBe(2);
	});

	it('status lists neighbours, clipped to what fits', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		await pass(1100);
		const said = (n: Node) => n.state.records().filter((r) => r.author === a.key && r.body.kind === 'status').map((r) => r.body as Extract<Body, { kind: 'status' }>);
		expect(said(b)[0].neighbours).toEqual([b.key]);
		for (let i = 0; i < 70; i++) await net.stranger(a);
		await pass(1100);
		expect(a.links.neighbours.size).toBe(71);
		expect(said(b)[0].neighbours.length).toBe(64);
	});

	it('a goodbye goes out before the links close, and is the last of it', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		await pass(1100);
		expect(b.state.view().peers.map((p) => p._id)).toContain(a.key);
		a.links.close();
		await settle();
		expect(b.state.view().peers.map((p) => p._id)).not.toContain(a.key);
		expect(b.links.neighbours.size).toBe(0);
		net.frames = [];
		await pass(TICK * 2, 5000);
		expect(net.frames.filter((f) => f.from === a.key)).toEqual([]);
		expect(vi.getTimerCount()).toBeLessThan(10);
	});

	it('what was restored is applied and sent on, the host told once', async () => {
		const [a, b, c] = await net.peers(3);
		await net.link(a, b);
		await c.links.publish(say('kept'));
		await c.links.publish({ kind: 'look', name: 'Cy', hue: 1, angle: 2, sat: 0, shift: 0, info: '' });
		const saved = c.state.records();
		const changed = a.host.changed as ReturnType<typeof vi.fn>;
		changed.mockClear();
		net.frames = [];
		a.links.restore(saved);
		await settle();
		expect(changed).toHaveBeenCalledOnce();
		expect(texts(a)).toEqual(['kept']);
		expect(texts(b)).toEqual(['kept']);
		expect(b.state.records().some((r) => r.body.kind === 'look' && r.author === c.key)).toBe(true);
		a.links.restore(saved); // again: nothing new
		await settle();
		expect(changed).toHaveBeenCalledOnce();
		expect(net.sent('chat').length).toBe(1);
	});

	// Convex numbers its grants by the millisecond it signs them (cowatch.ts attest).
	it('two root grants signed in the same millisecond both reach a neighbour', async () => {
		const [a, b, c, d] = await net.peers(4);
		await net.link(a, b);
		const at = Date.now(), grant = (k: Key) => sign(net.room, net.root.pair.privateKey, { author: net.root.key, seq: at, at, body: { kind: 'grant', subject: k, on: true } });
		a.links.restore(await Promise.all([grant(c.key), grant(d.key)]));
		await settle();
		for (const n of [c, d]) expect(b.state.hasControl(n.key)).toBe(true);
	});

	it('publish stamps a record with the time it\'s given', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		a.links.restore([await grantFor(net, a.key)]);
		const at = Date.now() + 500;
		await a.links.publish(playback(at, 7), at);
		await settle();
		expect(b.state.view()).toMatchObject({ pos: 7, ctrlTs: at });
	});

	it('tells the host when room state changes', async () => {
		const [a, b] = await net.peers(2);
		await net.link(a, b);
		const changed = b.host.changed as ReturnType<typeof vi.fn>;
		changed.mockClear();
		await a.links.publish(say('news'));
		await settle();
		expect(changed).toHaveBeenCalled();
	});
});

describe('what a room link\'s dial may be', () => {
	it('is the one main link to a peer: an offer that says it is beside it, or a way into a film, is ignored', async () => {
		const [a, b] = await net.peers(2);
		const answers = (a.links as unknown as { dialler: { host: { answers(remote: Key, id: string, about: { join: boolean; extra: boolean }): string } } }).dialler.host.answers;
		expect(answers(b.key, 'L1', { join: false, extra: false })).toBe('take');
		expect(answers(b.key, 'L2', { join: false, extra: true })).toBe('ignore'); // or one peer could hold several links, each with its own budget
		expect(answers(b.key, 'L3', { join: true, extra: false })).toBe('ignore');
	});
});

describe('a film link mends the room', () => {
	const filmLink = (x: Node, y: Node) => net.film.add([x.key, y.key].sort().join());
	const open = (x: Node, y: Node) => [...net.pcs.values()].filter((pc) => [x.key, y.key].includes(pc.me) && [x.key, y.key].includes(pc.remote) && pc.dc?.readyState === 'open').length;
	/** Two parts of one room, a-b and c-d, with no way between them. */
	async function split() {
		const [a, b, c, d] = await net.peers(4);
		await net.link(a, b);
		await net.link(c, d);
		await pass(1100);
		expect([a.links.reaches(d.key), b.links.reaches(c.key)]).toEqual([false, false]);
		net.convex = [];
		return { a, b, c, d };
	}

	it('two parts with no way between them and a film link across make one room link after 3 s, with no Convex call, and then all reach each other', async () => {
		const { a, b, c, d } = await split();
		filmLink(b, c);
		b.links.mendOver([c.key]);
		await pass(MEND_MS - 100, 100);
		b.links.mendOver([c.key]);
		await settle();
		expect(b.links.neighbours.has(c.key)).toBe(false); // a joiner's status may just not have come yet
		await pass(200, 100);
		b.links.mendOver([c.key]);
		await settle();
		expect([b.links.neighbours.has(c.key), c.links.neighbours.has(b.key)]).toEqual([true, true]);
		expect(net.convex).toEqual([]);
		expect(net.carried.length).toBeGreaterThan(1); // the offer one way, the answer back
		await pass(1100);
		expect([a.links.reaches(d.key), d.links.reaches(a.key)]).toEqual([true, true]);
		b.links.mendOver([c.key]); // a neighbour now: nothing more
		await pass(MEND_MS + 100);
		expect(open(b, c)).toBe(2);
	});

	it('makes none while the room knows a way, to a banned peer, or once the film link has gone', async () => {
		const [a, b, c] = await net.peers(3);
		await net.link(a, b);
		await net.link(b, c);
		await pass(1100);
		filmLink(a, c);
		const dials = net.dials.length;
		a.links.mendOver([c.key]);
		await pass(MEND_MS + 100);
		a.links.mendOver([c.key]);
		await settle();
		expect(net.dials.length).toBe(dials); // b is the way

		const { b: p, c: q } = await split();
		const before = net.dials.length;
		p.links.mendOver([q.key]); // no film link: nothing can carry the dial
		await pass(MEND_MS + 100);
		p.links.mendOver([q.key]);
		await pass(1000);
		expect(net.convex).toEqual([]);
		expect(p.links.neighbours.has(q.key)).toBe(false);
		expect(net.dials.filter((x) => x.to === p.key && x.from === q.key).length).toBe(0); // it never heard of it
		expect(net.dials.length).toBeGreaterThan(before); // it tried, and failed at signalling
		const tried = net.dials.length;
		filmLink(p, q);
		p.links.mendOver([q.key]); // it backs off from a peer its dial just failed to
		await pass(MEND_MS + 100);
		p.links.mendOver([q.key]);
		await settle();
		expect(net.dials.length).toBe(tried);
	});

	it('one at a time, the lowest key first', async () => {
		const { b, c, d } = await split();
		filmLink(b, c);
		filmLink(b, d);
		b.links.mendOver([d.key, c.key]);
		await pass(MEND_MS + 100);
		const before = net.dials.length;
		b.links.mendOver([d.key, c.key]);
		await settle();
		const made = net.dials.slice(before).filter((x) => x.from === b.key);
		expect(made.map((x) => x.to)).toEqual([c.key]); // c's key is lower than d's
		expect(net.convex).toEqual([]);
	});

	it('both ends dialling make one link', async () => {
		const { b, c } = await split();
		filmLink(b, c);
		b.links.mendOver([c.key]);
		c.links.mendOver([b.key]);
		await pass(MEND_MS + 100);
		b.links.mendOver([c.key]);
		c.links.mendOver([b.key]);
		await pass(500, 100);
		expect([b.links.neighbours.has(c.key), c.links.neighbours.has(b.key)]).toEqual([true, true]);
		expect(open(b, c)).toBe(2); // the two ends of one connection
		expect(net.convex).toEqual([]);
	});
});
