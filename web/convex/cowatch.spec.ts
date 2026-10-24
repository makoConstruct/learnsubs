import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { CHAT_SHOWN, KEEP_MS, STALE_MS } from './cowatchRules';

const modules = { './_generated/server.js': () => import('./_generated/server'), './cowatch.ts': () => import('./cowatch') };
const look = { name: 'Ana', hue: 0, angle: 0 };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function chatter(t: ReturnType<typeof convexTest>, token: string, peer: Id<'cowatchPeers'>, n: number) {
	await t.run(async (ctx) => {
		for (let i = 0; i < n; i++) await ctx.db.insert('cowatchChat', { token, peer, name: 'Ana', hue: 0, angle: 0, text: `${i}` });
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
