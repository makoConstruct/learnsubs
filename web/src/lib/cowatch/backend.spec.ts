import { describe, expect, it } from 'vitest';
import * as mutations from '../../../convex/cowatch';
import type { RegisteredMutation } from 'convex/server';
import { MAX_KIDS, STALE_MS } from '../../../convex/cowatchRules';
import type { Doc, Id } from '../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../convex/_generated/server';

// Convex retains the handler at runtime but omits this internal field from its public declarations.
function handler<Args extends Record<string, unknown>, Result>(registered: RegisteredMutation<'public', Args, Result>) {
	return (registered as unknown as { _handler: (ctx: MutationCtx, args: Args) => Result })._handler;
}
const have = handler(mutations.have);
const leaveNow = handler(mutations.leaveNow);
const putOn = handler(mutations.putOn);
const rejoin = handler(mutations.rejoin);
const setParent = handler(mutations.setParent);
const watching = handler(mutations.watching);
const setUnreachable = handler(mutations.setUnreachable);
const create = handler(mutations.create);
const join = handler(mutations.join);
const say = handler(mutations.say);
const roomQuery = (mutations.room as unknown as { _handler: (ctx: MutationCtx, a: { token: string }) => Promise<{ mode: string } | null> })._handler;

const FILM = 'current-film-1234567890';
const ROOM = 'room' as Id<'cowatchRooms'>;
const id = (value: string) => value as Id<'cowatchPeers'>;
const auth = { peer: id('me'), secret: 'peer-secret-1234567890' };
const film = { id: FILM, title: 'Film', name: 'film.mp4', size: 100, type: 'video/mp4', fp: 'fp', duration: 10 };
/** A peer, and (`seen`) when it last sent a heartbeat if it's online. */
type Peer = Doc<'cowatchPeers'> & { seen?: number };
const peer = (value: string, parent?: string, extra: Partial<Peer> = {}): Peer => ({
	_id: id(value), _creationTime: 0, room: ROOM, secret: auth.secret, name: value, hue: 0, angle: 0, control: true,
	online: true, film: FILM, parent: parent ? id(parent) : undefined, unreachable: false, joining: false,
	lag: 0, ...extra
});

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
type Range = Record<'eq' | 'lt' | 'lte' | 'gt' | 'gte', (field: string, value: unknown) => Range>;
const tests: Record<keyof Range, (a: never, b: never) => boolean> = { eq: (a, b) => a === b, lt: (a, b) => a < b, lte: (a, b) => a <= b, gt: (a, b) => a > b, gte: (a, b) => a >= b };

/** Exercise real mutation handlers with only their database boundary replaced; no live Convex deployment. Online
 * peers have presence rows. `mode`: the room's, none (a tree) by default. */
function database(peers: Peer[], mode?: 'tree' | 'mesh') {
	const room: Doc<'cowatchRooms'> = {
		_id: ROOM, _creationTime: 0, token: 'token', film: { ...film, source: id('source') },
		paused: true, pos: 0, at: 0, rate: 1, epoch: 0, ctrlTs: 0, left: 0, ...(mode && { mode })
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

describe('cowatch seed presence and parent mutations, in a tree session', () => {
	it('advertises the original live file as an independent seed', async () => {
		const { ctx, get } = database([peer('me')]);
		await putOn(ctx, { ...auth, film, paused: true, pos: 0, rate: 1 });
		expect(get('me')).toMatchObject({ film: FILM, have: 1, seed: true, persistent: false });
		expect(get('me').parent).toBeUndefined();
	});

	it('a second putOn replaces the film and clears the old one\'s tree fields', async () => {
		const { ctx, get, room } = database([peer('me', undefined, { have: 1, seed: true, persistent: true }), peer('source', 'me')]);
		room.film = { ...film, source: id('me') };
		const next = 'next-film-1234567890';
		await putOn(ctx, { ...auth, film: { ...film, id: next }, paused: true, pos: 0, rate: 1 });
		expect(room.film).toMatchObject({ id: next, source: 'me' });
		expect(get('me')).toMatchObject({ film: next, have: 1, seed: true, persistent: false });
		expect(get('me').parent).toBeUndefined();
		expect(get('source').film).toBe(FILM); // it follows when its client sees the room
	});

	it('allows a complete cached seed to detach and serve without the original source', async () => {
		const { ctx, get } = database([peer('source', undefined, { online: false }), peer('cache'), peer('me')]);
		const cache = { peer: id('cache'), secret: auth.secret, film: FILM };
		await have(ctx, { ...cache, have: 1, seed: true, persistent: true });
		await setParent(ctx, cache);
		await setParent(ctx, { ...auth, film: FILM, parent: id('cache') });
		expect(get('cache')).toMatchObject({ film: FILM, have: 1, seed: true, persistent: true });
		expect(get('cache').parent).toBeUndefined();
		expect(get('me').parent).toBe('cache');
	});

	it('accepts a parent rooted through another seed rather than the original source', async () => {
		const { ctx, get } = database([peer('cache', undefined, { seed: true }), peer('relay', 'cache'), peer('me')]);
		await setParent(ctx, { ...auth, film: FILM, parent: id('relay') });
		expect(get('me').parent).toBe('relay');
	});

	it.each([
		['absent', undefined],
		['foreign', { room: 'foreign-room' as Id<'cowatchRooms'> }],
		['offline', { online: false }],
		['stale', { seen: Date.now() - STALE_MS - 1000 }],
		['wrong film', { film: 'old' }],
		['unreachable', { unreachable: true }],
		['disconnected', { seed: false }]
	] satisfies [string, Partial<Peer> | undefined][])('rejects a %s target', async (_label, extra) => {
		const { ctx, get } = database([peer('me'), ...(extra ? [peer('target', undefined, { seed: true, ...extra })] : [])]);
		await expect(setParent(ctx, { ...auth, film: FILM, parent: id('target') })).rejects.toThrow();
		expect(get('me').parent).toBeUndefined();
	});

	it('does not accept source identity when that source no longer advertises the film', async () => {
		const { ctx } = database([peer('source', undefined, { film: undefined }), peer('me')]);
		await expect(setParent(ctx, { ...auth, film: FILM, parent: id('source') })).rejects.toThrow();
	});

	it('rejects routes through unavailable ancestors and cycles hidden by complete seeds', async () => {
		const { ctx } = database([
			peer('me'), peer('source', undefined, { online: false }), peer('relay', 'source'),
			peer('kid', 'me', { seed: true }), peer('grandkid', 'kid', { seed: true }),
			peer('loop-a', 'loop-b', { seed: true }), peer('loop-b', 'loop-a')
		]);
		for (const parent of ['relay', 'me', 'grandkid', 'loop-a']) {
			await expect(setParent(ctx, { ...auth, film: FILM, parent: id(parent) })).rejects.toThrow();
		}
	});

	it('authoritatively caps fanout but allows an existing child to reaffirm its parent', async () => {
		const { ctx, get } = database([
			peer('source'), peer('me'), ...Array.from({ length: MAX_KIDS }, (_, n) => peer(`child-${n}`, 'source'))
		]);
		await expect(setParent(ctx, { ...auth, film: FILM, parent: id('source') })).rejects.toThrow();
		await setParent(ctx, { ...auth, peer: id('child-0'), film: FILM, parent: id('source') });
		expect(get('child-0').parent).toBe('source');
	});

	it.each(['room', 'peer', 'offline'] as const)('ignores availability updates for a stale %s film or presence', async (stale) => {
		const original = peer('me', undefined, { film: stale === 'peer' ? 'old' : FILM, online: stale !== 'offline', have: 0.5 });
		const { ctx, get, room } = database([original]);
		if (stale === 'room') room.film = { ...room.film!, id: 'other-film' };
		await have(ctx, { ...auth, film: FILM, have: 1, seed: true, persistent: true });
		expect(get('me')).toEqual(original);
	});

	it('rejects nonfinite availability and never promotes a partial copy to a seed', async () => {
		const { ctx, get } = database([peer('me')]);
		for (const amount of [NaN, Infinity, -Infinity]) {
			await expect(have(ctx, { ...auth, film: FILM, have: amount, seed: true })).rejects.toThrow();
		}
		await have(ctx, { ...auth, film: FILM, have: 0.9, seed: true });
		expect(get('me')).toMatchObject({ have: 0.9, seed: false });
		await have(ctx, { ...auth, film: FILM, have: 1, seed: true });
		await have(ctx, { ...auth, film: FILM, have: 1, seed: false });
		expect(get('me').seed).toBe(false);
	});

	it('a late failed connection cannot blacklist an independently available seed in either mutation order', async () => {
		const { ctx, get } = database([peer('me')]);
		await setUnreachable(ctx, { ...auth, unreachable: true });
		await have(ctx, { ...auth, film: FILM, have: 1, seed: true, persistent: true });
		expect(get('me')).toMatchObject({ seed: true, unreachable: false });
		await setUnreachable(ctx, { ...auth, unreachable: true });
		expect(get('me')).toMatchObject({ seed: true, unreachable: false });
	});

	it('clears stale seed advertisements on film changes, offline, and rejoin', async () => {
		const { ctx, get } = database([
			peer('me', undefined, { film: 'old', seed: true, persistent: true, have: 1 }),
			peer('source'), peer('child', 'me')
		]);
		await setParent(ctx, { ...auth, film: FILM });
		expect(get('me')).toMatchObject({ film: FILM, have: 0 });
		expect(get('me').seed).toBeUndefined();
		await have(ctx, { ...auth, film: FILM, have: 1, seed: true, persistent: true });
		await leaveNow(ctx, auth);
		expect(get('me').film).toBeUndefined();
		expect(get('me').seed).toBeUndefined();
		expect(get('me').persistent).toBeUndefined();
		expect(get('child').parent).toBeUndefined();
		await rejoin(ctx, { ...auth, token: 'token', sameTab: true });
		await setParent(ctx, { ...auth, film: FILM });
		await have(ctx, { ...auth, film: FILM, have: 1, seed: true });
		await rejoin(ctx, { ...auth, token: 'token', sameTab: true });
		expect(get('me').seed).toBeUndefined();
		expect(get('me').film).toBeUndefined();
	});
});

describe('cowatch film mutations in a mesh session', () => {
	it('putOn sets the source\'s film and writes none of the tree fields', async () => {
		const { ctx, get } = database([peer('me')], 'mesh');
		await putOn(ctx, { ...auth, film, paused: true, pos: 0, rate: 1 });
		expect(get('me')).toMatchObject({ film: FILM, unreachable: false });
		for (const k of ['parent', 'have', 'seed', 'persistent']) expect(get('me')).not.toHaveProperty(k);
	});

	it('watching sets the film and clears unreachable', async () => {
		const { ctx, get } = database([peer('me', undefined, { film: undefined, unreachable: true })], 'mesh');
		await watching(ctx, { ...auth, film: FILM });
		expect(get('me')).toMatchObject({ film: FILM, unreachable: false });
	});

	it('watching another film is ignored', async () => {
		const original = peer('me', undefined, { film: undefined, unreachable: true });
		const { ctx, get } = database([original], 'mesh');
		await watching(ctx, { ...auth, film: 'some-other-film-1234567' });
		expect(get('me')).toEqual(original);
	});

	it('watching is ignored for a peer that is offline', async () => {
		const original = peer('me', undefined, { film: undefined, online: false });
		const { ctx, get } = database([original], 'mesh');
		await watching(ctx, { ...auth, film: FILM });
		expect(get('me')).toEqual(original);
	});

	it('setUnreachable only sets the flag', async () => {
		const { ctx, get } = database([peer('me')], 'mesh');
		await setUnreachable(ctx, { ...auth, unreachable: true });
		expect(get('me')).toMatchObject({ film: FILM, unreachable: true });
	});

	it('going offline and rejoining leave no film and no tree fields', async () => {
		const { ctx, get } = database([peer('me'), peer('other')], 'mesh');
		await leaveNow(ctx, auth);
		expect(get('me')).toMatchObject({ online: false });
		expect(get('me').film).toBeUndefined();
		await rejoin(ctx, { ...auth, token: 'token', sameTab: true });
		expect(get('me').film).toBeUndefined();
		expect(get('me').online).toBe(true);
	});
});

describe('cowatch session modes', () => {
	const look = { name: 'Eve', hue: 0, angle: 0 };

	it('keeps the mode a session is made with, a tree if none, and the room says which', async () => {
		const { ctx } = database([]);
		for (const [token, mode] of [['tree-token-1234567890', undefined], ['mesh-token-1234567890', 'mesh'], ['tree2-token-1234567890', 'tree']] as const) {
			await create(ctx, { token, peerSecret: auth.secret, ...look, ...(mode && { mode }) });
			expect((await roomQuery(ctx, { token }))?.mode).toBe(mode ?? 'tree');
			// Only a mesh room stores it: a tree room's row is as origin/main's schema has it.
			const row = await ctx.db.query('cowatchRooms').withIndex('by_token', (q) => q.eq('token', token)).unique();
			expect(row?.mode).toBe(mode === 'mesh' ? 'mesh' : undefined);
		}
	});

	it('refuses tree writes in a mesh session, and `watching` in a tree session', async () => {
		const mesh = database([peer('me', undefined, { film: undefined })], 'mesh');
		await expect(setParent(mesh.ctx, { ...auth, film: FILM })).rejects.toThrow(/not a tree session/);
		await expect(have(mesh.ctx, { ...auth, film: FILM, have: 1, seed: true })).rejects.toThrow(/not a tree session/);
		expect(mesh.get('me').film).toBeUndefined();
		for (const tree of [database([peer('me', undefined, { film: undefined })]), database([peer('me', undefined, { film: undefined })], 'tree')]) {
			await expect(watching(tree.ctx, { ...auth, film: FILM })).rejects.toThrow(/not a mesh session/);
			expect(tree.get('me').film).toBeUndefined();
		}
	});
});

describe('cowatch sessions and their members', () => {
	const look = { name: 'Eve', hue: 0, angle: 0 };

	it('refuses a second session with a room’s token, which would make the room unfindable', async () => {
		const { ctx, room } = database([peer('me')]);
		room.token = 'room-token-1234567890';
		await expect(create(ctx, { token: room.token, peerSecret: auth.secret, ...look })).rejects.toThrow(/cowatch\.sessionExists/);
		await expect(create(ctx, { token: 'another-token-1234567890', peerSecret: auth.secret, ...look })).resolves.toBeDefined();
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
		await expect(join(ctx, { token: 'token', peerSecret: auth.secret, ...look })).resolves.toBeDefined();
		const full = database(Array.from({ length: 500 }, (_, n) => peer(`p${n}`, undefined, { online: false })));
		await expect(join(full.ctx, { token: 'token', peerSecret: auth.secret, ...look })).rejects.toThrow(/cowatch\.sessionFull/);
	});
});
