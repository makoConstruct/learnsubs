import { internalMutation, internalQuery, query } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v } from 'convex/values';
import type { Doc } from './_generated/dataModel';
import type { DatabaseReader, MutationCtx } from './_generated/server';
import { DEFAULT_ESTIMATOR } from './estimator';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';

const HOUR = 3_600_000, MINUTE = 60_000;
// Push when spend over the last hour reaches one of these, at most once an hour per milestone.
export const MILESTONES = [0.2, 0.5, 1, 2, 5, 10];
// The cap on an hour's spend where the console has set none (settings.spendCapUsd): there is always one. Four jobs run
// at a time (learnsubs/serve.py MAX_JOBS) and an episode with two translations costs about $0.40, so an ordinary busy
// hour is a few dollars.
export const DEFAULT_SPEND_CAP_USD = 20;

const DEFAULTS = { lockAll: false, lockTranscribe: false, notifyOnUse: true, milestoneAt: [] };

/** The learnsub version the deployed pipeline writes: LAYERS_VERSION once PIPELINE_FORMAT_VERSION says it's deployed,
 * else 0, which no job can be made in. */
export const pipelineFormatVersion = (): number => Number(process.env.PIPELINE_FORMAT_VERSION) === LAYERS_VERSION ? LAYERS_VERSION : 0;

/** `given === secret` in time that depends only on the secret's length. */
export function sameSecret(given: string, secret: string) {
	let diff = given.length ^ secret.length;
	for (let i = 0; i < secret.length; i++) diff |= given.charCodeAt(i) ^ secret.charCodeAt(i); // past given's end NaN ^ c is c
	return diff === 0;
}

export async function getSettings(db: DatabaseReader): Promise<Omit<Doc<'settings'>, '_id' | '_creationTime'> & { _id?: Doc<'settings'>['_id'] }> {
	return (await db.query('settings').first()) ?? DEFAULTS;
}

/** The economy's knobs, with their defaults: how many free generations anyone gets a day, how many signed-in ones each
 * account gets, the margin on paid generations, and the estimator. */
export const economyKnobs = (s: Awaited<ReturnType<typeof getSettings>>) => ({
	dailyAllowance: s.dailyAllowance ?? 20, freePerAccount: s.freePerAccount ?? 5, margin: s.margin ?? 0, estimator: s.estimator ?? DEFAULT_ESTIMATOR });

/** The free pools: generations left for anyone, and for signed-in accounts, and how many of today's allowance are used.
 * `counters` rows rather than settings, so a start taking a slot doesn't change what every visitor's /get reads of the
 * settings, or conflict with every job mutation that reads them. */
const POOLS = { freeAnon: 100, freeAccount: 400, freeDailyUsed: 0 };
type Pool = keyof typeof POOLS;
const poolRow = (db: DatabaseReader, name: Pool) => db.query('counters').withIndex('by_name', (q) => q.eq('name', name)).unique();
/** What's left of each: `freeDaily` is today's allowance less what's used. */
export async function freePools(db: DatabaseReader) {
	const [anon, account, used, s] = await Promise.all([poolRow(db, 'freeAnon'), poolRow(db, 'freeAccount'), poolRow(db, 'freeDailyUsed'), getSettings(db)]);
	return { freeDaily: Math.max(0, economyKnobs(s).dailyAllowance - (used?.value ?? 0)), freeAnon: anon?.value ?? POOLS.freeAnon, freeAccount: account?.value ?? POOLS.freeAccount };
}
export async function setPool(ctx: MutationCtx, name: Pool, value: (old: number) => number) {
	const row = await poolRow(ctx.db, name);
	if (row) await ctx.db.patch(row._id, { value: value(row.value) });
	else await ctx.db.insert('counters', { name, value: value(POOLS[name]) });
}
/** Take `n` slots from the pool that pays for a free job, or with a negative `n` give them back. A job that started
 * before the day's reset gives its slot to the new day, up to the allowance. */
export async function takeFree(ctx: MutationCtx, free: 'daily' | 'anon' | 'account', n: 1 | -1) {
	if (free === 'daily') await setPool(ctx, 'freeDailyUsed', (used) => Math.max(0, used + n));
	else await setPool(ctx, free === 'anon' ? 'freeAnon' : 'freeAccount', (left) => left - n);
}

/** The date in New Zealand: the daily allowance's day. */
export const nzDay = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(at);

/** Hourly (New Zealand's midnight is 11:00 or 12:00 UTC by the season): a new day there restores the allowance. */
export const resetDaily = internalMutation({
	args: {},
	handler: async (ctx) => {
		const day = nzDay(Date.now());
		if ((await getSettings(ctx.db)).freeDailyDay === day) return;
		await patchSettings(ctx, { freeDailyDay: day });
		await setPool(ctx, 'freeDailyUsed', () => 0);
	}
});

export async function patchSettings(ctx: MutationCtx, patch: Partial<Doc<'settings'>>) {
	const s = await ctx.db.query('settings').first();
	if (s) await ctx.db.patch(s._id, patch);
	else await ctx.db.insert('settings', { ...DEFAULTS, ...patch });
}

/** What /get needs to know before offering to make a learnsub. `upgrading`: jobs are held for a release, not switched off. */
export const open = query({
	args: {},
	handler: async (ctx) => {
		const s = await getSettings(ctx.db);
		const paused = !!await ctx.db.query('releaseLocks').first();
		return { jobs: !s.lockAll && !paused, transcribe: !s.lockAll && !s.lockTranscribe && !paused, upgrading: paused,
			pipelineFormatVersion: pipelineFormatVersion() };
	}
});

/** The console's view of the switches, and the key browsers subscribe to pushes with. */
export const get = internalQuery({
	args: {},
	handler: async (ctx) => {
		const { lockAll, lockTranscribe, notifyOnUse, notifyOnReport, spendCapUsd } = await getSettings(ctx.db);
		return { lockAll, lockTranscribe, notifyOnUse, notifyOnReport: notifyOnReport ?? true, spendCapUsd: spendCapUsd ?? null, defaultSpendCapUsd: DEFAULT_SPEND_CAP_USD, milestones: MILESTONES, vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? null };
	}
});

export const set = internalMutation({
	args: {
		lockAll: v.optional(v.boolean()),
		lockTranscribe: v.optional(v.boolean()),
		notifyOnUse: v.optional(v.boolean()),
		notifyOnReport: v.optional(v.boolean()),
		spendCapUsd: v.optional(v.union(v.number(), v.null())), // null: the default (DEFAULT_SPEND_CAP_USD)
		freeAnon: v.optional(v.number()), freeAccount: v.optional(v.number()), freePerAccount: v.optional(v.number()), dailyAllowance: v.optional(v.number()),
		margin: v.optional(v.number())
	},
	handler: async (ctx, { spendCapUsd, freeAnon, freeAccount, ...patch }) => {
		for (const n of [freeAnon, freeAccount, patch.freePerAccount, patch.dailyAllowance])
			if (n !== undefined && !(Number.isSafeInteger(n) && n >= 0)) throw new ConvexError('Pool sizes are whole numbers, 0 or more.');
		if (patch.margin !== undefined && !(Number.isFinite(patch.margin) && patch.margin >= 0)) throw new ConvexError('The margin is a number, 0 or more.');
		if (spendCapUsd !== undefined && spendCapUsd !== null && !(Number.isFinite(spendCapUsd) && spendCapUsd > 0))
			throw new ConvexError('The spend cap is a positive number of dollars.');
		if (freeAnon !== undefined) await setPool(ctx, 'freeAnon', () => freeAnon);
		if (freeAccount !== undefined) await setPool(ctx, 'freeAccount', () => freeAccount);
		await patchSettings(ctx, { ...patch, ...(spendCapUsd !== undefined && { spendCapUsd: spendCapUsd ?? undefined }) });
	}
});

/** A push to every subscribed console browser. */
export async function notify(ctx: MutationCtx, msg: { title: string; body: string; url?: string; tag?: string }) {
	await ctx.scheduler.runAfter(0, internal.push.send, msg);
}

/** After `usd` of spend is recorded: add it to this minute's total, then switch everything off at the spend cap, and
 * push for the highest hourly milestone just reached, unless it was pushed within the hour. The hour is the last 60
 * whole minutes and this one. */
export async function checkSpend(ctx: MutationCtx, usd: number) {
	const now = Date.now(), minute = Math.floor(now / MINUTE);
	const current = await ctx.db.query('spendMinutes').withIndex('by_minute', (q) => q.eq('minute', minute)).unique();
	if (current) await ctx.db.patch(current._id, { usd: current.usd + usd });
	else {
		await ctx.db.insert('spendMinutes', { minute, usd });
		for (const old of await ctx.db.query('spendMinutes').withIndex('by_minute', (q) => q.lt('minute', minute - 60)).take(20)) await ctx.db.delete(old._id);
	}
	const minutes = await ctx.db.query('spendMinutes').withIndex('by_minute', (q) => q.gte('minute', minute - 60)).collect();
	const hour = minutes.reduce((a, r) => a + r.usd, 0);
	const s = await getSettings(ctx.db);
	const cap = s.spendCapUsd ?? DEFAULT_SPEND_CAP_USD;
	if (hour >= cap && !s.lockAll) {
		await patchSettings(ctx, { lockAll: true });
		await notify(ctx, {
			title: 'Spend cap reached: new jobs are switched off',
			body: `$${hour.toFixed(2)} over the last 60 minutes (cap $${cap.toFixed(2)}). Running jobs finish; unlock in the console.`,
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

export const subscribe = internalMutation({
	args: { endpoint: v.string(), p256dh: v.string(), auth: v.string() },
	handler: async (ctx, sub) => {
		const old = await ctx.db.query('pushSubs').withIndex('by_endpoint', (q) => q.eq('endpoint', sub.endpoint)).first();
		if (old) await ctx.db.patch(old._id, sub);
		else await ctx.db.insert('pushSubs', sub);
	}
});

export const unsubscribe = internalMutation({
	args: { endpoint: v.string() },
	handler: async (ctx, { endpoint }) => {
		const old = await ctx.db.query('pushSubs').withIndex('by_endpoint', (q) => q.eq('endpoint', endpoint)).first();
		if (old) await ctx.db.delete(old._id);
	}
});

export const test = internalMutation({
	args: {},
	handler: async (ctx) => {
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
