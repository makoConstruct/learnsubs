import { getAuthUserId } from '@convex-dev/auth/server';
import { ConvexError, v } from 'convex/values';
import { internalMutation, mutation, type DatabaseReader, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { generatedLook, type Look } from '../src/lib/cowatch/look';

// Credit for generating: whoever started a job (jobs.userId) may have its layers credited to them where they're listed,
// by their name, mark and bio as they set them (people.ts profile), the rest made up from their id as cowatch makes it.
// They choose it as they make it (users.credit, copied to the job: jobs.ts) and can hide or show it after (setShown).
// Only they see a credit they hid, as `hidden`. A job the free pools paid for (jobs.free) is credited to no one.

export type Credit = Look & { mine?: true; hidden?: true };

/** Whether a job the caller makes now is credited to them. */
export async function creditNow(ctx: QueryCtx) {
	const userId = await getAuthUserId(ctx), user = userId && await ctx.db.get(userId);
	return user && user.credit !== false ? { credit: true } : {};
}

const lookOf = (user: Doc<'users'>): Look => {
	const made = generatedLook(user._id);
	return { name: user.name ?? made.name, hue: user.hue ?? made.hue, angle: user.angle ?? made.angle, sat: user.sat ?? made.sat,
		shift: user.shift ?? made.shift, info: user.info ?? '' };
};

/** Credits for one page's layers, as `viewer` (null when signed out) sees them: `of` each layer's job, then `thanks`, everyone
 * credited on the page, those who paid most for theirs first, then those who made the most. Jobs and users are read once. */
export function credits(db: DatabaseReader, viewer: Id<'users'> | null) {
	const jobs = new Map<Id<'jobs'>, Promise<Doc<'jobs'> | null>>(), users = new Map<Id<'users'>, Promise<Doc<'users'> | null>>();
	const credited = new Map<Id<'jobs'>, Doc<'jobs'>>();
	const job = (id: Id<'jobs'>) => jobs.get(id) ?? (jobs.set(id, db.get(id)), jobs.get(id)!);
	const user = (id: Id<'users'>) => users.get(id) ?? (users.set(id, db.get(id)), users.get(id)!);
	const credit = async (userId: Id<'users'>, hidden: boolean): Promise<Credit | undefined> => {
		const u = await user(userId);
		return u ? { ...lookOf(u), ...(userId === viewer && { mine: true as const }), ...(hidden && { hidden: true as const }) } : undefined;
	};
	return {
		async of(jobId: Id<'jobs'> | undefined): Promise<Credit | undefined> {
			const j = jobId && await job(jobId);
			if (!j?.userId || j.free || !j.credit && j.userId !== viewer) return undefined;
			credited.set(j._id, j);
			return credit(j.userId, !j.credit);
		},
		async thanks(): Promise<Credit[]> {
			const by = new Map<Id<'users'>, { paid: number; made: number; shown: boolean }>();
			for (const j of credited.values()) {
				const t = by.get(j.userId!) ?? { paid: 0, made: 0, shown: false };
				by.set(j.userId!, { paid: t.paid + (j.charged ?? 0), made: t.made + 1, shown: t.shown || !!j.credit });
			}
			const ranked = [...by].sort(([, a], [, b]) => b.paid - a.paid || b.made - a.made);
			return (await Promise.all(ranked.map(([id, t]) => credit(id, !t.shown)))).filter((c) => c !== undefined);
		}
	};
}

/** Whether the jobs the caller makes from now on are credited to them. */
export const setCredited = mutation({
	args: { on: v.boolean() },
	handler: async (ctx, { on }) => {
		const userId = await getAuthUserId(ctx);
		if (userId) await ctx.db.patch(userId, { credit: on ? undefined : false });
	}
});

/** Shows or hides the caller's credit for the jobs that made these layers (sources' or translations' ids). Layers made by
 * someone else, or free, are left as they are. */
export const setShown = mutation({
	args: { layers: v.array(v.string()), shown: v.boolean() },
	handler: async (ctx, { layers, shown }) => {
		const userId = await getAuthUserId(ctx);
		if (!userId) throw new ConvexError('Sign in to the account that made it.');
		if (layers.length > 500) throw new ConvexError('Too many at once.');
		for (const raw of new Set(layers)) {
			const id = ctx.db.normalizeId('sources', raw) ?? ctx.db.normalizeId('translations', raw);
			const layer = id && await ctx.db.get(id), job = layer?.jobId && await ctx.db.get(layer.jobId);
			if (job?.userId === userId && !job.free) await ctx.db.patch(job._id, { credit: shown });
		}
	}
});

/** Credits every job someone started that has no choice recorded: those from before credits, whose makers agreed to it
 * (2026-11-21). Run once by hand: `npx convex run --prod credits:creditAll`; it goes on by itself a page at a time. */
export const creditAll = internalMutation({
	args: { cursor: v.optional(v.union(v.string(), v.null())), credited: v.optional(v.number()) },
	handler: async (ctx, { cursor = null, credited = 0 }): Promise<void> => {
		const page = await ctx.db.query('jobs').paginate({ numItems: 200, cursor });
		for (const job of page.page) if (job.userId && job.credit === undefined) { await ctx.db.patch(job._id, { credit: true }); credited++; }
		if (!page.isDone) await ctx.scheduler.runAfter(0, internal.credits.creditAll, { cursor: page.continueCursor, credited });
		else console.log(`credits:creditAll credited ${credited} jobs`);
	}
});
