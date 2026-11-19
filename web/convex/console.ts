import { internalQuery } from './_generated/server';
import { v } from 'convex/values';
import type { Doc } from './_generated/dataModel';

// The local console's spend view (deploy key only). Neither query calls Date.now(), so Convex's query cache answers a
// repeat poll for free until what it read changes; the console works the window's start out from the days it shows.

/** At most 91 days' totals (90 days from a day before midnight's) of at most 16 kinds. */
const MAX_DAY_ROWS = 91 * 16;
/** The newest jobs listed. */
const NEWEST = 50;
/** The unfinished jobs of each unfinished status listed, however old. */
const UNFINISHED = 10;

/** Spend from UTC day `fromDay` on, from the days' running totals (spend.ts). */
export const spend = internalQuery({
	args: { fromDay: v.number() },
	handler: async (ctx, { fromDay }) => {
		const rows = await ctx.db.query('spendDays').withIndex('by_day', (q) => q.gte('day', fromDay)).take(MAX_DAY_ROWS);
		const byKind: Record<string, { usd: number; generated: number; n: number }> = {};
		let total = 0, generated = 0;
		for (const r of rows) {
			const k = (byKind[r.kind] ??= { usd: 0, generated: 0, n: 0 });
			k.usd += r.usd;
			k.generated += r.generated;
			k.n += r.n;
			total += r.usd;
			generated += r.generated;
		}
		return { total, generated, share: total ? generated / total : 0, byKind };
	}
});

/** The newest 50 jobs made after `since` (`more` when there are others), and the unfinished ones, with their spend. */
export const films = internalQuery({
	args: { since: v.number() },
	handler: async (ctx, { since }) => {
		const newest = await ctx.db
			.query('jobs')
			.withIndex('by_creation_time', (q) => q.gt('_creationTime', since))
			.order('desc')
			.take(NEWEST + 1);
		const more = newest.length > NEWEST;
		const shown = newest.slice(0, NEWEST);
		const unfinished = (
			await Promise.all(
				(['uploading', 'queued', 'running'] as const).map((status) =>
					ctx.db.query('jobs').withIndex('by_status', (q) => q.eq('status', status)).order('desc').take(UNFINISHED)
				)
			)
		).flat();
		const byId = new Map<string, Doc<'jobs'>>([...shown, ...unfinished].map((j) => [j._id, j]));
		const genJobs = shown
			.filter((j) => j.generated?.length)
			.map((j) => ({ id: j._id, at: j._creationTime, title: j.title, sides: j.generated!, usd: j.spentGenerated ?? 0 }));
		// Unfinished ones first, so the console shows what's being processed right now.
		const films = [...byId.values()]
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
				usd: j.spentUsd ?? 0
			}))
			.sort((a, b) => Number(b.active) - Number(a.active) || b.at - a.at);
		return { jobs: shown.length, more, films, genJobs };
	}
});
