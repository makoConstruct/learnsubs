import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { dayOf, recordSpend } from './spend';

// Running spend totals (spend.ts): per UTC day and kind, and per job, kept as spend is recorded and rebuilt from the rows.
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./spend.ts': () => import('./spend'), './jobs.ts': () => import('./jobs'), './debug.ts': () => import('./debug'),
	'./settings.ts': () => import('./settings'), './push.ts': () => import('./push')
};

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-16T10:00:00Z')); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type T = TestConvex<typeof schema>;
const days = (t: T) => t.run(async (ctx) => (await ctx.db.query('spendDays').collect())
	.map(({ day, kind, usd, generated, n }) => ({ day, kind, usd, generated, n }))
	.sort((a, b) => a.day - b.day || a.kind.localeCompare(b.kind)));
const totals = (t: T, jobId: Id<'jobs'>) => t.run(async (ctx) => {
	const j = (await ctx.db.get(jobId))!;
	return { spentUsd: j.spentUsd ?? 0, spentGenerated: j.spentGenerated ?? 0 };
});
const job = (t: T, status: 'running' | 'done' = 'running') => t.run((ctx) => ctx.db.insert('jobs', {
	fp: 'fp', size: 1, lang: 'ja', title: 'Film', minutes: 90, kind: 'entry', status, stages: [], inputs: [], startedAt: Date.now()
}));
const record = (t: T, s: Parameters<typeof recordSpend>[1]) => t.run((ctx) => recordSpend(ctx, s));
/** The totals the rows say: per day and kind, and per job. */
async function fromRows(t: T) {
	const rows = await t.run((ctx) => ctx.db.query('spend').collect());
	const byDay = new Map<string, { day: number; kind: string; usd: number; generated: number; n: number }>();
	const byJob = new Map<string, { spentUsd: number; spentGenerated: number }>();
	for (const r of rows) {
		const d = byDay.get(`${dayOf(r._creationTime)}/${r.kind}`)
			?? byDay.set(`${dayOf(r._creationTime)}/${r.kind}`, { day: dayOf(r._creationTime), kind: r.kind, usd: 0, generated: 0, n: 0 }).get(`${dayOf(r._creationTime)}/${r.kind}`)!;
		d.usd += r.usd; d.n++; if (r.generated) d.generated += r.usd;
		if (!r.jobId) continue;
		const j = byJob.get(r.jobId) ?? byJob.set(r.jobId, { spentUsd: 0, spentGenerated: 0 }).get(r.jobId)!;
		j.spentUsd += r.usd; if (r.generated) j.spentGenerated += r.usd;
	}
	return { days: [...byDay.values()].sort((a, b) => a.day - b.day || a.kind.localeCompare(b.kind)), byJob };
}
const rebuild = async (t: T) => {
	await t.mutation(internal.spend.rebuild, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
};

describe('recordSpend', () => {
	it("records a row, the day's total and the job's", async () => {
		const t = convexTest(schema, modules), jobId = await job(t);
		await record(t, { jobId, kind: 'gloss', usd: 0.5, generated: true });
		expect(await t.run((ctx) => ctx.db.query('spend').collect())).toMatchObject([{ jobId, kind: 'gloss', usd: 0.5, generated: true }]);
		expect(await days(t)).toEqual([{ day: dayOf(Date.now()), kind: 'gloss', usd: 0.5, generated: 0.5, n: 1 }]);
		expect(await totals(t, jobId)).toEqual({ spentUsd: 0.5, spentGenerated: 0.5 });
		await record(t, { jobId, kind: 'gloss', usd: 0.25, generated: false });
		await record(t, { kind: 'transcribe', usd: 1, generated: false });
		expect(await days(t)).toEqual([
			{ day: dayOf(Date.now()), kind: 'gloss', usd: 0.75, generated: 0.5, n: 2 },
			{ day: dayOf(Date.now()), kind: 'transcribe', usd: 1, generated: 0, n: 1 }
		]);
		expect(await totals(t, jobId)).toEqual({ spentUsd: 0.75, spentGenerated: 0.5 });
	});

	it('splits at UTC midnight', async () => {
		const t = convexTest(schema, modules);
		vi.setSystemTime(new Date('2026-11-15T23:59:59.999Z'));
		await record(t, { kind: 'gloss', usd: 0.5, generated: false });
		vi.setSystemTime(new Date('2026-11-16T00:00:00.000Z'));
		await record(t, { kind: 'gloss', usd: 0.25, generated: false });
		// floor(ms / 86,400,000): 2026-11-15 is day 20772.
		expect(dayOf(Date.parse('2026-11-15T12:00:00Z'))).toBe(20772);
		expect(await days(t)).toEqual([
			{ day: 20772, kind: 'gloss', usd: 0.5, generated: 0, n: 1 },
			{ day: 20773, kind: 'gloss', usd: 0.25, generated: 0, n: 1 }
		]);
		// And the rebuild agrees.
		await rebuild(t);
		expect((await days(t)).map((d) => d.day)).toEqual([20772, 20773]);
	});

	it("lands in the day its row's creation time says, not the clock's", async () => {
		// Creation times only increase: with a row already at midnight, one recorded at 23:59:59.999 by the clock is
		// created just after midnight, and counts there, as the rebuild counts it.
		const t = convexTest(schema, modules);
		vi.setSystemTime(new Date('2026-11-16T00:00:00.000Z'));
		await record(t, { kind: 'gloss', usd: 0.5, generated: false });
		vi.setSystemTime(new Date('2026-11-15T23:59:59.999Z'));
		await record(t, { kind: 'gloss', usd: 0.25, generated: false });
		const live = await days(t);
		expect(live).toEqual([{ day: 20773, kind: 'gloss', usd: 0.75, generated: 0, n: 2 }]);
		expect(live).toEqual((await fromRows(t)).days);
		vi.setSystemTime(new Date('2026-11-16T10:00:00Z'));
		await rebuild(t);
		expect(await days(t)).toEqual(live);
	});
});

describe('spend.rebuild', () => {
	it('sets totals from rows, and is idempotent', async () => {
		// Rows' creation times only increase, so the jobs are made before the first.
		vi.setSystemTime(new Date('2026-11-14T00:00:00Z'));
		const t = convexTest(schema, modules), a = await job(t, 'done'), b = await job(t, 'done'), none = await job(t, 'done');
		const raw = [
			['2026-11-14T08:00:00Z', a, 'transcribe', 1, false], ['2026-11-14T09:00:00Z', a, 'gloss', 0.5, true],
			['2026-11-15T23:59:59.999Z', b, 'gloss', 0.25, true], ['2026-11-16T00:00:00Z', b, 'gloss', 0.125, false],
			['2026-11-16T01:00:00Z', undefined, 'readings', 2, false], ['2026-11-16T02:00:00Z', a, 'align', 0.0625, false]
		] as const;
		for (const [at, jobId, kind, usd, generated] of raw) {
			vi.setSystemTime(new Date(at));
			await t.run((ctx) => ctx.db.insert('spend', { ...(jobId && { jobId }), kind, usd, generated }));
		}
		vi.setSystemTime(new Date('2026-11-16T10:00:00Z'));
		// Stale totals the rebuild replaces: a kind no longer present, a wrong day, and a job's wrong totals.
		await t.run(async (ctx) => {
			await ctx.db.insert('spendDays', { day: 20771, kind: 'influence', usd: 9, generated: 0, n: 9 });
			await ctx.db.insert('spendDays', { day: 20772, kind: 'gloss', usd: 9, generated: 9, n: 9 });
			await ctx.db.patch(a, { spentUsd: 99, spentGenerated: 99 });
			await ctx.db.patch(none, { spentUsd: 3 });
		});
		await rebuild(t);
		const want = await fromRows(t);
		const sorted = await days(t);
		expect(want.days).toEqual([
			{ day: 20771, kind: 'gloss', usd: 0.5, generated: 0.5, n: 1 },
			{ day: 20771, kind: 'transcribe', usd: 1, generated: 0, n: 1 },
			{ day: 20772, kind: 'gloss', usd: 0.25, generated: 0.25, n: 1 },
			{ day: 20773, kind: 'align', usd: 0.0625, generated: 0, n: 1 },
			{ day: 20773, kind: 'gloss', usd: 0.125, generated: 0, n: 1 },
			{ day: 20773, kind: 'readings', usd: 2, generated: 0, n: 1 }
		]);
		expect(sorted).toEqual(want.days);
		expect(await totals(t, a)).toEqual(want.byJob.get(a));
		expect(await totals(t, b)).toEqual(want.byJob.get(b));
		expect(await totals(t, none)).toEqual({ spentUsd: 0, spentGenerated: 0 });

		const before = await t.run(async (ctx) => ({ days: await ctx.db.query('spendDays').collect(), jobs: await ctx.db.query('jobs').collect() }));
		await rebuild(t);
		expect(await t.run(async (ctx) => ({ days: await ctx.db.query('spendDays').collect(), jobs: await ctx.db.query('jobs').collect() }))).toEqual(before);
		// The spend rows themselves are untouched.
		expect(await t.run((ctx) => ctx.db.query('spend').collect())).toHaveLength(raw.length);
	});

	it("then live spend doesn't double count", async () => {
		const t = convexTest(schema, modules), jobId = await job(t);
		await record(t, { jobId, kind: 'gloss', usd: 0.5, generated: true });
		await record(t, { jobId, kind: 'transcribe', usd: 0.25, generated: false });
		await rebuild(t);
		await record(t, { jobId, kind: 'gloss', usd: 0.125, generated: false });
		const want = await fromRows(t);
		expect(await days(t)).toEqual(want.days);
		const sum = (await t.run((ctx) => ctx.db.query('spend').collect())).reduce((a, r) => a + r.usd, 0);
		expect((await days(t)).reduce((a, d) => a + d.usd, 0)).toBe(sum);
		expect(await totals(t, jobId)).toEqual({ spentUsd: 0.875, spentGenerated: 0.5 });
	});

	it('handles no spend at all', async () => {
		const t = convexTest(schema, modules), jobId = await job(t);
		await rebuild(t);
		expect(await days(t)).toEqual([]);
		expect(await t.run(async (ctx) => 'spentUsd' in (await ctx.db.get(jobId))!)).toBe(false);
	});
});

describe('the writers', () => {
	it('jobs.report and debug.spend record through the helper', async () => {
		const t = convexTest(schema, modules), jobId = await job(t);
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'spend', kind: 'gloss', usd: 0.5, generated: true }] });
		vi.stubEnv('PIPELINE_SECRET', 'secret'); vi.stubEnv('CONVEX_SITE_URL', 'https://deployment.convex.site');
		const grantId = await t.mutation(internal.debug.newGrant, { capUsd: 5, expires: Date.now() + 3_600_000 });
		await t.mutation(internal.debug.spend, { grantId, kind: 'transcribe', usd: 0.25 });
		const today = dayOf(Date.now());
		expect(await days(t)).toEqual([
			{ day: today, kind: 'gloss', usd: 0.5, generated: 0.5, n: 1 },
			{ day: today, kind: 'transcribe', usd: 0.25, generated: 0, n: 1 }
		]);
		expect(await totals(t, jobId)).toEqual({ spentUsd: 0.5, spentGenerated: 0.5 });
	});
});
