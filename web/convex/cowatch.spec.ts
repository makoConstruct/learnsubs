import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { CHAT_SHOWN, KEEP_MS, KEY_TAKEN, STALE_MS } from './cowatchRules';
import { Packer, roomHash, verify, type Rec } from '../src/lib/cowatch/room/wire';

const modules = {
	'./_generated/server.js': () => import('./_generated/server'), './cowatch.ts': () => import('./cowatch'), './relays.ts': () => import('./relays')
};
const look = { name: 'Ana', hue: 0, angle: 0 };
type Auth = { peer: Id<'cowatchPeers'>; secret: string };
let jwk: JsonWebKey & { x: string };
beforeAll(async () => {
	const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
	jwk = await crypto.subtle.exportKey('jwk', pair.privateKey) as typeof jwk;
	process.env.COWATCH_SIGNING_JWK = JSON.stringify(jwk);
});
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let keys = 0;
/** A peer's key, as far as Convex can tell: 32 bytes, canonically spelled. */
const newKey = () => b64url(Uint8Array.from({ length: 32 }, (_, i) => (i < 4 ? (++keys >> (8 * i)) & 255 : 7)));
const keyOf = async (t: { run: ReturnType<typeof convexTest>['run'] }, peer: Id<'cowatchPeers'>) => (await t.run((ctx) => ctx.db.get(peer)))!.key!;

async function chatter(t: ReturnType<typeof convexTest>, token: string, peer: Id<'cowatchPeers'>, n: number) {
	await t.run(async (ctx) => {
		const key = (await ctx.db.get(peer))!.key;
		for (let i = 0; i < n; i++) await ctx.db.insert('cowatchChat', { token, peer, key, text: `${i}` });
	});
}

it('deletes a session nobody has been in for KEEP_MS a bounded batch at a time, and keeps a recent one', async () => {
	const t = convexTest(schema, modules);
	const auth = { peer: (await t.mutation(api.cowatch.create, { key: newKey(), token: 'old-room-token-1234567890', peerSecret: 'peer-secret-1234567890', ...look })).peer, secret: 'peer-secret-1234567890' };
	await chatter(t, 'old-room-token-1234567890', auth.peer, 2500); // more chat than one transaction deletes
	await t.mutation(api.cowatch.leaveNow, auth);
	vi.setSystemTime(Date.now() + KEEP_MS + 60_000);
	await t.mutation(api.cowatch.create, { key: newKey(), token: 'new-room-token-1234567890', peerSecret: 'peer-secret-0987654321', ...look });
	await t.mutation(internal.cowatch.tidy, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(await t.query(api.cowatch.room, { token: 'old-room-token-1234567890' })).toBeNull();
	expect(await t.run((ctx) => ctx.db.query('cowatchChat').collect())).toEqual([]);
	expect(await t.run((ctx) => ctx.db.query('cowatchPeers').collect())).toHaveLength(1);
	expect(await t.query(api.cowatch.room, { token: 'new-room-token-1234567890' })).not.toBeNull();
});

it('wipe deletes every session a bounded batch at a time, and keeps whom starters trusted', async () => {
	const t = convexTest(schema, modules);
	const token = 'room-token-1234567890';
	const ana = { peer: (await t.mutation(api.cowatch.create, { key: newKey(), token, peerSecret: 'peer-secret-1234567890', ...look })).peer, secret: 'peer-secret-1234567890' };
	const bo = await t.mutation(api.cowatch.join, { key: newKey(), token, peerSecret: 'peer-secret-0987654321', ...look });
	await t.mutation(api.cowatch.signal, { ...ana, to: await keyOf(t, bo.peer), data: 'offer' });
	await chatter(t, token, ana.peer, 2500); // more than one transaction deletes
	await t.run((ctx) => ctx.db.insert('cowatchTrusted', { by: 'ana', of: 'bo' }));
	await t.mutation(internal.cowatch.wipe, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	for (const table of ['cowatchChat', 'cowatchPresence', 'cowatchSignals', 'cowatchPeers', 'cowatchRooms'] as const)
		expect(await t.run((ctx) => ctx.db.query(table).collect())).toEqual([]);
	expect(await t.run((ctx) => ctx.db.query('cowatchTrusted').collect())).toHaveLength(1);
});

it('keeps an old session someone is still in', async () => {
	const t = convexTest(schema, modules);
	const auth = { peer: (await t.mutation(api.cowatch.create, { key: newKey(), token: 'room-token-1234567890', peerSecret: 'peer-secret-1234567890', ...look })).peer, secret: 'peer-secret-1234567890' };
	vi.setSystemTime(Date.now() + KEEP_MS + 60_000);
	await t.mutation(api.cowatch.heartbeat, auth);
	await t.mutation(internal.cowatch.tidy, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(await t.query(api.cowatch.room, { token: 'room-token-1234567890' })).not.toBeNull();
});

it('trims the chat of a session someone left to the messages it shows', async () => {
	const t = convexTest(schema, modules);
	const token = 'room-token-1234567890';
	const auth = { peer: (await t.mutation(api.cowatch.create, { key: newKey(), token, peerSecret: 'peer-secret-1234567890', ...look })).peer, secret: 'peer-secret-1234567890' };
	await chatter(t, token, auth.peer, CHAT_SHOWN + 1200);
	await t.mutation(api.cowatch.leaveNow, auth);
	await t.mutation(internal.cowatch.tidy, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	const left = await t.run((ctx) => ctx.db.query('cowatchChat').collect());
	expect(left.map((m) => m.text)).toEqual(Array.from({ length: CHAT_SHOWN }, (_, i) => `${i + 1200}`));
});

it('marks peers that went quiet as gone: by another peer’s heartbeat, or by the hourly sweep', async () => {
	const t = convexTest(schema, modules);
	const token = 'room-token-1234567890';
	const ana = { peer: (await t.mutation(api.cowatch.create, { key: newKey(), token, peerSecret: 'peer-secret-1234567890', ...look })).peer, secret: 'peer-secret-1234567890' };
	const bo = { peer: (await t.mutation(api.cowatch.join, { key: newKey(), token, peerSecret: 'peer-secret-0987654321', ...look, name: 'Bo' })).peer, secret: 'peer-secret-0987654321' };
	vi.setSystemTime(Date.now() + STALE_MS + 1000);
	await t.mutation(api.cowatch.heartbeat, ana);
	expect((await t.query(api.cowatch.room, { token }))!.peers.map((p) => p.name)).toEqual(['Ana']);
	await t.mutation(api.cowatch.rejoin, { ...bo, key: await keyOf(t, bo.peer), token, sameTab: true });
	vi.setSystemTime(Date.now() + STALE_MS + 1000);
	await t.mutation(internal.cowatch.sweep, {});
	expect((await t.query(api.cowatch.room, { token }))!.peers).toEqual([]);
	expect(await t.run((ctx) => ctx.db.query('cowatchPresence').collect())).toEqual([]);
});

it('changes nothing the room shows on a heartbeat or a chat message, so neither sends it to everyone again', async () => {
	const t = convexTest(schema, modules);
	const token = 'room-token-1234567890';
	const auth = { peer: (await t.mutation(api.cowatch.create, { key: newKey(), token, peerSecret: 'peer-secret-1234567890', ...look })).peer, secret: 'peer-secret-1234567890' };
	const room = await t.query(api.cowatch.room, { token });
	vi.setSystemTime(Date.now() + 15_000);
	await t.mutation(api.cowatch.heartbeat, auth);
	await t.mutation(api.cowatch.say, { ...auth, text: 'hello' });
	expect(await t.query(api.cowatch.room, { token })).toEqual(room);
	expect(await t.run((ctx) => ctx.db.get(room!._id))).toMatchObject({ left: room!.ctrlTs });
});

it('keeps how someone looks on their row, not on what they said: a rename shows on old messages, and the room lists those who left', async () => {
	const t = convexTest(schema, modules);
	const token = 'room-token-1234567890';
	const ana = { peer: (await t.mutation(api.cowatch.create, { key: newKey(), token, peerSecret: 'peer-secret-1234567890', ...look })).peer, secret: 'peer-secret-1234567890' };
	const bo = { peer: (await t.mutation(api.cowatch.join, { key: newKey(), token, peerSecret: 'peer-secret-0987654321', name: 'Bo', hue: 90, angle: 45 })).peer, secret: 'peer-secret-0987654321' };
	await t.mutation(api.cowatch.say, { ...bo, text: 'hello' });
	const [msg] = await t.query(api.cowatch.chat, { token });
	const boKey = await keyOf(t, bo.peer);
	expect(msg).toEqual({ _id: expect.any(String), at: expect.any(Number), peer: boKey, text: 'hello' });
	expect(await t.run((ctx) => ctx.db.get(msg._id))).not.toHaveProperty('name');
	await t.mutation(api.cowatch.rename, { ...bo, name: 'Bea', hue: 200, angle: 180 });
	await t.mutation(api.cowatch.leaveNow, bo);
	const room = (await t.query(api.cowatch.room, { token }))!;
	expect(room.peers.map((p) => p._id)).toEqual([await keyOf(t, ana.peer)]);
	expect(room.gone).toEqual([{ _id: boKey, name: 'Bea', hue: 200, angle: 180 }]);
	// Back, as they look now.
	expect(await t.mutation(api.cowatch.rejoin, { ...bo, key: await keyOf(t, bo.peer), token, sameTab: true, look: { name: 'Bee', hue: 10, angle: 0 } })).toMatchObject({ peer: bo.peer });
	expect((await t.query(api.cowatch.room, { token }))!.peers.find((p) => p._id === boKey)).toMatchObject({ name: 'Bee', hue: 10, angle: 0 });
});

it('splits the chat at a time without losing or repeating a message', async () => {
	const t = convexTest(schema, modules);
	const token = 'room-token-1234567890';
	const peer = (await t.mutation(api.cowatch.create, { key: newKey(), token, peerSecret: 'peer-secret-1234567890', ...look })).peer;
	await chatter(t, token, peer, 5);
	const all = await t.query(api.cowatch.chat, { token });
	const cut = all[2].at;
	const before = await t.query(api.cowatch.chat, { token, upTo: cut }), after = await t.query(api.cowatch.chat, { token, after: cut });
	expect([...before, ...after]).toEqual(all);
	expect(before).toHaveLength(3);
});

it('shows everyone in the session the film’s file name and fingerprint', async () => {
	const t = convexTest(schema, modules);
	const peer = (await t.mutation(api.cowatch.create, { key: newKey(), token: 'room-token-1234567890', peerSecret: 'peer-secret-1234567890', ...look })).peer;
	await t.run(async (ctx) => {
		const room = (await ctx.db.get(peer))!.room;
		await ctx.db.patch(room, { film: { id: 'film-id-1234567890abc', title: 'Film', name: 'Holiday 2024 (private).mkv', fp: 'secret-fp', size: 10, type: 'video/mp4', duration: 1, source: peer } });
	});
	const film = (await t.query(api.cowatch.room, { token: 'room-token-1234567890' }))!.film!;
	expect(film).toMatchObject({ source: await keyOf(t, peer), id: 'film-id-1234567890abc', name: 'Holiday 2024 (private).mkv', fp: 'secret-fp', size: 10, type: 'video/mp4' });
});

describe('brought relays', () => {
	type T = TestConvex<typeof schema>;
	const token = 'room-token-1234567890';
	const relayOf = (n: number) => ({ urls: [`turn:relay${n}.example.org:3478`], username: `u${n}`, credential: `p${n}` });
	const user = (t: T) => t.run((ctx) => ctx.db.insert('users', {}));
	const as = (t: T, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
	const code = (c: string) => expect.objectContaining({ data: expect.objectContaining({ code: c }) });
	/** Ana starts the session, signed in with relay 1 saved; Bo joins without control. */
	async function session(t: T) {
		const anaUser = await user(t);
		await as(t, anaUser).mutation(api.relays.save, relayOf(1));
		const ana = { peer: (await t.mutation(api.cowatch.create, { key: newKey(), token, peerSecret: 'peer-secret-ana-1234567890', ...look })).peer, secret: 'peer-secret-ana-1234567890' };
		const bo = { peer: (await t.mutation(api.cowatch.join, { key: newKey(), token, peerSecret: 'peer-secret-bo-12345678901', ...look, name: 'Bo' })).peer, secret: 'peer-secret-bo-12345678901' };
		return { anaUser, ana, bo };
	}
	const peerIn = async (t: T, peer: Id<'cowatchPeers'>) => { const key = await keyOf(t, peer); return (await t.query(api.cowatch.room, { token }))!.peers.find((p) => p._id === key); };

	it('lets a signed-in controller with a saved relay bring it', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(1)]);
		const room = await t.query(api.cowatch.room, { token });
		expect(await peerIn(t, ana.peer)).toMatchObject({ relay: true });
		expect(await peerIn(t, bo.peer)).not.toHaveProperty('relay');
		expect(JSON.stringify(room)).not.toContain(anaUser);
	});

	it('refuses to bring for a non-controller, a signed-out caller, or an account without a relay', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await expect(as(t, anaUser).mutation(api.cowatch.bring, { ...bo, on: true })).rejects.toThrow(code('cowatch.noControl'));
		await expect(t.mutation(api.cowatch.bring, { ...ana, on: true })).rejects.toThrow(code('relay.signedOut'));
		await expect(as(t, await user(t)).mutation(api.cowatch.bring, { ...ana, on: true })).rejects.toThrow(code('relay.none'));
		expect(await t.query(api.cowatch.relays, bo)).toEqual([]);
	});

	it.each([
		['loses control', async (t: T, ana: Auth, bo: Auth) => {
			await t.mutation(api.cowatch.grant, { ...ana, target: await keyOf(t, bo.peer), control: true });
			await t.mutation(api.cowatch.grant, { ...bo, target: await keyOf(t, ana.peer), control: false });
		}],
		['leaves', async (t: T, ana: Auth) => { await t.mutation(api.cowatch.leaveNow, ana); }],
		['clears it', async (t: T, _ana: Auth, _bo: Auth, anaUser: Id<'users'>) => { await as(t, anaUser).mutation(api.relays.clear, {}); }]
	])('stops handing out a relay when its bringer %s', async (_, end) => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		await end(t, ana, bo, anaUser);
		expect(await t.query(api.cowatch.relays, bo)).toEqual([]);
	});

	it('shows no relay on a bringer who lost control', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		await t.mutation(api.cowatch.grant, { ...ana, target: await keyOf(t, bo.peer), control: true });
		await t.mutation(api.cowatch.grant, { ...bo, target: await keyOf(t, ana.peer), control: false });
		expect(await peerIn(t, ana.peer)).not.toHaveProperty('relay');
		await t.mutation(api.cowatch.grant, { ...bo, target: await keyOf(t, ana.peer), control: true });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([]); // given control back, she brings it again only if she says so
	});

	it('refuses relays to someone not in the session', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		const other = { peer: (await t.mutation(api.cowatch.create, { key: newKey(), token: 'other-room-token-1234567890', peerSecret: 'peer-secret-cy-12345678901', ...look })).peer, secret: 'peer-secret-cy-12345678901' };
		expect(await t.query(api.cowatch.relays, other)).toEqual([]);
		await expect(t.query(api.cowatch.relays, { ...bo, secret: 'peer-secret-wrong-12345678' })).rejects.toThrow(code('cowatch.notInSession'));
		await t.mutation(api.cowatch.leaveNow, bo);
		await expect(t.query(api.cowatch.relays, bo)).rejects.toThrow(code('cowatch.notInSession'));
	});

	it('hands out identical relays once and at most four, in the order their bringers joined', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		const bringers = [{ userId: anaUser, auth: ana }];
		for (const [i, n] of [2, 2, 3, 4, 5].entries()) { // the second and third bring identical relays
			const userId = await user(t), peerSecret = `peer-secret-${i}-123456789012`;
			await as(t, userId).mutation(api.relays.save, relayOf(n));
			const auth = { peer: (await t.mutation(api.cowatch.join, { key: newKey(), token, peerSecret, ...look })).peer, secret: peerSecret };
			await t.mutation(api.cowatch.grant, { ...ana, target: await keyOf(t, auth.peer), control: true });
			bringers.push({ userId, auth });
		}
		for (const b of bringers.slice(0, 5)) await as(t, b.userId).mutation(api.cowatch.bring, { ...b.auth, on: true });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(1), relayOf(2), relayOf(3), relayOf(4)]);
		const last = bringers[5];
		await as(t, last.userId).mutation(api.cowatch.bring, { ...last.auth, on: true });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(1), relayOf(2), relayOf(3), relayOf(4)]);
		await t.mutation(api.cowatch.bring, { ...ana, on: false });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(2), relayOf(3), relayOf(4), relayOf(5)]);
	});

	it('bring off unsets it, and needs no control', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		await t.mutation(api.cowatch.bring, { ...ana, on: false });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([]);
		expect(await peerIn(t, ana.peer)).not.toHaveProperty('relay');
		expect(await t.run((ctx) => ctx.db.get(ana.peer))).not.toHaveProperty('relay');
		await t.mutation(api.cowatch.bring, { ...bo, on: false }); // no control: nothing to withdraw, and no error
	});

	it('keeps a brought relay across rejoin', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		await t.mutation(api.cowatch.leaveNow, ana);
		expect(await t.mutation(api.cowatch.rejoin, { ...ana, key: await keyOf(t, ana.peer), token, sameTab: true })).toMatchObject({ peer: ana.peer });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(1)]);
		expect(await peerIn(t, ana.peer)).toMatchObject({ relay: true });
	});
});

describe('people a session’s starter gave control before', () => {
	type T = TestConvex<typeof schema>;
	const user = (t: T) => t.run((ctx) => ctx.db.insert('users', {}));
	const as = (t: T, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
	let n = 0;
	const fresh = () => `-${++n}`.padEnd(24, 'x');
	/** A session started by `starter` (or someone signed out), and someone joining it as `who`. */
	async function start(t: T, starter?: Id<'users'>) {
		const token = `room-token${fresh()}`, secret = `peer-secret${fresh()}`;
		const by = starter ? as(t, starter) : t;
		return { token, ana: { peer: (await by.mutation(api.cowatch.create, { key: newKey(), token, peerSecret: secret, ...look })).peer, secret } };
	}
	async function join(t: T, token: string, who?: Id<'users'>) {
		const secret = `peer-secret${fresh()}`;
		return { peer: (await (who ? as(t, who) : t).mutation(api.cowatch.join, { key: newKey(), token, peerSecret: secret, ...look, name: 'Bo' })).peer, secret };
	}
	const control = async (t: T, token: string, peer: Id<'cowatchPeers'>) => {
		const key = await keyOf(t, peer);
		return (await t.query(api.cowatch.room, { token }))!.peers.find((p) => p._id === key)!.control;
	};

	it('gives control in her next session to someone she gave it to, and not after she takes it back', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t);
		const one = await start(t, anaUser);
		const bo = await join(t, one.token, boUser);
		await as(t, anaUser).mutation(api.cowatch.grant, { ...one.ana, target: await keyOf(t, bo.peer), control: true });
		const two = await start(t, anaUser);
		const bo2 = await join(t, two.token, boUser);
		expect(await control(t, two.token, bo2.peer)).toBe(true);
		await as(t, anaUser).mutation(api.cowatch.grant, { ...two.ana, target: await keyOf(t, bo2.peer), control: false });
		const three = await start(t, anaUser);
		expect(await control(t, three.token, (await join(t, three.token, boUser)).peer)).toBe(false);
	});

	it('gives it on rejoin too', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t);
		const one = await start(t, anaUser);
		const two = await start(t, anaUser);
		const bo2 = await join(t, two.token, boUser);
		await as(t, anaUser).mutation(api.cowatch.grant, { ...one.ana, target: await keyOf(t, (await join(t, one.token, boUser)).peer), control: true });
		expect(await as(t, boUser).mutation(api.cowatch.rejoin, { ...bo2, key: await keyOf(t, bo2.peer), token: two.token, sameTab: true })).toMatchObject({ peer: bo2.peer });
		expect(await control(t, two.token, bo2.peer)).toBe(true);
	});

	it('remembers only the starter’s own grants, for her own sessions, between signed-in people', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t), cyUser = await user(t);
		const one = await start(t, anaUser);
		const cy = await join(t, one.token, cyUser);
		await as(t, anaUser).mutation(api.cowatch.grant, { ...one.ana, target: await keyOf(t, cy.peer), control: true });
		await as(t, cyUser).mutation(api.cowatch.grant, { ...cy, target: await keyOf(t, (await join(t, one.token, boUser)).peer), control: true }); // Cy's grant
		await as(t, anaUser).mutation(api.cowatch.grant, { ...one.ana, target: await keyOf(t, (await join(t, one.token)).peer), control: true }); // signed out
		await t.mutation(api.cowatch.grant, { ...one.ana, target: await keyOf(t, (await join(t, one.token, boUser)).peer), control: true }); // Ana signed out
		const two = await start(t, anaUser);
		expect(await control(t, two.token, (await join(t, two.token, boUser)).peer)).toBe(false);
		const cys = await start(t, cyUser); // someone else's session
		expect(await control(t, cys.token, (await join(t, cys.token, boUser)).peer)).toBe(false);
		const anon = await start(t); // a session started signed out
		expect(await control(t, anon.token, (await join(t, anon.token, cyUser)).peer)).toBe(false);
	});

	it('saveTrust keeps whom the starter gave control to, for her later sessions, and forgets whom she took it from; nobody else’s', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t), cyUser = await user(t);
		const one = await start(t, anaUser);
		const bo = await join(t, one.token, boUser), cy = await join(t, one.token, cyUser);
		const trusted = () => t.run(async (ctx) => (await ctx.db.query('cowatchTrusted').collect()).map(({ by, of }) => ({ by, of })));
		const save = (who: Id<'users'> | null, auth: Auth, target: Id<'cowatchPeers'>, control: boolean) =>
			keyOf(t, target).then((k) => (who ? as(t, who) : t).mutation(api.cowatch.saveTrust, { ...auth, target: k, control }));
		await save(cyUser, cy, bo.peer, true); // not the starter
		await save(null, one.ana, bo.peer, true); // the starter, signed out
		await save(anaUser, one.ana, (await join(t, one.token)).peer, true); // someone signed out
		await save(anaUser, one.ana, one.ana.peer, true); // herself
		expect(await trusted()).toEqual([]);
		await save(anaUser, one.ana, bo.peer, true);
		await save(anaUser, one.ana, bo.peer, true);
		expect(await trusted()).toEqual([{ by: anaUser, of: boUser }]);
		const two = await start(t, anaUser);
		expect(await control(t, two.token, (await join(t, two.token, boUser)).peer)).toBe(true);
		await save(anaUser, one.ana, bo.peer, false);
		expect(await trusted()).toEqual([]);
	});

	it('gives the starter control from another browser', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t);
		const one = await start(t, anaUser);
		expect(await control(t, one.token, (await join(t, one.token, anaUser)).peer)).toBe(true);
	});

	it('shows nobody whose accounts they are', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t);
		const one = await start(t, anaUser);
		await join(t, one.token, boUser);
		const room = await t.query(api.cowatch.room, { token: one.token });
		expect(JSON.stringify(room)).not.toContain(anaUser);
		expect(JSON.stringify(room)).not.toContain(boUser);
	});
});

describe('everyone controls', () => {
	type T = TestConvex<typeof schema>;
	const user = (t: T) => t.run((ctx) => ctx.db.insert('users', {}));
	const as = (t: T, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
	let n = 0;
	const fresh = () => `-e${++n}`.padEnd(24, 'x');
	async function start(t: T, starter?: Id<'users'>) {
		const token = `room-token${fresh()}`, secret = `peer-secret${fresh()}`;
		return { token, ana: { peer: (await (starter ? as(t, starter) : t).mutation(api.cowatch.create, { key: newKey(), token, peerSecret: secret, ...look })).peer, secret } };
	}
	async function join(t: T, token: string, who?: Id<'users'>) {
		const secret = `peer-secret${fresh()}`;
		return { peer: (await (who ? as(t, who) : t).mutation(api.cowatch.join, { key: newKey(), token, peerSecret: secret, ...look, name: 'Bo' })).peer, secret };
	}
	const control = async (t: T, token: string, peer: Id<'cowatchPeers'>) => {
		const key = await keyOf(t, peer);
		return (await t.query(api.cowatch.room, { token }))!.peers.find((p) => p._id === key)!.control;
	};

	it('lets everyone, and whoever joins, control playback until a controller turns it off and keeps control', async () => {
		const t = convexTest(schema, modules);
		const { token, ana } = await start(t);
		const bo = await join(t, token);
		await t.mutation(api.cowatch.everyone, { ...ana, on: true });
		const cy = await join(t, token);
		expect(await control(t, token, bo.peer)).toBe(true);
		expect(await control(t, token, cy.peer)).toBe(true);
		await t.mutation(api.cowatch.control, { ...cy, ts: Date.now(), paused: false, pos: 0, rate: 1, seek: false });
		await t.mutation(api.cowatch.everyone, { ...cy, on: false });
		expect(await control(t, token, cy.peer)).toBe(true);
		expect(await control(t, token, ana.peer)).toBe(true);
		expect(await control(t, token, bo.peer)).toBe(false);
		await expect(t.mutation(api.cowatch.everyone, { ...bo, on: true })).rejects.toThrow();
	});

	it('starts the starter’s later sessions the way they last left it', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t);
		const one = await start(t, anaUser);
		await as(t, anaUser).mutation(api.cowatch.everyone, { ...one.ana, on: true });
		const two = await start(t, anaUser);
		expect(await control(t, two.token, (await join(t, two.token)).peer)).toBe(true);
		await as(t, anaUser).mutation(api.cowatch.everyone, { ...two.ana, on: false });
		const three = await start(t, anaUser);
		expect(await control(t, three.token, (await join(t, three.token)).peer)).toBe(false);
	});

	it('saveEveryone keeps the starter’s choice for her later sessions; nobody else’s', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t);
		const one = await start(t, anaUser);
		const bo = await join(t, one.token, boUser);
		const setting = (who: Id<'users'>) => t.run(async (ctx) => !!(await ctx.db.get(who))!.cowatchEveryone);
		await as(t, boUser).mutation(api.cowatch.saveEveryone, { ...bo, on: true });
		await t.mutation(api.cowatch.saveEveryone, { ...one.ana, on: true }); // signed out
		expect([await setting(anaUser), await setting(boUser)]).toEqual([false, false]);
		await as(t, anaUser).mutation(api.cowatch.saveEveryone, { ...one.ana, on: true });
		expect(await setting(anaUser)).toBe(true);
		expect(await as(t, anaUser).mutation(api.cowatch.create, { key: newKey(), token: `room-token${fresh()}`, peerSecret: `peer-secret${fresh()}`, ...look })).toMatchObject({ everyone: true });
		await as(t, anaUser).mutation(api.cowatch.saveEveryone, { ...one.ana, on: false });
		expect(await setting(anaUser)).toBe(false);
	});

	it('saves nothing for someone who didn’t start the session', async () => {
		const t = convexTest(schema, modules);
		const boUser = await user(t);
		const one = await start(t);
		const bo = await join(t, one.token, boUser);
		await t.mutation(api.cowatch.everyone, { ...one.ana, on: true });
		await as(t, boUser).mutation(api.cowatch.everyone, { ...bo, on: true });
		const two = await start(t, boUser);
		expect(await control(t, two.token, (await join(t, two.token)).peer)).toBe(false);
	});
});

describe('the door', () => {
	type T = TestConvex<typeof schema>;
	const token = 'room-token-1234567890';
	const MIN = 60_000;
	let n = 0;
	/** Someone entering the room: the call's result, and how they authorise later calls. */
	async function entering(t: T, room = token, opener = false) {
		const peerSecret = `peer-secret-door${++n}`.padEnd(24, 'x'), key = newKey();
		const r = await t.mutation(opener ? api.cowatch.create : api.cowatch.join, { token: room, key, peerSecret, ...look });
		return { key, r, auth: { peer: r.peer, secret: peerSecret } };
	}
	const code = (c: string) => expect.objectContaining({ data: expect.objectContaining({ code: c }) });

	it('join returns root, and door lists peers seen recently, newest first, at most 16', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true);
		expect(ana.r).toEqual({ peer: ana.auth.peer, root: jwk.x, control: true, everyone: false, starter: false, door: [] }); // signed out: nobody to remember
		const joined: string[] = [ana.key];
		for (let i = 0; i < 19; i++) {
			vi.setSystemTime(Date.now() + 1000);
			const p = await entering(t);
			expect(p.r).toMatchObject({ root: jwk.x, control: false, everyone: false, starter: false });
			expect(p.r.door).toEqual(joined.slice(-16).reverse());
			joined.push(p.key);
		}
		vi.setSystemTime(Date.now() + 1000);
		const door = await t.mutation(api.cowatch.door, ana.auth);
		expect(door).toEqual(joined.slice(1).slice(-16).reverse()); // not herself
		vi.setSystemTime(Date.now() + 1000);
		expect((await entering(t)).r.door.slice(0, 2)).toEqual([ana.key, joined[joined.length - 1]]); // a refresh puts her first
	});

	it('a row not refreshed for 12.5 minutes leaves the list; leaving removes it at once', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true), bo = await entering(t);
		vi.setSystemTime(Date.now() + 5 * MIN);
		await t.mutation(api.cowatch.door, ana.auth);
		vi.setSystemTime(Date.now() + 7.5 * MIN - 1);
		const cy = await entering(t);
		expect(cy.r.door).toEqual([ana.key, bo.key]);
		vi.setSystemTime(Date.now() + 1);
		expect(await t.mutation(api.cowatch.door, cy.auth)).toEqual([ana.key]);
		await t.mutation(api.cowatch.leaveNow, ana.auth);
		expect(await t.mutation(api.cowatch.door, cy.auth)).toEqual([]);
		const dee = await entering(t);
		await t.mutation(internal.cowatch.leaveBeacon, dee.auth);
		expect(await t.mutation(api.cowatch.door, cy.auth)).toEqual([]);
	});

	it('door refuses a wrong secret', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true);
		await expect(t.mutation(api.cowatch.door, { ...ana.auth, secret: 'peer-secret-wrong-12345678' })).rejects.toThrow(code('cowatch.notInSession'));
	});

	it('keeps a key to one row: a joiner can’t take one that’s in the room, and nor can a rejoin', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true), bo = await entering(t);
		await expect(t.mutation(api.cowatch.join, { token, key: ana.key, peerSecret: 'peer-secret-thief-12345678', ...look })).rejects.toThrow(KEY_TAKEN);
		await t.mutation(api.cowatch.leaveNow, ana.auth);
		await expect(t.mutation(api.cowatch.join, { token, key: ana.key, peerSecret: 'peer-secret-thief-12345678', ...look })).rejects.toThrow(KEY_TAKEN); // gone from the room, her row is still hers
		vi.setSystemTime(Date.now() + STALE_MS + 1000);
		expect(await t.mutation(api.cowatch.rejoin, { ...bo.auth, key: ana.key, token, sameTab: false })).toBe(false);
		await entering(t, 'other-room-token-1234567890', true);
		expect((await t.mutation(api.cowatch.create, { token: 'third-room-token-1234567890', key: ana.key, peerSecret: 'peer-secret-elsewhere-1234', ...look })).root).toBe(jwk.x); // in another room it's nobody else's
	});

	it('rejoin on a new key moves the row to it', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true), key = newKey();
		const room = await t.run((ctx) => ctx.db.get(ana.auth.peer));
		await t.run((ctx) => ctx.db.patch(room!.room, { film: { id: 'film-id-1234567890abc', title: 'Film', size: 10, type: 'video/mp4', duration: 1, source: ana.auth.peer } }));
		expect(await t.mutation(api.cowatch.rejoin, { ...ana.auth, key, token, sameTab: false })).toBe(false); // her tab may still be there
		vi.setSystemTime(Date.now() + STALE_MS + 1000);
		expect(await t.mutation(api.cowatch.rejoin, { ...ana.auth, key, token, sameTab: false })).toEqual({ peer: ana.auth.peer, root: jwk.x, control: true, everyone: false, starter: false, relay: false, door: [] });
		const shown = (await t.query(api.cowatch.room, { token }))!;
		expect(shown.peers.map((p) => p._id)).toEqual([key]);
		expect(shown.film!.source).toBe(key);
		expect(await t.mutation(api.cowatch.rejoin, { ...ana.auth, key: ana.key, token, sameTab: true })).toBe(false); // the old tab, awake: the row has moved on
	});

	it.each([
		['the wrong length', b64url(new Uint8Array(31))], ['spare bits', `${'A'.repeat(42)}B`], ['padding', `${'A'.repeat(43)}=`],
		['the standard alphabet', `${'+'.repeat(42)}A`], ['whitespace', ` ${'A'.repeat(43)}`], ['not base64 at all', 'not a key']
	])('refuses a key with %s, so one key can’t be two rows', async (_, key) => {
		const t = convexTest(schema, modules);
		await expect(t.mutation(api.cowatch.create, { token, key, peerSecret: 'peer-secret-ana-1234567890', ...look })).rejects.toThrow('bad key');
		const ana = await entering(t, token, true);
		await expect(t.mutation(api.cowatch.join, { token, key, peerSecret: 'peer-secret-bo-12345678901', ...look })).rejects.toThrow('bad key');
		await expect(t.mutation(api.cowatch.rejoin, { ...ana.auth, key, token, sameTab: false })).rejects.toThrow('bad key');
	});

	it('is loud without the signing key', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true), kept = process.env.COWATCH_SIGNING_JWK;
		delete process.env.COWATCH_SIGNING_JWK;
		try {
			await expect(t.mutation(api.cowatch.create, { token: 'other-room-token-1234567890', key: newKey(), peerSecret: 'peer-secret-bo-12345678901', ...look })).rejects.toThrow('COWATCH_SIGNING_JWK');
			await expect(t.mutation(api.cowatch.join, { token, key: newKey(), peerSecret: 'peer-secret-bo-12345678901', ...look })).rejects.toThrow('COWATCH_SIGNING_JWK');
			await expect(t.mutation(api.cowatch.rejoin, { ...ana.auth, key: ana.key, token, sameTab: true })).rejects.toThrow('COWATCH_SIGNING_JWK');
		}
		finally { process.env.COWATCH_SIGNING_JWK = kept; }
		expect(await t.run((ctx) => ctx.db.query('cowatchRooms').collect())).toHaveLength(1);
	});

	it('leaves a row with no key out of the room and the list', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true), bo = await entering(t);
		await t.run((ctx) => ctx.db.patch(bo.auth.peer, { key: undefined }));
		const room = (await t.query(api.cowatch.room, { token }))!;
		expect(room.peers.map((p) => p._id)).toEqual([ana.key]);
		await t.mutation(api.cowatch.leaveNow, ana.auth);
		await t.run((ctx) => ctx.db.patch(ana.auth.peer, { online: false, key: undefined }));
		expect((await t.query(api.cowatch.room, { token }))!.gone).toEqual([]);
		await expect(t.mutation(api.cowatch.door, bo.auth)).rejects.toThrow(code('cowatch.notInSession'));
		await t.run((ctx) => ctx.db.patch(bo.auth.peer, { seen: Date.now() }));
		expect((await entering(t)).r.door).toEqual([]);
	});

	it('shows who acted, who has the film and who said what by their keys, and grants by key', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true), bo = await entering(t);
		await t.mutation(api.cowatch.grant, { ...ana.auth, target: bo.key, control: true });
		await t.mutation(api.cowatch.putOn, { ...bo.auth, film: { id: 'film-id-1234567890abc', title: 'Film', size: 10, type: 'video/mp4', duration: 1 }, paused: true, pos: 0, rate: 1 });
		await t.mutation(api.cowatch.say, { ...bo.auth, text: 'hello' });
		const room = (await t.query(api.cowatch.room, { token }))!;
		expect(room.film!.source).toBe(bo.key);
		expect(room.acted!.peer).toBe(bo.key);
		expect(room.peers.find((p) => p._id === bo.key)!.control).toBe(true);
		expect((await t.query(api.cowatch.chat, { token })).map((m) => m.peer)).toEqual([bo.key]);
		expect(JSON.stringify(room)).not.toContain(ana.auth.peer);
		expect(JSON.stringify(room)).not.toContain(ana.auth.secret);
		await expect(t.mutation(api.cowatch.grant, { ...ana.auth, target: newKey(), control: true })).rejects.toThrow(code('cowatch.noSuchPerson'));
	});

	it('attest gives the starter a grant that verifies against root, for their key and this room; refuses others; refuses a wrong secret', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true), bo = await entering(t);
		const packed = await t.action(api.cowatch.attest, { ...ana.auth, token });
		const rec = new Packer().unpack(Uint8Array.from(atob(packed!), (c) => c.charCodeAt(0)).buffer) as Rec;
		expect(rec).toMatchObject({ author: jwk.x, at: Date.now(), seq: Date.now(), body: { kind: 'grant', subject: ana.key, on: true } });
		expect(await verify(await roomHash(token), rec)).toBe(true);
		expect(await verify(await roomHash('other-room-token-1234567890'), rec)).toBe(false);
		expect(await t.action(api.cowatch.attest, { ...bo.auth, token })).toBeNull();
		await expect(t.action(api.cowatch.attest, { ...ana.auth, secret: 'peer-secret-wrong-12345678', token })).rejects.toThrow();
		await entering(t, 'other-room-token-1234567890', true);
		expect(await t.action(api.cowatch.attest, { ...ana.auth, token: 'other-room-token-1234567890' })).toBeNull(); // her secret, another room
	});

	it('attest counts whom the starter trusted, and the starter in another browser, signed in; create and join say so', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await t.run((ctx) => ctx.db.insert('users', {})), boUser = await t.run((ctx) => ctx.db.insert('users', {}));
		const anaAs = t.withIdentity({ subject: `${anaUser}|session` }), boAs = t.withIdentity({ subject: `${boUser}|session` });
		await t.run((ctx) => ctx.db.insert('cowatchTrusted', { by: anaUser, of: boUser }));
		expect(await anaAs.mutation(api.cowatch.create, { token, key: newKey(), peerSecret: 'peer-secret-ana-1234567890', ...look })).toMatchObject({ control: true, starter: true });
		const key = newKey(), bo = await boAs.mutation(api.cowatch.join, { token, key, peerSecret: 'peer-secret-bo-12345678901', ...look });
		expect(bo).toMatchObject({ control: true, starter: false });
		const rec = new Packer().unpack(Uint8Array.from(atob((await boAs.action(api.cowatch.attest, { peer: bo.peer, secret: 'peer-secret-bo-12345678901', token }))!), (c) => c.charCodeAt(0)).buffer) as Rec;
		expect(rec.body).toEqual({ kind: 'grant', subject: key, on: true });
		const again = await anaAs.mutation(api.cowatch.join, { token, key: newKey(), peerSecret: 'peer-secret-ana-0987654321', ...look });
		expect(again).toMatchObject({ control: true, starter: true });
		expect(await anaAs.action(api.cowatch.attest, { peer: again.peer, secret: 'peer-secret-ana-0987654321', token })).not.toBeNull();
		await t.run(async (ctx) => { for (const r of await ctx.db.query('cowatchTrusted').collect()) await ctx.db.delete(r._id); });
		expect(await boAs.action(api.cowatch.attest, { peer: bo.peer, secret: 'peer-secret-bo-12345678901', token })).toBeNull();
		expect(await boAs.mutation(api.cowatch.rejoin, { peer: bo.peer, secret: 'peer-secret-bo-12345678901', key, token, sameTab: true })).toMatchObject({ control: false, starter: false });
		expect(await anaAs.mutation(api.cowatch.rejoin, { peer: again.peer, secret: 'peer-secret-ana-0987654321', key: await keyOf(t, again.peer), token, sameTab: true })).toMatchObject({ control: true, starter: true });
	});

	it('create says whether everyone controls, from the account’s setting', async () => {
		const t = convexTest(schema, modules);
		const user = await t.run((ctx) => ctx.db.insert('users', { cowatchEveryone: true }));
		const r = await t.withIdentity({ subject: `${user}|session` }).mutation(api.cowatch.create, { token, key: newKey(), peerSecret: 'peer-secret-ana-1234567890', ...look });
		expect(r).toMatchObject({ control: true, everyone: true });
		expect((await entering(t)).r.everyone).toBe(true);
	});

	it('signal finds its recipient by key within the room, not in another room', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true), bo = await entering(t);
		const cy = await entering(t, 'other-room-token-1234567890', true);
		expect(await t.mutation(api.cowatch.signal, { ...ana.auth, to: bo.key, data: 'offer' })).toBe(true);
		expect(await t.mutation(api.cowatch.signal, { ...ana.auth, to: cy.key, data: 'lost' })).toBe(false);
		expect(await t.mutation(api.cowatch.signal, { ...ana.auth, to: newKey(), data: 'lost' })).toBe(false);
		const got = (await t.query(api.cowatch.signals, { ...bo.auth, key: bo.key }))!;
		expect(got).toEqual([{ _id: expect.any(String), from: ana.key, data: 'offer' }]);
		expect(await t.query(api.cowatch.signals, { ...cy.auth, key: cy.key })).toEqual([]);
		expect(await t.query(api.cowatch.signals, { ...ana.auth, key: ana.key })).toEqual([]);
		await t.mutation(api.cowatch.ack, { ...bo.auth, ids: [got[0]._id] });
		expect(await t.query(api.cowatch.signals, { ...bo.auth, key: bo.key })).toEqual([]);
	});

	// A dial it isn't waiting for would hold a pair's tie-break until it timed out: the sender gives it up at once instead.
	it('signal says it wasn\'t taken for someone offline, as a reloading page is until it rejoins', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true), bo = await entering(t);
		await t.mutation(api.cowatch.leaveNow, bo.auth);
		expect(await t.mutation(api.cowatch.signal, { ...ana.auth, to: bo.key, data: 'offer' })).toBe(false);
		await t.mutation(api.cowatch.rejoin, { ...bo.auth, key: bo.key, token, sameTab: true });
		expect(await t.query(api.cowatch.signals, { ...bo.auth, key: bo.key })).toEqual([]);
	});

	// The tab then asks to come back once (session.svelte.ts comeBack): Convex has no room subscription to tell it.
	it('signals is null once the row isn\'t the tab\'s: offline, on another key, a wrong secret, or gone with the room', async () => {
		const t = convexTest(schema, modules);
		const ana = await entering(t, token, true), bo = await entering(t);
		const signals = (auth = bo.auth, key = bo.key) => t.query(api.cowatch.signals, { ...auth, key });
		expect(await signals()).toEqual([]);
		expect(await signals(bo.auth, ana.key)).toBeNull();
		expect(await signals({ ...bo.auth, secret: 'peer-secret-wrong-12345678' })).toBeNull();
		await t.run((ctx) => ctx.db.patch(bo.auth.peer, { online: false })); // as the hourly sweep leaves it
		expect(await signals()).toBeNull();
		vi.setSystemTime(Date.now() + STALE_MS + 1000);
		const other = newKey();
		await t.mutation(api.cowatch.rejoin, { ...bo.auth, key: other, token, sameTab: false }); // another tab takes the row
		expect(await signals()).toBeNull();
		expect(await signals(bo.auth, other)).toEqual([]);
		await t.mutation(internal.cowatch.dropRoom, { room: (await t.run((ctx) => ctx.db.get(ana.auth.peer)))!.room });
		expect(await signals(bo.auth, other)).toBeNull();
	});

	it('exists is true for a room, false otherwise', async () => {
		const t = convexTest(schema, modules);
		await entering(t, token, true);
		expect(await t.query(api.cowatch.exists, { token })).toBe(true);
		expect(await t.query(api.cowatch.exists, { token: 'other-room-token-1234567890' })).toBe(false);
	});
});
