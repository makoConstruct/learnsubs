import { beforeEach, describe, expect, it } from 'vitest';
import { CHAT_SHOWN, FUTURE_MS, MAX_FILM, STALE_MS } from '../../../../convex/cowatchRules';
import { RoomState } from './state';
import type { Body, Key, Rec } from './wire';

const AT = 1_790_000_000_000;
const ROOT = 'root', A = 'alice', B = 'bob', C = 'carol', D = 'dave', ME = 'me';
let now = AT, seq = 0;
beforeEach(() => { now = AT; seq = 0; });

const room = (me = ME) => new RoomState({ root: ROOT, me, now: () => now });
const rec = (author: Key, at: number, body: Body, s = ++seq): Rec => ({ author, seq: s, at, body, sig: new Uint8Array(64) });
const say = (author: Key, at: number, text = 'hi', s?: number) => rec(author, at, { kind: 'chat', text }, s);
const status = (author: Key, at: number, more: Partial<Extract<Body, { kind: 'status' }>> = {}) =>
	rec(author, at, { kind: 'status', lag: 0, joining: false, unreachable: false, relay: false, leaving: false, neighbours: [], ...more });
const look = (author: Key, at: number, name = author) => rec(author, at, { kind: 'look', name, hue: 10, angle: 90 });
const grant = (author: Key, at: number, subject: Key | null, on = true) => rec(author, at, { kind: 'grant', subject, on });
const rootGrant = (subject: Key, at = AT - 60_000) => grant(ROOT, at, subject);
const pause = (author: Key, at: number, pos = 5) => rec(author, at, { kind: 'playback', paused: true, pos, rate: 1, seek: false, start: at });
const play = (author: Key, at: number, start: number, pos = 5) => rec(author, at, { kind: 'playback', paused: false, pos, rate: 1, seek: false, start });
const seek = (author: Key, at: number, pos = 9) => rec(author, at, { kind: 'playback', paused: true, pos, rate: 1, seek: true, start: at });
const film = (author: Key, at: number, id = 'film-id-long-enough-for-a-film', more: Partial<Extract<Body, { kind: 'film' }>> = {}) =>
	rec(author, at, { kind: 'film', id, title: 'A Film', size: 1000, type: 'video/mp4', duration: 60, source: author, paused: true, pos: 12, rate: 1, ...more });
const texts = (s: RoomState) => s.chat().map((m) => m.text);
const controllers = (s: RoomState, at?: number) => [A, B, C, D, ME].filter((k) => s.hasControl(k, at));
function* permutations<T>(xs: T[]): Generator<T[]> {
	if (xs.length < 2) return void (yield xs);
	for (let i = 0; i < xs.length; i++) for (const p of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) yield [xs[i], ...p];
}

describe('chat', () => {
	it('dedupes by author and sequence', () => {
		const s = room(), m = say(A, AT);
		expect(s.apply(m)).toBe(true);
		expect(s.apply(m)).toBe(false);
		expect(s.apply(say(A, AT - 5000, 'other', m.seq))).toBe(false);
		expect(s.apply(say(B, AT, 'other', m.seq))).toBe(true);
		expect(texts(s)).toEqual(['hi', 'other']);
	});

	it('shows what it has as one message', () => {
		const s = room();
		s.apply(rec(A, AT, { kind: 'chat', film: 'abcdefgh', t: 61.5, text: 'hello' }, 7));
		expect(s.chat()).toEqual([{ _id: `${A}:7`, at: AT, peer: A, text: 'hello', film: 'abcdefgh', t: 61.5 }]);
	});

	it('keeps arrival order among live messages', () => {
		const s = room();
		s.apply(say(A, AT, 'later'));
		s.apply(say(B, AT - 600, 'crossed on the way'));
		expect(texts(s)).toEqual(['later', 'crossed on the way']);
	});

	it('sorts older records into place when given a batch through missing', () => {
		const them = room(), s = room();
		for (const [t, x] of [[0, 'a'], [30_000, 'c'], [90_000, 'e']] as const) them.apply(say(A, AT - 100_000 + t, x));
		for (const [t, x] of [[10_000, 'b'], [60_000, 'd']] as const) them.apply(say(B, AT - 100_000 + t, x));
		s.apply(say(C, AT, 'mine'));
		const batch = them.missing(s.vector());
		expect(batch.map((r) => (r.body as { text: string }).text)).toEqual(['a', 'b', 'c', 'd', 'e']);
		for (const r of batch) expect(s.apply(r)).toBe(true);
		expect(texts(s)).toEqual(['a', 'b', 'c', 'd', 'e', 'mine']);
	});

	it(`keeps the latest ${CHAT_SHOWN}`, () => {
		const s = room(), all = Array.from({ length: CHAT_SHOWN + 5 }, (_, i) => say(A, AT - 1_000_000 + i * 500, `${i}`));
		for (const r of all) s.apply(r);
		expect(texts(s)).toEqual(all.slice(5).map((r) => (r.body as { text: string }).text));
		expect(s.apply(all[0]), 'older than all it keeps').toBe(false);
		expect(s.records().filter((r) => r.body.kind === 'chat')).toEqual(all.slice(5));
	});

	it('rejects a record under 500 ms after the author\'s previous by at, whatever order they come in', () => {
		const s = room();
		expect(s.apply(say(A, AT))).toBe(true);
		expect(s.apply(say(A, AT + 499))).toBe(false);
		expect(s.apply(say(A, AT + 500))).toBe(true);
		expect(s.apply(say(B, AT + 1))).toBe(true);
		expect(s.apply(say(A, AT - 499))).toBe(false);
		expect(s.apply(say(A, AT - 600_000))).toBe(true);
	});

	it('takes a burst an author spaced out, however fast it arrives', () => {
		const s = room();
		for (let i = 0; i < 20; i++) expect(s.apply(say(A, AT - 60_000 + i * 500))).toBe(true);
	});
});

describe('status and look', () => {
	it('shows a peer from the newest status per author, in the look newest per author', () => {
		const s = room();
		s.apply(look(A, AT - 5000, 'Old'));
		expect(s.apply(look(A, AT - 1000, 'New'))).toBe(true);
		expect(s.apply(look(A, AT - 3000, 'Stale'))).toBe(false);
		s.apply(rootGrant(A));
		expect(s.apply(status(A, AT - 2000, { lag: 1 }))).toBe(true);
		expect(s.apply(status(A, AT, { lag: 2, joining: true, unreachable: true, relay: true, film: 'abcdefgh', wait: AT + 90_000 }))).toBe(true);
		expect(s.apply(status(A, AT - 1000, { lag: 3 }))).toBe(false);
		expect(s.view().peers).toEqual([{
			_id: A, name: 'New', hue: 10, angle: 90, control: true, online: true, film: 'abcdefgh', unreachable: true, joining: true, lag: 2, readyAt: AT + 90_000, relay: true
		}]);
	});

	it('shows a peer whose look hasn\'t come yet', () => {
		const s = room();
		s.apply(status(A, AT, { wait: null }));
		expect(s.view().peers).toEqual([{ _id: A, name: '', hue: 220, angle: 0, control: false, online: true, unreachable: false, joining: false, lag: 0, readyAt: null }]);
	});

	it('takes at most one status a second from an author', () => {
		const s = room();
		expect(s.apply(status(A, AT - 5000, { lag: 1 }))).toBe(true);
		expect(s.apply(status(A, AT - 4001, { lag: 2 }))).toBe(false);
		expect(s.apply(status(A, AT - 4000, { lag: 3 }))).toBe(true);
		expect(s.view().peers[0].lag).toBe(3);
	});

	it('a goodbye counts straight after a status, but not after a goodbye', () => {
		const s = room();
		s.apply(status(A, AT));
		expect(s.apply(status(A, AT + 1, { leaving: true }))).toBe(true);
		expect(s.apply(status(A, AT + 2, { leaving: true }))).toBe(false);
	});

	it('a peer silent past STALE_MS leaves peers and shows in gone while a kept message of theirs needs its look', () => {
		const s = room();
		s.apply(status(A, AT));
		s.apply(look(A, AT));
		s.apply(say(A, AT));
		now = AT + STALE_MS;
		expect(s.expire()).toEqual([]);
		expect(s.view().peers.map((p) => p._id)).toEqual([A]);
		now = AT + STALE_MS + 1;
		expect(s.expire()).toEqual([A]);
		const v = s.view();
		expect(v.peers).toEqual([]);
		expect(v.gone).toEqual([{ _id: A, name: A, hue: 10, angle: 90 }]);
		now += 200_000;
		for (let i = 0; i < CHAT_SHOWN; i++) s.apply(say(B, now - i * 500));
		expect(s.view().gone).toEqual([]);
		s.expire();
		expect(s.snapshot().filter((r) => r.body.kind === 'look'), 'nothing left needs it').toEqual([]);
	});

	it('a look waiting for its peer\'s first status survives an expiry', () => {
		const s = room();
		s.apply(look(A, AT - 3_600_000));
		s.expire();
		s.apply(status(A, AT));
		expect(s.view().peers[0].name).toBe(A);
	});

	it('a leaving status removes it at once, and no earlier one brings it back', () => {
		const s = room();
		s.apply(status(A, AT - 3000));
		s.apply(look(A, AT - 3000));
		s.apply(say(A, AT - 3000));
		expect(s.apply(status(A, AT, { leaving: true }))).toBe(true);
		expect(s.view().peers).toEqual([]);
		expect(s.view().gone.map((p) => p._id)).toEqual([A]);
		expect(s.apply(status(A, AT - 1000))).toBe(false);
		now = AT + STALE_MS + 1;
		expect(s.expire(), 'it said goodbye').toEqual([]);
	});

	it('a status already past STALE_MS doesn\'t bring a peer back', () => {
		const s = room();
		expect(s.apply(status(A, AT - STALE_MS - 1))).toBe(false);
		expect(s.view().peers).toEqual([]);
	});

	it('this browser doesn\'t expire itself', () => {
		const s = room();
		s.apply(status(ME, AT));
		now = AT + STALE_MS * 2;
		expect(s.expire()).toEqual([]);
		expect(s.view().peers.map((p) => p._id)).toEqual([ME]);
	});

	it('chat, status and look need no control', () => {
		const s = room();
		for (const r of [say(A, AT), status(A, AT), look(A, AT)]) expect(s.apply(r)).toBe(true);
		expect(s.hasControl(A)).toBe(false);
	});
});

describe('grant replay', () => {
	const log = () => [
		rootGrant(A, AT - 10_000),
		grant(A, AT - 9000, B),
		grant(B, AT - 8000, C),
		grant(A, AT - 7000, B, false),
		grant(B, AT - 6000, D), // B no longer has control
		grant(C, AT - 5000, null),
		grant(D, AT - 4000, null, false) // allowed by `everyone`, and it leaves D with control
	];

	it('gives the same controllers in every arrival order', () => {
		const statements = log();
		const steps = statements.map((r) => r.at);
		const expected = [
			[A], [A, B], [A, B, C], [A, C], [A, C], [A, B, C, D, ME], [A, C, D]
		];
		for (const order of permutations(statements)) {
			const s = room();
			for (const r of order) s.apply(r);
			steps.forEach((at, i) => expect(controllers(s, at)).toEqual(expected[i]));
			expect(controllers(s)).toEqual([A, C, D]);
			expect(s.hasControl(A, AT - 10_001)).toBe(false);
			expect(!!s.view().everyone).toBe(false);
		}
	});

	it('a statement from someone without control at its timestamp doesn\'t count', () => {
		const s = room();
		s.apply(rootGrant(A, AT - 5000));
		expect(s.apply(grant(B, AT - 4000, C)), 'B has none').toBe(false);
		s.apply(grant(A, AT - 2000, B));
		expect(s.hasControl(C)).toBe(false);
		expect(s.apply(grant(B, AT - 3000, D)), 'B had none then').toBe(false);
		expect(s.hasControl(D)).toBe(false);
	});

	it('a revocation leaving nobody with control is ignored', () => {
		const s = room();
		s.apply(rootGrant(A, AT - 5000));
		s.apply(grant(A, AT - 4000, A, false));
		expect(s.hasControl(A)).toBe(true);
		s.apply(grant(ROOT, AT - 3000, A, false));
		expect(s.hasControl(A)).toBe(true);
		s.apply(grant(A, AT - 2000, B));
		s.apply(grant(A, AT - 1000, B, false));
		expect(controllers(s)).toEqual([A]);
	});

	it('turning everyone off leaves its signer with control', () => {
		const s = room();
		s.apply(rootGrant(A, AT - 5000));
		s.apply(grant(A, AT - 4000, null));
		expect(s.view().everyone).toBe(true);
		expect(s.hasControl(B)).toBe(true);
		s.apply(grant(B, AT - 3000, null, false));
		expect(s.view().everyone).toBeUndefined();
		expect(controllers(s)).toEqual([A, B]);
		s.apply(status(C, AT));
		expect(s.view().peers[0].control).toBe(false);
	});

	it('everyone shows with control', () => {
		const s = room();
		s.apply(rootGrant(A));
		s.apply(grant(A, AT - 4000, null));
		s.apply(status(C, AT));
		expect(s.view().peers[0].control).toBe(true);
	});

	it('a root-authored grant always counts, however many at once', () => {
		const s = room();
		for (const k of [A, B, C]) expect(s.apply(rootGrant(k, AT))).toBe(true);
		expect(controllers(s)).toEqual([A, B, C]);
	});

	it('takes at most one grant a second from an author', () => {
		const s = room();
		s.apply(rootGrant(A));
		expect(s.apply(grant(A, AT, B))).toBe(true);
		expect(s.apply(grant(A, AT + 999, C))).toBe(false);
		expect(s.apply(grant(A, AT - 999, C))).toBe(false);
		expect(s.apply(grant(A, AT + 1000, C))).toBe(true);
	});

	it('the 257th grant is dropped', () => {
		const s = room();
		for (let i = 0; i < 256; i++) expect(s.apply(grant(ROOT, AT - 1_000_000 + i, `k${i}`))).toBe(true);
		expect(s.apply(grant(ROOT, AT, 'one-too-many'))).toBe(false);
		expect(s.hasControl('k255')).toBe(true);
		expect(s.hasControl('one-too-many')).toBe(false);
	});

	it('a duplicate doesn\'t count twice', () => {
		const s = room(), r = rootGrant(A);
		expect(s.apply(r)).toBe(true);
		expect(s.apply(r)).toBe(false);
	});
});

describe('held records', () => {
	it('a pause signed by a new controller, arriving before its grant, is held and applies once the grant comes', () => {
		const s = room(), p = pause(B, AT, 42), g = rootGrant(B);
		expect(s.apply(p)).toBe(false);
		expect(s.view().paused).toBe(true);
		expect(s.view().pos).toBe(0);
		expect(s.released()).toEqual([]);
		expect(s.apply(g)).toBe(true);
		expect(s.view().pos).toBe(42);
		expect(s.released()).toEqual([p]);
		expect(s.released(), 'it drains').toEqual([]);
		expect(s.apply(p), 'it has been applied').toBe(false);
	});

	it('a chain released by one grant comes out in order', () => {
		const s = room(), g2 = grant(A, AT - 2000, B), p = pause(B, AT, 42);
		expect(s.apply(p)).toBe(false);
		expect(s.apply(g2)).toBe(false);
		expect(s.apply(rootGrant(A))).toBe(true);
		expect(s.released()).toEqual([g2, p]);
		expect(s.view().pos).toBe(42);
	});

	it('a record released but already beaten isn\'t released', () => {
		const s = room(), old = pause(B, AT - 1000, 1);
		s.apply(rootGrant(A));
		s.apply(pause(A, AT, 2));
		expect(s.apply(old)).toBe(false);
		s.apply(rootGrant(B));
		expect(s.released()).toEqual([]);
		expect(s.view().pos).toBe(2);
	});

	it('a held record is dropped after 30 s', () => {
		const s = room();
		s.apply(pause(B, AT, 42));
		now = AT + 30_001;
		s.apply(rootGrant(B));
		expect(s.view().pos).toBe(0);
		expect(s.released()).toEqual([]);
	});

	it('a held record lasts 30 s', () => {
		const s = room();
		s.apply(pause(B, AT, 42));
		now = AT + 30_000;
		s.apply(rootGrant(B));
		expect(s.view().pos).toBe(42);
	});

	it('at most 64 are held, the newest', () => {
		const s = room(), all = Array.from({ length: 65 }, (_, i) => pause(`k${i}`, AT - 100 + i, i));
		for (const r of all) expect(s.apply(r)).toBe(false);
		for (let i = 0; i < 65; i++) s.apply(rootGrant(`k${i}`));
		expect(new Set(s.released()).has(all[0])).toBe(false);
		expect(s.view().pos).toBe(64);
	});

	it('holds a record once', () => {
		const s = room(), p = pause(B, AT, 42);
		s.apply(p);
		s.apply(p);
		s.apply(rootGrant(B));
		expect(s.released()).toEqual([p]);
	});
});

describe('film and playback', () => {
	const controlled = () => {
		const s = room();
		for (const k of [A, B]) s.apply(rootGrant(k));
		return s;
	};

	it('starts paused at nothing', () => {
		expect(room().view()).toEqual({ paused: true, pos: 0, at: 0, rate: 1, epoch: 0, ctrlTs: 0, peers: [], gone: [] });
	});

	it('latest at wins, then higher key', () => {
		const s = controlled();
		expect(s.apply(pause(A, AT, 1))).toBe(true);
		expect(s.apply(pause(B, AT - 1, 2)), 'older').toBe(false);
		expect(s.view().pos).toBe(1);
		const [low, high] = A < B ? [A, B] : [B, A];
		expect(s.apply(pause(high, AT, 3)), 'the same time, the higher key').toBe(true);
		expect(s.apply(pause(low, AT, 4)), 'the same time, the lower key').toBe(false);
		expect(s.view().pos).toBe(3);
		expect(s.view().ctrlTs).toBe(AT);
		expect(s.view().acted).toEqual({ peer: high, at: AT });
	});

	it('gives the same result in either order', () => {
		const [x, y] = [pause(A, AT, 1), pause(B, AT, 2)];
		const one = controlled(), two = controlled();
		one.apply(x); one.apply(y);
		two.apply(y); two.apply(x);
		expect(one.view()).toEqual(two.view());
	});

	it('stamped over FUTURE_MS ahead is dropped', () => {
		const s = controlled();
		expect(s.apply(pause(A, AT + FUTURE_MS + 1))).toBe(false);
		expect(s.apply(film(A, AT + FUTURE_MS + 1))).toBe(false);
		expect(s.apply(grant(A, AT + FUTURE_MS + 1, C))).toBe(false);
		expect(s.view().ctrlTs).toBe(0);
		expect(s.apply(pause(A, AT + FUTURE_MS))).toBe(true);
	});

	it('a seek or film sets epoch to its at', () => {
		const s = controlled();
		s.apply(seek(A, AT - 5000));
		expect(s.view().epoch).toBe(AT - 5000);
		s.apply(pause(A, AT - 4000));
		expect(s.view().epoch).toBe(AT - 5000);
		s.apply(film(B, AT - 3000));
		expect(s.view().epoch).toBe(AT - 3000);
		s.apply(seek(A, AT - 2000));
		expect(s.view().epoch).toBe(AT - 2000);
	});

	it('a seek beaten by later playback still moves epoch, and reaches a newcomer', () => {
		const s = controlled(), late = pause(B, AT, 1), early = seek(A, AT - 1000, 7);
		s.apply(late);
		expect(s.apply(early)).toBe(true);
		expect(s.view().pos).toBe(1);
		expect(s.view().epoch).toBe(AT - 1000);
		expect(s.apply(seek(A, AT - 2000)), 'older than the latest seek').toBe(false);
		const n = room();
		for (const r of s.snapshot()) n.apply(r);
		expect(n.view()).toEqual({ ...s.view() });
	});

	it('playback from a non-controller is dropped', () => {
		const s = controlled();
		expect(s.apply(pause(C, AT, 9))).toBe(false);
		expect(s.view().pos).toBe(0);
		expect(s.view().acted).toBeUndefined();
	});

	it('a film from a non-controller is dropped', () => {
		const s = controlled();
		expect(s.apply(film(C, AT))).toBe(false);
		expect(s.view().film).toBeUndefined();
	});

	it('playback from before its author had control doesn\'t count', () => {
		const s = room();
		s.apply(rootGrant(A, AT));
		expect(s.apply(pause(A, AT - 1, 9))).toBe(false);
		expect(s.view().pos).toBe(0);
	});

	it('a play starts at start', () => {
		const s = controlled();
		s.apply(play(A, AT, AT + 250, 30));
		expect(s.view()).toMatchObject({ paused: false, pos: 30, at: AT + 250, ctrlTs: AT });
	});

	it('a film sets the film and its playback together', () => {
		const s = controlled();
		s.apply(film(A, AT, 'film-id-long-enough-for-a-film', { name: 'a.mkv', fp: 'fp', paused: false, pos: 12, rate: 1.5, type: 'VIDEO/MP4' }));
		expect(s.view()).toMatchObject({
			film: { id: 'film-id-long-enough-for-a-film', title: 'A Film', name: 'a.mkv', size: 1000, type: 'video/mp4', fp: 'fp', duration: 60, source: A },
			paused: false, pos: 12, at: AT, rate: 1.5, epoch: AT, ctrlTs: AT, acted: { peer: A, at: AT }
		});
	});

	it('film and playback merge apart: later playback outlives an older film, and an older film still goes on', () => {
		const s = controlled();
		s.apply(pause(A, AT, 1));
		expect(s.apply(film(B, AT - 2000))).toBe(true);
		expect(s.view()).toMatchObject({ film: { source: B }, pos: 1, ctrlTs: AT, epoch: AT - 2000 });
		expect(s.apply(film(B, AT - 3000, 'another-film-id-long-enough'))).toBe(false);
		const n = room();
		for (const r of s.snapshot()) n.apply(r);
		expect(n.view()).toEqual(s.view());
	});

	it('takes at most 4 playback records a second from an author', () => {
		const s = controlled();
		for (let i = 0; i < 4; i++) expect(s.apply(pause(A, AT - 5000 + i * 100, i))).toBe(true);
		expect(s.apply(pause(A, AT - 5000 + 400))).toBe(false);
		expect(s.apply(pause(A, AT - 5000 + 1000))).toBe(true);
	});

	it('takes at most one film a second from an author', () => {
		const s = controlled();
		expect(s.apply(film(A, AT - 5000))).toBe(true);
		expect(s.apply(film(A, AT - 4001))).toBe(false);
		expect(s.apply(film(B, AT - 4001)), 'another author').toBe(true);
		expect(s.apply(film(A, AT - 4000))).toBe(true);
	});

	it('acted follows the latest action, including a grant that counts, but not root\'s', () => {
		const s = controlled();
		expect(s.view().acted).toBeUndefined();
		s.apply(pause(A, AT - 3000));
		s.apply(grant(B, AT - 2000, C));
		expect(s.view().acted).toEqual({ peer: B, at: AT - 2000 });
		s.apply(rootGrant(D, AT));
		expect(s.view().acted).toEqual({ peer: B, at: AT - 2000 });
	});
});

describe('what no honest peer sends', () => {
	const s = () => {
		const r = room();
		r.apply(rootGrant(A));
		return r;
	};
	const bad: [string, () => Rec][] = [
		['a rate under 0.25', () => rec(A, AT, { kind: 'playback', paused: true, pos: 0, rate: 0, seek: false, start: AT })],
		['a rate over 4', () => rec(A, AT, { kind: 'playback', paused: true, pos: 0, rate: 4.5, seek: false, start: AT })],
		['a position before the start', () => rec(A, AT, { kind: 'playback', paused: true, pos: -1, rate: 1, seek: false, start: AT })],
		['a film too large', () => film(A, AT, undefined, { size: MAX_FILM + 1 })],
		['a film of nothing', () => film(A, AT, undefined, { size: 0 })],
		['a film of a fraction of a byte', () => film(A, AT, undefined, { size: 1.5 })],
		['a film type that isn\'t media', () => film(A, AT, undefined, { type: 'text/html' })],
		['a film id unlike one', () => film(A, AT, 'short')],
		['a film with a negative duration', () => film(A, AT, undefined, { duration: -1 })],
		['a film with a bad rate', () => film(A, AT, undefined, { rate: 100 })],
		['an empty message', () => say(A, AT, '  ')],
		['a negative lag', () => status(A, AT, { lag: -1 })],
		['a signal, which isn\'t state', () => rec(A, AT, { kind: 'signal', to: B, signal: '{}' })]
	];
	for (const [name, r] of bad) it(`drops ${name}`, () => {
		const x = s();
		expect(x.apply(r())).toBe(false);
		expect(x.view()).toEqual(s().view());
		expect(x.chat()).toEqual([]);
		x.apply(rootGrant(B));
		expect(x.released()).toEqual([]);
	});

	it('cleans a look as it shows it', () => {
		const x = room();
		x.apply(status(A, AT));
		x.apply(rec(A, AT, { kind: 'look', name: '  a\n\n name ', hue: 10, angle: 7 }));
		expect(x.view().peers[0]).toMatchObject({ name: 'a name', angle: 0 });
	});
});

describe('sync', () => {
	it('missing returns only chat past their vector', () => {
		const s = room();
		const a1 = say(A, AT - 3000, 'a1', 1), a2 = say(A, AT - 2000, 'a2', 2), b1 = say(B, AT - 1000, 'b1', 1);
		for (const r of [a1, a2, b1, status(A, AT), look(A, AT)]) s.apply(r);
		expect(s.missing({ kind: 'sync', chat: [] })).toEqual([a1, a2, b1]);
		expect(s.missing({ kind: 'sync', chat: [[A, 1]] })).toEqual([a2, b1]);
		expect(s.missing({ kind: 'sync', chat: [[A, 2], [B, 1]] })).toEqual([]);
		expect(s.missing({ kind: 'sync', chat: [[A, 9], [C, 1]] })).toEqual([b1]);
	});

	it('vector gives the highest chat sequence per author', () => {
		const s = room();
		s.apply(say(A, AT - 3000, 'x', 4));
		s.apply(say(A, AT - 2000, 'y', 2));
		s.apply(say(B, AT - 1000, 'z', 1));
		expect(s.vector()).toEqual({ kind: 'sync', chat: [[A, 4], [B, 1]] });
	});

	it('snapshot gives all but chat, and a new state from it agrees', () => {
		const s = room();
		for (const r of [rootGrant(A), grant(A, AT - 5000, B), film(A, AT - 4000), seek(B, AT - 3000), play(A, AT - 2000, AT - 1750), status(A, AT), look(A, AT), say(A, AT)]) s.apply(r);
		const snap = s.snapshot();
		expect(snap.some((r) => r.body.kind === 'chat')).toBe(false);
		const n = room();
		for (const r of snap) expect(n.apply(r)).toBe(true);
		expect(n.view()).toEqual({ ...s.view(), gone: [] });
		expect(controllers(n)).toEqual(controllers(s));
	});

	it('records restores everything, in a state that then agrees', () => {
		const s = room();
		for (const r of [rootGrant(A), grant(A, AT - 5000, B), film(A, AT - 4000), pause(B, AT - 3000), status(A, AT), look(A, AT), say(A, AT - 200_000, 'old'), say(B, AT, 'new')]) s.apply(r);
		const n = room();
		for (const r of s.records()) n.apply(r);
		expect(n.view()).toEqual(s.view());
		expect(n.chat()).toEqual(s.chat());
		expect(n.vector()).toEqual(s.vector());
		expect(n.released()).toEqual([]);
	});
});
