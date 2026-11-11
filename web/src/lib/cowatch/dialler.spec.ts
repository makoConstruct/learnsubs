import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialler, type DialHost, type How } from './dialler';
import { Channel, FakePc, type Wire as Joins } from './testing/fake-rtc';
import { Link } from './transport';
import { ConnectionError, failure, type SignalBody } from './webrtc';

const LABEL = 'test/1';
type About = { join: boolean; extra: boolean };
type Sent = { from: string; to: string; id: string; k: SignalBody['k']; s: SignalBody; how: How };
type Peer = {
	key: string; dialler: Dialler; host: DialHost;
	made: { remote: string; id: string; role: string; relay: boolean; about: About }[];
	links: Link[]; opened: { link: Link; about: About & { mine: boolean } }[];
};
const pair = (a: string, b: string) => [a, b].sort().join(' ');
const tick = async (n = 20) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const pass = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await tick(); };

/** Peers whose diallers reach each other by a signal path the test controls. Keys order as strings: 'a' is the lowest. */
class Wire implements Joins {
	gathering = false;
	pcs = new Map<string, FakePc>();
	peers = new Map<string, Peer>();
	sent: Sent[] = [];
	convex = new Set<string>(); // pairs whose signals go through Convex
	convexFrom = new Set<string>(); // peers whose own dials' signals do: they know no way over links
	blocked: ((offerer: FakePc) => boolean)[] = []; // channels that never open
	drop: (s: Sent) => boolean = () => false; // lost on the way
	untaken: (s: Sent) => boolean = () => false; // nothing took it: the send fails
	seq = 0;

	join(offerer: FakePc) {
		const answerer = this.pcs.get(`answerer ${offerer.id}`), dc = offerer.dc!;
		if (!answerer || this.blocked.some((b) => b(offerer))) return;
		const end = new Channel(dc.label, answerer.me, answerer.remote, this);
		end.other = dc; dc.other = end;
		answerer.dc = end;
		end.readyState = dc.readyState = 'open';
		answerer.ondatachannel?.({ channel: end });
		dc.onopen?.(new Event('open'));
	}
	block(a: string, b: string, only: (pc: FakePc) => boolean = () => true) { this.blocked.push((pc) => pair(pc.me, pc.remote) === pair(a, b) && only(pc)); }
	through(a: string, b: string, how: How) { return how.sure || this.convex.has(pair(a, b)) || this.convexFrom.has(a); }
	kinds(from?: string) { return this.sent.filter((s) => !from || s.from === from).map((s) => s.k); }

	peer(key: string, over: Partial<DialHost> = {}): Peer {
		const wire = this, made: Peer['made'] = [], links: Link[] = [], opened: Peer['opened'] = [];
		const host: DialHost = {
			me: key, channel: { label: LABEL, ordered: true },
			compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
			async make(remote, id, role, publish, relay, about) {
				const pc = new FakePc(wire, key, remote, id);
				wire.pcs.set(`${role} ${id}`, pc);
				const link = new Link(remote, id, pc as unknown as RTCPeerConnection, role, publish, () => {}, relay, LABEL);
				made.push({ remote, id, role, relay, about });
				links.push(link);
				return link;
			},
			async send(remote, id, s, how) {
				const sent = { from: key, to: remote, id, k: s.k, s, how };
				wire.sent.push(sent);
				if (wire.untaken(sent)) throw new Error('not taken');
				if (wire.drop(sent)) return;
				const seq = ++wire.seq, convex = wire.through(key, remote, how);
				await Promise.resolve();
				void wire.peers.get(remote)?.dialler.onSignal(key, id, s, seq, convex);
			},
			throughConvex: (remote, _id, how) => wire.through(key, remote, how),
			answers: () => 'take',
			opened: (link, about) => { opened.push({ link, about }); },
			...over
		};
		const p = { key, dialler: new Dialler(host), host, made, links, opened };
		this.peers.set(key, p);
		return p;
	}
	candidate(of: Peer, at = 0) {
		const pc = [...this.pcs.values()].filter((p) => p.me === of.key)[at] as unknown as { onicecandidate: (e: { candidate: null }) => void };
		pc.onicecandidate({ candidate: null });
	}
}

let wire: Wire;
const failed = async (p: Promise<unknown>) => { const e = await p.then(() => null, (e: unknown) => e); return e instanceof ConnectionError ? e.failure : e; };
beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
	wire = new Wire();
});
afterEach(() => {
	for (const p of wire.peers.values()) { p.dialler.close(); for (const l of p.links) l.close(); }
	vi.useRealTimers();
});

describe('a dial', () => {
	it('offers, is answered, and is the dial\'s once its channel opens; the other end is told it opened', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		const got = await a.dialler.dial('b');
		expect(got.mine).toBe(true);
		expect(got.link).toBe(a.links[0]);
		expect(a.made.map((m) => m.role)).toEqual(['offerer']);
		expect(b.made.map((m) => m.role)).toEqual(['answerer']);
		expect(wire.kinds()).toEqual(['offer', 'answer']);
		await tick();
		expect(a.opened.map((o) => o.about)).toEqual([{ mine: true, join: false, extra: false }]);
		expect(b.opened.map((o) => [o.link, o.about])).toEqual([[b.links[0], { mine: false, join: false, extra: false }]]);
		expect(a.dialler.busy + b.dialler.busy).toBe(0);
	});

	it('has 10 s to open over links and 15 s through Convex', async () => {
		for (const [convex, ms] of [[false, 10_000], [true, 15_000]] as const) {
			wire = new Wire();
			const a = wire.peer('a');
			wire.peer('b');
			if (convex) wire.convex.add('a b');
			wire.block('a', 'b');
			const dial = a.dialler.dial('b', { once: true });
			dial.catch(() => {});
			await pass(ms - 100);
			expect(a.links[0].closed).toBe(false);
			await pass(200);
			expect(a.links[0].closed).toBe(true);
			expect(await failed(dial)).toMatchObject({ stage: 'ice', code: 'channelNotOpened' });
		}
	});

	it('that fails is tried once the other way: this end asks, the other offers', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		let joins = 0;
		wire.block('a', 'b', () => joins++ === 0); // the first link's channel never opens
		const dial = a.dialler.dial('b');
		await pass(10_100);
		const got = await dial;
		expect(a.made.map((m) => m.role)).toEqual(['offerer', 'answerer']);
		expect(b.made.map((m) => m.role)).toEqual(['answerer', 'offerer']);
		expect(got).toEqual({ link: a.links[1], mine: true });
		expect(wire.kinds('a')).toEqual(['offer', 'error', 'reverse', 'answer']);
		expect(b.opened).toHaveLength(1);
	});

	it('asks for relays on the second try only if the first found no path', async () => {
		for (const stage of ['ice', 'channel', 'answer', 'signalling'] as const) {
			wire = new Wire();
			const a = wire.peer('a');
			wire.peer('b');
			wire.drop = (s) => s.k === 'offer' && s.from === 'a'; // the first try's offer is lost, so its link stays to be failed
			const dial = a.dialler.dial('b');
			await tick();
			a.links[0].fail(failure(stage, 'attemptFailed'));
			await dial;
			expect(a.made.map((m) => m.relay), stage).toEqual([false, stage === 'ice']);
		}
	});

	it('sends a join\'s second try sure, and no other dial\'s', async () => {
		for (const join of [true, false]) {
			wire = new Wire();
			const a = wire.peer('a');
			wire.peer('b');
			wire.drop = (s) => s.k === 'offer' && s.from === 'a';
			const dial = a.dialler.dial('b', { join });
			await tick();
			a.links[0].fail(failure('answer', 'noAnswer'));
			await dial;
			const signals = wire.sent.filter((s) => s.from === 'a');
			expect(signals.find((s) => s.k === 'offer')!.how, String(join)).toEqual({ join, extra: false, sure: false });
			expect(signals.find((s) => s.k === 'reverse')!.how, String(join)).toEqual({ join, extra: false, sure: join });
		}
	});

	it('is not tried again when the other end failed at the welcome, when its group is won, or when made once', async () => {
		const once = async (how: Parameters<Dialler['dial']>[1], fail: (a: Peer) => void) => {
			wire = new Wire();
			const a = wire.peer('a');
			wire.peer('b');
			wire.drop = (s) => s.k === 'offer';
			const dial = a.dialler.dial('b', how);
			await tick();
			fail(a);
			const e = await failed(dial);
			expect(a.made).toHaveLength(1);
			return e;
		};
		expect(await once({}, (a) => a.links[0].fail(failure('welcome', 'noRoom')))).toMatchObject({ stage: 'welcome', code: 'noRoom' });
		const group = { done: false };
		expect(await once({ group }, (a) => { group.done = true; a.links[0].fail(failure('ice', 'iceNoPath')); })).toMatchObject({ stage: 'ice' });
		expect(await once({ once: true }, (a) => a.links[0].fail(failure('ice', 'iceNoPath')))).toMatchObject({ stage: 'ice', code: 'iceNoPath' });
	});

	it('whose signal nobody takes fails at once, at signalling, and goes to its second try without waiting out the timeout', async () => {
		const a = wire.peer('a');
		wire.peer('b');
		wire.untaken = (s) => s.k === 'offer' && s.from === 'a';
		const got = await a.dialler.dial('b');
		expect(a.links[0].problem).toMatchObject({ stage: 'signalling', code: 'deliverFail.offer' });
		expect(got.link).toBe(a.links[1]);
	});

	it('that fails tells the other end the stage, or that it was cancelled; not when the other end said so first', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		wire.block('a', 'b');
		const dial = a.dialler.dial('b', { once: true });
		await tick();
		a.links[0].fail(failure('channel', 'channelError'));
		expect(await failed(dial)).toMatchObject({ stage: 'channel' });
		await tick();
		expect(wire.sent.at(-1)).toMatchObject({ from: 'a', k: 'error', s: { k: 'error', stage: 'channel' } });
		expect(b.links[0].problem).toMatchObject({ stage: 'channel', code: 'remoteFailed' });
		expect(wire.kinds('b')).toEqual(['answer']); // it was told: it says nothing back

		const again = a.dialler.dial('b', { once: true });
		await tick();
		a.links[1].close(); // let go, with no failure of its own
		expect(await failed(again)).toMatchObject({ code: 'peerClosed' });
		await tick();
		expect(wire.sent.at(-1)).toMatchObject({ from: 'a', k: 'cancel' });
		expect(b.links[1].closed).toBe(true);
	});

	it('the other end cancelling it, or failing at a stage it names, is how the dial failed', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		wire.block('a', 'b');
		const dial = a.dialler.dial('b', { once: true });
		await tick();
		b.links[0].close();
		expect(await failed(dial)).toMatchObject({ stage: 'signalling', code: 'remoteCancelled' });
		const again = a.dialler.dial('b', { once: true });
		await tick();
		b.links[1].fail(failure('answer', 'offerAnswer'));
		expect(await failed(again)).toMatchObject({ stage: 'answer', code: 'remoteFailed' });
	});

	it('starts with the direction that worked last time with that peer', async () => {
		const a = wire.peer('a');
		wire.peer('b');
		const first = await a.dialler.dial('b', { ask: true, extra: true });
		expect(wire.kinds('a')).toEqual(['reverse', 'answer']);
		first.link.close();
		await tick();
		wire.sent = [];
		await a.dialler.dial('b', { extra: true });
		expect(wire.kinds('a')).toEqual(['reverse', 'answer']);
	});
});

describe('candidates', () => {
	it('trickle over links, and go whole in the description through Convex, none after', async () => {
		const a = wire.peer('a');
		wire.peer('b');
		await a.dialler.dial('b', { extra: true });
		expect(wire.sent.map((s) => 'whole' in s.s && s.s.whole)).toEqual([false, false]);
		wire.candidate(a);
		await pass(200);
		expect(wire.kinds().at(-1)).toBe('ice');

		wire.convex.add('a c');
		wire.peer('c');
		wire.sent = [];
		await a.dialler.dial('c');
		expect(wire.sent.map((s) => [s.k, 'whole' in s.s && s.s.whole])).toEqual([['offer', true], ['answer', true]]);
		wire.candidate(a, 1);
		await pass(200);
		expect(wire.kinds()).toEqual(['offer', 'answer']);
	});

	it('that arrive before their offer wait for it; for a link that is over they are dropped', async () => {
		const b = wire.peer('b');
		const c = { candidate: 'candidate:1 1 udp 1 192.0.2.1 9 typ host', sdpMid: '0', sdpMLineIndex: 0 };
		await b.dialler.onSignal('a', 'L1', { k: 'ice', candidates: [c] }, 1);
		await b.dialler.onSignal('a', 'L1', { k: 'offer', sdp: 'offer L1' }, 2);
		await tick();
		expect(wire.pcs.get('answerer L1')!.added).toEqual([c]);

		await b.dialler.onSignal('a', 'L2', { k: 'ice', candidates: [c] }, 3);
		await b.dialler.onSignal('a', 'L2', { k: 'cancel' }, 4);
		await b.dialler.onSignal('a', 'L2', { k: 'offer', sdp: 'offer L2' }, 5);
		await tick();
		expect(b.made.map((m) => m.id)).toEqual(['L1']);
	});
});

describe('a link that is over', () => {
	it('is remembered: a late answer or offer for it does nothing', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		const { link } = await a.dialler.dial('b');
		link.close();
		await tick();
		const made = [a.made.length, b.made.length];
		await a.dialler.onSignal('b', link.id, { k: 'answer', sdp: 'late' }, 90);
		await b.dialler.onSignal('a', link.id, { k: 'offer', sdp: 'late' }, 91);
		await tick();
		expect([a.made.length, b.made.length]).toEqual(made);
	});

	it('link ids are each peer\'s own: two peers using the same id each get a link', async () => {
		const b = wire.peer('b');
		await b.dialler.onSignal('a', 'same', { k: 'offer', sdp: 'o', extra: true }, 1);
		await b.dialler.onSignal('c', 'same', { k: 'offer', sdp: 'o', extra: true }, 2);
		await b.dialler.onSignal('c', 'same', { k: 'cancel' }, 3);
		await tick();
		expect(b.made.map((m) => m.remote)).toEqual(['a', 'c']);
		expect(b.links.map((l) => l.closed)).toEqual([false, true]);
	});

	it('a signal about a link from a peer it isn\'t with does nothing to it', async () => {
		const a = wire.peer('a');
		wire.peer('b');
		wire.block('a', 'b');
		const dial = a.dialler.dial('b', { once: true });
		dial.catch(() => {});
		await tick();
		await a.dialler.onSignal('c', a.made[0].id, { k: 'cancel' }, 50);
		await a.dialler.onSignal('c', a.made[0].id, { k: 'error', stage: 'ice' }, 51);
		expect(a.links[0].closed).toBe(false);
	});

	it('closing the dialler ends dials under way, rejects them, tells nobody, and leaves open links alone', async () => {
		const a = wire.peer('a');
		wire.peer('b');
		wire.peer('c');
		const open = await a.dialler.dial('b');
		wire.block('a', 'c');
		const dial = a.dialler.dial('c');
		await tick();
		wire.sent = [];
		a.dialler.close();
		expect(await failed(dial)).toMatchObject({ stage: 'setup', code: 'connectionsClosed' });
		expect(a.links[1].closed).toBe(true);
		expect(open.link.closed).toBe(false);
		expect(wire.kinds('a')).toEqual([]);
		expect(await failed(a.dialler.dial('b', { extra: true }))).toMatchObject({ code: 'connectionsClosed' });
	});
});

describe('the main link to a peer', () => {
	it('is one: a second dial while one is under way, or open, gets the same link', async () => {
		const a = wire.peer('a');
		wire.peer('b');
		const one = a.dialler.dial('b'), two = a.dialler.dial('b');
		expect(a.dialler.dialling('b')).toBe(true);
		const [x, y] = await Promise.all([one, two]);
		expect(y.link).toBe(x.link);
		expect((await a.dialler.dial('b')).link).toBe(x.link);
		expect(a.made).toHaveLength(1);
		expect(a.dialler.dialling('b')).toBe(false);
	});

	for (const convex of [false, true]) it(`two peers dialling each other end with one link, the lower key's offer${convex ? ', through Convex too, each description whole' : ''}`, async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		if (convex) wire.convex.add('a b');
		const [x, y] = await Promise.all([a.dialler.dial('b'), b.dialler.dial('a')]);
		await tick();
		expect(x).toEqual({ link: a.links[0], mine: true });
		expect(y).toEqual({ link: b.links[1], mine: false }); // the higher key answered the lower's offer
		expect(a.made.map((m) => m.role)).toEqual(['offerer']);
		expect(b.made.map((m) => m.role)).toEqual(['offerer', 'answerer']);
		expect(b.links[0].closed).toBe(true);
		expect([a.opened.length, b.opened.length]).toEqual([1, 1]);
		// Neither told the other it failed, and neither has anything under way.
		expect(wire.kinds()).toEqual(expect.not.arrayContaining(['cancel', 'error']));
		expect(a.dialler.busy + b.dialler.busy).toBe(0);
		if (convex) expect(wire.sent.every((s) => s.k === 'ice' || ('whole' in s.s && s.s.whole))).toBe(true);
	});

	it('of two crossing dials, one whose signals come through Convex wins over one sent over links, whatever the keys: the one over links may never be heard', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		wire.convexFrom.add('b'); // b knows no way to a over links
		wire.drop = (s) => s.from === 'a' && !s.how.sure; // and a's way to b is a route that has gone
		const [x, y] = await Promise.all([a.dialler.dial('b'), b.dialler.dial('a')]);
		await tick();
		expect([x.mine, y.mine]).toEqual([false, true]); // b's dial, though a's key is lower
		expect(a.made.map((m) => m.role)).toEqual(['offerer', 'answerer']);
		expect(b.made.map((m) => m.role)).toEqual(['offerer']);
		expect(a.links.filter((l) => !l.closed)).toHaveLength(1);
		expect(a.dialler.busy + b.dialler.busy).toBe(0);
	});

	it('one end asking while the other offers still ends with one link, the lower key\'s dial', async () => {
		for (const [asker, offerer] of [['a', 'b'], ['b', 'a']]) {
			wire = new Wire();
			const p = { [asker]: wire.peer(asker), [offerer]: wire.peer(offerer) };
			const [x, y] = await Promise.all([p[asker].dialler.dial(offerer, { ask: true }), p[offerer].dialler.dial(asker)]);
			await tick();
			expect([x.mine, y.mine], asker).toEqual([asker === 'a', offerer === 'a']);
			expect(p.a.links.filter((l) => !l.closed)).toHaveLength(1);
			expect(p.b.links.filter((l) => !l.closed)).toHaveLength(1);
			expect(p.a.dialler.busy + p.b.dialler.busy).toBe(0);
		}
	});

	it('whoever waits on the other end\'s dial is not told the pair can\'t connect when its first try fails: its second may yet open', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		let joins = 0;
		wire.block('a', 'b', () => joins++ === 0); // a's first try finds no path
		const dial = a.dialler.dial('b');
		await tick();
		const waiting = b.dialler.dial('a'); // b wants a too: it waits on a's dial
		expect(b.made.map((m) => m.role)).toEqual(['answerer']);
		await pass(10_100);
		// Not at 'ice' or 'channel', which its owner would take for a pair that can't connect: the dial wasn't b's.
		expect(await failed(waiting)).toEqual({ stage: 'signalling', code: 'remoteFailed' });
		expect((await dial).mine).toBe(true); // a's second try, the other way
		expect(b.opened).toHaveLength(1);
		expect((await b.dialler.dial('a')).link).toBe(b.opened[0].link);
	});

	it('an offer older than the signal that made the present link is dropped', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		wire.seq = 100;
		await a.dialler.dial('b');
		await b.dialler.onSignal('a', 'older', { k: 'offer', sdp: 'o' }, 5);
		await tick();
		expect(b.made).toHaveLength(1);
		expect(b.links[0].closed).toBe(false);
	});

	it('a newer offer from a peer with an open link replaces it: the old link closes, and the new one is the main', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		await a.dialler.dial('b');
		await tick();
		wire.sent = [];
		await b.dialler.onSignal('a', 'reloaded', { k: 'offer', sdp: 'o' }, 999);
		await tick();
		expect(b.links[0].closed).toBe(true);
		expect(b.made.map((m) => [m.id, m.role])).toEqual([[a.made[0].id, 'answerer'], ['reloaded', 'answerer']]);
		expect(wire.kinds('b')).toEqual(['answer']); // the old link was open: nobody is told it failed
		const waiting = b.dialler.dial('a'); // it waits on the one being made, and makes no other
		waiting.catch(() => {});
		await tick();
		expect(b.made).toHaveLength(2);
	});

	it('a refused dial is told cancel and nothing is made; an ignored one gets no reply', async () => {
		const a = wire.peer('a'), b = wire.peer('b', { answers: () => 'refuse' }), c = wire.peer('c', { answers: () => 'ignore' });
		expect(await failed(a.dialler.dial('b', { once: true }))).toMatchObject({ stage: 'signalling', code: 'remoteCancelled' });
		expect(b.made).toEqual([]);
		const dial = a.dialler.dial('c', { once: true });
		dial.catch(() => {});
		await tick();
		expect(c.made).toEqual([]);
		expect(wire.kinds('c')).toEqual([]);
	});
});

describe('an extra link', () => {
	it('is beside the main one: it neither waits on it nor crosses with it, and its offer says extra', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		const main = await a.dialler.dial('b');
		wire.sent = [];
		const [x, y] = await Promise.all([a.dialler.dial('b', { extra: true }), b.dialler.dial('a', { extra: true })]);
		await tick();
		expect(new Set([main.link, x.link, a.links[2]]).size).toBe(3);
		expect([x.mine, y.mine]).toEqual([true, true]);
		expect(main.link.closed).toBe(false);
		expect(wire.sent.filter((s) => s.k === 'offer').map((s) => s.s)).toEqual([expect.objectContaining({ extra: true }), expect.objectContaining({ extra: true })]);
		expect(a.links.filter((l) => !l.closed)).toHaveLength(3);
	});

	it('several to one peer at once are several links', async () => {
		const a = wire.peer('a'), b = wire.peer('b');
		const got = await Promise.all([1, 2, 3].map(() => a.dialler.dial('b', { extra: true, once: true })));
		expect(new Set(got.map((g) => g.link)).size).toBe(3);
		expect(b.made).toHaveLength(3);
	});
});

describe('what an offer says', () => {
	it('join and extra reach the answering end\'s make, answers and opened, on an offer and on a request for one', async () => {
		for (const ask of [false, true]) {
			wire = new Wire();
			const asked: unknown[] = [];
			const a = wire.peer('a'), b = wire.peer('b', { answers: (_r, _id, about) => { asked.push(about); return 'take'; } });
			await a.dialler.dial('b', { join: true, ask });
			await a.dialler.dial('b', { extra: true, ask });
			await tick();
			expect(asked).toEqual([{ join: true, extra: false }, { join: false, extra: true }]);
			expect(b.made.map((m) => m.about)).toEqual(asked);
			expect(b.opened.map((o) => o.about)).toEqual([{ mine: false, join: true, extra: false }, { mine: false, join: false, extra: true }]);
		}
	});
});
