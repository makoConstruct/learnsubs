import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { KEEP_MS } from './cowatchRules';

const modules = { './_generated/server.js': () => import('./_generated/server'), './cowatch.ts': () => import('./cowatch') };
const look = { name: 'Ana', hue: 0, angle: 0 };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('sweeps a month-old session a bounded batch at a time, and keeps a recent one', async () => {
	const t = convexTest(schema, modules);
	const peer = await t.mutation(api.cowatch.create, { token: 'old-room-token-1234567890', peerSecret: 'peer-secret-1234567890', ...look });
	await t.run(async (ctx) => {
		const room = (await ctx.db.get(peer))!.room;
		// More chat than one transaction deletes.
		for (let i = 0; i < 2500; i++) await ctx.db.insert('cowatchChat', { room, peer, name: 'Ana', hue: 0, angle: 0, text: `${i}` });
	});
	vi.setSystemTime(Date.now() + KEEP_MS + 60_000);
	await t.mutation(api.cowatch.create, { token: 'new-room-token-1234567890', peerSecret: 'peer-secret-0987654321', ...look });
	await t.mutation(internal.cowatch.sweep, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(await t.query(api.cowatch.room, { token: 'old-room-token-1234567890' })).toBeNull();
	expect(await t.run((ctx) => ctx.db.query('cowatchChat').collect())).toEqual([]);
	expect(await t.query(api.cowatch.room, { token: 'new-room-token-1234567890' })).not.toBeNull();
});

it('keeps the room from before without the source’s file name and fingerprint', async () => {
	const t = convexTest(schema, modules);
	const peer = await t.mutation(api.cowatch.create, { token: 'room-token-1234567890', peerSecret: 'peer-secret-1234567890', ...look });
	await t.run(async (ctx) => {
		const room = (await ctx.db.get(peer))!.room;
		await ctx.db.patch(room, { film: { id: 'film-id-1234567890abc', title: 'Film', name: 'Holiday 2024 (private).mkv', fp: 'secret-fp', size: 10, type: 'video/mp4', duration: 1, source: peer } });
	});
	const film = (await t.query(api.cowatch.room, { token: 'room-token-1234567890' }))!.film!;
	expect(film).not.toHaveProperty('name');
	expect(film).not.toHaveProperty('fp');
	expect(film).toMatchObject({ id: 'film-id-1234567890abc', size: 10, type: 'video/mp4' });
});
