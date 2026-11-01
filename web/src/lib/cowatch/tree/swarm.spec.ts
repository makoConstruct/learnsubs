import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { failure } from '../webrtc';
import type { Card } from '../cards';
import { matches, message, META, PIECE, Swarm, VIDEO, type Welcome } from './swarm';
import { MAX_FILM, MAX_META } from '../../../../convex/cowatchRules';

describe('a peer’s welcome', () => {
	const welcome = (sizes: unknown[], type: unknown = 'video/mp4') => ({ t: 'welcome', sizes, video: { type, name: 'film.mp4' } });

	it('is capped and typed, so a peer can’t make this one loop or allocate without bound', () => {
		expect(message(welcome([10, 2 ** 20]))).toEqual(welcome([10, 2 ** 20]));
		for (const w of [welcome([MAX_META + 1, 10]), welcome([10, MAX_FILM + 1]), welcome([10, 9e15]), welcome([10, 10], 'text/html'), welcome([10, 10], 7), welcome([0, 10])])
			expect(() => message(w)).toThrow(/invalid/);
	});

	it('must be the film the room has on', () => {
		const w = message(welcome([10, 1000])) as Welcome;
		expect(w.sizes[META]).toBe(10);
		expect(matches(w, null)).toBe(true);
		expect(matches(w, { size: 1000, type: 'video/mp4' })).toBe(true);
		expect(matches(w, { size: 1000, type: '' })).toBe(true); // the room's default
		expect(matches(w, { size: w.sizes[VIDEO] + 1, type: 'video/mp4' })).toBe(false);
		expect(matches(w, { size: 1000, type: 'video/webm' })).toBe(false);
	});
});

describe('the video’s reads', () => {
	const PIECES = 8, SECONDS = 80; // 0.1 MiB a second: the 30 s start buffer is three pieces, 10 s of playback one
	async function viewer() {
		const sw = new Swarm('film-1', async () => {}, null);
		await sw.ready;
		sw.welcome = { t: 'welcome', sizes: [10, PIECES * PIECE], video: { type: 'video/mp4', name: 'a.mp4' } };
		const extraCritical: [number, number, boolean][] = [];
		sw.piece = async (r, i, u = false) => { extraCritical.push([r, i, u]); return new Uint8Array(PIECE); };
		const read = async (r: number, i: number) => { extraCritical.length = 0; await sw.read(r, i * PIECE, i * PIECE); return extraCritical[0][2]; };
		return { sw, read };
	}

	it('are all extra critical until the playhead and the film’s duration are known', async () => {
		const { sw, read } = await viewer();
		expect(await read(VIDEO, 5)).toBe(true);
		sw.playhead(0, true);
		expect(await read(VIDEO, 5)).toBe(true);
		sw.close();
	});

	it('are extra critical only near the playhead: the start buffer while it buffers to start, then the next seconds', async () => {
		const { sw, read } = await viewer();
		sw.duration(SECONDS);
		sw.playhead(0, true);
		expect(await read(VIDEO, 0)).toBe(true);
		expect(await read(VIDEO, 1)).toBe(true);
		expect(await read(VIDEO, 2)).toBe(true);
		expect(await read(VIDEO, 3)).toBe(false); // the video's read-ahead
		sw.playhead(30, false); // piece 3
		expect(await read(VIDEO, 3)).toBe(true);
		expect(await read(VIDEO, 4)).toBe(false);
		expect(await read(VIDEO, 1)).toBe(false); // behind it, and no jump: not what the video waits for
		expect(await read(META, 0)).toBe(true);
		sw.close();
	});

	it('make a piece on its way extra critical once the playhead comes near it', async () => {
		const sw = new Swarm('film-1', async () => {}, null);
		await sw.ready;
		sw.welcome = { t: 'welcome', sizes: [10, PIECES * PIECE], video: { type: 'video/mp4', name: 'a.mp4' } };
		sw.duration(SECONDS);
		sw.playhead(0, false);
		void sw.read(VIDEO, 0, 0).catch(() => {}); // where the video plays
		void sw.read(VIDEO, 4 * PIECE, 4 * PIECE).catch(() => {}); // read ahead: not extra critical, and on its way
		const pending = (sw as unknown as { pending: Map<string, { extraCritical: boolean }> }).pending;
		expect(pending.get(`${VIDEO}:4`)?.extraCritical).toBe(false);
		sw.playhead(25, false); // the next 10 s end at 3.5 MiB
		expect(pending.get(`${VIDEO}:4`)?.extraCritical).toBe(false);
		sw.playhead(31, false); // ... and here at 4.1 MiB
		expect(pending.get(`${VIDEO}:4`)?.extraCritical).toBe(true);
		sw.close();
	});
});

describe('the video’s reads on a film whose bytes aren’t where the average bitrate puts them', () => {
	const PIECES = 8, SECONDS = 80; // 0.1 MiB a second on average; the video's bytes for 40 s are really at 6 MiB, not 4
	async function viewer() {
		const sw = new Swarm('film-1', async () => {}, null);
		await sw.ready;
		sw.welcome = { t: 'welcome', sizes: [10, PIECES * PIECE], video: { type: 'video/mp4', name: 'a.mp4' } };
		sw.duration(SECONDS);
		const asked: boolean[] = [];
		sw.piece = async (_r, _i, u = false) => { asked.push(u); return new Uint8Array(PIECE); };
		const read = async (i: number) => { asked.length = 0; await sw.read(VIDEO, i * PIECE, i * PIECE); return asked[0]; };
		return { sw, read };
	}

	it('are extra critical at the real position after a jump, not behind it or at the estimate', async () => {
		const { sw, read } = await viewer();
		sw.playhead(40, false); // a seek (or the join target)
		expect(await read(6)).toBe(true); // the video's first read after it: where the head is
		expect(await read(7)).toBe(false); // its read-ahead
		expect(await read(4)).toBe(false); // where the estimate put the head
		sw.playhead(40.5, false); // playing on: the same anchor
		expect(await read(6)).toBe(true);
		sw.close();
	});

	it('are extra critical, buffering to start, over the bytes the film’s index puts in the start buffer', async () => {
		const { sw, read } = await viewer();
		sw.index([[0, 0], [40, PIECE]]); // the first 40 s in 1 MiB, the other 40 s in 7: 30 s from 40 s are 1 to 6.25 MiB
		sw.playhead(40, true);
		expect(await read(1)).toBe(true);
		expect(await read(6)).toBe(true);
		expect(await read(7)).toBe(false);
		sw.close();
	});

	it('are all extra critical while the video is starved', async () => {
		const { sw, read } = await viewer();
		sw.playhead(40, false);
		expect(await read(6)).toBe(true);
		expect(await read(7)).toBe(false);
		sw.playhead(40.2, false, true);
		expect(await read(7)).toBe(true);
		sw.close();
	});

	it('count as held from the anchored head', async () => {
		const sw = new Swarm('film-1', async () => {}, null);
		await sw.ready;
		sw.welcome = { t: 'welcome', sizes: [10, PIECES * PIECE], video: { type: 'video/mp4', name: 'a.mp4' } };
		sw.duration(SECONDS);
		const store = (sw as unknown as { store: { put(k: string, b: Uint8Array): void } }).store;
		for (const i of [6, 7]) store.put(`${VIDEO}:${i}`, new Uint8Array(PIECE));
		sw.playhead(40, true);
		expect(sw.covers(40, 20)).toBe(false); // the estimate: pieces 4 to 6
		void sw.read(VIDEO, 6 * PIECE, 6 * PIECE);
		expect(sw.covers(40, 20)).toBe(true); // anchored: 6 to the end
		sw.close();
	});

	it('while it buffers to start, have the join window at the head asked for before where the video last read', async () => {
		const sw = new Swarm('film-1', async () => {}, null);
		await sw.ready;
		sw.welcome = { t: 'welcome', sizes: [10, PIECES * PIECE], video: { type: 'video/mp4', name: 'a.mp4' } };
		sw.duration(SECONDS);
		const sent: { t: string; r?: number; i?: number }[] = [];
		const link = { closed: false, send: (m: { t: string }) => { sent.push(m); }, close: () => {} };
		const now = performance.now();
		const inside = sw as unknown as { parent: unknown; lanes: unknown[]; at: number; pump(): void };
		inside.parent = link;
		inside.lanes = [{ link, owed: new Set(), last: now, since: now, got: 0, rate: 0, mark: { at: now, got: 0 }, stuck: false }];
		inside.at = 5; // the video read piece 5 last
		sw.playhead(20, true); // and now buffers to join at 20 s: piece 2
		inside.pump();
		expect(sent.filter((m) => m.t === 'req' && m.r === VIDEO).map((m) => m.i)).toEqual([2, 2, 2, 2]); // its four blocks
		sw.playhead(20.1, false); // playing: new pieces from where it read
		sent.length = 0;
		inside.lanes = [{ link, owed: new Set(), last: now, since: now, got: 0, rate: 0, mark: { at: now, got: 0 }, stuck: false }];
		inside.pump();
		expect(sent.filter((m) => m.t === 'req' && m.r === VIDEO).map((m) => m.i)).toEqual([5, 5, 5, 5]);
		sw.close();
	});
});

describe('the meta, asked as a parent is found', () => {
	it('doesn’t all go on the first lane while the others are opening: one association would burst and collapse', async () => {
		const sw = new Swarm('film-1', async () => {}, null);
		await sw.ready;
		sw.welcome = { t: 'welcome', sizes: [2 * PIECE, 8 * PIECE], video: { type: 'video/mp4', name: 'a.mp4' } };
		const sent: { t: string; r?: number }[] = [];
		const link = { closed: false, send: (m: { t: string }) => { sent.push(m); }, close: () => {} }, now = performance.now();
		const inside = sw as unknown as { parent: unknown; lanes: unknown[]; dialling: number; pump(): void };
		const meta = () => sent.filter((m) => m.t === 'req' && m.r === META).length;
		inside.parent = link;
		inside.lanes = [{ link, owed: new Set(), last: now, since: now, got: 0, rate: 0, mark: { at: now, got: 0 }, stuck: false }];
		inside.dialling = 7;
		for (const i of [0, 1]) void sw.piece(META, i, true).catch(() => {});
		inside.pump();
		expect(meta()).toBe(2); // what a lane is first kept asked for
		inside.dialling = 0; // none more to come: what is waited for goes on what there is
		inside.pump();
		expect(meta()).toBe(8);
		sw.close();
	});
});

describe('what this peer holds of the film', () => {
	it('is the pieces the next seconds take at the film’s average bitrate, all of them on the source', async () => {
		const sw = new Swarm('film-1', async () => {}, null);
		await sw.ready;
		sw.welcome = { t: 'welcome', sizes: [10, 8 * PIECE], video: { type: 'video/mp4', name: 'a.mp4' } };
		expect(sw.covers(20, 20)).toBe(false); // no duration yet
		sw.duration(80); // 0.1 MiB a second: 20 s from 20 s is pieces 2 to 4
		const store = (sw as unknown as { store: { put(k: string, b: Uint8Array): void } }).store;
		for (const i of [2, 3]) store.put(`${VIDEO}:${i}`, new Uint8Array(PIECE));
		expect(sw.covers(20, 20)).toBe(false);
		store.put(`${VIDEO}:4`, new Uint8Array(PIECE));
		expect(sw.covers(20, 20)).toBe(true);
		expect(sw.covers(10, 20)).toBe(false);
		sw.close();
		const source = new Swarm('film-1', async () => {}, { meta: new Uint8Array(10), file: new File([new Uint8Array(10)], 'a.mp4', { type: 'video/mp4' }) });
		expect(source.covers(0, 20)).toBe(true);
		source.close();
	});
});

type Fake = { remote: string; relay: boolean; closed: boolean; sent: unknown[]; bytesIn: number; bytesOut: number; relayed(): boolean; send(m: unknown): void;
	close(): void; setStage(): void; measure(): Promise<void>; onjson: (m: unknown) => void; onbinary: (b: ArrayBuffer) => void; onclose: () => void };
const fake = (remote: string, relay = false, relayed = false): Fake => {
	const l: Fake = { remote, relay, closed: false, sent: [], bytesIn: 0, bytesOut: 0, relayed: () => relayed, send: (m) => { l.sent.push(m); }, close: () => { l.closed = true; },
		setStage: () => {}, measure: async () => {}, onjson: () => {}, onbinary: () => {}, onclose: () => {} };
	return l;
};

describe('a relayed parent', () => {
	beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] }); });
	afterEach(() => { vi.useRealTimers(); });
	type Inside = { adopt(link: Fake): void; toDirect(now: number): void; parent: Fake | null; lanes: { link: Fake }[]; dial: unknown };
	async function child(next: Fake) {
		const lost = vi.fn(), sw = new Swarm('film-1', async () => {}, null, async () => ({}));
		await sw.ready;
		sw.onparentlost = lost;
		const inside = sw as unknown as Inside, old = fake('p', true, true);
		old.close = () => { if (old.closed) return; old.closed = true; old.onclose(); };
		inside.adopt(old);
		const dial = vi.fn(async (..._a: unknown[]) => next);
		inside.dial = dial;
		const go = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); inside.toDirect(performance.now()); await vi.advanceTimersByTimeAsync(0); };
		return { sw, inside, old, dial, lost, go };
	}
	it('is dialled again without relays after 30 s, and a direct link takes over without the parent counting as lost', async () => {
		const next = fake('p');
		const { sw, inside, old, dial, lost, go } = await child(next);
		await go(0);
		await go(29_000);
		expect(dial).toHaveBeenCalledTimes(0);
		await go(2000);
		expect(dial.mock.calls[0].slice(0, 3)).toEqual(['p', false, false]);
		expect(inside.parent).toBe(next);
		expect(old.closed).toBe(true);
		expect(inside.lanes[0].link).toBe(next);
		expect(lost).not.toHaveBeenCalled();
		sw.close();
	});
	it('stays if the new link is relayed too, and tries again later, the other way', async () => {
		const next = fake('p', false, true);
		const { sw, inside, old, dial, go } = await child(next);
		await go(0);
		await go(31_000);
		expect(next.closed).toBe(true);
		expect(inside.parent).toBe(old);
		await go(62_000);
		expect(dial.mock.calls[1].slice(0, 3)).toEqual(['p', true, false]);
		sw.close();
	});
});

describe('which links ask for relays', () => {
	type Inside = { adopt(link: Fake): void; kidLane(kid: Fake, id: string, s: unknown): Promise<void>; fromKid(kid: Fake, link: Fake, m: unknown): void; kids: Set<Fake>; parent: Fake | null };
	/** A viewer whose ice records whether each connection asked for relays, and gives none: each fails at setup. */
	async function asking() {
		const asked: boolean[] = [];
		const sw = new Swarm('film-1', async () => {}, null, async (relay: boolean) => { asked.push(relay); throw new Error('no config'); });
		await sw.ready;
		sw.welcome = { t: 'welcome', sizes: [10, 8 * PIECE], video: { type: 'video/mp4', name: 'a.mp4' } };
		return { sw, asked, inside: sw as unknown as Inside };
	}
	const settle = () => new Promise((res) => setTimeout(res));

	it('asks for relays on the second attempt of a dial only if the first found no path', async () => {
		for (const [stage, relay] of [['ice', true], ['channel', false], ['answer', false], ['setup', false]] as const) {
			const { sw } = await asking();
			const dial = vi.fn(async (..._a: unknown[]) => { throw failure(stage, 'no'); });
			Object.assign(sw, { dial });
			expect(await sw.attach(['x'])).toBe(null);
			expect(dial.mock.calls.map((c) => c[2])).toEqual([false, relay]);
			sw.close();
		}
	});
	it('takes an incoming link without relays', async () => {
		const { sw, asked } = await asking();
		await sw.onSignal('x', { k: 'offer', film: 'film-1', link: 'L1', sdp: 'v=0' }).catch(() => {});
		expect(asked).toEqual([false]);
		sw.close();
	});
	it('opens lanes with relays when the first link asked for them, on either end', async () => {
		for (const relay of [true, false]) {
			const { sw, asked, inside } = await asking();
			inside.adopt(fake('p', relay)); // its parent: it opens the lanes
			await settle();
			expect(asked).toEqual(Array(sw.width - 1).fill(relay));
			asked.length = 0;
			const kid = fake('k', relay);
			await inside.kidLane(kid, 'L1', { k: 'offer', sdp: 'v=0' }); // a child's: it accepts them
			expect(asked).toEqual([relay]);
			sw.close();
		}
	});
	it('answers full while its parent link is relayed', async () => {
		for (const relayed of [true, false]) {
			const { sw, inside } = await asking();
			inside.parent = fake('p', false, relayed);
			const kid = fake('k');
			inside.fromKid(kid, kid, { t: 'attach' });
			expect(kid.sent).toEqual([relayed ? { t: 'full' } : sw.welcome]);
			expect(kid.closed).toBe(relayed);
			inside.parent = null;
			sw.close();
		}
	});
	it('gives its parent and children as their links show them, for telemetry', async () => {
		const { sw, inside } = await asking();
		const counted = (l: Fake, bytesIn: number, bytesOut: number) => Object.assign(l, { bytesIn, bytesOut, path: { local: 'host', remote: 'srflx', protocol: 'udp' }, measure: vi.fn(async () => {}) });
		const p = counted(fake('p'), 500, 5), k = counted(fake('k'), 7, 900);
		inside.parent = p;
		inside.kids.add(k);
		const t = sw.telemetry(true);
		expect(t.links).toEqual([
			{ peer: 'p', kind: 'parent', lanes: 1, bytesIn: 500, bytesOut: 5, path: { local: 'host', remote: 'srflx', protocol: 'udp' } },
			{ peer: 'k', kind: 'child', lanes: 1, bytesIn: 7, bytesOut: 900, path: { local: 'host', remote: 'srflx', protocol: 'udp' } }]);
		expect(t.nats).toEqual({});
		expect(p.measure).toHaveBeenCalledTimes(1);
		expect(k.measure).toHaveBeenCalledTimes(1);
		inside.parent = null;
		inside.kids.clear();
		sw.close();
	});
	it('takes children on a relayed parent link once it has the whole film: it serves its own copy', async () => {
		const { sw, inside } = await asking();
		sw.complete = () => true;
		inside.parent = fake('p', false, true);
		const kid = fake('k');
		inside.fromKid(kid, kid, { t: 'attach' });
		expect(kid.sent).toEqual([sw.welcome]);
		expect(kid.closed).toBe(false);
		expect(inside.kids.has(kid)).toBe(true);
		inside.parent = null;
		sw.close();
	});
});

describe('telemetry cards', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const welcome = { t: 'welcome', sizes: [10, 8 * PIECE], video: { type: 'video/mp4', name: 'a.mp4' } } as const;
	const card = (id: string, at: number): Card => ({ id, at, links: [] });
	/** The ids of the cards in the cards messages sent, each checked as a receiver would. */
	const cardsSent = (sent: unknown[]) => sent.filter((m) => (m as { t: string }).t === 'cards').flatMap((m) => {
		const got = message(JSON.parse(JSON.stringify(m)));
		return got.t === 'cards' ? got.cards.map((c) => c.id) : [];
	});
	type Inside = { connect(remote: string, id: string, role: string, relay: boolean, publish?: unknown): Promise<unknown>; fromKid(kid: Fake, link: Fake, m: unknown): void };
	/** A viewer whose dials reach parents that answer an attach with these replies, one each, in turn (an array: a reply
	 * and the messages its parent sends at once after it); its further lanes to them fail. Waits stop listening once
	 * answered, as transport.ts's do. */
	async function viewer(...replies: unknown[]) {
		const sw = new Swarm('film-1', async () => {}, null), inside = sw as unknown as Inside;
		await sw.ready;
		inside.connect = async (_remote, _id, _role, _relay, publish) => {
			const reply = publish ? undefined : replies.shift();
			if (!reply) throw new Error('no lane, no more parents');
			const l = Object.assign(fake(`p${replies.length}`), { id: 'L', stage: 'setup', pc: { createDataChannel: () => ({}) }, channel: () => {}, describe: async () => {},
				ready: async () => {}, fail: () => {}, wait: (_ms: number, _s: string, _m: string, on: (res: (v: unknown) => void) => () => void) => new Promise((res) => {
					let off = () => {}, done = false;
					off = on((v) => { done = true; off(); res(v); });
					if (done) off();
				}) });
			l.send = (m) => { l.sent.push(m); if ((m as { t: string }).t === 'attach') for (const r of Array.isArray(reply) ? reply : [reply]) l.onjson(r); };
			return l;
		};
		return { sw, inside };
	}

	it('asks and answers with cards on attach and welcome, and takes a cards message only as cards, leaving out a bad card', () => {
		expect(message({ t: 'attach', cards: true })).toEqual({ t: 'attach', cards: true });
		expect(message({ t: 'attach', cards: 'yes' })).toEqual({ t: 'attach' });
		expect(message({ ...welcome, cards: true })).toEqual({ ...welcome, cards: true });
		expect(message({ t: 'cards', cards: [card('a', 1)] })).toEqual({ t: 'cards', cards: [card('a', 1)] });
		expect(message({ t: 'cards', cards: 'x' })).toEqual({ t: 'cards', cards: [] });
		expect(message({ t: 'cards', cards: [{ ...card('b', 1), at: -1 }, card('a', 1)] })).toEqual({ t: 'cards', cards: [card('a', 1)] });
	});
	it('keeps the welcome it was sent without cards, so the next parent’s, without, is the same film', async () => {
		const { sw } = await viewer({ ...welcome, cards: true }, welcome);
		const first = (await sw.attach(['x'])) as unknown as Fake;
		expect(first.sent[0]).toEqual({ t: 'attach', cards: true });
		expect(JSON.stringify(sw.welcome)).toBe(JSON.stringify(welcome));
		first.closed = true;
		first.onclose();
		expect(await sw.attach(['y'])).not.toBe(null);
		expect(sw.lastFailure).toBe(null);
		sw.close();
	});
	it('passes cards down and up the tree, never back, and only to links that take them', async () => {
		const { sw, inside } = await viewer({ ...welcome, cards: true });
		sw.self = { me: 'b', member: () => true, about: () => ({ mapping: 'stable' }) };
		const a = (await sw.attach(['a'])) as unknown as Fake;
		const k = fake('k'), old = fake('old');
		inside.fromKid(k, k, { t: 'attach', cards: true });
		inside.fromKid(old, old, { t: 'attach' });
		expect(k.sent).toEqual([{ ...welcome, cards: true }]);
		expect(old.sent).toEqual([welcome]);
		a.onjson({ t: 'cards', cards: [card('a', Date.now())] });
		inside.fromKid(k, k, { t: 'cards', cards: [card('k', Date.now())] });
		vi.advanceTimersByTime(5000);
		expect(cardsSent(k.sent).sort()).toEqual(['a', 'b']);
		expect(cardsSent(a.sent).sort()).toEqual(['b', 'k']);
		expect(old.sent.filter((m) => (m as { t: string }).t === 'cards')).toEqual([]);
		expect(sw.telemetry().cards.map((c) => c.id).sort()).toEqual(['a', 'k']);
		sw.close();
	});
	it('can’t take cards its parent sends at once after the welcome: they come at the parent’s next card', async () => {
		const { sw } = await viewer([{ ...welcome, cards: true }, { t: 'cards', cards: [card('a', Date.now())] }]);
		sw.self = { me: 'b', member: () => true, about: () => ({ mapping: 'stable' }) };
		const a = (await sw.attach(['a'])) as unknown as Fake;
		expect(sw.telemetry().cards).toEqual([]);
		a.onjson({ t: 'cards', cards: [card('a', Date.now())] });
		expect(sw.telemetry().cards.map((c) => c.id)).toEqual(['a']);
		sw.close();
	});
	it('sends a new child that takes cards every card at its next card, then only what changed', async () => {
		const { sw, inside } = await viewer({ ...welcome, cards: true });
		sw.self = { me: 'b', member: () => true, about: () => ({ mapping: 'stable' }) };
		const a = (await sw.attach(['a'])) as unknown as Fake;
		a.onjson({ t: 'cards', cards: [card('a', Date.now())] });
		vi.advanceTimersByTime(5000);
		const k = fake('k');
		inside.fromKid(k, k, { t: 'attach', cards: true });
		expect(k.sent).toEqual([{ ...welcome, cards: true }]);
		vi.advanceTimersByTime(5000);
		expect(cardsSent(k.sent).sort()).toEqual(['a', 'b']);
		k.sent.length = 0;
		vi.advanceTimersByTime(5000);
		expect(cardsSent(k.sent)).toEqual(['b']);
		sw.close();
	});
	it('takes no cards and writes none while it doesn’t know who it is to the room', async () => {
		const { sw } = await viewer({ ...welcome, cards: true });
		const a = (await sw.attach(['a'])) as unknown as Fake;
		a.onjson({ t: 'cards', cards: [card('a', Date.now())] });
		vi.advanceTimersByTime(5000);
		expect(sw.telemetry().cards).toEqual([]);
		expect(cardsSent(a.sent)).toEqual([]);
		sw.close();
	});
});
