import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { CHAT_SHOWN, KEEP_MS, STALE_MS } from './cowatchRules';

const modules = {
	'./_generated/server.js': () => import('./_generated/server'), './cowatch.ts': () => import('./cowatch'), './relays.ts': () => import('./relays')
};
const look = { name: 'Ana', hue: 0, angle: 0 };
type Auth = { peer: Id<'cowatchPeers'>; secret: string };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function chatter(t: ReturnType<typeof convexTest>, token: string, peer: Id<'cowatchPeers'>, n: number) {
	await t.run(async (ctx) => {
		for (let i = 0; i < n; i++) await ctx.db.insert('cowatchChat', { token, peer, text: `${i}` });
	});
}

it('deletes a session nobody has been in for KEEP_MS a bounded batch at a time, and keeps a recent one', async () => {
	const t = convexTest(schema, modules);
	const auth = { peer: await t.mutation(api.cowatch.create, { token: 'old-room-token-1234567890', peerSecret: 'peer-secret-1234567890', ...look }), secret: 'peer-secret-1234567890' };
	await chatter(t, 'old-room-token-1234567890', auth.peer, 2500); // more chat than one transaction deletes
	await t.mutation(api.cowatch.leaveNow, auth);
	vi.setSystemTime(Date.now() + KEEP_MS + 60_000);
	await t.mutation(api.cowatch.create, { token: 'new-room-token-1234567890', peerSecret: 'peer-secret-0987654321', ...look });
	await t.mutation(internal.cowatch.tidy, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(await t.query(api.cowatch.room, { token: 'old-room-token-1234567890' })).toBeNull();
	expect(await t.run((ctx) => ctx.db.query('cowatchChat').collect())).toEqual([]);
	expect(await t.run((ctx) => ctx.db.query('cowatchPeers').collect())).toHaveLength(1);
	expect(await t.query(api.cowatch.room, { token: 'new-room-token-1234567890' })).not.toBeNull();
});

it('keeps an old session someone is still in', async () => {
	const t = convexTest(schema, modules);
	const auth = { peer: await t.mutation(api.cowatch.create, { token: 'room-token-1234567890', peerSecret: 'peer-secret-1234567890', ...look }), secret: 'peer-secret-1234567890' };
	vi.setSystemTime(Date.now() + KEEP_MS + 60_000);
	await t.mutation(api.cowatch.heartbeat, auth);
	await t.mutation(internal.cowatch.tidy, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(await t.query(api.cowatch.room, { token: 'room-token-1234567890' })).not.toBeNull();
});

it('trims the chat of a session someone left to the messages it shows', async () => {
	const t = convexTest(schema, modules);
	const token = 'room-token-1234567890';
	const auth = { peer: await t.mutation(api.cowatch.create, { token, peerSecret: 'peer-secret-1234567890', ...look }), secret: 'peer-secret-1234567890' };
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
	const ana = { peer: await t.mutation(api.cowatch.create, { token, peerSecret: 'peer-secret-1234567890', ...look }), secret: 'peer-secret-1234567890' };
	const bo = { peer: await t.mutation(api.cowatch.join, { token, peerSecret: 'peer-secret-0987654321', ...look, name: 'Bo' }), secret: 'peer-secret-0987654321' };
	vi.setSystemTime(Date.now() + STALE_MS + 1000);
	await t.mutation(api.cowatch.heartbeat, ana);
	expect((await t.query(api.cowatch.room, { token }))!.peers.map((p) => p.name)).toEqual(['Ana']);
	await t.mutation(api.cowatch.rejoin, { ...bo, token, sameTab: true });
	vi.setSystemTime(Date.now() + STALE_MS + 1000);
	await t.mutation(internal.cowatch.sweep, {});
	expect((await t.query(api.cowatch.room, { token }))!.peers).toEqual([]);
	expect(await t.run((ctx) => ctx.db.query('cowatchPresence').collect())).toEqual([]);
});

it('changes nothing the room shows on a heartbeat or a chat message, so neither sends it to everyone again', async () => {
	const t = convexTest(schema, modules);
	const token = 'room-token-1234567890';
	const auth = { peer: await t.mutation(api.cowatch.create, { token, peerSecret: 'peer-secret-1234567890', ...look }), secret: 'peer-secret-1234567890' };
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
	const ana = { peer: await t.mutation(api.cowatch.create, { token, peerSecret: 'peer-secret-1234567890', ...look }), secret: 'peer-secret-1234567890' };
	const bo = { peer: await t.mutation(api.cowatch.join, { token, peerSecret: 'peer-secret-0987654321', name: 'Bo', hue: 90, angle: 45 }), secret: 'peer-secret-0987654321' };
	await t.mutation(api.cowatch.say, { ...bo, text: 'hello' });
	const [msg] = await t.query(api.cowatch.chat, { token });
	expect(msg).toEqual({ _id: expect.any(String), at: expect.any(Number), peer: bo.peer, text: 'hello' });
	expect(await t.run((ctx) => ctx.db.get(msg._id))).not.toHaveProperty('name');
	await t.mutation(api.cowatch.rename, { ...bo, name: 'Bea', hue: 200, angle: 180 });
	await t.mutation(api.cowatch.leaveNow, bo);
	const room = (await t.query(api.cowatch.room, { token }))!;
	expect(room.peers.map((p) => p._id)).toEqual([ana.peer]);
	expect(room.gone).toEqual([{ _id: bo.peer, name: 'Bea', hue: 200, angle: 180 }]);
	// Back, as they look now.
	expect(await t.mutation(api.cowatch.rejoin, { ...bo, token, sameTab: true, look: { name: 'Bee', hue: 10, angle: 0 } })).toBe(true);
	expect((await t.query(api.cowatch.room, { token }))!.peers.find((p) => p._id === bo.peer)).toMatchObject({ name: 'Bee', hue: 10, angle: 0 });
});

it('splits the chat at a time without losing or repeating a message', async () => {
	const t = convexTest(schema, modules);
	const token = 'room-token-1234567890';
	const peer = await t.mutation(api.cowatch.create, { token, peerSecret: 'peer-secret-1234567890', ...look });
	await chatter(t, token, peer, 5);
	const all = await t.query(api.cowatch.chat, { token });
	const cut = all[2].at;
	const before = await t.query(api.cowatch.chat, { token, upTo: cut }), after = await t.query(api.cowatch.chat, { token, after: cut });
	expect([...before, ...after]).toEqual(all);
	expect(before).toHaveLength(3);
});

it('shows everyone in the session the film’s file name and fingerprint', async () => {
	const t = convexTest(schema, modules);
	const peer = await t.mutation(api.cowatch.create, { token: 'room-token-1234567890', peerSecret: 'peer-secret-1234567890', ...look });
	await t.run(async (ctx) => {
		const room = (await ctx.db.get(peer))!.room;
		await ctx.db.patch(room, { film: { id: 'film-id-1234567890abc', title: 'Film', name: 'Holiday 2024 (private).mkv', fp: 'secret-fp', size: 10, type: 'video/mp4', duration: 1, source: peer } });
	});
	const film = (await t.query(api.cowatch.room, { token: 'room-token-1234567890' }))!.film!;
	expect(film).toMatchObject({ id: 'film-id-1234567890abc', name: 'Holiday 2024 (private).mkv', fp: 'secret-fp', size: 10, type: 'video/mp4' });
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
		const ana = { peer: await t.mutation(api.cowatch.create, { token, peerSecret: 'peer-secret-ana-1234567890', ...look }), secret: 'peer-secret-ana-1234567890' };
		const bo = { peer: await t.mutation(api.cowatch.join, { token, peerSecret: 'peer-secret-bo-12345678901', ...look, name: 'Bo' }), secret: 'peer-secret-bo-12345678901' };
		return { anaUser, ana, bo };
	}
	const peerIn = async (t: T, peer: Id<'cowatchPeers'>) => (await t.query(api.cowatch.room, { token }))!.peers.find((p) => p._id === peer);

	it('lets a signed-in controller with a saved relay bring it', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([relayOf(1)]);
		const room = await t.query(api.cowatch.room, { token });
		expect(room!.peers.find((p) => p._id === ana.peer)).toMatchObject({ relay: true });
		expect(room!.peers.find((p) => p._id === bo.peer)).not.toHaveProperty('relay');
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
			await t.mutation(api.cowatch.grant, { ...ana, target: bo.peer, control: true });
			await t.mutation(api.cowatch.grant, { ...bo, target: ana.peer, control: false });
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
		await t.mutation(api.cowatch.grant, { ...ana, target: bo.peer, control: true });
		await t.mutation(api.cowatch.grant, { ...bo, target: ana.peer, control: false });
		expect(await peerIn(t, ana.peer)).not.toHaveProperty('relay');
		await t.mutation(api.cowatch.grant, { ...bo, target: ana.peer, control: true });
		expect(await t.query(api.cowatch.relays, bo)).toEqual([]); // given control back, she brings it again only if she says so
	});

	it('refuses relays to someone not in the session', async () => {
		const t = convexTest(schema, modules), { anaUser, ana, bo } = await session(t);
		await as(t, anaUser).mutation(api.cowatch.bring, { ...ana, on: true });
		const other = { peer: await t.mutation(api.cowatch.create, { token: 'other-room-token-1234567890', peerSecret: 'peer-secret-cy-12345678901', ...look }), secret: 'peer-secret-cy-12345678901' };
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
			const auth = { peer: await t.mutation(api.cowatch.join, { token, peerSecret, ...look }), secret: peerSecret };
			await t.mutation(api.cowatch.grant, { ...ana, target: auth.peer, control: true });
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
		expect(await t.mutation(api.cowatch.rejoin, { ...ana, token, sameTab: true })).toBe(true);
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
		return { token, ana: { peer: await by.mutation(api.cowatch.create, { token, peerSecret: secret, ...look }), secret } };
	}
	async function join(t: T, token: string, who?: Id<'users'>) {
		const secret = `peer-secret${fresh()}`;
		return { peer: await (who ? as(t, who) : t).mutation(api.cowatch.join, { token, peerSecret: secret, ...look, name: 'Bo' }), secret };
	}
	const control = async (t: T, token: string, peer: Id<'cowatchPeers'>) =>
		(await t.query(api.cowatch.room, { token }))!.peers.find((p) => p._id === peer)!.control;

	it('gives control in her next session to someone she gave it to, and not after she takes it back', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t);
		const one = await start(t, anaUser);
		const bo = await join(t, one.token, boUser);
		await as(t, anaUser).mutation(api.cowatch.grant, { ...one.ana, target: bo.peer, control: true });
		const two = await start(t, anaUser);
		const bo2 = await join(t, two.token, boUser);
		expect(await control(t, two.token, bo2.peer)).toBe(true);
		await as(t, anaUser).mutation(api.cowatch.grant, { ...two.ana, target: bo2.peer, control: false });
		const three = await start(t, anaUser);
		expect(await control(t, three.token, (await join(t, three.token, boUser)).peer)).toBe(false);
	});

	it('gives it on rejoin too', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t);
		const one = await start(t, anaUser);
		const two = await start(t, anaUser);
		const bo2 = await join(t, two.token, boUser);
		await as(t, anaUser).mutation(api.cowatch.grant, { ...one.ana, target: (await join(t, one.token, boUser)).peer, control: true });
		expect(await as(t, boUser).mutation(api.cowatch.rejoin, { ...bo2, token: two.token, sameTab: true })).toBe(true);
		expect(await control(t, two.token, bo2.peer)).toBe(true);
	});

	it('remembers only the starter’s own grants, for her own sessions, between signed-in people', async () => {
		const t = convexTest(schema, modules);
		const anaUser = await user(t), boUser = await user(t), cyUser = await user(t);
		const one = await start(t, anaUser);
		const cy = await join(t, one.token, cyUser);
		await as(t, anaUser).mutation(api.cowatch.grant, { ...one.ana, target: cy.peer, control: true });
		await as(t, cyUser).mutation(api.cowatch.grant, { ...cy, target: (await join(t, one.token, boUser)).peer, control: true }); // Cy's grant
		await as(t, anaUser).mutation(api.cowatch.grant, { ...one.ana, target: (await join(t, one.token)).peer, control: true }); // signed out
		await t.mutation(api.cowatch.grant, { ...one.ana, target: (await join(t, one.token, boUser)).peer, control: true }); // Ana signed out
		const two = await start(t, anaUser);
		expect(await control(t, two.token, (await join(t, two.token, boUser)).peer)).toBe(false);
		const cys = await start(t, cyUser); // someone else's session
		expect(await control(t, cys.token, (await join(t, cys.token, boUser)).peer)).toBe(false);
		const anon = await start(t); // a session started signed out
		expect(await control(t, anon.token, (await join(t, anon.token, cyUser)).peer)).toBe(false);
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
		return { token, ana: { peer: await (starter ? as(t, starter) : t).mutation(api.cowatch.create, { token, peerSecret: secret, ...look }), secret } };
	}
	async function join(t: T, token: string, who?: Id<'users'>) {
		const secret = `peer-secret${fresh()}`;
		return { peer: await (who ? as(t, who) : t).mutation(api.cowatch.join, { token, peerSecret: secret, ...look, name: 'Bo' }), secret };
	}
	const control = async (t: T, token: string, peer: Id<'cowatchPeers'>) =>
		(await t.query(api.cowatch.room, { token }))!.peers.find((p) => p._id === peer)!.control;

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
