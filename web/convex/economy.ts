import { getAuthUserId } from '@convex-dev/auth/server';
import { ConvexError, v } from 'convex/values';
import { mutation, query } from './_generated/server';
import type { MutationCtx, QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { getSettings, isConsoleKey, knobs } from './settings';

// Accounts' money: a pre-economic placeholder (CLAUDE.md, docs/private/economics.md). Best effort; rows may be wiped
// between rounds. Every amount is integer µUSD ($1 = 1,000,000). With settings.economy off, jobs are free and every
// entry opens.

// Stub rates, µUSD per minute of film, until they're calibrated from console.spend: influence, alignment and gloss for
// every job, and transcription when it has no spoken-language subtitles.
const PER_MINUTE = { base: 6_000, transcribe: 2_000 };

/** What a job will cost us at the providers. */
export const quote = (minutes: number, transcribe: boolean) =>
	Math.ceil(minutes * (PER_MINUTE.base + (transcribe ? PER_MINUTE.transcribe : 0)));
export const priceOf = (cost: number, margin: number) => Math.ceil(cost * (1 + margin));

/** What each of n buyers of an entry priced `price` ends up paying, in the order they bought: the first is whoever
 * generated it. An even split for now, the remainder on the earliest; a tilt towards early buyers goes here. As n
 * grows no share may rise (buyers only ever get refunds), and none may go below zero for the newest buyer. */
export function shares(price: number, n: number): number[] {
	const base = Math.floor(price / n), extra = price - base * n;
	return Array.from({ length: n }, (_, k) => base + (k < extra ? 1 : 0));
}

type Line = { userId: Id<'users'>; delta: number; kind: string; key: string; ref?: string };

/** Post a ledger line once and keep the user's balance in step. False if this key was already posted. */
export async function post(ctx: MutationCtx, line: Line) {
	if (!Number.isSafeInteger(line.delta)) throw new Error('Ledger deltas are whole µUSD.');
	if (await ctx.db.query('ledger').withIndex('by_key', (q) => q.eq('key', line.key)).first()) return false;
	const user = await ctx.db.get(line.userId);
	if (!user) throw new Error('No such user.');
	const balance = (user.balance ?? 0) + line.delta;
	if (line.delta < 0 && balance < 0) throw new ConvexError('Not enough credits.');
	await ctx.db.insert('ledger', line);
	await ctx.db.patch(user._id, { balance });
	return true;
}

export const userOf = (ctx: QueryCtx) => getAuthUserId(ctx);

/** Whether the caller may open this entry's learnsub (entries.timingsUrl). */
export async function canRead(ctx: QueryCtx, entry: Doc<'entries'>) {
	if (entry.price === undefined || entry.released || !(await getSettings(ctx.db)).economy) return true;
	const userId = await getAuthUserId(ctx);
	return !!userId && !!(await ctx.db.query('unlocks').withIndex('by_user_entry', (q) => q.eq('userId', userId).eq('entryId', entry._id)).first());
}

/** Free the entry once the next buyer's share would be at or below the release threshold. */
async function releaseIfCheap(ctx: MutationCtx, entryId: Id<'entries'>, price: number, buyers: number) {
	const { releaseBelow } = knobs(await getSettings(ctx.db));
	if (shares(price, buyers + 1)[buyers] <= releaseBelow) await ctx.db.patch(entryId, { released: true });
}

/** A charged job's entry: priced at what the job cost, and open to whoever made it. */
export async function priceEntry(ctx: MutationCtx, job: Doc<'jobs'>, entryId: Id<'entries'>) {
	if (job.price === undefined || !job.userId) return;
	await ctx.db.patch(entryId, { price: job.price });
	await ctx.db.insert('unlocks', { userId: job.userId, entryId, n: 1, paid: job.price });
	await releaseIfCheap(ctx, entryId, job.price, 1);
}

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
		return lines.map(({ _id, _creationTime, delta, kind, ref }) => ({ _id, _creationTime, delta, kind, ref }));
	}
});

/** The caller's generation history. */
export const history = query({
	args: {},
	handler: async (ctx) => {
		const userId = await getAuthUserId(ctx);
		if (!userId) return [];
		const jobs = await ctx.db.query('jobs').withIndex('by_user', (q) => q.eq('userId', userId)).order('desc').take(50);
		return jobs.map(({ _id, _creationTime, title, status, minutes, price, entryId }) => ({ _id, _creationTime, title, status, minutes, price, entryId }));
	}
});

/** Whether the caller can open an entry, and if not what unlocking it costs now. */
export const access = query({
	args: { entryId: v.id('entries') },
	handler: async (ctx, { entryId }) => {
		const entry = await ctx.db.get(entryId);
		if (!entry) return null;
		if (await canRead(ctx, entry)) return { canRead: true, price: null };
		const buyers = (await ctx.db.query('unlocks').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect()).length;
		return { canRead: false, price: shares(entry.price!, buyers + 1)[buyers] };
	}
});

/** What making a learnsub would cost, while the economy is on. */
export const quoteFor = query({
	args: { minutes: v.number(), transcribe: v.boolean() },
	handler: async (ctx, { minutes, transcribe }) => {
		const s = await getSettings(ctx.db);
		if (!s.economy) return null;
		const cost = quote(minutes, transcribe);
		return { cost, price: priceOf(cost, knobs(s).margin) };
	}
});

/** Buy access to a priced entry: pay the next share, and refund each earlier buyer down to their new share. */
export const unlock = mutation({
	args: { entryId: v.id('entries') },
	handler: async (ctx, { entryId }) => {
		const userId = await getAuthUserId(ctx);
		if (!userId) throw new ConvexError('Sign in to unlock a learnsub.');
		const entry = await ctx.db.get(entryId);
		if (!entry) throw new ConvexError('There is no such learnsub.');
		if (await canRead(ctx, entry)) return;
		const price = entry.price!;
		const buyers = await ctx.db.query('unlocks').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect();
		const n = buyers.length + 1, s = shares(price, n);
		if (!s.every(Number.isSafeInteger) || s[n - 1] < 0 || buyers.some((b, k) => s[k] > b.paid)) throw new Error('shares() broke its contract.');
		const ref = `entry:${entryId}`;
		await post(ctx, { userId, delta: -s[n - 1], kind: 'unlock', key: `unlock:${entryId}:${n}`, ref });
		await ctx.db.insert('unlocks', { userId, entryId, n, paid: s[n - 1] });
		for (const [k, b] of buyers.entries()) {
			if (b.paid === s[k]) continue;
			await post(ctx, { userId: b.userId, delta: b.paid - s[k], kind: 'unlock.refund', key: `unlock:${entryId}:${n}:refund:${b.n}`, ref });
			await ctx.db.patch(b._id, { paid: s[k] });
		}
		await releaseIfCheap(ctx, entryId, price, n);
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
		await post(ctx, { userId: user._id, delta: amount, kind: 'grant.console', key: `grant:${crypto.randomUUID()}` });
	}
});
