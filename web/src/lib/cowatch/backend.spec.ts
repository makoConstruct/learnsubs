import { describe, expect, it } from 'vitest';
import * as mutations from '../../../convex/cowatch';
import type { RegisteredMutation } from 'convex/server';
import type { Doc, Id } from '../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../convex/_generated/server';

// Convex retains the handler at runtime but omits this internal field from its public declarations.
function handler<Args extends Record<string, unknown>, Result>(registered: RegisteredMutation<'public', Args, Result>) {
	return (registered as unknown as { _handler: (ctx: MutationCtx, args: Args) => Result })._handler;
}
const leaveNow = handler(mutations.leaveNow);
const putOn = handler(mutations.putOn);
const rejoin = handler(mutations.rejoin);
const watching = handler(mutations.watching);
const setUnreachable = handler(mutations.setUnreachable);
const create = handler(mutations.create);
const join = handler(mutations.join);
const say = handler(mutations.say);
const roomQuery = (mutations.room as unknown as { _handler: (ctx: MutationCtx, a: { token: string }) => Promise<(Record<string, unknown> & { peers: Record<string, unknown>[] }) | null> })._handler;

process.env.COWATCH_SIGNING_JWK = JSON.stringify({ x: 'A'.repeat(43) }); // cowatch.ts returns its `x`
const FILM = 'current-film-1234567890';
const KEY = 'B'.repeat(43).replace(/B$/, 'A'); // 32 bytes, canonically spelled
const ROOM = 'room' as Id<'cowatchRooms'>;
const id = (value: string) => value as Id<'cowatchPeers'>;
const auth = { peer: id('me'), secret: 'peer-secret-1234567890' };
const film = { id: FILM, title: 'Film', name: 'film.mp4', size: 100, type: 'video/mp4', fp: 'fp', duration: 10 };
/** A peer, and (`seen`) when it last sent a heartbeat if it's online. */
type Peer = Doc<'cowatchPeers'> & { seen?: number };
const peer = (value: string, extra: Partial<Peer> = {}): Peer => ({
	_id: id(value), _creationTime: 0, room: ROOM, key: value, secret: auth.secret, name: value, hue: 0, angle: 0, control: true,
	online: true, film: FILM, unreachable: false, joining: false,
	lag: 0, ...extra
});

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
type Range = Record<'eq' | 'lt' | 'lte' | 'gt' | 'gte', (field: string, value: unknown) => Range>;
const tests: Record<keyof Range, (a: never, b: never) => boolean> = { eq: (a, b) => a === b, lt: (a, b) => a < b, lte: (a, b) => a <= b, gt: (a, b) => a > b, gte: (a, b) => a >= b };

/** Exercise real mutation handlers with only their database boundary replaced; no live Convex deployment. Online
 * peers have presence rows. */
function database(peers: Peer[]) {
	const room: Doc<'cowatchRooms'> = {
		_id: ROOM, _creationTime: 0, token: 'token', film: { ...film, source: id('source') },
		paused: true, pos: 0, at: 0, rate: 1, epoch: 0, ctrlTs: 0, left: 0
	};
	const rows = new Map<string, { table: string; doc: Row }>([[ROOM, { table: 'cowatchRooms', doc: room }]]);
	for (const { seen = Date.now(), ...p } of peers) {
		rows.set(p._id, { table: 'cowatchPeers', doc: p });
		if (p.online) rows.set(`presence-${p._id}`, { table: 'cowatchPresence', doc: { _id: `presence-${p._id}`, _creationTime: 0, room: p.room, peer: p._id, seen } });
	}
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

describe('cowatch film mutations', () => {
	it('putOn sets the source\'s film and writes nothing else of the peer\'s', async () => {
		const { ctx, get } = database([peer('me')]);
		await putOn(ctx, { ...auth, film, paused: true, pos: 0, rate: 1 });
		expect(get('me')).toMatchObject({ film: FILM, unreachable: false });
		for (const k of ['parent', 'have', 'seed', 'persistent']) expect(get('me')).not.toHaveProperty(k);
	});

	it('watching sets the film and clears unreachable', async () => {
		const { ctx, get } = database([peer('me', { film: undefined, unreachable: true })]);
		await watching(ctx, { ...auth, film: FILM });
		expect(get('me')).toMatchObject({ film: FILM, unreachable: false });
	});

	it('watching another film is ignored', async () => {
		const original = peer('me', { film: undefined, unreachable: true });
		const { ctx, get } = database([original]);
		await watching(ctx, { ...auth, film: 'some-other-film-1234567' });
		expect(get('me')).toEqual(original);
	});

	it('watching is ignored for a peer that is offline', async () => {
		const original = peer('me', { film: undefined, online: false });
		const { ctx, get } = database([original]);
		await watching(ctx, { ...auth, film: FILM });
		expect(get('me')).toEqual(original);
	});

	it('setUnreachable only sets the flag', async () => {
		const { ctx, get } = database([peer('me')]);
		await setUnreachable(ctx, { ...auth, unreachable: true });
		expect(get('me')).toMatchObject({ film: FILM, unreachable: true });
	});

	it('going offline and rejoining leave no film', async () => {
		const { ctx, get } = database([peer('me', { key: KEY }), peer('other')]);
		await leaveNow(ctx, auth);
		expect(get('me')).toMatchObject({ online: false });
		expect(get('me').film).toBeUndefined();
		await rejoin(ctx, { ...auth, key: KEY, token: 'token', sameTab: true });
		expect(get('me').film).toBeUndefined();
		expect(get('me').online).toBe(true);
	});
});

describe('cowatch rooms from before there was only the mesh', () => {
	const look = { name: 'Eve', hue: 0, angle: 0 };

	it('stores no mode in a new room', async () => {
		const { ctx } = database([]);
		const token = 'new-token-1234567890';
		await create(ctx, { token, key: KEY, peerSecret: auth.secret, ...look });
		const row = await ctx.db.query('cowatchRooms').withIndex('by_token', (q) => q.eq('token', token)).unique();
		expect(row).not.toHaveProperty('mode');
	});

	it.each([['no mode', {}], ['a tree', { mode: 'tree' as const }]])('lets a peer watch in an old room with %s', async (_label, old) => {
		const { ctx, get, room } = database([peer('me', { film: undefined })]);
		Object.assign(room, old);
		await watching(ctx, { ...auth, film: FILM });
		expect(get('me').film).toBe(FILM);
	});

	it('shows nothing of the tree\'s fields an old row holds', async () => {
		const { ctx, room } = database([peer('me', { parent: id('other'), have: 1, ahead: 1, seed: true, persistent: true })]);
		Object.assign(room, { mode: 'tree' });
		const shown = (await roomQuery(ctx, { token: 'token' }))!;
		expect(shown).not.toHaveProperty('mode');
		for (const k of ['parent', 'have', 'ahead', 'seed', 'persistent']) expect(shown.peers[0]).not.toHaveProperty(k);
	});

	it('marks an old row\'s peer unreachable, whatever it says of being a seed', async () => {
		const { ctx, get } = database([peer('me', { seed: true })]);
		await setUnreachable(ctx, { ...auth, unreachable: true });
		expect(get('me').unreachable).toBe(true);
	});
});

describe('cowatch sessions and their members', () => {
	const look = { name: 'Eve', hue: 0, angle: 0 };

	it('refuses a second session with a room’s token, which would make the room unfindable', async () => {
		const { ctx, room } = database([peer('me')]);
		room.token = 'room-token-1234567890';
		await expect(create(ctx, { token: room.token, key: KEY, peerSecret: auth.secret, ...look })).rejects.toThrow(/cowatch\.sessionExists/);
		await expect(create(ctx, { token: 'another-token-1234567890', key: KEY, peerSecret: auth.secret, ...look })).resolves.toBeDefined();
	});

	it('checks secrets whole, and checks a film’s type and size', async () => {
		const { ctx, room } = database([peer('me')]);
		await expect(putOn(ctx, { ...auth, secret: auth.secret.slice(0, -1), film, paused: true, pos: 0, rate: 1 })).rejects.toThrow();
		await expect(putOn(ctx, { ...auth, secret: `${auth.secret}x`, film, paused: true, pos: 0, rate: 1 })).rejects.toThrow();
		for (const bad of [{ type: 'text/html' }, { size: 2 ** 50 }, { size: 1.5 }, { duration: NaN }])
			await expect(putOn(ctx, { ...auth, film: { ...film, ...bad }, paused: true, pos: 0, rate: 1 })).rejects.toThrow();
		const patched = new Map<string, unknown>();
		const spy = { ...ctx, db: { ...ctx.db, patch: async (key: string, p: Record<string, unknown>) => { patched.set(key, p); return ctx.db.patch(key as never, p as never); } } };
		await putOn(spy as unknown as MutationCtx, { ...auth, film: { ...film, type: 'Video/MP4' }, paused: true, pos: 0, rate: 1 });
		expect((patched.get(room._id) as { film: object }).film).toEqual({ id: FILM, title: 'Film', name: 'film.mp4', size: 100, type: 'video/mp4', fp: 'fp', duration: 10, source: 'me' });
	});

	it('limits how quickly one person can chat', async () => {
		const { ctx } = database([peer('me')]);
		await say(ctx, { ...auth, text: 'one' });
		await expect(say(ctx, { ...auth, text: 'two' })).rejects.toThrow(/cowatch\.tooQuick/);
	});

	it('lets people join until the session is full', async () => {
		const { ctx } = database([peer('me')]);
		await expect(join(ctx, { token: 'token', key: KEY, peerSecret: auth.secret, ...look })).resolves.toBeDefined();
		const full = database(Array.from({ length: 500 }, (_, n) => peer(`p${n}`, { online: false })));
		await expect(join(full.ctx, { token: 'token', key: KEY, peerSecret: auth.secret, ...look })).rejects.toThrow(/cowatch\.sessionFull/);
	});
});
