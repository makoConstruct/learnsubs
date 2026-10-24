import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { post } from './economy';

const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./economy.ts': () => import('./economy'), './settings.ts': () => import('./settings')
};
const USD = 1_000_000;
afterEach(() => { vi.unstubAllEnvs(); });

const user = (t: TestConvex<typeof schema>, balance = 0, email = 'ana@example.com') =>
	t.run((ctx) => ctx.db.insert('users', { email, balance }));
const as = (t: TestConvex<typeof schema>, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
const balance = async (t: TestConvex<typeof schema>, id: Id<'users'>) => (await t.run((ctx) => ctx.db.get(id)))!.balance ?? 0;

describe('the ledger', () => {
	it('posts a key once and refuses to overdraw', async () => {
		const t = convexTest(schema, modules), id = await user(t, USD);
		await t.run(async (ctx) => {
			expect(await post(ctx, { userId: id, delta: -USD / 2, kind: 'job', key: 'k1' })).toBe(true);
			expect(await post(ctx, { userId: id, delta: -USD / 2, kind: 'job', key: 'k1' })).toBe(false);
		});
		await expect(t.run((ctx) => post(ctx, { userId: id, delta: -USD, kind: 'job', key: 'k2' }))).rejects.toThrow(/Not enough credits/);
		expect(await balance(t, id)).toBe(USD / 2);
		await t.run(async (ctx) => { expect(await post(ctx, { userId: id, delta: -USD / 2 - 1, kind: 'job', key: 'k3' }, { allowNegative: true })).toBe(true); });
		expect(await balance(t, id)).toBe(-1);
	});
	it('grants from the console only, by email', async () => {
		vi.stubEnv('CONSOLE_KEY', 'console');
		const t = convexTest(schema, modules), id = await user(t);
		await expect(t.mutation(api.economy.grant, { key: 'wrong', email: 'ana@example.com', amount: USD })).rejects.toThrow(/console key/);
		await t.mutation(api.economy.grant, { key: 'console', email: ' Ana@Example.com ', amount: 5 * USD });
		expect(await balance(t, id)).toBe(5 * USD);
		expect(await as(t, id).query(api.economy.statement, {})).toMatchObject([{ delta: 5 * USD, kind: 'grant' }]);
	});
});
