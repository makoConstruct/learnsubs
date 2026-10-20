import { query } from './_generated/server';
import { v } from 'convex/values';
import { isConsoleKey } from './settings';

const DAY = 86_400_000;
const MAX_DAYS = 90;
// Alert when generating text (which can't be archived, so every viewer pays again) is this share of spend.
export const GENERATED_ALERT = 0.25;

/** Spend over the last `days` (at most 90), for the console page. Needs CONSOLE_KEY until there are accounts. */
export const spend = query({
	args: { key: v.string(), days: v.number() },
	handler: async (ctx, { key, days }) => {
		if (!isConsoleKey(key)) return null;
		const since = Date.now() - (Number.isFinite(days) ? Math.min(Math.max(days, 1), MAX_DAYS) : MAX_DAYS) * DAY;
		const rows = await ctx.db
			.query('spend')
			.withIndex('by_creation_time', (q) => q.gt('_creationTime', since))
			.collect();
		const byKind: Record<string, { usd: number; generated: number; n: number }> = {};
		for (const r of rows) {
			const k = (byKind[r.kind] ??= { usd: 0, generated: 0, n: 0 });
			k.usd += r.usd;
			k.n++;
			if (r.generated) k.generated += r.usd;
		}
		const total = rows.reduce((a, r) => a + r.usd, 0);
		const generated = rows.reduce((a, r) => a + (r.generated ? r.usd : 0), 0);
		const jobs = await ctx.db
			.query('jobs')
			.withIndex('by_creation_time', (q) => q.gt('_creationTime', since))
			.collect();
		// Each job's own spend, by index, rather than a scan of the window's rows per job.
		const spends = new Map(await Promise.all(jobs.map(async (j) => {
			const own = await ctx.db.query('spend').withIndex('by_job', (q) => q.eq('jobId', j._id)).collect();
			return [j._id, { usd: own.reduce((a, r) => a + r.usd, 0), generated: own.reduce((a, r) => a + (r.generated ? r.usd : 0), 0) }] as const;
		})));
		const genJobs = jobs
			.filter((j) => j.generated?.length)
			.map((j) => ({
				id: j._id,
				at: j._creationTime,
				title: j.title,
				sides: j.generated!,
				usd: spends.get(j._id)!.generated
			}));
		// Every job in the window, unfinished ones first, so the console shows what's being processed right now.
		const films = jobs
			.map((j) => ({
				id: j._id,
				at: j._creationTime,
				title: j.title,
				year: j.year,
				minutes: j.minutes,
				status: j.status,
				active: j.status !== 'done' && j.status !== 'failed',
				stage: j.stages.find((st) => st.state === 'active')?.name,
				error: j.error,
				dispatch: j.dispatch,
				usd: spends.get(j._id)!.usd
			}))
			.sort((a, b) => Number(b.active) - Number(a.active) || b.at - a.at);
		return {
			total,
			generated,
			share: total ? generated / total : 0,
			alert: total > 0 && generated / total >= GENERATED_ALERT,
			threshold: GENERATED_ALERT,
			byKind,
			jobs: jobs.length,
			films,
			genJobs
		};
	}
});
