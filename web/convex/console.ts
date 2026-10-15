import { query } from './_generated/server';
import { v } from 'convex/values';
import { isConsoleKey } from './settings';

const DAY = 86_400_000;
// Alert when generating text (which can't be archived, so every viewer pays again) is this share of spend.
export const GENERATED_ALERT = 0.25;

/** Spend over the last `days`, for the console page. Needs CONSOLE_KEY until there are accounts. */
export const spend = query({
	args: { key: v.string(), days: v.number() },
	handler: async (ctx, { key, days }) => {
		if (!isConsoleKey(key)) return null;
		const since = Date.now() - days * DAY;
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
		const genJobs = jobs
			.filter((j) => j.generated?.length)
			.map((j) => ({
				id: j._id,
				at: j._creationTime,
				title: j.title,
				sides: j.generated!,
				usd: rows.filter((r) => r.jobId === j._id && r.generated).reduce((a, r) => a + r.usd, 0)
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
				usd: rows.filter((r) => r.jobId === j._id).reduce((a, r) => a + r.usd, 0)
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
