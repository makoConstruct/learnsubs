import { getAuthUserId } from '@convex-dev/auth/server';
import { v } from 'convex/values';
import { mutation, query } from './_generated/server';
import type { QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { normal } from './auth';
import { fault } from './errors';

// Supported accounts: one account paying for another's generations, up to a monthly limit (economy.ts decide and
// settle). Pre-economic, like the rest of the money (CLAUDE.md).

/** The calendar month (UTC) supports' limits count in. */
export const monthNow = () => new Date(Date.now()).toISOString().slice(0, 7);
/** What a support has charged this month. */
export const spentNow = (s: Doc<'supports'>) => (s.month === monthNow() ? s.spent : 0);
/** A support's spend with `charged` added, in this month. */
export const spending = (s: Doc<'supports'>, charged: number) => ({ month: monthNow(), spent: spentNow(s) + charged });
/** What a support can still take on this month: its limit less what it charged and what its running generations hold. */
export const room = (s: Doc<'supports'>) => s.limit - spentNow(s) - s.held;

/** The support paying for `user`'s generations, if any. */
export async function supportOf(ctx: QueryCtx, user: Doc<'users'>) {
	if (!user.email) return null;
	const s = await ctx.db.query('supports').withIndex('by_email', (q) => q.eq('email', user.email!)).first();
	return s && s.supporterId !== user._id ? s : null;
}

const LIMIT = v.number(); // µUSD a month
const checkLimit = (limit: number) => { if (!Number.isSafeInteger(limit) || limit < 0) throw fault('support.limit'); };

/** The accounts the caller supports, and who supports the caller. */
export const mine = query({
	args: {},
	handler: async (ctx) => {
		const userId = await getAuthUserId(ctx), user = userId && await ctx.db.get(userId);
		if (!user) return null;
		const rows = await ctx.db.query('supports').withIndex('by_supporter', (q) => q.eq('supporterId', user._id)).collect();
		const supporting = await Promise.all(rows.map(async (s) => ({ _id: s._id, email: s.email, limit: s.limit, spent: spentNow(s),
			signedUp: !!await ctx.db.query('users').withIndex('email', (q) => q.eq('email', s.email)).first() })));
		const by = await supportOf(ctx, user), supporter = by && await ctx.db.get(by.supporterId);
		return { supporting, supportedBy: by && supporter ? { email: supporter.email ?? '', limit: by.limit, usedUp: room(by) <= 0 } : null };
	}
});

/** Support the account with `email` up to `limit` a month (or change the limit, if the caller already does). An account
 * with credit of its own isn't supported unless `anyway`: 'hasCredit' asks the caller to make sure it's the right one.
 * 'notSignedUp': supported, though nobody has signed up with that email yet. */
export const add = mutation({
	args: { email: v.string(), limit: LIMIT, anyway: v.optional(v.boolean()) },
	handler: async (ctx, a): Promise<'added' | 'notSignedUp' | 'hasCredit'> => {
		const userId = await getAuthUserId(ctx), me = userId && await ctx.db.get(userId);
		if (!me) throw fault('support.signedOut');
		checkLimit(a.limit);
		const email = normal(a.email);
		if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw fault('support.email');
		if (email === me.email) throw fault('support.self');
		const existing = await ctx.db.query('supports').withIndex('by_email', (q) => q.eq('email', email)).first();
		if (existing && existing.supporterId !== me._id) throw fault('support.taken');
		if (existing) { await ctx.db.patch(existing._id, { limit: a.limit }); return 'added'; }
		const them = await ctx.db.query('users').withIndex('email', (q) => q.eq('email', email)).first();
		if (them && !a.anyway && ((them.balance ?? 0) > 0
			|| (await ctx.db.query('ledger').withIndex('by_user', (q) => q.eq('userId', them._id)).filter((q) => q.or(q.eq(q.field('kind'), 'grant'), q.eq(q.field('kind'), 'card'))).first())))
			return 'hasCredit';
		await ctx.db.insert('supports', { supporterId: me._id, email, limit: a.limit, month: monthNow(), spent: 0, held: 0 });
		return them ? 'added' : 'notSignedUp';
	}
});

async function own(ctx: QueryCtx, id: Id<'supports'>) {
	const userId = await getAuthUserId(ctx), s = await ctx.db.get(id);
	if (!s || s.supporterId !== userId) throw fault('support.notYours');
	return s;
}

export const setLimit = mutation({
	args: { id: v.id('supports'), limit: LIMIT },
	handler: async (ctx, { id, limit }) => {
		checkLimit(limit);
		await ctx.db.patch((await own(ctx, id))._id, { limit });
	}
});

/** Stop supporting an account. Its generations still running are still the supporter's (jobs' payer). */
export const stop = mutation({
	args: { id: v.id('supports') },
	handler: async (ctx, { id }) => { await ctx.db.delete((await own(ctx, id))._id); }
});
