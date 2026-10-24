import { internalMutation, internalQuery, mutation, query } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v } from 'convex/values';
import type { Doc } from './_generated/dataModel';
import type { DatabaseReader, MutationCtx } from './_generated/server';
import { DEFAULT_ESTIMATOR } from './estimator';

const HOUR = 3_600_000;
// Push when spend over the last hour reaches one of these, at most once an hour per milestone.
export const MILESTONES = [0.2, 0.5, 1, 2, 5, 10];

const DEFAULTS = { lockAll: false, lockTranscribe: false, notifyOnUse: true, milestoneAt: [] };

/** The newest learnsub version the deployed pipeline writes: set PIPELINE_FORMAT_VERSION once it's deployed. */
export const pipelineFormatVersion = (): 1 | 2 | 3 => { const v = Number(process.env.PIPELINE_FORMAT_VERSION); return v === 2 || v === 3 ? v : 1; };

/** `given === secret` in time that depends only on the secret's length. */
export function sameSecret(given: string, secret: string) {
	let diff = given.length ^ secret.length;
	for (let i = 0; i < secret.length; i++) diff |= given.charCodeAt(i) ^ secret.charCodeAt(i); // past given's end NaN ^ c is c
	return diff === 0;
}

/** Until there are accounts, the console is whoever has the deployment's CONSOLE_KEY. Queries answer a wrong key with
 * null (the console asks for the key again), mutations throw. */
export const isConsoleKey = (key: string) => !!process.env.CONSOLE_KEY && sameSecret(key, process.env.CONSOLE_KEY);
const consoleOnly = (key: string) => { if (!isConsoleKey(key)) throw new ConvexError('Wrong console key.'); };

export async function getSettings(db: DatabaseReader): Promise<Omit<Doc<'settings'>, '_id' | '_creationTime'> & { _id?: Doc<'settings'>['_id'] }> {
	return (await db.query('settings').first()) ?? DEFAULTS;
}

/** The economy's knobs, with their defaults: the free pools (generations left, and how many signed-in ones each account
 * gets), the margin on paid generations, and the estimator. */
export const economyKnobs = (s: Awaited<ReturnType<typeof getSettings>>) => ({ freeAnon: s.freeAnon ?? 100, freeAccount: s.freeAccount ?? 400,
	freePerAccount: s.freePerAccount ?? 5, margin: s.margin ?? 0, estimator: s.estimator ?? DEFAULT_ESTIMATOR });

export async function patchSettings(ctx: MutationCtx, patch: Partial<Doc<'settings'>>) {
	const s = await ctx.db.query('settings').first();
	if (s) await ctx.db.patch(s._id, patch);
	else await ctx.db.insert('settings', { ...DEFAULTS, ...patch });
}

/** What /get needs to know before offering to make a learnsub. */
export const open = query({
	args: {},
	handler: async (ctx) => {
		const s = await getSettings(ctx.db);
		const paused = !!await ctx.db.query('releaseLocks').first();
		return { jobs: !s.lockAll && !paused, transcribe: !s.lockAll && !s.lockTranscribe && !paused,
			pipelineFormatVersion: pipelineFormatVersion() };
	}
});

/** The console's view of the switches, and the key browsers subscribe to pushes with. */
export const get = query({
	args: { key: v.string() },
	handler: async (ctx, { key }) => {
		if (!isConsoleKey(key)) return null;
		const { lockAll, lockTranscribe, notifyOnUse, spendCapUsd } = await getSettings(ctx.db);
		return { lockAll, lockTranscribe, notifyOnUse, spendCapUsd: spendCapUsd ?? null, milestones: MILESTONES, vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? null };
	}
});

export const set = mutation({
	args: {
		key: v.string(),
		lockAll: v.optional(v.boolean()),
		lockTranscribe: v.optional(v.boolean()),
		notifyOnUse: v.optional(v.boolean()),
		spendCapUsd: v.optional(v.union(v.number(), v.null())), // null: no cap
		freeAnon: v.optional(v.number()), freeAccount: v.optional(v.number()), freePerAccount: v.optional(v.number()),
		margin: v.optional(v.number())
	},
	handler: async (ctx, { key, spendCapUsd, ...patch }) => {
		consoleOnly(key);
		for (const n of [patch.freeAnon, patch.freeAccount, patch.freePerAccount])
			if (n !== undefined && !(Number.isSafeInteger(n) && n >= 0)) throw new ConvexError('Pool sizes are whole numbers, 0 or more.');
		if (patch.margin !== undefined && !(Number.isFinite(patch.margin) && patch.margin >= 0)) throw new ConvexError('The margin is a number, 0 or more.');
		if (spendCapUsd !== undefined && spendCapUsd !== null && !(Number.isFinite(spendCapUsd) && spendCapUsd > 0))
			throw new ConvexError('The spend cap is a positive number of dollars.');
		await patchSettings(ctx, { ...patch, ...(spendCapUsd !== undefined && { spendCapUsd: spendCapUsd ?? undefined }) });
	}
});

/** A push to every subscribed console browser. */
export async function notify(ctx: MutationCtx, msg: { title: string; body: string; url?: string; tag?: string }) {
	await ctx.scheduler.runAfter(0, internal.push.send, msg);
}

/** After spend is recorded: switch everything off at the spend cap, and push for the highest hourly milestone just
 * reached, unless it was pushed within the hour. */
export async function checkSpend(ctx: MutationCtx) {
	const now = Date.now();
	const rows = await ctx.db
		.query('spend')
		.withIndex('by_creation_time', (q) => q.gt('_creationTime', now - HOUR))
		.collect();
	const hour = rows.reduce((a, r) => a + r.usd, 0);
	const s = await getSettings(ctx.db);
	if (s.spendCapUsd !== undefined && hour >= s.spendCapUsd && !s.lockAll) {
		await patchSettings(ctx, { lockAll: true });
		await notify(ctx, {
			title: 'Spend cap reached: new jobs are switched off',
			body: `$${hour.toFixed(2)} over the last 60 minutes (cap $${s.spendCapUsd.toFixed(2)}). Running jobs finish; unlock in the console.`,
			url: '/console',
			tag: 'spend-cap'
		});
	}
	const recent = (usd: number) => s.milestoneAt.some((m) => m.usd === usd && now - m.at < HOUR);
	const reached = MILESTONES.filter((m) => hour >= m && !recent(m));
	if (!reached.length) return;
	const top = reached[reached.length - 1];
	await patchSettings(ctx, { milestoneAt: [...s.milestoneAt.filter((m) => !reached.includes(m.usd)), ...reached.map((usd) => ({ usd, at: now }))] });
	await notify(ctx, {
		title: `Spend passed $${top.toFixed(2)} in the last hour`,
		body: `$${hour.toFixed(2)} over the last 60 minutes.`,
		url: '/console',
		tag: 'spend'
	});
}

export const subscribe = mutation({
	args: { key: v.string(), endpoint: v.string(), p256dh: v.string(), auth: v.string() },
	handler: async (ctx, { key, ...sub }) => {
		consoleOnly(key);
		const old = await ctx.db.query('pushSubs').withIndex('by_endpoint', (q) => q.eq('endpoint', sub.endpoint)).first();
		if (old) await ctx.db.patch(old._id, sub);
		else await ctx.db.insert('pushSubs', sub);
	}
});

export const unsubscribe = mutation({
	args: { key: v.string(), endpoint: v.string() },
	handler: async (ctx, { key, endpoint }) => {
		consoleOnly(key);
		const old = await ctx.db.query('pushSubs').withIndex('by_endpoint', (q) => q.eq('endpoint', endpoint)).first();
		if (old) await ctx.db.delete(old._id);
	}
});

export const test = mutation({
	args: { key: v.string() },
	handler: async (ctx, { key }) => {
		consoleOnly(key);
		await notify(ctx, { title: 'learnsubs test', body: 'Notifications reach this browser.', url: '/console' });
	}
});

export const _subs = internalQuery({ args: {}, handler: (ctx) => ctx.db.query('pushSubs').collect() });

export const _dropSub = internalMutation({
	args: { endpoint: v.string() },
	handler: async (ctx, { endpoint }) => {
		const old = await ctx.db.query('pushSubs').withIndex('by_endpoint', (q) => q.eq('endpoint', endpoint)).first();
		if (old) await ctx.db.delete(old._id);
	}
});
