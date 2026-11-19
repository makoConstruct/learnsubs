import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { internal } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import schema from './schema';

// The local console's spend view (console.ts): the days' running totals and the newest jobs, read without Date.now().
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./console.ts': () => import('./console')
};

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-16T10:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

type T = TestConvex<typeof schema>;
const job = (t: T, fields: Partial<Doc<'jobs'>> = {}) => t.run((ctx) => ctx.db.insert('jobs', {
	fp: 'fp', size: 1, lang: 'ja', title: 'Film', minutes: 90, kind: 'entry', status: 'done', stages: [], inputs: [], startedAt: Date.now(),
	...fields
}));

describe('console.spend', () => {
	it("adds up the window's days", async () => {
		const t = convexTest(schema, modules);
		await t.run(async (ctx) => {
			await ctx.db.insert('spendDays', { day: 100, kind: 'gloss', usd: 5, generated: 5, n: 2 });
			await ctx.db.insert('spendDays', { day: 101, kind: 'gloss', usd: 1, generated: 0.5, n: 3 });
			await ctx.db.insert('spendDays', { day: 101, kind: 'transcribe', usd: 2, generated: 2, n: 1 });
			await ctx.db.insert('spendDays', { day: 105, kind: 'gloss', usd: 1, generated: 0, n: 1 });
		});
		expect(await t.query(internal.console.spend, { fromDay: 101 })).toEqual({
			total: 4,
			generated: 2.5,
			share: 2.5 / 4,
			byKind: { gloss: { usd: 2, generated: 0.5, n: 4 }, transcribe: { usd: 2, generated: 2, n: 1 } }
		});
	});

	it('an empty window is zeros', async () => {
		const t = convexTest(schema, modules);
		expect(await t.query(internal.console.spend, { fromDay: 0 })).toEqual({ total: 0, generated: 0, share: 0, byKind: {} });
	});
});

describe('console.films', () => {
	it('lists the newest 50 and the unfinished', async () => {
		const t = convexTest(schema, modules);
		const running = await job(t, { status: 'running', title: 'Still going' });
		vi.advanceTimersByTime(1000);
		const since = Date.now();
		vi.advanceTimersByTime(1000);
		const done = [];
		for (let i = 0; i < 55; i++) {
			done.push(await job(t, { title: `Done ${i}`, spentUsd: i / 100 }));
			vi.advanceTimersByTime(1000);
		}
		const r = await t.query(internal.console.films, { since });
		expect(r.jobs).toBe(50);
		expect(r.more).toBe(true);
		expect(r.films).toHaveLength(51);
		expect(r.films[0]).toMatchObject({ id: running, title: 'Still going', status: 'running', active: true, usd: 0 });
		// Then the newest 50 done ones, newest first.
		expect(r.films.slice(1).map((f) => f.id)).toEqual(done.slice(5).reverse());
		expect(r.films[1]).toMatchObject({ title: 'Done 54', active: false, usd: 0.54 });
		expect(r.genJobs).toEqual([]);
	});

	it('generated jobs among those', async () => {
		const t = convexTest(schema, modules);
		const since = Date.now();
		vi.advanceTimersByTime(1000);
		const id = await job(t, { title: 'Made', generated: ['src'], spentUsd: 0.5, spentGenerated: 0.2 });
		await job(t, { title: 'Supplied', spentUsd: 0.1 });
		const r = await t.query(internal.console.films, { since });
		expect(r).toMatchObject({ jobs: 2, more: false });
		expect(r.genJobs).toEqual([{ id, at: expect.any(Number), title: 'Made', sides: ['src'], usd: 0.2 }]);
		expect(r.films.find((f) => f.id === id)).toMatchObject({ usd: 0.5 });
	});
});
