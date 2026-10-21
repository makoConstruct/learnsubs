import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { post, shares } from './economy';

vi.mock('./r2', () => ({ r2: { getUrl: async (key: string) => `https://objects/${key}` } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./economy.ts': () => import('./economy'), './entries.ts': () => import('./entries'), './settings.ts': () => import('./settings')
};
const USD = 1_000_000;
afterEach(() => { vi.unstubAllEnvs(); });

const user = (t: TestConvex<typeof schema>, balance = 0, email = 'ana@example.com') =>
	t.run((ctx) => ctx.db.insert('users', { email, balance }));
const as = (t: TestConvex<typeof schema>, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
const settings = (t: TestConvex<typeof schema>, s: Partial<Doc<'settings'>> = {}) =>
	t.run((ctx) => ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [], economy: true, ...s }));
const balance = async (t: TestConvex<typeof schema>, id: Id<'users'>) => (await t.run((ctx) => ctx.db.get(id)))!.balance ?? 0;
/** An entry generated for `price` by `maker`, as addEntry leaves it. */
async function priced(t: TestConvex<typeof schema>, maker: Id<'users'>, price: number) {
	return t.run(async (ctx) => {
		const entryId = await ctx.db.insert('entries', { no: 1, title: 'Film', lang: 'ja', edition: 'film.mkv', minutes: 90, srcCues: 1, enCues: 1,
			words: 1, units: 1, timingsKey: 'learnsubs/film.lse', search: 'Film', price });
		await ctx.db.insert('unlocks', { userId: maker, entryId, n: 1, paid: price });
		return entryId;
	});
}

describe('shares', () => {
	it.each([1, 7, 2 * USD, 999_999])('splits %s µUSD whole, adding up, and never raises an earlier share', (price) => {
		for (let n = 1; n <= 20; n++) {
			const s = shares(price, n), before = n > 1 ? shares(price, n - 1) : [];
			expect(s.every(Number.isSafeInteger)).toBe(true);
			expect(s.reduce((a, b) => a + b, 0)).toBe(price);
			expect(s[n - 1]).toBeGreaterThanOrEqual(0);
			before.forEach((b, k) => expect(s[k]).toBeLessThanOrEqual(b));
		}
	});
});

describe('the ledger', () => {
	it('posts a key once and refuses to overdraw', async () => {
		const t = convexTest(schema, modules), id = await user(t, USD);
		await t.run(async (ctx) => {
			expect(await post(ctx, { userId: id, delta: -USD / 2, kind: 'test', key: 'k1' })).toBe(true);
			expect(await post(ctx, { userId: id, delta: -USD / 2, kind: 'test', key: 'k1' })).toBe(false);
		});
		await expect(t.run((ctx) => post(ctx, { userId: id, delta: -USD, kind: 'test', key: 'k2' }))).rejects.toThrow(/Not enough credits/);
		expect(await balance(t, id)).toBe(USD / 2);
	});
	it('grants from the console only, by email', async () => {
		vi.stubEnv('CONSOLE_KEY', 'console');
		const t = convexTest(schema, modules), id = await user(t);
		await expect(t.mutation(api.economy.grant, { key: 'wrong', email: 'ana@example.com', amount: USD })).rejects.toThrow(/console key/);
		await t.mutation(api.economy.grant, { key: 'console', email: ' Ana@Example.com ', amount: 5 * USD });
		expect(await balance(t, id)).toBe(5 * USD);
		expect(await as(t, id).query(api.economy.statement, {})).toMatchObject([{ delta: 5 * USD, kind: 'grant.console' }]);
	});
});

describe('unlocking', () => {
	it('shares a $2 learnsub among seven buyers, refunding the earlier ones, then releases it', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { releaseBelow: USD / 4 });
		const maker = await user(t, 0, 'maker@example.com'), entryId = await priced(t, maker, 2 * USD);
		const buyers = [];
		for (let i = 2; i <= 7; i++) {
			const id = await user(t, 5 * USD, `b${i}@example.com`);
			expect(await as(t, id).query(api.economy.access, { entryId })).toEqual({ canRead: false, price: shares(2 * USD, i)[i - 1] });
			await as(t, id).mutation(api.economy.unlock, { entryId });
			buyers.push(id);
		}
		expect((await t.run((ctx) => ctx.db.get(entryId)))!.released).toBe(true);
		const paid = (await t.run((ctx) => ctx.db.query('unlocks').collect())).map((u) => u.paid);
		expect(paid).toEqual(shares(2 * USD, 7));
		expect(await balance(t, maker)).toBe(2 * USD - paid[0]);
		for (const [k, id] of buyers.entries()) expect(await balance(t, id)).toBe(5 * USD - paid[k + 1]);
		// Released: the next person opens it free.
		const late = await user(t, 0, 'late@example.com');
		expect(await as(t, late).query(api.economy.access, { entryId })).toEqual({ canRead: true, price: null });
		await as(t, late).mutation(api.economy.unlock, { entryId });
		expect(await balance(t, late)).toBe(0);
	});
	it('needs an account and enough credits', async () => {
		const t = convexTest(schema, modules);
		await settings(t);
		const maker = await user(t), entryId = await priced(t, maker, 2 * USD), poor = await user(t, 1, 'poor@example.com');
		await expect(t.mutation(api.economy.unlock, { entryId })).rejects.toThrow(/Sign in/);
		await expect(as(t, poor).mutation(api.economy.unlock, { entryId })).rejects.toThrow(/Not enough credits/);
		expect(await t.run((ctx) => ctx.db.query('unlocks').collect())).toHaveLength(1);
	});
});

describe('reading a learnsub', () => {
	it('is for buyers of a priced entry while the economy is on, and for everyone while it is off', async () => {
		const t = convexTest(schema, modules);
		const s = await settings(t);
		const maker = await user(t), stranger = await user(t, 0, 'b@example.com'), entryId = await priced(t, maker, 2 * USD);
		expect(await as(t, maker).query(api.entries.timingsUrl, { id: entryId })).toBe('https://objects/learnsubs/film.lse');
		expect(await as(t, stranger).query(api.entries.timingsUrl, { id: entryId })).toBeNull();
		expect(await t.query(api.entries.timingsUrl, { id: entryId })).toBeNull();
		await t.run((ctx) => ctx.db.patch(s, { economy: false }));
		expect(await t.query(api.entries.timingsUrl, { id: entryId })).toBe('https://objects/learnsubs/film.lse');
	});
	it('is for everyone when the entry has no price', async () => {
		const t = convexTest(schema, modules);
		await settings(t);
		const entryId = await t.run((ctx) => ctx.db.insert('entries', { no: 1, title: 'Film', lang: 'ja', edition: 'e', minutes: 1, srcCues: 1, enCues: 1,
			words: 1, units: 1, timingsKey: 'old.json', search: 'Film' }));
		expect(await t.query(api.entries.timingsUrl, { id: entryId })).toBe('https://objects/old.json');
	});
});
