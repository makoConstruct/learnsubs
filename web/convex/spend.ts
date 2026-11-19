import { internalMutation, type MutationCtx } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import type { Id } from './_generated/dataModel';

// Spend's running totals, so the console reads a row a day and kind, and a job's own fields, rather than every spend row:
// spendDays per UTC day and kind, and each job's spentUsd and spentGenerated. Spend rows themselves are never changed.

export const DAY = 86_400_000;
/** The UTC day of a time in ms since 1970. */
export const dayOf = (ms: number) => Math.floor(ms / DAY);

/** Record spend: its row, then that row's day's total for its kind and its job's totals. The day is the one the row's
 * _creationTime says, as the rebuild reads it. */
export async function recordSpend(ctx: MutationCtx, { jobId, kind, usd, generated }: { jobId?: Id<'jobs'>; kind: string; usd: number; generated: boolean }) {
	const id = await ctx.db.insert('spend', { ...(jobId && { jobId }), kind, usd, generated });
	const day = dayOf((await ctx.db.get(id))!._creationTime), gen = generated ? usd : 0;
	// first, not unique: a throw here would undo a report batch's spend (jobs.ts report). The rebuild merges duplicates.
	const total = await ctx.db.query('spendDays').withIndex('by_day', (q) => q.eq('day', day).eq('kind', kind)).first();
	if (total) await ctx.db.patch(total._id, { usd: total.usd + usd, generated: total.generated + gen, n: total.n + 1 });
	else await ctx.db.insert('spendDays', { day, kind, usd, generated: gen, n: 1 });
	const job = jobId && await ctx.db.get(jobId);
	if (job) await ctx.db.patch(job._id, { spentUsd: (job.spentUsd ?? 0) + usd, spentGenerated: (job.spentGenerated ?? 0) + gen });
}

const JOBS_A_PAGE = 50;

/** Set (not add to) the running totals from the spend rows, to run by hand once after they're introduced
 * (`npx convex run spend:rebuild`), and safely again: `days`, a day a transaction from the oldest row's day to today,
 * then `jobs`, a page of jobs a transaction. Spend recorded meanwhile is counted once, whichever comes first. */
export const rebuild = internalMutation({
	args: { phase: v.optional(v.union(v.literal('days'), v.literal('jobs'))), day: v.optional(v.number()), cursor: v.optional(v.union(v.string(), v.null())) },
	handler: async (ctx, { phase = 'days', day, cursor = null }): Promise<void> => {
		if (phase === 'jobs') {
			const { page, isDone, continueCursor } = await ctx.db.query('jobs').paginate({ cursor, numItems: JOBS_A_PAGE });
			for (const job of page) {
				let usd = 0, generated = 0;
				for (const r of await ctx.db.query('spend').withIndex('by_job', (q) => q.eq('jobId', job._id)).collect()) {
					usd += r.usd;
					if (r.generated) generated += r.usd;
				}
				// A job without spend keeps its fields missing, which is 0.
				if ((job.spentUsd ?? 0) !== usd || (job.spentGenerated ?? 0) !== generated) await ctx.db.patch(job._id, { spentUsd: usd, spentGenerated: generated });
			}
			if (!isDone) await ctx.scheduler.runAfter(0, internal.spend.rebuild, { phase: 'jobs', cursor: continueCursor });
			return;
		}
		if (day === undefined) {
			const oldest = await ctx.db.query('spend').order('asc').first();
			if (!oldest) {
				await ctx.scheduler.runAfter(0, internal.spend.rebuild, { phase: 'jobs', cursor: null });
				return;
			}
			day = dayOf(oldest._creationTime);
		}
		const d = day;
		const sums = new Map<string, { usd: number; generated: number; n: number }>();
		for (const r of await ctx.db.query('spend').withIndex('by_creation_time', (q) => q.gte('_creationTime', d * DAY).lt('_creationTime', (d + 1) * DAY)).collect()) {
			const s = sums.get(r.kind) ?? sums.set(r.kind, { usd: 0, generated: 0, n: 0 }).get(r.kind)!;
			s.usd += r.usd;
			s.n++;
			if (r.generated) s.generated += r.usd;
		}
		const seen = new Set<string>();
		for (const old of await ctx.db.query('spendDays').withIndex('by_day', (q) => q.eq('day', d)).collect()) {
			const s = sums.get(old.kind);
			if (!s || seen.has(old.kind)) await ctx.db.delete(old._id);
			else if (old.usd !== s.usd || old.generated !== s.generated || old.n !== s.n) await ctx.db.patch(old._id, s);
			seen.add(old.kind);
		}
		for (const [kind, s] of sums) if (!seen.has(kind)) await ctx.db.insert('spendDays', { day: d, kind, ...s });
		await ctx.scheduler.runAfter(0, internal.spend.rebuild, d < dayOf(Date.now()) ? { phase: 'days', day: d + 1 } : { phase: 'jobs', cursor: null });
	}
});
