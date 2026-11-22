import { beforeEach, describe, expect, it } from 'vitest';
import { CHAT_SHOWN, FUTURE_MS, MAX_FILM, STALE_MS } from '../../../../convex/cowatchRules';
import { ACTS_KEPT, compareKeys, RoomState, type LogEntry } from './state';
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
const look = (author: Key, at: number, name = author) => rec(author, at, { kind: 'look', name, hue: 10, angle: 90, sat: 0, shift: 0, info: '' });
const grant = (author: Key, at: number, subject: Key | null, on = true) => rec(author, at, { kind: 'grant', subject, on });
const rootGrant = (subject: Key, at = AT - 60_000) => grant(ROOT, at, subject);
const pause = (author: Key, at: number, pos = 5) => rec(author, at, { kind: 'playback', paused: true, pos, rate: 1, seek: false, start: at });
const play = (author: Key, at: number, start: number, pos = 5) => rec(author, at, { kind: 'playback', paused: false, pos, rate: 1, seek: false, start });
const seek = (author: Key, at: number, pos = 9) => rec(author, at, { kind: 'playback', paused: true, pos, rate: 1, seek: true, start: at });
const film = (author: Key, at: number, id = 'film-id-long-enough-for-a-film', more: Partial<Extract<Body, { kind: 'film' }>> = {}) =>
	rec(author, at, { kind: 'film', id, title: 'A Film', size: 1000, type: 'video/mp4', fp: 'fingerprint', duration: 60, source: author, paused: true, pos: 12, rate: 1, ...more });
const texts = (s: RoomState) => s.chat().map((m) => m.text);
const controllers = (s: RoomState, at?: number) => [A, B, C, D, ME].filter((k) => s.hasControl(k, at));
function* permutations<T>(xs: T[]): Generator<T[]> {
	if (xs.length < 2) return void (yield xs);
	for (let i = 0; i < xs.length; i++) for (const p of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) yield [xs[i], ...p];
}

/** The same order each run. */
function shuffled<T>(xs: T[], seed: number) {
	const out = [...xs];
	for (let i = out.length - 1, x = seed; i > 0; i--) {
		x = (x * 1103515245 + 12345) % 2147483648;
		const j = x % (i + 1);
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}
const orders = <T>(xs: T[]) => [xs, [...xs].reverse(), ...[1, 2, 3, 4, 5, 6].map((seed) => shuffled(xs, seed))];
/** `count` messages an author spaced out, ending at `end`. */
const said = (author: Key, count: number, end = AT) => Array.from({ length: count }, (_, i) => say(author, end - i * 500, `${author}${i}`));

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
		const s = room(), all = [...said(A, 150), ...said(B, 150, AT - 250), ...said(C, 5, AT - 100)].sort((x, y) => x.at - y.at);
		for (const r of all) s.apply(r);
		const kept = all.slice(5);
		expect(s.chat().map((m) => m._id)).toEqual(kept.map((r) => `${r.author}:${r.seq}`));
		expect(s.apply(all[0]), 'older than all it keeps').toBe(false);
		expect(s.records().filter((r) => r.body.kind === 'chat')).toEqual(kept);
	});

	it('evicts the oldest by time, leaving what\'s shown in the order it came', () => {
		const s = room(), rest = [...said(A, 150, AT - 10_000), ...said(B, 149, AT - 10_000)], latest = say(C, AT, 'latest'), crossed = say(D, AT - 1000, 'crossed');
		for (const r of rest) s.apply(r);
		s.apply(latest);
		s.apply(crossed);
		const lowest = [...rest].sort((x, y) => x.at - y.at || compareKeys(x.author, y.author))[0];
		expect(s.chat().some((m) => m._id === `${lowest.author}:${lowest.seq}`)).toBe(false);
		expect(texts(s).slice(-2)).toEqual(['latest', 'crossed']);
	});

	it(`keeps at most 150 from one author, their latest`, () => {
		const s = room(), flood = said(A, 200), other = said(B, 3, AT - 200_000);
		for (const r of [...other, ...flood]) s.apply(r);
		expect(s.chat().filter((m) => m.peer === A).map((m) => m.text).sort()).toEqual(flood.slice(0, 150).map((r) => (r.body as { text: string }).text).sort());
		expect(s.chat().filter((m) => m.peer === B)).toHaveLength(3);
		expect(s.apply(flood[199]), 'that author\'s oldest').toBe(false);
	});

	for (const [name, all] of [
		['301 messages', () => [...said(A, 101), ...said(B, 100, AT - 100), ...said(C, 100, AT - 200)]],
		['one author flooding', () => [...said(A, 400), ...said(B, 40, AT - 300_000), ...said(C, 2, AT - 5000)]],
		['two authors flooding past 300', () => [...said(A, 160), ...said(B, 160, AT - 100), ...said(C, 10, AT - 200)]]
	] as const) it(`keeps the same set in every arrival order: ${name}`, () => {
		const kept = orders(all()).map((order) => {
			const s = room();
			for (const r of order) s.apply(r);
			return s.chat().map((m) => m._id).sort();
		});
		for (const k of kept) expect(k).toEqual(kept[0]);
		expect(kept[0].length).toBeLessThanOrEqual(CHAT_SHOWN);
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
			_id: A, name: 'New', hue: 10, angle: 90, sat: 0, shift: 0, info: '', control: true, film: 'abcdefgh', unreachable: true, joining: true, lag: 2, readyAt: AT + 90_000, relay: true
		}]);
	});

	it('shows a peer whose look hasn\'t come yet', () => {
		const s = room();
		s.apply(status(A, AT, { wait: null }));
		expect(s.view().peers).toEqual([{ _id: A, name: '', hue: 220, angle: 0, sat: 0, shift: 0, info: '', control: false, unreachable: false, joining: false, lag: 0, readyAt: null }]);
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
		expect(v.gone).toEqual([{ _id: A, name: A, hue: 10, angle: 90, sat: 0, shift: 0, info: '' }]);
		now += 200_000;
		for (const r of [...said(B, 150, now), ...said(C, 150, now)]) s.apply(r);
		expect(s.view().gone).toEqual([]);
	});

	it('a look outlasts its peer and their messages by STALE_MS x 3', () => {
		const s = room(), looks = () => s.snapshot().filter((r) => r.body.kind === 'look');
		s.apply(status(A, AT));
		s.apply(look(A, AT));
		now = AT + STALE_MS + 1;
		s.expire();
		expect(s.view().peers).toEqual([]);
		now += STALE_MS * 3;
		s.expire();
		expect(looks()).toHaveLength(1);
		now += 1;
		s.expire();
		expect(looks(), 'nothing left needs it').toEqual([]);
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
		expect(s.apply(grant(B, AT - 4000, C)), 'it enters the log, and replay decides').toBe(true);
		s.apply(grant(A, AT - 2000, B));
		expect(s.hasControl(C)).toBe(false);
		expect(s.apply(grant(B, AT - 3000, D)), 'B had none then').toBe(true);
		expect(s.hasControl(D)).toBe(false);
		expect(s.view().acted).toEqual({ peer: A, at: AT - 2000 });
	});

	it('a statement later voided or revalidated gives the same controllers in all orders', () => {
		const statements = [
			rootGrant(A, AT - 10_000), rootGrant(D, AT - 10_000),
			grant(A, AT - 9000, B),
			grant(ROOT, AT - 8800, A, false), // voids the next
			grant(A, AT - 8000, B, false), // void, so B's next counts
			grant(B, AT - 7500, C)
		];
		for (const order of permutations(statements)) {
			const s = room();
			for (const r of order) s.apply(r);
			expect(controllers(s)).toEqual([B, C, D]);
		}
		for (const order of permutations(statements.filter((r) => r.at !== AT - 8800))) {
			const s = room();
			for (const r of order) s.apply(r);
			expect(controllers(s), 'A\'s revocation stands, so B\'s doesn\'t').toEqual([A, D]);
		}
	});

	it('a statement under 1 s after its author\'s previous counted one doesn\'t count', () => {
		const statements = [rootGrant(A), grant(A, AT - 1999, B), grant(A, AT - 1000, C), grant(A, AT - 999, D)];
		for (const order of permutations(statements)) {
			const s = room();
			for (const r of order) expect(s.apply(r)).toBe(true);
			expect(controllers(s)).toEqual([A, B, D]);
		}
	});

	it('an uncounted statement doesn\'t start the 1 s', () => {
		const s = room();
		s.apply(rootGrant(A, AT - 2000));
		s.apply(grant(B, AT - 1500, C)); // no control
		s.apply(grant(A, AT - 1400, B));
		s.apply(grant(B, AT - 1000, D));
		expect(controllers(s)).toEqual([A, B, D]);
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

	// Convex numbers its grants by the millisecond it signs them (cowatch.ts attest).
	it('two root grants signed in the same millisecond, for different people, both count; each once', () => {
		const s = room(), a = grant(ROOT, AT, A, true), b = { ...grant(ROOT, AT, B, true), seq: a.seq };
		for (const r of [a, b]) expect(s.apply(r)).toBe(true);
		for (const r of [a, b]) expect(s.apply(r)).toBe(false);
		expect(controllers(s)).toEqual([A, B]);
	});

	it('keeps every root grant', () => {
		const s = room();
		for (let i = 0; i < 300; i++) expect(s.apply(grant(ROOT, AT - 1_000_000 + i, `k${i}`))).toBe(true);
		expect(s.hasControl('k0')).toBe(true);
		expect(s.hasControl('k299')).toBe(true);
	});

	it('keeps the latest 256 that counted, the same whatever order they come in', () => {
		const first = rootGrant(A, AT - 2_000_000);
		const all = Array.from({ length: 300 }, (_, i) => grant(A, AT - 1_000_000 + i * 1000, 'x'));
		const kept = orders(all).map((order) => {
			const s = room();
			s.apply(first);
			for (const r of order) s.apply(r);
			return s.snapshot().filter((r) => r !== first).map((r) => r.at).sort((x, y) => x - y);
		});
		for (const k of kept) expect(k).toEqual(kept[0]);
		expect(kept[0]).toEqual(all.slice(44).map((r) => r.at));
	});

	it('dropping an old statement that counted can\'t leave the log over', () => {
		const s = room();
		s.apply(rootGrant(A, AT - 2_000_000));
		s.apply(grant(A, AT - 1_999_000, B));
		s.apply(grant(B, AT - 1_998_000, C)); // these two rest on what's first to go
		for (let i = 0; i < 300; i++) s.apply(grant(C, AT - 1_000_000 + i * 1000, 'x'));
		const grants = s.snapshot().filter((r) => r.body.kind === 'grant' && r.author !== ROOT);
		expect(grants.length).toBeLessThanOrEqual(256 + 64);
		expect(s.hasControl(A), 'root\'s stay').toBe(true);
	});

	it('strangers flooding from 5 keys change nothing, and a new revocation still applies', () => {
		const s = room(), keys = ['s1', 's2', 's3', 's4', 's5'];
		for (const r of [rootGrant(A, AT - 400_000), rootGrant(C, AT - 400_000), grant(A, AT - 300_000, C, false), grant(A, AT - 299_000, B)]) s.apply(r);
		expect(controllers(s)).toEqual([A, B]);
		for (const k of keys) for (let i = 0; i < 52; i++) s.apply(grant(k, AT - 200_000 + i * 1000, k));
		expect(controllers(s)).toEqual([A, B]);
		expect(s.apply(grant(A, AT - 1000, B, false)), 'it counts').toBe(true);
		expect(controllers(s)).toEqual([A]);
	});

	it('a flood of 1,000 that doesn\'t count keeps the log to its limits, its latest', () => {
		const s = room(), roots = [rootGrant(A, AT - 2_000_000), rootGrant(C, AT - 2_000_000)];
		for (const r of roots) s.apply(r);
		const flood = Array.from({ length: 1000 }, (_, i) => grant(`k${i % 7}`, AT - 1_000_000 + i, B));
		for (const r of flood) s.apply(r);
		expect(s.snapshot().filter((r) => r.body.kind === 'grant')).toEqual([...roots, ...flood.slice(-64)]);
		expect(s.apply(flood[0]), 'too old to keep').toBe(false);
		expect(s.hasControl(B)).toBe(false);
	});

	it('an uncounted statement kept in the log can still come to count', () => {
		const s = room();
		s.apply(grant(B, AT - 2000, C));
		expect(s.hasControl(C)).toBe(false);
		s.apply(rootGrant(B, AT - 3000));
		expect(s.hasControl(C)).toBe(true);
	});

	it('a stranger with everyone on can\'t lock out a root grant or the starter\'s everyone off', () => {
		const s = room();
		s.apply(rootGrant(A, AT - 400_000));
		s.apply(grant(A, AT - 399_000, null));
		for (let i = 0; i < 500; i++) s.apply(grant(B, AT - 300_000 + i * 100, `k${i}`));
		expect(s.hasControl(C)).toBe(true);
		const late = rootGrant(C, AT - 2000), off = grant(A, AT - 1000, null, false);
		expect(s.apply(late)).toBe(true);
		expect(s.apply(off)).toBe(true);
		expect(s.view().everyone).toBeUndefined();
		expect(s.hasControl(C)).toBe(true);
		expect(s.hasControl(A)).toBe(true);
		expect(s.hasControl(D)).toBe(false);
		s.apply(grant(B, AT, D));
		expect(s.hasControl(D), 'it\'s over').toBe(false);
	});

	// The session stamps what it sends with this (session.svelte.ts stamp): a pause made just after control came from a
	// peer whose clock runs ahead would otherwise be stamped before the grant, and held, then dropped.
	it('controlFrom gives the first time from now that a grant stamped ahead allows, and that time counts', () => {
		const s = room();
		s.apply(rootGrant(A));
		const ahead = grant(A, AT + 800, ME);
		expect(s.apply(ahead)).toBe(true);
		expect(s.hasControl(ME, AT)).toBe(false);
		const at = s.controlFrom(ME, AT);
		expect(at).toBe(AT + 801);
		expect(s.apply(pause(ME, at))).toBe(true);
		expect(s.view()).toMatchObject({ paused: true, ctrlTs: at });
		expect(s.controlFrom(ME, AT + 2000)).toBe(AT + 2000); // had control by then
		expect(s.controlFrom(B, AT)).toBe(AT); // never: as asked
	});

	it('lastStatement is when an author\'s latest statement that counted was made', () => {
		const s = room();
		s.apply(rootGrant(A));
		expect(s.lastStatement(A)).toBeUndefined();
		s.apply(grant(A, AT, B));
		s.apply(grant(A, AT + 500, C)); // too soon: doesn't count
		expect(s.lastStatement(A)).toBe(AT);
		expect(s.hasControl(C)).toBe(false);
		s.apply(grant(A, AT + 1000, C));
		expect(s.lastStatement(A)).toBe(AT + 1000);
		expect(s.hasControl(C)).toBe(true);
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

	it('grants aren\'t held: what they allow is freed when the first comes', () => {
		const s = room(), g2 = grant(A, AT - 2000, B), p = pause(B, AT, 42);
		expect(s.apply(p)).toBe(false);
		expect(s.apply(g2)).toBe(true);
		expect(s.apply(rootGrant(A))).toBe(true);
		expect(s.released()).toEqual([p]);
		expect(s.view().pos).toBe(42);
	});

	it('a record freed but already beaten stays a candidate, and doesn\'t win', () => {
		const s = room(), old = pause(B, AT - 1000, 1);
		s.apply(rootGrant(A));
		s.apply(pause(A, AT, 2));
		expect(s.apply(old)).toBe(false);
		s.apply(rootGrant(B));
		expect(s.released()).toEqual([old]);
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

	it('a stranger sending 64 can\'t push out an honest pause', () => {
		const s = room(), honest = pause(B, AT - 200, 42);
		expect(s.apply(honest)).toBe(false);
		for (let i = 0; i < 64; i++) s.apply(pause(C, AT - 100 + i, 9));
		s.apply(rootGrant(B));
		expect(s.released()).toEqual([honest]);
		expect(s.view().pos).toBe(42);
	});

	it('holds 8 from an author, their latest', () => {
		const s = room(), all = Array.from({ length: 9 }, (_, i) => pause(B, AT - 100 + i, i));
		for (const r of all) s.apply(r);
		s.apply(rootGrant(B));
		expect(s.released()).toEqual(all.slice(1));
	});

	it('a freed grant frees what an earlier pass went by', () => {
		const s = room(), g = grant(D, AT + 2000, B), p = pause(B, AT + 2000, 42);
		expect(compareKeys(B, D), 'the pause sorts first, and needs the grant').toBeLessThan(0);
		s.apply(rootGrant(D));
		s.apply(p);
		s.apply(g);
		now = AT + 1000;
		s.expire();
		expect(s.view().pos).toBe(42);
		expect(s.released()).toEqual([g, p]);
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
		expect(s.apply(pause(B, AT - 1, 2)), 'older, but in case the later is voided').toBe(true);
		expect(s.view().pos).toBe(1);
		const [low, high] = A < B ? [A, B] : [B, A];
		expect(s.apply(pause(high, AT, 3)), 'the same time, the higher key').toBe(true);
		expect(s.apply(pause(low, AT, 4)), 'the same time, the lower key').toBe(true);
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

	it('stamped over FUTURE_MS ahead is held until its time', () => {
		const s = controlled(), p = pause(A, AT + FUTURE_MS + 1, 3), f = film(A, AT + 5000), g = grant(A, AT + 5000, C);
		expect(s.apply(p)).toBe(false);
		expect(s.apply(f)).toBe(false);
		expect(s.apply(g)).toBe(false);
		expect(s.view().ctrlTs).toBe(0);
		expect(s.view().film).toBeUndefined();
		expect(s.hasControl(C)).toBe(false);
		now += 1;
		s.apply(say(D, AT));
		expect(s.view().pos, 'swept in apply').toBe(3);
		expect(s.released()).toEqual([p]);
		now = AT + 4000;
		expect(s.expire()).toEqual([]);
		expect(s.view().film?.source, 'swept in expire').toBe(A);
		expect(s.hasControl(C)).toBe(true);
		expect(s.released()).toEqual(expect.arrayContaining([f, g]));
	});

	it('takes what\'s exactly FUTURE_MS ahead', () => {
		const s = controlled();
		expect(s.apply(pause(A, AT + FUTURE_MS))).toBe(true);
	});

	it('a clock behind or ahead of the author comes to the same state', () => {
		const records = [film(A, AT), pause(A, AT + 1000, 3), grant(A, AT + 2000, C), seek(C, AT + 3000, 8)];
		const views = [-3000, 0, 3000].map((skew) => {
			const s = controlled();
			now = AT + skew;
			for (const r of records) s.apply(r);
			now = AT + 3000;
			s.expire();
			return { view: s.view(), c: s.hasControl(C) };
		});
		for (const v of views) expect(v).toEqual(views[0]);
		expect(views[0]).toMatchObject({ view: { pos: 8, epoch: AT + 3000 }, c: true });
	});

	it('a record over 30 s ahead is dropped, of any kind', () => {
		const s = controlled(), at = AT + 30_001;
		for (const r of [pause(A, at), film(A, at), grant(A, at, C), say(A, at), status(A, at), look(A, at)]) expect(s.apply(r)).toBe(false);
		now = at;
		s.expire();
		expect(s.released()).toEqual([]);
		expect(s.view().film).toBeUndefined();
		expect(s.chat()).toEqual([]);
	});

	it('chat, status and look ahead of this clock apply at once', () => {
		const s = room(), at = AT + 1500;
		expect(s.apply(say(A, at))).toBe(true);
		expect(s.apply(status(A, at))).toBe(true);
		expect(s.apply(look(A, at))).toBe(true);
		expect(texts(s)).toEqual(['hi']);
		expect(s.view().peers).toHaveLength(1);
	});

	it('what waits for its time gets its 30 s for a grant after that', () => {
		const s = room(), p = pause(B, AT + 20_000, 42);
		expect(s.apply(p)).toBe(false);
		now = AT + 19_000 + 30_000;
		s.apply(rootGrant(B));
		expect(s.view().pos).toBe(42);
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
		expect(s.apply(seek(A, AT - 2000)), 'older than the latest seek, but a candidate').toBe(true);
		expect(s.view().epoch).toBe(AT - 1000);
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
		s.apply(film(A, AT, 'film-id-long-enough-for-a-film', { fp: 'fp', paused: false, pos: 12, rate: 1.5, type: 'VIDEO/MP4' }));
		expect(s.view()).toMatchObject({
			film: { id: 'film-id-long-enough-for-a-film', title: 'A Film', size: 1000, type: 'video/mp4', fp: 'fp', duration: 60, source: A },
			paused: false, pos: 12, at: AT, rate: 1.5, epoch: AT, ctrlTs: AT, acted: { peer: A, at: AT }
		});
		expect(s.view().film).not.toHaveProperty('name');
	});

	it('film and playback merge apart: later playback outlives an older film, and an older film still goes on', () => {
		const s = controlled();
		s.apply(pause(A, AT, 1));
		expect(s.apply(film(B, AT - 2000))).toBe(true);
		expect(s.view()).toMatchObject({ film: { source: B }, pos: 1, ctrlTs: AT, epoch: AT - 2000 });
		expect(s.apply(film(B, AT - 3000, 'another-film-id-long-enough')), 'a candidate').toBe(true);
		expect(s.view().film?.id).toBe('film-id-long-enough-for-a-film');
		const n = room();
		for (const r of s.snapshot()) n.apply(r);
		expect(n.view()).toEqual(s.view());
	});

	it('keeps every play and pause it shows in the chat, up to ACTS_KEPT, and takes none twice', () => {
		const s = room(), authors = Array.from({ length: 5 }, (_, i) => `a${i}`);
		for (const k of authors) s.apply(rootGrant(k));
		const own = [pause(A, AT - 9000), pause(A, AT - 8000), pause(A, AT - 7000)];
		s.apply(rootGrant(A));
		for (const r of own) s.apply(r);
		expect(s.apply(own[0]), 'again').toBe(false);
		const rest = authors.flatMap((k, n) => [pause(k, AT - 6000 + n * 2), pause(k, AT - 5000 + n * 2)]);
		for (const r of rest) s.apply(r);
		expect(new Set(s.records().filter((r) => r.body.kind === 'playback'))).toEqual(new Set([...own, ...rest]));
		const many = Array.from({ length: ACTS_KEPT + 10 }, (_, i) => pause(A, AT - 4000 + i * 10));
		for (const r of many) s.apply(r);
		expect(s.timeline().map((m) => m._id)).toEqual(many.slice(-ACTS_KEPT).map((r) => `${r.author}:${r.seq}`));
	});

	describe('a controller\'s records at the cap, around its revocation', () => {
		const R = AT - 20_000;
		const honest = () => [film(B, R - 2000, 'the-honest-film-that-stays'), pause(B, R - 1000, 7)];
		const revoke = () => grant(B, R, A, false);
		const films = () => Array.from({ length: 8 }, (_, i) => film(A, R + 1000 + i * 1000, 'a-revoked-film-on-the-way-'));
		const pauses = () => Array.from({ length: 8 }, (_, i) => pause(A, R + 1000 + i * 1000, 99));
		const scrub = () => Array.from({ length: 8 }, (_, i) => rec(A, R + 500 + i * 250, { kind: 'playback', paused: true, pos: 50 + i, rate: 1, seek: true, start: R + 500 + i * 250 }));
		const run = (...parts: Rec[][]) => {
			const s = room();
			for (const k of [A, B]) s.apply(rootGrant(k, R - 100_000));
			for (const r of parts.flat()) s.apply(r);
			return s;
		};
		const expected = { film: { id: 'the-honest-film-that-stays', source: B }, pos: 7, ctrlTs: R - 1000, epoch: R - 2000 };

		it('its 8 films and 8 pauses after it, either side of it, give the same result with the honest film', () => {
			const late = [...films(), ...pauses()];
			const views = [run(honest(), [revoke()], late), run(honest(), late, [revoke()]), run(late, honest(), [revoke()]), run(late, [revoke()], honest())].map((s) => s.view());
			for (const v of views) expect(v).toEqual(views[0]);
			expect(views[0]).toMatchObject(expected);
		});

		it('scrubbing 8 plays over 2 s doesn\'t change that', () => {
			const views = [run(honest(), [revoke()], scrub()), run(honest(), scrub(), [revoke()]), run(scrub(), honest(), [revoke()])].map((s) => s.view());
			for (const v of views) expect(v).toEqual(views[0]);
			expect(views[0]).toMatchObject(expected);
		});
	});

	it('a valid seek pushed out of the plays by void plays still wins, as a newcomer sees it', () => {
		const s = room(), authors = ['a0', 'a1', 'a2', 'a3'];
		for (const k of [B, ...authors]) s.apply(rootGrant(k, AT - 100_000));
		const good = seek(B, AT - 20_000, 7);
		s.apply(good);
		for (const k of authors) for (const at of [AT - 5000, AT - 4000]) s.apply(pause(k, at, 99));
		expect(s.view().pos).toBe(99);
		for (const [i, k] of authors.entries()) s.apply(grant(ROOT, AT - 10_000 + i, k, false));
		expect(s.records().filter((r) => r.body.kind === 'playback' && r.author === B)).toEqual([good]);
		expect(s.view()).toMatchObject({ pos: 7, ctrlTs: AT - 20_000, epoch: AT - 20_000 });
		const n = room();
		for (const r of s.snapshot()) n.apply(r);
		expect(n.view()).toEqual(s.view());
	});

	it('a burst of playback from one author is all taken: the rate is per link', () => {
		const s = controlled();
		for (let i = 0; i < 20; i++) expect(s.apply(pause(A, AT - 1000 + i, i))).toBe(true);
		expect(s.view().pos).toBe(19);
	});

	it('a play starts at most 10 s after its at', () => {
		const s = controlled();
		expect(s.apply(play(A, AT, AT + 10_001))).toBe(false);
		expect(s.apply(play(A, AT, AT + 10_000))).toBe(true);
	});

	it('a revocation brings back the latest film and playback by someone still allowed', () => {
		const s = controlled();
		s.apply(film(A, AT - 9000, 'the-film-that-stays-on-here'));
		s.apply(pause(A, AT - 8000, 1));
		s.apply(film(B, AT - 5000, 'the-film-of-the-revoked-one'));
		s.apply(seek(B, AT - 4000, 2));
		expect(s.view()).toMatchObject({ film: { id: 'the-film-of-the-revoked-one' }, pos: 2, epoch: AT - 4000 });
		s.released();
		s.apply(grant(ROOT, AT - 6000, B, false));
		expect(s.view()).toMatchObject({ film: { id: 'the-film-that-stays-on-here', source: A }, pos: 1, ctrlTs: AT - 8000, epoch: AT - 9000, acted: { peer: A, at: AT - 8000 } });
		expect(s.released().map((r) => r.body.kind).sort(), 'news to whoever got only the winners').toEqual(['film', 'playback']);
	});

	describe('with a revocation, in any order', () => {
		const set = () => [
			rootGrant(A, AT - 20_000), rootGrant(B, AT - 20_000),
			film(A, AT - 9000, 'the-film-that-stays-on-here'),
			pause(A, AT - 8000, 1),
			film(B, AT - 5000, 'the-film-of-the-revoked-one'),
			seek(B, AT - 4000, 2),
			grant(ROOT, AT - 6000, B, false)
		];
		const expected = { film: { id: 'the-film-that-stays-on-here' }, pos: 1, ctrlTs: AT - 8000, epoch: AT - 9000, acted: { peer: A, at: AT - 8000 } };

		it('every order gives the same view, and so does a newcomer from any of them', () => {
			for (const order of permutations(set())) {
				const s = room();
				for (const r of order) s.apply(r);
				expect(s.view()).toMatchObject(expected);
				const snap = s.snapshot();
				expect(snap.filter((r) => r.body.kind === 'film'), 'winners only').toHaveLength(1);
				const n = room();
				for (const r of snap) expect(n.apply(r)).toBe(true);
				expect(n.view()).toEqual(s.view());
			}
		});

		it('two halves that each saw part of it agree once they swap snapshots', () => {
			const all = set(), grants = all.filter((r) => r.body.kind === 'grant');
			for (let mask = 0; mask < 1 << all.length; mask++) {
				const x = room(), y = room();
				all.forEach((r, i) => (mask & (1 << i) ? x : y).apply(r));
				// What a link does: each side's snapshot to the other, then whatever that released, until it's quiet.
				const toX = y.snapshot(), toY = x.snapshot();
				for (const r of toX) x.apply(r);
				for (const r of toY) y.apply(r);
				for (let more = true; more;) {
					const fromX = x.released(), fromY = y.released();
					more = fromX.length + fromY.length > 0;
					for (const r of fromX) y.apply(r);
					for (const r of fromY) x.apply(r);
				}
				expect(grants.every((g) => x.snapshot().includes(g))).toBe(true);
				expect(x.view(), `mask ${mask}: ${all.map((r, i) => `${mask & (1 << i) ? 'x' : 'y'}:${r.body.kind}`).join(' ')}`).toEqual(y.view());
			}
		});

		it('a neighbour that had only the voided winner gets the one that replaces it', () => {
			const [ga, gb, f1, p1, f2, s2, revoke] = set();
			const x = room(), y = room();
			for (const r of [ga, gb, f1, p1, f2, s2]) x.apply(r);
			for (const r of [ga, gb, revoke]) y.apply(r);
			for (const r of x.snapshot()) y.apply(r);
			expect(y.view().film, 'the only film it was sent is void here').toBeUndefined();
			for (const r of y.snapshot()) x.apply(r);
			for (const r of x.released()) y.apply(r);
			expect(y.view()).toMatchObject(expected);
			expect(y.view()).toEqual(x.view());
		});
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
		['a play starting too far ahead', () => play(A, AT, AT + 10_001)],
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
		x.apply(rec(A, AT, { kind: 'look', name: '  a\n\n name ', hue: 10, angle: 367.04, sat: 150, shift: -30, info: ' one\r\n\n\n\n two\t three \n' }));
		expect(x.view().peers[0]).toMatchObject({ name: 'a name', angle: 7, sat: 100, shift: -20, info: 'one\n\ntwo three' });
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

describe('what controllers did, in the chat', () => {
	const speed = (author: Key, at: number, rate: number, pos = 5) => rec(author, at, { kind: 'playback', paused: false, pos, rate, seek: false, speed: true, start: at });
	const controlled = (...ks: Key[]) => { const s = room(); for (const k of ks) s.apply(rootGrant(k)); return s; };
	const acts = (s: RoomState) => s.timeline().flatMap((m) => ('act' in m ? [[m.peer, m.act, m.pos]] : []));

	it('shows each play, pause, seek and change of speed among the messages, by when it was done, and leaves chat() to the messages', () => {
		const s = controlled(A, B), p = pause(B, AT - 2000, 65);
		for (const r of [say(A, AT - 3000, 'one'), p, play(B, AT - 1500, AT - 1000, 65), say(C, AT - 1000, 'two'), seek(A, AT - 500, 120), speed(B, AT - 100, 1.5, 121)]) s.apply(r);
		expect(s.timeline().map((m) => ('act' in m ? m.act : m.text))).toEqual(['one', 'pause', 'play', 'two', 'seek', 'speed']);
		expect(s.timeline()[1]).toEqual({ _id: `${B}:${p.seq}`, at: AT - 2000, peer: B, act: 'pause', pos: 65, rate: 1 });
		expect(s.timeline().at(-1)).toMatchObject({ act: 'speed', rate: 1.5 });
		expect(texts(s)).toEqual(['one', 'two']);
	});

	it('shows nothing from someone without control', () => {
		const s = controlled(A);
		s.apply(pause(B, AT - 1000));
		expect(acts(s)).toEqual([]);
	});

	it('shows a drag along the bar as one seek, where it began, going where it ended, in whatever order its seeks come', () => {
		const run = [seek(A, AT - 5000, 10), seek(A, AT - 4500, 20), seek(A, AT - 3000, 30)], later = seek(A, AT - 500, 40), other = seek(B, AT - 4000, 99);
		for (const order of orders([...run, later, other])) {
			const s = controlled(A, B);
			for (const r of order) s.apply(r);
			const shown = s.timeline() as Extract<LogEntry, { act: string }>[];
			expect(shown.map((m) => [m.peer, m.pos])).toEqual([[A, 30], [B, 99], [A, 40]]);
		}
		const s = controlled(A, B);
		for (const r of [...run, later, other]) s.apply(r);
		expect(s.timeline()[0]._id).toBe(`${A}:${run[0].seq}`); // in order, it keeps the first's place
	});

	it('marks what was done before the film now on was put on', () => {
		const s = controlled(A);
		for (const r of [pause(A, AT - 9000, 3), film(A, AT - 5000), pause(A, AT - 1000, 4)]) s.apply(r);
		expect(s.timeline().map((m) => 'earlier' in m)).toEqual([true, false]);
	});

	it('goes to a newcomer with the chat, and to a state restored from its records', () => {
		const s = controlled(A);
		for (const r of [say(A, AT - 3000, 'hi'), pause(A, AT - 2000, 7), seek(A, AT - 1000, 30)]) s.apply(r);
		const n = room();
		for (const r of [...s.snapshot(), ...s.missing(n.vector())]) n.apply(r);
		expect(n.timeline()).toEqual(s.timeline());
		const restored = room();
		for (const r of s.records()) restored.apply(r);
		expect(restored.timeline()).toEqual(s.timeline());
	});
});
