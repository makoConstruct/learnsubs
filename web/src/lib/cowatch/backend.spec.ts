import { describe, expect, it } from 'vitest';
import * as mutations from '../../../convex/cowatch';
import { newSigningKey } from '../../../convex/cowatchKey';
import type { RegisteredMutation } from 'convex/server';
import type { Doc, Id } from '../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../convex/_generated/server';

// Convex retains the handler at runtime but omits this internal field from its public declarations.
function handler<Args extends Record<string, unknown>, Result>(registered: RegisteredMutation<'public', Args, Result>) {
	return (registered as unknown as { _handler: (ctx: MutationCtx, args: Args) => Result })._handler;
}
const create = handler(mutations.create);
const join = handler(mutations.join);
const door = handler(mutations.door);

process.env.COWATCH_SIGNING_JWK = await newSigningKey(); // cowatch.ts returns its `x`
const KEY = 'B'.repeat(43).replace(/B$/, 'A'); // 32 bytes, canonically spelled
const ROOM = 'room' as Id<'cowatchRooms'>;
const id = (value: string) => value as Id<'cowatchPeers'>;
const auth = { peer: id('me'), secret: 'peer-secret-1234567890' };
const peer = (value: string): Doc<'cowatchPeers'> => ({ _id: id(value), _creationTime: 0, room: ROOM, key: value, secret: auth.secret, seen: 0, joined: 0 });

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
type Range = Record<'eq' | 'lt' | 'lte' | 'gt' | 'gte', (field: string, value: unknown) => Range>;
const tests: Record<keyof Range, (a: never, b: never) => boolean> = { eq: (a, b) => a === b, lt: (a, b) => a < b, lte: (a, b) => a <= b, gt: (a, b) => a > b, gte: (a, b) => a >= b };

/** Exercise real mutation handlers with only their database boundary replaced; no live Convex deployment. */
function database(peers: Doc<'cowatchPeers'>[]) {
	const room: Doc<'cowatchRooms'> = { _id: ROOM, _creationTime: 0, token: 'token', used: 0 };
	const rows = new Map<string, { table: string; doc: Row }>([[ROOM, { table: 'cowatchRooms', doc: room }]]);
	for (const p of peers) rows.set(p._id, { table: 'cowatchPeers', doc: p });
	const db = {
		get: async (key: string) => rows.get(key)?.doc ?? null,
		patch: async (key: string, patch: Record<string, unknown>) => {
			const row = rows.get(key);
			if (!row) throw new Error(`Missing row: ${key}`);
			const updated = Object.fromEntries(Object.entries({ ...row.doc, ...patch }).filter(([, value]) => value !== undefined));
			// The room is patched in place, so tests can change it after making the database.
			if (key === ROOM) { for (const k of Object.keys(room)) Reflect.deleteProperty(room, k); Object.assign(room, updated); }
			else rows.set(key, { table: row.table, doc: updated as Row });
		},
		query: (table: string) => {
			let selected = [...rows.values()].filter((r) => r.table === table).map((r) => r.doc);
			let desc = false;
			const range = Object.fromEntries(Object.entries(tests).map(([k, test]) => [k, (field: string, value: unknown) => {
				selected = selected.filter((r) => test(Reflect.get(r, field) as never, value as never));
				return range;
			}])) as Range;
			const sorted = () => [...selected].sort((a, b) => (a._creationTime - b._creationTime) * (desc ? -1 : 1));
			const query = {
				withIndex: (_name: string, build: (q: Range) => unknown) => { build(range); return query; },
				order: (order: 'asc' | 'desc') => { desc = order === 'desc'; return query; },
				collect: async () => sorted(),
				take: async (n: number) => sorted().slice(0, n),
				first: async () => sorted()[0] ?? null,
				unique: async () => sorted()[0] ?? null
			};
			return query;
		},
		delete: async (key: string) => { rows.delete(key); },
		insert: async (table: string, doc: Record<string, unknown>) => {
			const key = `${table}-${rows.size}`;
			rows.set(key, { table, doc: { ...doc, _id: key, _creationTime: Date.now() } });
			return key;
		}
	};
	return { ctx: { db, auth: { getUserIdentity: async () => null } } as unknown as MutationCtx, get: (key: string) => rows.get(key)?.doc as unknown as Doc<'cowatchPeers'>, room };
}

describe('cowatch sessions and their members', () => {
	it('refuses a second session with a room’s token, which would make the room unfindable', async () => {
		const { ctx, room } = database([peer('me')]);
		room.token = 'room-token-1234567890';
		await expect(create(ctx, { token: room.token, key: KEY, peerSecret: auth.secret })).rejects.toThrow(/cowatch\.sessionExists/);
		await expect(create(ctx, { token: 'another-token-1234567890', key: KEY, peerSecret: auth.secret })).resolves.toBeDefined();
	});

	it('checks secrets whole', async () => {
		const { ctx } = database([peer('me')]);
		await expect(door(ctx, { ...auth, secret: auth.secret.slice(0, -1) })).rejects.toThrow();
		await expect(door(ctx, { ...auth, secret: `${auth.secret}x` })).rejects.toThrow();
		await expect(door(ctx, auth)).resolves.toEqual([]);
	});

	it('lets people join until the session is full', async () => {
		const { ctx } = database([peer('me')]);
		await expect(join(ctx, { token: 'token', key: KEY, peerSecret: auth.secret })).resolves.toBeDefined();
		const full = database(Array.from({ length: 500 }, (_, n) => peer(`p${n}`)));
		await expect(join(full.ctx, { token: 'token', key: KEY, peerSecret: auth.secret })).rejects.toThrow(/cowatch\.sessionFull/);
	});
});
