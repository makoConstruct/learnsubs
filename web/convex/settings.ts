import { internalMutation, internalQuery, mutation, query } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import type { Doc } from './_generated/dataModel';
import type { DatabaseReader, MutationCtx } from './_generated/server';

const HOUR = 3_600_000;
// Push when spend over the last hour reaches one of these, at most once an hour per milestone.
export const MILESTONES = [0.2, 0.5, 1, 2, 5, 10];

const DEFAULTS = { lockAll: false, lockTranscribe: false, notifyOnUse: true, milestoneAt: [] };

/** The newest learnsub version the deployed pipeline writes: set PIPELINE_FORMAT_VERSION once it's deployed. */
export const pipelineFormatVersion = (): 1 | 2 | 3 => { const v = Number(process.env.PIPELINE_FORMAT_VERSION); return v === 2 || v === 3 ? v : 1; };

/** Until there are accounts, the console is whoever has the deployment's CONSOLE_KEY. */
export const isConsoleKey = (key: string) => !!process.env.CONSOLE_KEY && key === process.env.CONSOLE_KEY;

export async function getSettings(db: DatabaseReader): Promise<Omit<Doc<'settings'>, '_id' | '_creationTime'> & { _id?: Doc<'settings'>['_id'] }> {
	return (await db.query('settings').first()) ?? DEFAULTS;
}

async function patchSettings(ctx: MutationCtx, patch: Partial<Doc<'settings'>>) {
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
		const { lockAll, lockTranscribe, notifyOnUse } = await getSettings(ctx.db);
		return { lockAll, lockTranscribe, notifyOnUse, milestones: MILESTONES, vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? null };
	}
});

export const set = mutation({
	args: {
		key: v.string(),
		lockAll: v.optional(v.boolean()),
		lockTranscribe: v.optional(v.boolean()),
		notifyOnUse: v.optional(v.boolean())
	},
	handler: async (ctx, { key, ...patch }) => {
		if (!isConsoleKey(key)) throw new Error('wrong console key');
		await patchSettings(ctx, patch);
	}
});

/** A push to every subscribed console browser. */
export async function notify(ctx: MutationCtx, msg: { title: string; body: string; url?: string; tag?: string }) {
	await ctx.scheduler.runAfter(0, internal.push.send, msg);
}

/** After spend is recorded: push for the highest hourly milestone just reached, unless it was pushed within the hour. */
export async function checkSpend(ctx: MutationCtx) {
	const now = Date.now();
	const rows = await ctx.db
		.query('spend')
		.withIndex('by_creation_time', (q) => q.gt('_creationTime', now - HOUR))
		.collect();
	const hour = rows.reduce((a, r) => a + r.usd, 0);
	const s = await getSettings(ctx.db);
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
		if (!isConsoleKey(key)) throw new Error('wrong console key');
		const old = await ctx.db.query('pushSubs').withIndex('by_endpoint', (q) => q.eq('endpoint', sub.endpoint)).first();
		if (old) await ctx.db.patch(old._id, sub);
		else await ctx.db.insert('pushSubs', sub);
	}
});

export const unsubscribe = mutation({
	args: { key: v.string(), endpoint: v.string() },
	handler: async (ctx, { key, endpoint }) => {
		if (!isConsoleKey(key)) throw new Error('wrong console key');
		const old = await ctx.db.query('pushSubs').withIndex('by_endpoint', (q) => q.eq('endpoint', endpoint)).first();
		if (old) await ctx.db.delete(old._id);
	}
});

export const test = mutation({
	args: { key: v.string() },
	handler: async (ctx, { key }) => {
		if (!isConsoleKey(key)) throw new Error('wrong console key');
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
