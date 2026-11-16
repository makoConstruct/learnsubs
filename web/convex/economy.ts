import { getAuthUserId } from '@convex-dev/auth/server';
import { ConvexError, v, type Infer } from 'convex/values';
import { internalMutation, internalQuery, mutation, query } from './_generated/server';
import type { MutationCtx, QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { economyKnobs, freePools, getSettings, patchSettings, takeFree } from './settings';
import { KINDS, fit, predict, predicted, range, type Estimator, type Kind, type Q, type Row } from './estimator';
import { fault, userError } from './errors';
import { normal } from './auth';
import { monthNow, room, spending, supportOf } from './supports';
import { lang, type jobKind } from './schema';
import { hasLlmAids, transcriberOf } from '../src/lib/languages';
import { AUTO_TOPUP, MIN_TOPUP, TOPUP_LIMIT, cardFee, upToCent, usd } from '../src/lib/money';
import { titlesIn, type LocalizedText } from '../src/lib/library/metadata';

// Accounts' money: a pre-economic placeholder (CLAUDE.md). Best effort; rows may be wiped between rounds. Every amount
// is integer µUSD ($1 = 1,000,000).

type JobKind = Infer<typeof jobKind>;
type Line = { userId: Id<'users'>; delta: number; kind: 'grant' | 'job' | 'gift' | 'card'; key: string; jobId?: Id<'jobs'>; email?: string };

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

/** What a job is estimated on. Without counted source text (transcribing, or adding to an entry without the source's text
 * counted) its characters are guessed from its minutes, at `cpm`. An addition is only a translation of the entry's source,
 * which is already timed: a gloss, or with subtitles supplied (hasTrSubs) only their pairing and influences. */
export function jobQ(a: { lang: string; minutes: number; srcChars?: number; trChars?: number; hasSrcSubs: boolean; hasTrSubs: boolean; addition: boolean },
	cpm: number): Q {
	const counted = a.srcChars !== undefined && (a.addition ? a.srcChars > 0 : a.hasSrcSubs);
	return {
		minutes: a.minutes, ...(!a.hasSrcSubs && !a.addition && { transcriber: transcriberOf(a.lang) }),
		srcChars: counted ? a.srcChars! : Math.round(a.minutes * cpm), srcGuessed: !counted,
		trChars: a.hasTrSubs ? a.trChars ?? 0 : 0,
		align: a.hasSrcSubs && !a.addition, aids: hasLlmAids(a.lang) && !a.addition,
		translations: a.addition ? 1 : (a.hasTrSubs ? 1 : 0) + 1, // + the gloss
		...(a.addition && a.hasTrSubs && { noGloss: true })
	};
}

// Dialogue past this, on either side (code points), gets no free slot: such a job goes by what it would cost, like any
// paid one. Far above a six-hour film's (a talky two hours is under 40,000).
export const FREE_MAX_CHARS = 200_000;
const tooLongForFree = (q: Q) => (!q.srcGuessed && q.srcChars > FREE_MAX_CHARS) || q.trChars > FREE_MAX_CHARS;
// Nor does a job predicted to cost more than this (the estimator's prediction, before margin), whatever makes it dear:
// dialogue guessed from a long film's minutes counts here, which the characters above never did. A talky two-hour film
// with two translations is predicted at about $3.30 and a 24-minute episode at $0.50; until 2026-11-10 only the
// characters were looked at, and a job at their limit with two translations was predicted at $16. What a free job can
// really spend is held by the pipeline too (learnsubs/job.py FREE_MAX_QUESTIONS, for each translation).
export const FREE_MAX_USD = 5;
/** Whether a job estimated on `q` gets no free slot, and goes by what it would cost. */
const notFree = (q: Q, e: Estimator) => tooLongForFree(q) || predicted(q, e) > FREE_MAX_USD * 1e6;

// `support`: a supporter pays (supports.ts), and `available` is the least of their credit and the support's room. `usedUp`:
// the caller is supported, but this would pass the month's limit, so it's theirs to pay.
type Decision = { free: 'daily' | 'anon' } | { free: 'account'; left: number }
	| { paid: true; available: number; support?: Doc<'supports'>; usedUp?: true }
	| { refuse: 'signIn'; account: number } | { refuse: 'credit'; available: number; usedUp?: true };

/** Who pays for a generation whose estimate tops out at `high`: the day's allowance, then the anonymous pool, then the signed-in one (up to
 * freePerAccount of the caller's generations, less those that failed having spent nothing), then the caller's supporter, if their credit and this
 * month's limit cover this high, then the caller, if their balance covers this high and
 * those of their other paid jobs still running. A signed-in caller who hasn't chosen spendFree pays first when their
 * credit or their supporter's covers it, leaving the free pools for those who can't. `available` is the balance less those highs; a signed-out caller is told
 * how many free generations an account would get (`account`). `paidOnly` skips the free ones. Writes nothing, and reads no jobs (the user's freeUsed and
 * held), so a running job's progress doesn't make an open offer run again. */
export async function decide(ctx: QueryCtx, userId: Id<'users'> | null, high: number, paidOnly = false): Promise<Decision> {
	const k = { ...economyKnobs(await getSettings(ctx.db)), ...await freePools(ctx.db) };
	const user = userId && await ctx.db.get(userId);
	if (user && !paidOnly && !user.spendFree) {
		const paid = await paying(ctx, user, high);
		if ('paid' in paid) return paid;
	}
	if (!paidOnly && k.freeDaily > 0) return { free: 'daily' };
	if (!paidOnly && k.freeAnon > 0) return { free: 'anon' };
	if (!userId) return { refuse: 'signIn', account: paidOnly ? 0 : Math.max(0, Math.min(k.freeAccount, k.freePerAccount)) };
	const used = user?.freeUsed ?? 0;
	if (!paidOnly && k.freeAccount > 0 && used < k.freePerAccount) return { free: 'account', left: Math.min(k.freeAccount, k.freePerAccount - used) };
	return paying(ctx, user || null, high);
}

/** decide's paid half: the supporter, then the caller. */
async function paying(ctx: QueryCtx, user: Doc<'users'> | null, high: number): Promise<Decision> {
	const support = user && await supportOf(ctx, user), supporter = support && await ctx.db.get(support.supporterId);
	if (support && supporter) {
		const theirs = Math.min((supporter.balance ?? 0) - (supporter.held ?? 0), room(support));
		if (theirs >= high) return { paid: true, available: theirs, support };
	}
	const available = (user?.balance ?? 0) - (user?.held ?? 0), usedUp = !!support && room(support) < high && { usedUp: true as const };
	return available >= high ? { paid: true, available, ...usedUp } : { refuse: 'credit', available, ...usedUp };
}

/** What the caller's card payments may still come to this month, fee included (Infinity with no limit). */
export function cardRoom(user: Doc<'users'>) {
	const limit = user.topUpLimit === undefined ? TOPUP_LIMIT : user.topUpLimit;
	return limit === null ? Infinity : limit - (user.cardMonth?.month === monthNow() ? user.cardMonth.paid : 0);
}

/** How a generation whose estimate tops out at `high`, which `available` doesn't cover, could be paid by card (stripe.ts):
 * `need`, the least top-up that covers it (MIN_TOPUP at least), and `auto`, what is topped up when it starts: AUTO_TOPUP or
 * `need`, whichever is more, cut down to what the month's limit leaves, if the account has a saved card and tops up
 * automatically. `pastLimit`: it would, but even `need` would take its card payments past the limit, so it's theirs to choose. */
export function topUpOf(user: Doc<'users'>, high: number, available: number): { need: number; auto?: number; pastLimit?: true } {
	const need = Math.max(MIN_TOPUP, upToCent(high - available));
	if (!user.card || user.autoTopUp === false) return { need };
	const room = cardRoom(user), gross = (a: number) => a + cardFee(a);
	const want = Math.max(AUTO_TOPUP, need);
	if (gross(want) <= room) return { need, auto: want };
	let most = Math.floor((room - 200_000) / 1.055 / 10_000) * 10_000;
	while (most > 0 && gross(most) > room) most -= 10_000;
	return most >= need ? { need, auto: most } : { need, pastLimit: true };
}

/** Admit a generation estimated on `q` as it starts, taking a slot from the pool that pays for it, or refuse it with the
 * user's error. `upTo` is the high (µUSD) the user was shown and accepted, 0 for a free offer: a paid generation whose
 * high is now above it is refused (make.costChanged), never charged less. Without it (older clients), any high goes.
 * Returns the job's patch: its estimate, and who pays. */
export async function admit(ctx: MutationCtx, q: Q, upTo?: number): Promise<Partial<Doc<'jobs'>>> {
	const k = economyKnobs(await getSettings(ctx.db)), userId = await getAuthUserId(ctx);
	const estimate = range(q, k.estimator, k.margin), d = await decide(ctx, userId, estimate.high, notFree(q, k.estimator));
	if ('refuse' in d) throw d.refuse === 'signIn' ? userError('make.signIn') : userError('make.noCredit', { amount: usd(estimate.high) });
	if ('paid' in d && upTo !== undefined && !(estimate.high <= upTo)) throw userError('make.costChanged');
	if ('free' in d) await takeFree(ctx, d.free, 1);
	const user = userId && await ctx.db.get(userId);
	if (user && 'free' in d && d.free === 'account') await ctx.db.patch(user._id, { freeUsed: (user.freeUsed ?? 0) + 1 });
	const payer = 'paid' in d && (d.support ? await ctx.db.get(d.support.supporterId) : user);
	if (payer) await ctx.db.patch(payer._id, { held: (payer.held ?? 0) + estimate.high });
	if ('paid' in d && d.support) await ctx.db.patch(d.support._id, { held: d.support.held + estimate.high });
	return { q, estimate, ...(userId && { userId }), ...('free' in d ? { free: d.free } : { margin: k.margin }),
		...('paid' in d && d.support && { payer: d.support.supporterId, supportId: d.support._id }) };
}

/** A job's spend so far, in whole µUSD: by kind (every estimated kind, 0 where none) and in total, which counts every
 * spend row, of any kind, so a kind the estimator doesn't know yet is still charged. */
export async function costsOf(ctx: QueryCtx, jobId: Id<'jobs'>): Promise<{ costs: Record<Kind, number>; cost: number }> {
	const dollars = Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<Kind, number>;
	let other = 0;
	for (const row of await ctx.db.query('spend').withIndex('by_job', (q) => q.eq('jobId', jobId)).collect())
		if (Object.hasOwn(dollars, row.kind)) dollars[row.kind as Kind] += row.usd;
		else other += row.usd;
	const costs = Object.fromEntries(KINDS.map((k) => [k, Math.round(dollars[k] * 1e6)])) as Record<Kind, number>;
	return { costs, cost: KINDS.reduce((s, k) => s + costs[k], 0) + Math.round(other * 1e6) };
}

/** A job's end (jobs.ts finish), done or failed alike: failing isn't a way to have work done free. Record what it cost,
 * give a free job's slot back to its pool (and its user) only if it failed having spent nothing, release a paid one's
 * held high from whoever pays (its payer, else its user, and its support), and debit a paid one cost × (1 + margin),
 * capped at its estimate's high, once (a failed one only if that's above 0). Returns the job's patch. */
export async function settle(ctx: MutationCtx, job: Doc<'jobs'>, status: 'done' | 'failed'): Promise<Partial<Doc<'jobs'>>> {
	const { costs, cost } = await costsOf(ctx, job._id);
	const unspent = status === 'failed' && cost === 0;
	if (unspent && job.free) await takeFree(ctx, job.free, -1);
	// A wiped account has nothing to adjust or debit; throwing here would roll back the report batch's spend rows.
	const user = job.userId && await ctx.db.get(job.userId);
	if (user && unspent && job.free === 'account') await ctx.db.patch(user._id, { freeUsed: Math.max(0, (user.freeUsed ?? 0) - 1) });
	if (job.margin === undefined || !job.estimate) return { costs, cost };
	const high = job.estimate.high, payerId = job.payer ?? job.userId, payer = payerId && await ctx.db.get(payerId);
	const charged = Math.min(Math.round(cost * (1 + job.margin)), high);
	const support = job.supportId && await ctx.db.get(job.supportId);
	if (support) await ctx.db.patch(support._id, { held: Math.max(0, support.held - high), ...spending(support, charged) });
	if (!payer) return { costs, cost };
	await ctx.db.patch(payer._id, { held: Math.max(0, (payer.held ?? 0) - high) });
	if (unspent) return { costs, cost };
	// A debit past the balance is still owed: only concurrent starts can get there (decide checks the rest).
	await post(ctx, { userId: payer._id, delta: 0 - charged, kind: 'job', key: `job:${job._id}`, jobId: job._id }, { allowNegative: true });
	return { costs, cost, charged };
}

export const me = query({
	args: {},
	handler: async (ctx) => {
		const userId = await getAuthUserId(ctx);
		const user = userId && (await ctx.db.get(userId));
		// available: what can be spent or given, the balance less the highs of their paid jobs still running.
		// card: the one saved for top-ups (stripe.ts); cards: whether this deployment takes card payments at all.
		return user ? { email: user.email ?? '', balance: user.balance ?? 0, available: (user.balance ?? 0) - (user.held ?? 0), spendFree: !!user.spendFree,
			cards: !!process.env.STRIPE_KEY, ...(user.card && { card: user.card.last4 }), autoTopUp: user.autoTopUp !== false,
			topUpLimit: user.topUpLimit === undefined ? TOPUP_LIMIT : user.topUpLimit } : null;
	}
});

/** The caller's top-up settings: whether a job their credit doesn't cover tops up from their card, and the most their
 * card payments may come to in a month (µUSD, null for none). */
export const setTopUp = mutation({
	args: { auto: v.optional(v.boolean()), limit: v.optional(v.union(v.number(), v.null())) },
	handler: async (ctx, { auto, limit }) => {
		const userId = await getAuthUserId(ctx);
		if (!userId) throw fault('topUp.signedOut');
		if (limit !== undefined && limit !== null && (!Number.isSafeInteger(limit) || limit < 0)) throw fault('topUp.limit');
		await ctx.db.patch(userId, { ...(auto !== undefined && { autoTopUp: auto ? undefined : false }), ...(limit !== undefined && { topUpLimit: limit }) });
	}
});

/** Whether the caller's generations may come from the free pools while credit could pay (decide). */
export const setSpendFree = mutation({
	args: { on: v.boolean() },
	handler: async (ctx, { on }) => {
		const userId = await getAuthUserId(ctx);
		if (userId) await ctx.db.patch(userId, { spendFree: on || undefined });
	}
});

/** What /get says making a learnsub with these selections would cost, decided as start would decide it, or with
 * `addition` what /watch says adding a translation to a source would, decided as addTranslation or, for subtitles, start
 * would. Before the subtitles
 * are read their characters are 0, and guessed from minutes; an addition's source characters are counted from its opened
 * text. A signed-out visitor refused for signing in is told how many generations an account would make free (`account`,
 * 0 when none). */
export const offer = query({
	args: { lang, minutes: v.number(), srcChars: v.number(), trChars: v.number(), hasSrcSubs: v.boolean(), hasTrSubs: v.boolean(), addition: v.optional(v.boolean()) },
	handler: async (ctx, a) => {
		const k = economyKnobs(await getSettings(ctx.db)), pools = await freePools(ctx.db);
		const counted = (a.hasSrcSubs || !!a.addition) && a.srcChars > 0;
		const q = jobQ({ ...a, srcChars: counted ? a.srcChars : undefined, addition: a.addition ?? false }, k.estimator.cpm);
		const { low, high } = range(q, k.estimator, k.margin);
		const userId = await getAuthUserId(ctx), d = await decide(ctx, userId, high, notFree(q, k.estimator));
		// The day's allowance and the anonymous pool show as one number.
		if ('free' in d) return d.free === 'account' ? { kind: 'account' as const, left: d.left } : { kind: 'anon' as const, left: pools.freeDaily + pools.freeAnon };
		// The balance shown is what's available: the balance less the highs of the caller's paid jobs still running.
		// usedUp: a supporter's limit for the month is reached, so the caller pays.
		if ('paid' in d) return { kind: 'paid' as const, low, high, balance: d.available, ...(d.usedUp && { usedUp: true as const }) };
		if (d.refuse === 'signIn') return { kind: 'signIn' as const, account: d.account };
		// Not enough credit: topped up from their card when it starts (`amount`, plus `fee`), or they can top up first,
		// at least `need`; `pastLimit`, even that would pass the month's limit for card payments.
		const user = (await ctx.db.get(userId!))!, top = topUpOf(user, high, d.available), usedUp = d.usedUp && { usedUp: true as const };
		if (top.auto) return { kind: 'topUp' as const, low, high, balance: d.available, amount: top.auto, fee: cardFee(top.auto), ...usedUp };
		return { kind: 'credit' as const, high, balance: d.available, need: top.need, ...(top.pastLimit && { pastLimit: true as const }), ...usedUp };
	}
});

/** What a job makes (schema.ts jobKind). Every job is made with one: a job without is from before, unlabelled. */
export function kindOf(job: Pick<Doc<'jobs'>, '_id' | 'kind'>): JobKind {
	if (job.kind === undefined) throw new Error(`job ${job._id} has no kind`);
	return job.kind;
}
/** Whether a job adds a translation to a source. */
export const isAddition = (job: Pick<Doc<'jobs'>, '_id' | 'kind'>) => kindOf(job) === 'gloss' || kindOf(job) === 'subtitles';
/** Whether a job adds subtitles it uploaded to a source, rather than a gloss. */
export const addsSubtitles = (job: Pick<Doc<'jobs'>, '_id' | 'kind'>) => kindOf(job) === 'subtitles';

const jobTitles = (job: Doc<'jobs'>, display?: string): { titles?: LocalizedText[] } => (job.media ? { titles: titlesIn(job.media.titles, display ?? 'en') } : {});

/** The language of the gloss a job added to an entry, which /you names it by. */
const glossTarget = (job: Doc<'jobs'>): { target?: string } => isAddition(job) && !addsSubtitles(job) && job.target !== undefined ? { target: job.target } : {};

/** The caller's ledger, newest first; a job's line names its film, and a gloss added to an entry its language. */
export const statement = query({
	args: { display: v.optional(v.string()) },
	handler: async (ctx, { display }) => {
		const userId = await getAuthUserId(ctx);
		if (!userId) return [];
		const lines = await ctx.db.query('ledger').withIndex('by_user', (q) => q.eq('userId', userId)).order('desc').take(50);
		return Promise.all(lines.map(async ({ _id, _creationTime, delta, kind, jobId, email }) => {
			const job = jobId && await ctx.db.get(jobId);
			return { _id, _creationTime, delta, kind, jobId, ...(email !== undefined && { email }), ...(job && { title: job.title, ...jobTitles(job, display), ...glossTarget(job) }) };
		}));
	}
});

/** The caller's last 50 generations, for /you. */
export const history = query({
	args: { display: v.optional(v.string()) },
	handler: async (ctx, { display }) => {
		const userId = await getAuthUserId(ctx);
		if (!userId) return [];
		const jobs = await ctx.db.query('jobs').withIndex('by_user', (q) => q.eq('userId', userId)).order('desc').take(50);
		return Promise.all(jobs.map(async (job) => {
			const { _id, _creationTime, title, status, estimate, charged, free } = job;
			// The learnsub a finished job made or added to, if it's still in the archive.
			const entryNo = status === 'done' && job.entryId ? (await ctx.db.get(job.entryId))?.no : undefined;
			return { _id, _creationTime, title, ...jobTitles(job, display), ...glossTarget(job), status, estimate, charged, free: !!free, entryNo };
		}));
	}
});

/** Give `amount` µUSD of the caller's credit to the account with `email`. Only what's available goes: the balance less
 * the highs of the caller's paid jobs still running. `key`, made by the page for each gift, makes a resend a no-op. */
export const gift = mutation({
	args: { email: v.string(), amount: v.number(), key: v.string() },
	handler: async (ctx, a) => {
		const userId = await getAuthUserId(ctx), me = userId && await ctx.db.get(userId);
		if (!me) throw fault('gift.signedOut');
		if (!Number.isSafeInteger(a.amount) || a.amount <= 0) throw fault('gift.amount');
		if (!/^[\w-]{8,64}$/.test(a.key)) throw fault('gift.key');
		const email = normal(a.email);
		const them = await ctx.db.query('users').withIndex('email', (q) => q.eq('email', email)).first();
		if (!them) throw userError('site.noAccount');
		if (them._id === me._id) throw fault('gift.self');
		const key = `gift:${me._id}:${a.key}`;
		if (await ctx.db.query('ledger').withIndex('by_key', (q) => q.eq('key', `${key}:from`)).first()) return;
		if ((me.balance ?? 0) - (me.held ?? 0) < a.amount) throw fault('gift.tooMuch');
		await post(ctx, { userId: me._id, delta: -a.amount, kind: 'gift', key: `${key}:from`, email });
		await post(ctx, { userId: them._id, delta: a.amount, kind: 'gift', key: `${key}:to`, email: me.email ?? '' });
	}
});

/** Credit (or debit) an account from the console. */
export const grant = internalMutation({
	args: { email: v.string(), amount: v.number() },
	handler: async (ctx, { email, amount }) => {
		if (!Number.isSafeInteger(amount) || amount === 0) throw new ConvexError('Grant a whole, non-zero number of µUSD.');
		const user = await ctx.db.query('users').withIndex('email', (q) => q.eq('email', email.trim().toLowerCase())).first();
		if (!user) throw new ConvexError('No account has that email.');
		await post(ctx, { userId: user._id, delta: amount, kind: 'grant', key: `grant:${crypto.randomUUID()}` });
	}
});

// Jobs from before this counted their subtitles' files, ASS headers and tags included, and guessed at cpm 600: not fitted.
const COUNTED_DIALOGUE_SINCE = Date.UTC(2026, 9, 30, 11);

/** Fit the estimator to the last 200 done jobs that recorded a q and costs (of the newest 400), keeping the current rates
 * where there is no data. Leaves it alone below 20 such jobs. */
async function refitEstimator(ctx: MutationCtx) {
	const done = await ctx.db.query('jobs').withIndex('by_status', (q) => q.eq('status', 'done')).order('desc').take(400);
	const rows: Row[] = [];
	for (const j of done) if (j.q && j.costs && j._creationTime >= COUNTED_DIALOGUE_SINCE) rows.push({ q: j.q, costs: j.costs });
	const e = fit(rows.slice(0, 200), Date.now(), economyKnobs(await getSettings(ctx.db)).estimator);
	if (e) await patchSettings(ctx, { estimator: e });
}

/** The daily fit (crons.ts). */
export const refit = internalMutation({ args: {}, handler: refitEstimator });

/** Fit now, from the console. */
export const refitNow = internalMutation({ args: {}, handler: refitEstimator });

/** The console's economy view: the pools, margin and fit, and the last 200 jobs with a q (of the newest 400), with what each was predicted
 * to cost and the counts it was measured at. */
export const consoleEconomy = internalQuery({
	args: {},
	handler: async (ctx) => {
		const { estimator, margin, freePerAccount, dailyAllowance } = economyKnobs(await getSettings(ctx.db)), pools = { ...await freePools(ctx.db), freePerAccount, dailyAllowance };
		const total = (stages: Doc<'jobs'>['stages'], id: string) => stages.find((s) => s.id === id)?.total ?? 0;
		// Bounded read: the newest 400 jobs, of which those with a q (up to 200) are listed.
		const recent = await ctx.db.query('jobs').order('desc').take(400);
		const jobs = recent.filter((j) => j.q).slice(0, 200).map((j) => {
			const p = predict(j.q!, estimator), pred = KINDS.reduce((s, k) => s + p[k], 0);
			return { id: j._id, at: j._creationTime, title: j.title, status: j.status, q: j.q!, costs: j.costs, cost: j.cost, pred, estimate: j.estimate,
				charged: j.charged, free: j.free, measured: { transcribed: total(j.stages, 'transcribe'), words: total(j.stages, 'align'), pairs: total(j.stages, 'influence') } };
		});
		return { pools, margin, estimator, jobs };
	}
});

/** Done jobs for `npm run admin:calibrate`, newest first, 50 a page: what each cost by spend kind (µUSD; the job's own `costs` when it
 * has them, else summed from its spend rows), with the counts from the source it made that the estimator is fitted on (a job with no source row of its own: its entry's first source).
 * hasTrSubs is best effort: `inputs` is cleared when a job ends, so it is whether a translation language was recorded. */
export const calibrationRows = internalQuery({
	args: { cursor: v.optional(v.string()) },
	handler: async (ctx, { cursor }) => {
		const page = await ctx.db.query('jobs').withIndex('by_status', (q) => q.eq('status', 'done')).order('desc').paginate({ numItems: 50, cursor: cursor ?? null });
		const rows = await Promise.all(page.page.map(async (j) => {
			let costs: Record<string, number> | undefined = j.costs;
			if (!costs) {
				const dollars: Record<string, number> = {};
				for (const r of await ctx.db.query('spend').withIndex('by_job', (q) => q.eq('jobId', j._id)).collect()) dollars[r.kind] = (dollars[r.kind] ?? 0) + r.usd;
				costs = Object.fromEntries(Object.entries(dollars).map(([k, d]) => [k, Math.round(d * 1e6)]));
			}
			const sources = j.entryId ? await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', j.entryId!)).collect() : [];
			const source = sources.find((s) => s._id === j.sourceId || s.jobId === j._id) ?? sources[0];
			return { jobId: j._id, minutes: j.minutes, lang: j.lang, generated: j.generated, trLanguage: j.trLanguage, generateGloss: j.generateGloss,
				addition: isAddition(j), formatVersion: j.formatVersion, hasTrSubs: j.trLanguage !== undefined, createdAt: j._creationTime, startedAt: j.startedAt, q: j.q, srcCues: source?.cues, words: source?.words, costs };
		}));
		return { rows, nextCursor: page.isDone ? null : page.continueCursor };
	}
});
