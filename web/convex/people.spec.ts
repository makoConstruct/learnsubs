import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { actMessage, ACT_WINDOW_MS, makeKey, mergeMessage, MERGE_WINDOW_MS, sign, type LocalKey } from '../src/lib/local-key';

const modules = {
	'./_generated/server.js': () => import('./_generated/server'), './people.ts': () => import('./people'),
	'./cowatch.ts': () => import('./cowatch'), './relays.ts': () => import('./relays')
};
type T = TestConvex<typeof schema>;
process.env.COWATCH_SIGNING_JWK = JSON.stringify({ x: 'A'.repeat(43) }); // cowatch.ts returns its `x`
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const as = (t: T, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
const row = (t: T, id: Id<'users'>) => t.run((ctx) => ctx.db.get(id));
const account = (t: T, fields: { name?: string; hue?: number; angle?: number } = {}) => t.run((ctx) => ctx.db.insert('users', { email: 'ana@example.com', ...fields }));
const trustRows = (t: T) => t.run((ctx) => ctx.db.query('cowatchTrusted').collect());
const trust = (t: T, by: string, of: string) => t.run((ctx) => ctx.db.insert('cowatchTrusted', { by, of }));
type Look = { name?: string; hue?: number; angle?: number };
/** A browser merging its local identity into `into`: its look, and its key if it was used. */
async function merge(t: T, into: Id<'users'>, { k, look = {}, signedFor = into as string, at = Date.now() }: { k?: LocalKey; look?: Look; signedFor?: string; at?: number } = {}) {
	const used = k && { key: k.key, at, signature: await sign(k, mergeMessage(k.key, signedFor, at)) };
	return as(t, into).mutation(api.people.merge, { look, ...(used && { used }) });
}
/** A local identity's signature for session `token`. */
const proof = async (k: LocalKey, token: string, at = Date.now()) => ({ key: k.key, at, signature: await sign(k, actMessage(k.key, token, at)) });

describe('merging a local identity into an account', () => {
	it('keeps what the account set, and takes what only the browser set', async () => {
		const t = convexTest(schema, modules), into = await account(t, { name: 'Ana' });
		await merge(t, into, { look: { name: '  Quiet  Fox ', hue: 120 } });
		expect(await row(t, into)).toMatchObject({ name: 'Ana', hue: 120 });
		expect(await row(t, into)).not.toHaveProperty('angle');
		const other = await account(t);
		await merge(t, other, { look: { name: '  Quiet  Fox ', angle: 45 } });
		expect(await row(t, other)).toMatchObject({ name: 'Quiet Fox', angle: 45 });
	});

	it('makes references to a used identity the account\'s, and touches none for an unused one', async () => {
		const t = convexTest(schema, modules), into = await account(t), k = await makeKey();
		await trust(t, k.key, 'someone');
		await merge(t, into);
		expect(await trustRows(t)).toMatchObject([{ by: k.key, of: 'someone' }]);
		await merge(t, into, { k });
		await merge(t, into, { k });
		expect(await trustRows(t)).toMatchObject([{ by: into, of: 'someone' }]);
	});

	it('drops the control rows that rewriting makes a repeat, or the account\'s own', async () => {
		const t = convexTest(schema, modules), into = await account(t), k = await makeKey();
		await trust(t, into, 'someone');
		await trust(t, k.key, 'someone');
		await trust(t, k.key, into);
		await trust(t, 'someone', k.key);
		await merge(t, into, { k });
		expect((await trustRows(t)).map(({ by, of }) => ({ by, of }))).toEqual([{ by: into, of: 'someone' }, { by: 'someone', of: into }]);
	});

	it('refuses a signature for another account, a stale one, and a caller who is not signed in', async () => {
		const t = convexTest(schema, modules), into = await account(t), other = await account(t), k = await makeKey();
		await trust(t, k.key, 'someone');
		await expect(merge(t, into, { k, signedFor: other })).rejects.toThrow('Bad merge signature');
		await expect(merge(t, into, { k, at: Date.now() - MERGE_WINDOW_MS - 1000 })).rejects.toThrow('Bad merge signature');
		await expect(t.mutation(api.people.merge, { look: { name: 'Bo' } })).rejects.toThrow('Merge into an account');
		expect(await trustRows(t)).toMatchObject([{ by: k.key, of: 'someone' }]);
	});
});

describe('how an account looks', () => {
	it('sets, keeps and unsets fields; a blank name is unset', async () => {
		const t = convexTest(schema, modules), into = await account(t), me = as(t, into);
		expect(await me.query(api.people.profile, {})).toEqual({ seed: into });
		await me.mutation(api.people.setProfile, { name: '  Quiet   Fox ', hue: 400, angle: 90 });
		expect(await me.query(api.people.profile, {})).toEqual({ seed: into, name: 'Quiet Fox', hue: 40, angle: 90 });
		await me.mutation(api.people.setProfile, { name: ' ', hue: null });
		expect(await me.query(api.people.profile, {})).toEqual({ seed: into, angle: 90 });
		expect(await t.query(api.people.profile, {})).toBeNull();
		await expect(t.mutation(api.people.setProfile, { name: 'Bo' })).rejects.toThrow('Sign in to an account');
	});
});

describe('local identities in sessions', () => {
	const look = { name: 'Ana', hue: 0, angle: 0 };
	let n = 0;
	const fresh = () => `-${++n}`.padEnd(24, 'x');
	/** 32 bytes, canonically spelled: a peer's key, as far as Convex can tell. */
	const newKey = () => btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i < 4 ? (++n >> (8 * i)) & 255 : 7)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	const keyOf = async (t: T, peer: Id<'cowatchPeers'>) => (await t.run((ctx) => ctx.db.get(peer)))!.key!;
	type Who = Id<'users'> | LocalKey;
	const call = (t: T, who: Who) => (typeof who === 'string' ? as(t, who) : t);
	const by = (who: Who, token: string) => (typeof who === 'string' ? Promise.resolve(undefined) : proof(who, token));
	async function start(t: T, starter: Who) {
		const token = `room-token${fresh()}`, secret = `peer-secret${fresh()}`;
		return { token, ana: { peer: (await call(t, starter).mutation(api.cowatch.create, { key: newKey(), token, peerSecret: secret, ...look, as: await by(starter, token) })).peer, secret } };
	}
	async function join(t: T, token: string, who: Who) {
		const secret = `peer-secret${fresh()}`;
		return { peer: (await call(t, who).mutation(api.cowatch.join, { key: newKey(), token, peerSecret: secret, ...look, name: 'Bo', as: await by(who, token) })).peer, secret };
	}
	const grant = async (t: T, who: Who, token: string, a: { peer: Id<'cowatchPeers'>; secret: string }, target: Id<'cowatchPeers'>, control: boolean) =>
		call(t, who).mutation(api.cowatch.grant, { ...a, target: await keyOf(t, target), control, as: await by(who, token) });
	const control = async (t: T, token: string, peer: Id<'cowatchPeers'>) => {
		const key = await keyOf(t, peer);
		return (await t.query(api.cowatch.room, { token }))!.peers.find((p) => p._id === key)!.control;
	};
	const users = (t: T) => t.run((ctx) => ctx.db.query('users').collect());

	it('are recorded by their key, with no row of their own, and keep the control a starter gave', async () => {
		const t = convexTest(schema, modules), ana = await makeKey(), bo = await makeKey();
		const one = await start(t, ana);
		await grant(t, ana, one.token, one.ana, (await join(t, one.token, bo)).peer, true);
		expect(await t.run((ctx) => ctx.db.query('cowatchTrusted').collect())).toMatchObject([{ by: ana.key, of: bo.key }]);
		expect(await users(t)).toEqual([]);
		const two = await start(t, ana);
		expect(await control(t, two.token, (await join(t, two.token, bo)).peer)).toBe(true);
	});

	it('count as nobody with a bad or stale signature', async () => {
		const t = convexTest(schema, modules), ana = await makeKey(), bo = await makeKey();
		const one = await start(t, ana);
		const wrong = { ...(await proof(bo, one.token)), key: ana.key };
		const stale = await proof(ana, one.token, Date.now() - ACT_WINDOW_MS - 1000);
		const elsewhere = await proof(ana, 'another-room-token-123456');
		for (const as of [wrong, stale, elsewhere]) {
			const peer = (await t.mutation(api.cowatch.join, { key: newKey(), token: one.token, peerSecret: `peer-secret${fresh()}`, ...look, as })).peer;
			expect(await t.run((ctx) => ctx.db.get(peer))).not.toHaveProperty('user');
			expect(await control(t, one.token, peer)).toBe(false);
		}
	});

	it('become the account each merged into: what one gave the other holds between the accounts', async () => {
		const t = convexTest(schema, modules);
		const ana = await makeKey(), bo = await makeKey(), anaAccount = await account(t), boAccount = await account(t);
		const one = await start(t, ana);
		await grant(t, ana, one.token, one.ana, (await join(t, one.token, bo)).peer, true);
		await merge(t, anaAccount, { k: ana });
		await merge(t, boAccount, { k: bo });
		expect(await trustRows(t)).toMatchObject([{ by: anaAccount, of: boAccount }]);
		expect((await t.run((ctx) => ctx.db.query('cowatchPeers').collect())).map((p) => p.user)).toEqual([anaAccount, boAccount]);
		const two = await start(t, anaAccount);
		const bo2 = await join(t, two.token, boAccount);
		expect(await control(t, two.token, bo2.peer)).toBe(true);
		await grant(t, anaAccount, two.token, two.ana, bo2.peer, false);
		expect(await t.run((ctx) => ctx.db.query('cowatchTrusted').collect())).toEqual([]);
		const three = await start(t, anaAccount);
		expect(await control(t, three.token, (await join(t, three.token, boAccount)).peer)).toBe(false);
	});

	it('make the account the starter of a session its local identity started', async () => {
		const t = convexTest(schema, modules);
		const ana = await makeKey(), anaAccount = await account(t), boAccount = await account(t);
		const earlier = await start(t, anaAccount);
		await grant(t, anaAccount, earlier.token, earlier.ana, (await join(t, earlier.token, boAccount)).peer, true);
		const one = await start(t, ana);
		await merge(t, anaAccount, { k: ana });
		expect(await t.run(async (ctx) => (await ctx.db.query('cowatchRooms').withIndex('by_token', (q) => q.eq('token', one.token)).unique())?.starter)).toBe(anaAccount);
		expect(await control(t, one.token, (await join(t, one.token, boAccount)).peer)).toBe(true);
		expect(await control(t, one.token, (await join(t, one.token, anaAccount)).peer)).toBe(true); // herself, signed in elsewhere
	});
});
