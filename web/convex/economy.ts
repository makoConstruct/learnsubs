import { getAuthUserId } from '@convex-dev/auth/server';
import { ConvexError, v } from 'convex/values';
import { mutation, query } from './_generated/server';
import type { MutationCtx, QueryCtx } from './_generated/server';
import type { Id } from './_generated/dataModel';
import { isConsoleKey } from './settings';

// Accounts' money: a pre-economic placeholder (CLAUDE.md). Best effort; rows may be wiped between rounds. Every amount
// is integer µUSD ($1 = 1,000,000).

type Line = { userId: Id<'users'>; delta: number; kind: 'grant' | 'job'; key: string; jobId?: Id<'jobs'> };

/** Post a ledger line once and keep the user's balance in step. False if this key was already posted. A debit that
 * would overdraw is refused unless `allowNegative` (a finished job's cost is owed even if it overran). */
export async function post(ctx: MutationCtx, line: Line, opts: { allowNegative?: boolean } = {}) {
	if (!Number.isSafeInteger(line.delta)) throw new Error('Ledger deltas are whole µUSD.');
	if (await ctx.db.query('ledger').withIndex('by_key', (q) => q.eq('key', line.key)).first()) return false;
	const user = await ctx.db.get(line.userId);
	if (!user) throw new Error('No such user.');
	const balance = (user.balance ?? 0) + line.delta;
	if (line.delta < 0 && balance < 0 && !opts.allowNegative) throw new ConvexError('Not enough credits.');
	await ctx.db.insert('ledger', line);
	await ctx.db.patch(user._id, { balance });
	return true;
}

export const userOf = (ctx: QueryCtx) => getAuthUserId(ctx);

export const me = query({
	args: {},
	handler: async (ctx) => {
		const userId = await getAuthUserId(ctx);
		const user = userId && (await ctx.db.get(userId));
		return user ? { email: user.email ?? '', balance: user.balance ?? 0 } : null;
	}
});

export const statement = query({
	args: {},
	handler: async (ctx) => {
		const userId = await getAuthUserId(ctx);
		if (!userId) return [];
		const lines = await ctx.db.query('ledger').withIndex('by_user', (q) => q.eq('userId', userId)).order('desc').take(50);
		return lines.map(({ _id, _creationTime, delta, kind, jobId }) => ({ _id, _creationTime, delta, kind, jobId }));
	}
});

/** Credit (or debit) an account from the console. */
export const grant = mutation({
	args: { key: v.string(), email: v.string(), amount: v.number() },
	handler: async (ctx, { key, email, amount }) => {
		if (!isConsoleKey(key)) throw new ConvexError('Wrong console key.');
		if (!Number.isSafeInteger(amount) || amount === 0) throw new ConvexError('Grant a whole, non-zero number of µUSD.');
		const user = await ctx.db.query('users').withIndex('email', (q) => q.eq('email', email.trim().toLowerCase())).first();
		if (!user) throw new ConvexError('No account has that email.');
		await post(ctx, { userId: user._id, delta: amount, kind: 'grant', key: `grant:${crypto.randomUUID()}` });
	}
});
