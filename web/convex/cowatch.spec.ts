import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import * as cowatch from './cowatch';
import { KEEP_MS, KEY_TAKEN } from './cowatchRules';
import { isPair, newSigningKey, signingKeyOf } from './cowatchKey';
import { Packer, roomHash, verify, type Rec } from '../src/lib/cowatch/room/wire';

const modules = {
	'./_generated/server.js': () => import('./_generated/server'), './cowatch.ts': () => import('./cowatch'), './relays.ts': () => import('./relays')
};
type T = TestConvex<typeof schema>;
type Auth = { peer: Id<'cowatchPeers'>; secret: string };
let jwk: JsonWebKey & { x: string };
beforeAll(async () => {
	const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
	jwk = await crypto.subtle.exportKey('jwk', pair.privateKey) as typeof jwk;
	process.env.COWATCH_SIGNING_JWK = JSON.stringify(jwk);
});
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const MIN = 60_000, DOOR_MS = 12.5 * MIN;
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let keys = 0;
/** A peer's key, as far as Convex can tell: 32 bytes, canonically spelled. */
const newKey = () => b64url(Uint8Array.from({ length: 32 }, (_, i) => (i < 4 ? (++keys >> (8 * i)) & 255 : 7)));
const keyOf = async (t: T, peer: Id<'cowatchPeers'>) => (await t.run((ctx) => ctx.db.get(peer)))!.key;
const user = (t: T, fields: { cowatchEveryone?: boolean } = {}) => t.run((ctx) => ctx.db.insert('users', fields));
const as = (t: T, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
const code = (c: string) => expect.objectContaining({ data: expect.objectContaining({ code: c }) });
let n = 0;
const fresh = () => `-${++n}`.padEnd(24, 'x');
/** Someone starting a session (`token`, or a new one), or entering it: the call's result, and how they authorise later calls. */
async function entering(t: T, token = `room-token${fresh()}`, { opener = false, who }: { opener?: boolean; who?: Id<'users'> } = {}) {
	const peerSecret = `peer-secret${fresh()}`, key = newKey(), by = who ? as(t, who) : t;
	const r = opener ? await by.mutation(api.cowatch.create, { token, key, peerSecret }) : await by.mutation(api.cowatch.join, { token, key, peerSecret });
	return { token, key, r, auth: { peer: r.peer, secret: peerSecret } };
}
const starting = (t: T, who?: Id<'users'>) => entering(t, undefined, { opener: true, who });
const rows = <N extends 'cowatchRooms' | 'cowatchPeers' | 'cowatchSignals' | 'cowatchTrusted'>(t: T, table: N) => t.run((ctx) => ctx.db.query(table).collect());

it('the public functions are exactly this list', () => {
	const kind = (f: unknown) => (f as { isPublic?: boolean }).isPublic ? 'public' : (f as { isInternal?: boolean }).isInternal ? 'internal' : null;
	const named = (k: string) => Object.entries(cowatch).filter(([, f]) => kind(f) === k).map(([name]) => name).sort();
	expect(named('public')).toEqual(['attest', 'bring', 'clock', 'create', 'door', 'exists', 'join', 'leaveNow', 'rejoin', 'relays', 'saveEveryone', 'saveTrust', 'signal', 'signals'].sort());
	expect(named('internal')).toEqual(['dropRoom', 'expireSignal', 'leaveBeacon', 'tidy', 'vouchedKey', 'wipe']);
});

describe('tidying', () => {
	it('tidy deletes a room with no peer seen for KEEP_MS, a bounded batch at a time, and keeps a recent one', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token);
		await t.run(async (ctx) => { for (let i = 0; i < 2500; i++) await ctx.db.insert('cowatchSignals', { to: ana.auth.peer, from: bo.key, data: `${i}` }); });
		await t.mutation(api.cowatch.leaveNow, bo.auth);
		vi.setSystemTime(Date.now() + KEEP_MS + MIN);
		const recent = await starting(t);
		await t.mutation(internal.cowatch.tidy, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await t.query(api.cowatch.exists, { token: ana.token })).toBe(false);
		expect(await rows(t, 'cowatchSignals')).toEqual([]);
		expect((await rows(t, 'cowatchPeers')).map((p) => p.key)).toEqual([recent.key]);
		expect(await t.query(api.cowatch.exists, { token: recent.token })).toBe(true);
	});

	it('keeps an old session someone is still seen in', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t);
		vi.setSystemTime(Date.now() + KEEP_MS + MIN);
		await t.mutation(api.cowatch.door, ana.auth);
		await t.mutation(internal.cowatch.tidy, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await t.query(api.cowatch.exists, { token: ana.token })).toBe(true);
	});

	it('keeps a session someone left less than KEEP_MS ago', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t);
		vi.setSystemTime(Date.now() + KEEP_MS - MIN);
		await t.mutation(api.cowatch.leaveNow, ana.auth);
		vi.setSystemTime(Date.now() + 2 * MIN);
		await t.mutation(internal.cowatch.tidy, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await t.query(api.cowatch.exists, { token: ana.token })).toBe(true);
	});

	it('wipe deletes every session a bounded batch at a time, and keeps whom starters trusted', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token);
		await t.mutation(api.cowatch.signal, { ...ana.auth, to: bo.key, data: 'offer' });
		await t.run(async (ctx) => { for (let i = 0; i < 2500; i++) await ctx.db.insert('cowatchSignals', { to: ana.auth.peer, from: bo.key, data: `${i}` }); });
		await t.run((ctx) => ctx.db.insert('cowatchTrusted', { by: 'ana', of: 'bo' }));
		await t.mutation(internal.cowatch.wipe, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		for (const table of ['cowatchSignals', 'cowatchPeers', 'cowatchRooms'] as const) expect(await rows(t, table)).toEqual([]);
		expect(await rows(t, 'cowatchTrusted')).toHaveLength(1);
	});
});

describe('brought relays', () => {
	const relayOf = (n: number) => ({ urls: [`turn:relay${n}.example.org:3478`], username: `u${n}`, credential: `p${n}` });
	/** Someone signed in, with relay `n` saved on their account. */
	async function withRelay(t: T, relay: number) {
		const userId = await user(t);
		await as(t, userId).mutation(api.relays.save, relayOf(relay));
		return userId;
	}
	/** Ana starts the session, signed in with relay 1 saved; Bo joins. */
	async function session(t: T) {
		const anaUser = await withRelay(t, 1);
		const ana = await starting(t), bo = await entering(t, ana.token);
		return { anaUser, ana: ana.auth, bo: bo.auth, token: ana.token };
	}

	it('bring lets any signed-in peer offer their own relay, and relays lists only recent peers\'', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo, token } = await session(t);
		const boUser = await withRelay(t, 2);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		await as(t, boUser).mutation(api.cowatch.bring, { ...bo, on: true }); // no control, as Convex knows
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(1), relayOf(2)]);
		expect(await t.run((ctx) => ctx.db.get(bo.peer))).toMatchObject({ relay: boUser }); // her own account's, whoever calls
		vi.setSystemTime(Date.now() + DOOR_MS - 1000);
		await t.mutation(api.cowatch.door, ana); // a bringer refreshes its row on the door holders' schedule
		vi.setSystemTime(Date.now() + 2000);
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(1)]);
		const cy = await entering(t, token);
		expect(await t.query(api.cowatch.relays, cy.auth)).toEqual([relayOf(1)]);
	});

	it('refuses to bring for a signed-out caller, or an account without a relay', async () => {
		const t = convexTest(schema, modules), { ana, bo } = await session(t);
		await expect(t.mutation(api.cowatch.bring, { ...ana, on: true })).rejects.toThrow(code('relay.signedOut'));
		await expect(as(t, await user(t)).mutation(api.cowatch.bring, { ...ana, on: true })).rejects.toThrow(code('relay.none'));
		expect(await t.query(api.cowatch.relays, bo)).toEqual([]);
	});

	it.each([
		['leaves', async (t: T, ana: Auth) => { await t.mutation(api.cowatch.leaveNow, ana); }],
		['stops', async (t: T, ana: Auth) => { await t.mutation(api.cowatch.bring, { ...ana, on: false }); }],
		['clears it', async (t: T, _ana: Auth, anaUser: Id<'users'>) => { await as(t, anaUser).mutation(api.relays.clear, {}); }]
	])('stops handing out a relay when its bringer %s', async (_, end) => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		await end(t, ana, anaUser);
		expect(await t.query(api.cowatch.relays, bo)).toEqual([]);
	});

	it('refuses relays to someone not in the session', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		const other = await starting(t);
		expect(await t.query(api.cowatch.relays, other.auth)).toEqual([]);
		await expect(t.query(api.cowatch.relays, { ...bo, secret: 'peer-secret-wrong-12345678' })).rejects.toThrow(code('cowatch.notInSession'));
		await t.mutation(api.cowatch.leaveNow, bo);
		await expect(t.query(api.cowatch.relays, bo)).rejects.toThrow(code('cowatch.notInSession'));
	});

	it('hands out identical relays once and at most four, in the order their bringers joined', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo, token } = await session(t);
		const bringers = [{ userId: anaUser, auth: ana }];
		for (const n of [2, 2, 3, 4, 5]) { // the second and third bring identical relays
			const userId = await withRelay(t, n);
			bringers.push({ userId, auth: (await entering(t, token)).auth });
		}
		for (const b of bringers.slice(0, 5)) await as(t, b.userId).mutation(api.cowatch.bring, { ...b.auth, on: true });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(1), relayOf(2), relayOf(3), relayOf(4)]);
		const last = bringers[5];
		await as(t, last.userId).mutation(api.cowatch.bring, { ...last.auth, on: true });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(1), relayOf(2), relayOf(3), relayOf(4)]);
		await t.mutation(api.cowatch.bring, { ...ana, on: false });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(2), relayOf(3), relayOf(4), relayOf(5)]);
	});

	it('bring off unsets it, signed out too, and for someone bringing nothing', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		await t.mutation(api.cowatch.bring, { ...ana, on: false });
		expect(await t.run((ctx) => ctx.db.get(ana.peer))).not.toHaveProperty('relay');
		await t.mutation(api.cowatch.bring, { ...bo, on: false });
	});

	it('keeps a brought relay across rejoin', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo, token } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		await t.mutation(api.cowatch.leaveNow, ana);
		expect(await t.mutation(api.cowatch.rejoin, { ...ana, key: await keyOf(t, ana.peer), token })).toMatchObject({ peer: ana.peer, relay: true });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(1)]);
	});
});

describe('people a session’s starter gave control before', () => {
	it('saveTrust only for the starter: keeps whom she gave control to, for her later sessions, and forgets whom she took it from', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t), cyUser = await user(t);
		const one = await starting(t, anaUser);
		const bo = await entering(t, one.token, { who: boUser }), cy = await entering(t, one.token, { who: cyUser });
		const trusted = async () => (await rows(t, 'cowatchTrusted')).map(({ by, of }) => ({ by, of }));
		const save = (who: Id<'users'> | null, auth: Auth, target: string, control: boolean) =>
			(who ? as(t, who) : t).mutation(api.cowatch.saveTrust, { ...auth, target, control });
		await save(cyUser, cy.auth, bo.key, true); // not the starter
		await save(null, one.auth, bo.key, true); // the starter, signed out
		await save(anaUser, one.auth, (await entering(t, one.token)).key, true); // someone signed out
		await save(anaUser, one.auth, one.key, true); // herself
		expect(await trusted()).toEqual([]);
		await save(anaUser, one.auth, bo.key, true);
		await save(anaUser, one.auth, bo.key, true);
		expect(await trusted()).toEqual([{ by: anaUser, of: boUser }]);
		const two = await starting(t, anaUser);
		expect((await entering(t, two.token, { who: boUser })).r.control).toBe(true);
		await save(anaUser, one.auth, bo.key, false);
		expect(await trusted()).toEqual([]);
		expect((await entering(t, (await starting(t, anaUser)).token, { who: boUser })).r.control).toBe(false);
	});

	it('counts trust only in the truster’s own sessions', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t), cyUser = await user(t);
		await t.run((ctx) => ctx.db.insert('cowatchTrusted', { by: anaUser, of: boUser }));
		expect((await entering(t, (await starting(t, anaUser)).token, { who: boUser })).r.control).toBe(true);
		expect((await entering(t, (await starting(t, cyUser)).token, { who: boUser })).r.control).toBe(false);
		expect((await entering(t, (await starting(t)).token, { who: boUser })).r.control).toBe(false); // started signed out
	});

	it('gives it on rejoin too', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t);
		const one = await starting(t, anaUser), bo = await entering(t, one.token, { who: boUser });
		expect(bo.r.control).toBe(false);
		await t.run((ctx) => ctx.db.insert('cowatchTrusted', { by: anaUser, of: boUser }));
		expect(await as(t, boUser).mutation(api.cowatch.rejoin, { ...bo.auth, key: bo.key, token: one.token })).toMatchObject({ peer: bo.auth.peer, control: true });
	});

	it('gives the starter control from another browser', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t);
		const one = await starting(t, anaUser);
		expect((await entering(t, one.token, { who: anaUser })).r).toMatchObject({ control: true, starter: true });
	});
});

describe('everyone controls', () => {
	it('saveEveryone only for the starter: keeps her choice for her later sessions', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t);
		const one = await starting(t, anaUser);
		const bo = await entering(t, one.token, { who: boUser });
		const setting = (who: Id<'users'>) => t.run(async (ctx) => !!(await ctx.db.get(who))!.cowatchEveryone);
		await as(t, boUser).mutation(api.cowatch.saveEveryone, { ...bo.auth, on: true });
		await t.mutation(api.cowatch.saveEveryone, { ...one.auth, on: true }); // signed out
		expect([await setting(anaUser), await setting(boUser)]).toEqual([false, false]);
		await as(t, anaUser).mutation(api.cowatch.saveEveryone, { ...one.auth, on: true });
		expect(await setting(anaUser)).toBe(true);
		expect((await starting(t, anaUser)).r).toMatchObject({ everyone: true });
		await as(t, anaUser).mutation(api.cowatch.saveEveryone, { ...one.auth, on: false });
		expect(await setting(anaUser)).toBe(false);
		expect((await starting(t, anaUser)).r).toMatchObject({ everyone: false });
	});

	it('create says whether everyone controls, from the account’s setting', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t, await user(t, { cowatchEveryone: true }));
		expect(ana.r).toMatchObject({ control: true, everyone: true });
		expect((await entering(t, ana.token)).r).not.toHaveProperty('everyone');
	});
});

describe('the door', () => {
	it('join returns root, and door lists peers seen recently, newest first, at most 16', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t);
		expect(ana.r).toEqual({ peer: ana.auth.peer, joined: Date.now(), root: jwk.x, control: true, everyone: false, starter: false, door: [] }); // signed out: nobody to remember
		const joined: string[] = [ana.key];
		for (let i = 0; i < 19; i++) {
			vi.setSystemTime(Date.now() + 1000);
			const p = await entering(t, ana.token);
			expect(p.r).toEqual({ peer: p.auth.peer, joined: Date.now(), root: jwk.x, control: false, starter: false, door: joined.slice(-16).reverse() });
			joined.push(p.key);
		}
		vi.setSystemTime(Date.now() + 1000);
		const door = await t.mutation(api.cowatch.door, ana.auth);
		expect(door).toEqual(joined.slice(1).slice(-16).reverse()); // not herself
		vi.setSystemTime(Date.now() + 1000);
		expect((await entering(t, ana.token)).r.door.slice(0, 2)).toEqual([ana.key, joined[joined.length - 1]]); // a refresh puts her first
	});

	it('a row not refreshed for 12.5 minutes leaves the list; leaving removes it at once', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token);
		vi.setSystemTime(Date.now() + 5 * MIN);
		await t.mutation(api.cowatch.door, ana.auth);
		vi.setSystemTime(Date.now() + 7.5 * MIN - 1);
		const cy = await entering(t, ana.token);
		expect(cy.r.door).toEqual([ana.key, bo.key]);
		vi.setSystemTime(Date.now() + 1);
		expect(await t.mutation(api.cowatch.door, cy.auth)).toEqual([ana.key]);
		await t.mutation(api.cowatch.leaveNow, ana.auth);
		expect(await t.mutation(api.cowatch.door, cy.auth)).toEqual([]);
		const dee = await entering(t, ana.token);
		await t.mutation(internal.cowatch.leaveBeacon, { ...dee.auth, joined: dee.r.joined });
		expect(await t.mutation(api.cowatch.door, cy.auth)).toEqual([]);
	});

	// Its rejoin can come first: the page before goes on closing as the new one loads.
	it('a reloaded page\'s leave beacon, landing after the new page\'s rejoin, leaves it on the door list', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token);
		vi.setSystemTime(Date.now() + 1000);
		const again = await t.mutation(api.cowatch.rejoin, { ...bo.auth, key: bo.key, token: ana.token });
		if (!again) throw new Error('not rejoined');
		await t.mutation(internal.cowatch.leaveBeacon, { ...bo.auth, joined: bo.r.joined });
		expect(await t.mutation(api.cowatch.door, ana.auth)).toEqual([bo.key]);
		expect(await t.mutation(api.cowatch.signal, { ...ana.auth, to: bo.key, data: 'offer' })).toBe(true);
		await t.mutation(internal.cowatch.leaveBeacon, { ...bo.auth, joined: again.joined });
		expect(await t.mutation(api.cowatch.door, ana.auth)).toEqual([]);
	});

	it('door refuses a wrong secret', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t);
		await expect(t.mutation(api.cowatch.door, { ...ana.auth, secret: 'peer-secret-wrong-12345678' })).rejects.toThrow(code('cowatch.notInSession'));
	});

	it('keeps a key to one row: a joiner can’t take one that’s in the room, and nor can a rejoin', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token);
		await expect(t.mutation(api.cowatch.join, { token: ana.token, key: ana.key, peerSecret: 'peer-secret-thief-12345678' })).rejects.toThrow(KEY_TAKEN);
		await t.mutation(api.cowatch.leaveNow, ana.auth);
		await expect(t.mutation(api.cowatch.join, { token: ana.token, key: ana.key, peerSecret: 'peer-secret-thief-12345678' })).rejects.toThrow(KEY_TAKEN); // gone from the room, her row is still hers
		expect(await t.mutation(api.cowatch.rejoin, { ...bo.auth, key: ana.key, token: ana.token })).toBe(false);
		expect((await t.mutation(api.cowatch.create, { token: `room-token${fresh()}`, key: ana.key, peerSecret: 'peer-secret-elsewhere-1234' })).root).toBe(jwk.x); // in another room it's nobody else's
	});

	it('rejoin checks the secret and the room, and on a new key moves the row to it', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token), key = newKey();
		expect(await t.mutation(api.cowatch.rejoin, { ...ana.auth, secret: 'peer-secret-wrong-12345678', key, token: ana.token })).toBe(false);
		expect(await t.mutation(api.cowatch.rejoin, { ...ana.auth, key, token: (await starting(t)).token })).toBe(false);
		expect(await t.mutation(api.cowatch.rejoin, { ...ana.auth, key, token: ana.token })).toEqual({ peer: ana.auth.peer, joined: Date.now(), root: jwk.x, control: true, starter: false, relay: false, door: [bo.key] });
		expect(await t.mutation(api.cowatch.door, bo.auth)).toEqual([key]);
		expect(await t.query(api.cowatch.signals, { ...ana.auth, key: ana.key })).toBeNull(); // the old tab, awake: the row has moved on
	});

	it.each([
		['the wrong length', b64url(new Uint8Array(31))], ['spare bits', `${'A'.repeat(42)}B`], ['padding', `${'A'.repeat(43)}=`],
		['the standard alphabet', `${'+'.repeat(42)}A`], ['whitespace', ` ${'A'.repeat(43)}`], ['not base64 at all', 'not a key']
	])('refuses a key with %s, so one key can’t be two rows', async (_, key) => {
		const t = convexTest(schema, modules);
		await expect(t.mutation(api.cowatch.create, { token: `room-token${fresh()}`, key, peerSecret: 'peer-secret-ana-1234567890' })).rejects.toThrow('bad key');
		const ana = await starting(t);
		await expect(t.mutation(api.cowatch.join, { token: ana.token, key, peerSecret: 'peer-secret-bo-12345678901' })).rejects.toThrow('bad key');
		await expect(t.mutation(api.cowatch.rejoin, { ...ana.auth, key, token: ana.token })).rejects.toThrow('bad key');
	});

	it('is loud without the signing key', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), kept = process.env.COWATCH_SIGNING_JWK;
		delete process.env.COWATCH_SIGNING_JWK;
		try {
			await expect(t.mutation(api.cowatch.create, { token: `room-token${fresh()}`, key: newKey(), peerSecret: 'peer-secret-bo-12345678901' })).rejects.toThrow('COWATCH_SIGNING_JWK');
			await expect(t.mutation(api.cowatch.join, { token: ana.token, key: newKey(), peerSecret: 'peer-secret-bo-12345678901' })).rejects.toThrow('COWATCH_SIGNING_JWK');
			await expect(t.mutation(api.cowatch.rejoin, { ...ana.auth, key: ana.key, token: ana.token })).rejects.toThrow('COWATCH_SIGNING_JWK');
		}
		finally { process.env.COWATCH_SIGNING_JWK = kept; }
		expect(await rows(t, 'cowatchRooms')).toHaveLength(1);
	});

	// Convex's log keeps what a function throws: the key's never in it.
	it('says plainly what\'s wrong with a malformed signing key, never quoting it; a key whose halves don\'t match stops attest', async () => {
		const t = convexTest(schema, modules);
		const kept = process.env.COWATCH_SIGNING_JWK!, other = JSON.parse(await newSigningKey()) as { x: string };
		const ana = await starting(t);
		const cases: [string, string][] = [
			['{"d":"secret-part', 'is not JSON'],
			[JSON.stringify({ ...jwk, d: undefined }), 'is not an Ed25519 private key'],
			[JSON.stringify({ ...jwk, x: `${jwk.x}=` }), 'is not an Ed25519 private key'],
			[JSON.stringify({ ...jwk, crv: 'P-256' }), 'is not an Ed25519 private key']
		];
		try {
			for (const [raw, says] of cases) {
				process.env.COWATCH_SIGNING_JWK = raw;
				const error = await t.mutation(api.cowatch.join, { token: ana.token, key: newKey(), peerSecret: 'peer-secret-bo-12345678901' }).catch((e: Error) => e);
				expect(String(error)).toContain(says);
				expect(String(error)).not.toContain('secret-part');
				expect(String(error)).not.toContain(jwk.d!);
			}
			process.env.COWATCH_SIGNING_JWK = JSON.stringify({ ...jwk, x: other.x });
			await expect(t.action(api.cowatch.attest, { ...ana.auth, token: ana.token })).rejects.toThrow('x is not the public key of d');
		}
		finally { process.env.COWATCH_SIGNING_JWK = kept; }
		expect(await t.action(api.cowatch.attest, { ...ana.auth, token: ana.token })).not.toBeNull();
	});

	it('a new signing key is a pair; one with another\'s x isn\'t', async () => {
		const key = signingKeyOf(await newSigningKey()), other = signingKeyOf(await newSigningKey());
		expect(await isPair(key)).toBe(true);
		expect(await isPair({ ...key, x: other.x })).toBe(false);
		expect(() => signingKeyOf(undefined)).toThrow('COWATCH_SIGNING_JWK is not set');
	});

	it('attest gives the starter a grant that verifies against root, for their key and this room; refuses others; refuses a wrong secret', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token), token = ana.token;
		const packed = await t.action(api.cowatch.attest, { ...ana.auth, token });
		const rec = new Packer().unpack(Uint8Array.from(atob(packed!), (c) => c.charCodeAt(0)).buffer) as Rec;
		expect(rec).toMatchObject({ author: jwk.x, at: Date.now(), seq: Date.now(), body: { kind: 'grant', subject: ana.key, on: true } });
		expect(await verify(await roomHash(token), rec)).toBe(true);
		expect(await verify(await roomHash('other-room-token-1234567890'), rec)).toBe(false);
		expect(await t.action(api.cowatch.attest, { ...bo.auth, token })).toBeNull();
		await expect(t.action(api.cowatch.attest, { ...ana.auth, secret: 'peer-secret-wrong-12345678', token })).rejects.toThrow();
		expect(await t.action(api.cowatch.attest, { ...ana.auth, token: (await starting(t)).token })).toBeNull(); // her secret, another room
	});

	it('attest counts whom the starter trusted, and the starter in another browser, signed in; create, join and rejoin say so', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t);
		await t.run((ctx) => ctx.db.insert('cowatchTrusted', { by: anaUser, of: boUser }));
		const ana = await starting(t, anaUser), token = ana.token;
		expect(ana.r).toMatchObject({ control: true, starter: true });
		const bo = await entering(t, token, { who: boUser });
		expect(bo.r).toMatchObject({ control: true, starter: false });
		const rec = new Packer().unpack(Uint8Array.from(atob((await as(t, boUser).action(api.cowatch.attest, { ...bo.auth, token }))!), (c) => c.charCodeAt(0)).buffer) as Rec;
		expect(rec.body).toEqual({ kind: 'grant', subject: bo.key, on: true });
		const again = await entering(t, token, { who: anaUser });
		expect(again.r).toMatchObject({ control: true, starter: true });
		expect(await as(t, anaUser).action(api.cowatch.attest, { ...again.auth, token })).not.toBeNull();
		await t.run(async (ctx) => { for (const r of await ctx.db.query('cowatchTrusted').collect()) await ctx.db.delete(r._id); });
		expect(await as(t, boUser).action(api.cowatch.attest, { ...bo.auth, token })).toBeNull();
		expect(await as(t, boUser).mutation(api.cowatch.rejoin, { ...bo.auth, key: bo.key, token })).toMatchObject({ control: false, starter: false });
		expect(await as(t, anaUser).mutation(api.cowatch.rejoin, { ...again.auth, key: again.key, token })).toMatchObject({ control: true, starter: true });
	});

	it('an anonymous starter stays a controller on rejoin, on a new key too', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), key = newKey();
		expect(await t.mutation(api.cowatch.rejoin, { ...ana.auth, key, token: ana.token })).toMatchObject({ control: true, starter: false });
		expect(await t.action(api.cowatch.attest, { ...ana.auth, token: ana.token })).not.toBeNull();
	});

	it('signal finds its recipient by key within the room, not in another room', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token), cy = await starting(t);
		expect(await t.mutation(api.cowatch.signal, { ...ana.auth, to: bo.key, data: 'offer' })).toBe(true);
		expect(await t.mutation(api.cowatch.signal, { ...ana.auth, to: cy.key, data: 'lost' })).toBe(false);
		expect(await t.mutation(api.cowatch.signal, { ...ana.auth, to: newKey(), data: 'lost' })).toBe(false);
		const got = (await t.query(api.cowatch.signals, { ...bo.auth, key: bo.key }))!;
		expect(got).toEqual([{ _id: expect.any(String), from: ana.key, data: 'offer' }]);
		expect(await t.query(api.cowatch.signals, { ...cy.auth, key: cy.key })).toEqual([]);
		expect(await t.query(api.cowatch.signals, { ...ana.auth, key: ana.key })).toEqual([]);
	});

	// Nobody says a signal was handled (a call each): each goes a minute after it came.
	it('a signal is gone a minute after it came, handled or not; at most 32 wait from one peer for another, others\' apart', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token), cy = await entering(t, ana.token);
		const send = (who: typeof ana, data: string) => t.mutation(api.cowatch.signal, { ...who.auth, to: bo.key, data });
		const inbox = async () => (await t.query(api.cowatch.signals, { ...bo.auth, key: bo.key }))!.map((s) => `${s.from === ana.key ? 'ana' : 'cy'} ${s.data}`).sort();
		for (let i = 0; i < 32; i++) expect(await send(ana, `${i}`)).toBe(true);
		expect(await send(ana, 'over')).toBe(false);
		vi.advanceTimersByTime(30_000);
		expect(await send(cy, 'offer')).toBe(true); // ana's don't count against cy
		expect(await inbox()).toHaveLength(33);
		vi.advanceTimersByTime(30_000);
		await t.finishInProgressScheduledFunctions();
		expect(await inbox()).toEqual(['cy offer']);
		expect(await send(ana, 'next')).toBe(true);
		vi.advanceTimersByTime(30_000);
		await t.finishInProgressScheduledFunctions();
		expect(await inbox()).toEqual(['ana next']);
	});

	// The door list sends every joiner to the same few: past 200 waiting, later senders' would go unread.
	it('a peer many dial keeps seeing new signals: what came over a minute ago doesn\'t pile up', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), seen: number[] = [];
		for (let i = 0; i < 300; i++) {
			const joiner = await entering(t, ana.token);
			expect(await t.mutation(api.cowatch.signal, { ...joiner.auth, to: ana.key, data: `offer ${i}` })).toBe(true);
			if (i % 50 === 49) seen.push((await t.query(api.cowatch.signals, { ...ana.auth, key: ana.key }))!.length);
			if ((await t.query(api.cowatch.signals, { ...ana.auth, key: ana.key }))!.every((s) => s.data !== `offer ${i}`)) throw new Error(`offer ${i} unseen`);
			vi.advanceTimersByTime(1000);
			await t.finishInProgressScheduledFunctions();
		}
		expect(Math.max(...seen)).toBeLessThanOrEqual(61);
	});

	// A dial it isn't waiting for would hold a pair's tie-break until it timed out: the sender gives it up at once instead.
	it('signal says it wasn\'t taken for someone who left, as a reloading page is until it rejoins; leaving drops what waited', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token);
		await t.mutation(api.cowatch.signal, { ...ana.auth, to: bo.key, data: 'stale' });
		await t.mutation(api.cowatch.leaveNow, bo.auth);
		expect(await t.mutation(api.cowatch.signal, { ...ana.auth, to: bo.key, data: 'offer' })).toBe(false);
		await t.mutation(api.cowatch.rejoin, { ...bo.auth, key: bo.key, token: ana.token });
		expect(await t.query(api.cowatch.signals, { ...bo.auth, key: bo.key })).toEqual([]);
		expect(await t.mutation(api.cowatch.signal, { ...ana.auth, to: bo.key, data: 'offer' })).toBe(true);
	});

	// The tab then stops (session.svelte.ts shutOut): Convex has no room subscription to tell it.
	it('signals is null once the row isn\'t the tab\'s: on another key, a wrong secret, or gone with the room', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t), bo = await entering(t, ana.token);
		const signals = (auth = bo.auth, key = bo.key) => t.query(api.cowatch.signals, { ...auth, key });
		expect(await signals()).toEqual([]);
		expect(await signals(bo.auth, ana.key)).toBeNull();
		expect(await signals({ ...bo.auth, secret: 'peer-secret-wrong-12345678' })).toBeNull();
		await t.mutation(api.cowatch.leaveNow, bo.auth);
		expect(await signals()).toEqual([]); // left: the same tab may come back
		const other = newKey();
		await t.mutation(api.cowatch.rejoin, { ...bo.auth, key: other, token: ana.token }); // another tab takes the row
		expect(await signals()).toBeNull();
		expect(await signals(bo.auth, other)).toEqual([]);
		await t.mutation(internal.cowatch.dropRoom, { room: (await t.run((ctx) => ctx.db.get(ana.auth.peer)))!.room });
		expect(await signals(bo.auth, other)).toBeNull();
	});

	it('exists is true for a room, false otherwise', async () => {
		const t = convexTest(schema, modules);
		const ana = await starting(t);
		expect(await t.query(api.cowatch.exists, { token: ana.token })).toBe(true);
		expect(await t.query(api.cowatch.exists, { token: 'other-room-token-1234567890' })).toBe(false);
	});
});
