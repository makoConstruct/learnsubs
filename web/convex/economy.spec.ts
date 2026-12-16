import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { jobQ, post, settle, FREE_MAX_CHARS, FREE_MAX_USD } from './economy';
import { DEFAULT_ESTIMATOR, KINDS, predict, range } from './estimator';
import { nzDay } from './settings';
import { asDispatched, deliver, DONE, entryEvents, gloss, layered, skipped, source, subtitles } from './jobs.fixture';

vi.mock('./r2', () => ({ r2: {
	getUrl: async (key: string) => `https://objects/${key}`,
	deleteObject: async () => {},
	generateUploadUrl: async (key: string) => ({ key, url: `https://objects/${key}?put` })
} }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./economy.ts': () => import('./economy'), './settings.ts': () => import('./settings'), './supports.ts': () => import('./supports'),
	'./jobs.ts': () => import('./jobs'), './entries.ts': () => import('./entries'), './push.ts': () => import('./push')
};
const USD = 1_000_000;
// Scheduled functions (dispatch, upload expiry) wait on fake timers that never run here.
beforeEach(() => { vi.useFakeTimers(); vi.stubEnv('PIPELINE_FORMAT_VERSION', '5'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type T = TestConvex<typeof schema>;
type Who = T | ReturnType<T['withIdentity']>;
const user = (t: T, balance = 0, email = 'ana@example.com', extra: Partial<Doc<'users'>> = {}) =>
	t.run((ctx) => ctx.db.insert('users', { email, balance, ...extra }));
/** A user with credit who chose to take free slots anyway (economy.ts decide), to see them offered as anyone would be. */
const spender = (t: T, balance: number) => user(t, balance, 'ana@example.com', { spendFree: true });
const as = (t: T, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
const balance = async (t: T, id: Id<'users'>) => (await t.run((ctx) => ctx.db.get(id)))!.balance ?? 0;
type Pools = { freeAnon?: number; freeAccount?: number };
/** Sets a free pool's count (a `counters` row, settings.ts freePools). */
const pool = (t: T, name: keyof Pools, value: number) => t.run(async (ctx) => {
	const row = await ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', name)).unique();
	if (row) await ctx.db.patch(row._id, { value }); else await ctx.db.insert('counters', { name, value });
});
const settings = async (t: T, { freeAnon, freeAccount, ...s }: Partial<Doc<'settings'>> & Pools) => {
	for (const [name, value] of Object.entries({ freeAnon, freeAccount })) if (value !== undefined) await pool(t, name as keyof Pools, value);
	return t.run((ctx) => ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [], dailyAllowance: 0, ...s }));
};
/** The settings, with the free pools' counts (missing: unset). */
const knobs = (t: T) => t.run(async (ctx) => {
	const count = async (name: keyof Pools) => (await ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', name)).unique())?.value;
	return { ...(await ctx.db.query('settings').first())!, freeAnon: await count('freeAnon'), freeAccount: await count('freeAccount') };
});
const job = async (t: T, jobId: Id<'jobs'>) => (await t.run((ctx) => ctx.db.get(jobId)))!;
const ledger = (t: T) => t.run((ctx) => ctx.db.query('ledger').collect());

const key = 'a'.repeat(64);
// A 90-minute Japanese film without subtitles: transcribed, glossed, and nowhere near cheap.
const input = { fp: 'fingerprint', size: 100, lang: 'ja' as const, title: 'Film', minutes: 90, audioTrack: 0, key, ...layered };
/** A sealed entry with its source, to add a translation to. */
const sourced = (t: T) => t.run(async (ctx) => {
	const entryId = await ctx.db.insert('entries', { no: 1, title: 'Film', lang: 'ja', minutes: 90 });
	return ctx.db.insert('sources', { entryId, kind: 'subtitles', object: 'learnsubs/x/source.lse', engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 1 });
});

/** create → uploadUrl → start, as `who`, accepting a high of `upTo` when given. */
async function started(who: Who, upTo?: number) {
	const jobId = await uploaded(who);
	await who.mutation(api.jobs.start, { jobId, key, ...(upTo !== undefined && { upTo }) });
	return jobId;
}
/** create → uploadUrl, as `who`: a job waiting to start, with translation subtitles in Spanish. */
async function uploaded(who: Who, extra: Partial<{ srcChars: number; trChars: number }> = {}, roles: ('audio' | 'src_subs' | 'tr_subs')[] = ['audio']) {
	const jobId = await who.mutation(api.jobs.create, { ...input, ...(roles.includes('tr_subs') && { trLanguage: 'es' }), ...extra });
	for (const role of roles) await who.mutation(api.jobs.uploadUrl, { jobId, key, role, bytes: 1 });
	return jobId;
}
const spend = (usd: number, kind = 'transcribe') => ({ type: 'spend' as const, kind, usd });
const doneBatch = (jobId: Id<'jobs'>, usd = 0) =>
	({ jobId, run: 'run1', seq: 1, events: [...(usd ? [spend(usd)] : []), ...entryEvents(jobId)] });
const end = async (t: T, jobId: Id<'jobs'>, how: 'done' | 'failed', usd = 0) => t.mutation(internal.jobs.report,
	how === 'done' ? (await asDispatched(t, jobId), doneBatch(jobId, usd)) : { jobId, events: [...(usd ? [spend(usd)] : []), { type: 'failed' as const, error: 'boom' }] });
// The high a job like `input` is capped at.
const high = (margin: number) => range(jobQ({ lang: 'ja', minutes: 90, hasSrcSubs: false, hasTrSubs: false, addition: false }, DEFAULT_ESTIMATOR.cpm), DEFAULT_ESTIMATOR, margin).high;

describe('the ledger', () => {
	it('posts a key once and refuses to overdraw', async () => {
		const t = convexTest(schema, modules), id = await user(t, USD);
		await t.run(async (ctx) => {
			expect(await post(ctx, { userId: id, delta: -USD / 2, kind: 'job', key: 'k1' })).toBe(true);
			expect(await post(ctx, { userId: id, delta: -USD / 2, kind: 'job', key: 'k1' })).toBe(false);
		});
		await expect(t.run((ctx) => post(ctx, { userId: id, delta: -USD, kind: 'job', key: 'k2' }))).rejects.toThrow(/Not enough credits/);
		expect(await balance(t, id)).toBe(USD / 2);
		await t.run(async (ctx) => { expect(await post(ctx, { userId: id, delta: -USD / 2 - 1, kind: 'job', key: 'k3' }, { allowNegative: true })).toBe(true); });
		expect(await balance(t, id)).toBe(-1);
	});
	it('grants from the console by email', async () => {
		const t = convexTest(schema, modules), id = await user(t);
		await t.mutation(internal.economy.grant, { email: ' Ana@Example.com ', amount: 5 * USD });
		expect(await balance(t, id)).toBe(5 * USD);
		expect(await as(t, id).query(api.economy.statement, {})).toMatchObject([{ delta: 5 * USD, kind: 'grant' }]);
	});
});

describe('gifts', () => {
	const gk = 'gift-key-1';
	it('move credit to another account by email, once a key, and show on both statements', async () => {
		const t = convexTest(schema, modules), ana = await user(t, 3 * USD), bo = await user(t, 0, 'bo@example.com');
		await as(t, ana).mutation(api.economy.gift, { email: ' Bo@Example.com ', amount: USD, key: gk });
		await as(t, ana).mutation(api.economy.gift, { email: 'bo@example.com', amount: USD, key: gk });
		expect([await balance(t, ana), await balance(t, bo)]).toEqual([2 * USD, USD]);
		expect(await as(t, ana).query(api.economy.statement, {})).toMatchObject([{ delta: -USD, kind: 'gift', email: 'bo@example.com' }]);
		expect(await as(t, bo).query(api.economy.statement, {})).toMatchObject([{ delta: USD, kind: 'gift', email: 'ana@example.com' }]);
	});
	it('give only what is available, to someone else who has signed up', async () => {
		const t = convexTest(schema, modules), ana = await user(t, 3 * USD, 'ana@example.com', { held: 2 * USD });
		await user(t, 0, 'bo@example.com');
		const give = (email: string, amount: number) => as(t, ana).mutation(api.economy.gift, { email, amount, key: gk });
		await expect(give('bo@example.com', 2 * USD)).rejects.toMatchObject({ data: { code: 'gift.tooMuch' } });
		await expect(give('ana@example.com', USD / 2)).rejects.toMatchObject({ data: { code: 'gift.self' } });
		await expect(give('cy@example.com', USD / 2)).rejects.toMatchObject({ data: { code: 'site.noAccount' } });
		await expect(give('bo@example.com', 0)).rejects.toMatchObject({ data: { code: 'gift.amount' } });
		await expect(t.mutation(api.economy.gift, { email: 'bo@example.com', amount: 1, key: gk })).rejects.toMatchObject({ data: { code: 'gift.signedOut' } });
		expect(await ledger(t)).toEqual([]);
	});
});

describe('admission', () => {
	it('the anonymous pool is used first, by anyone, without signing in', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 1 });
		const jobId = await started(t);
		const j = await job(t, jobId);
		expect(j).toMatchObject({ status: 'queued', free: 'anon', estimate: { low: expect.any(Number), high: high(0) }, q: { minutes: 90, srcGuessed: true } });
		expect(j.userId).toBeUndefined();
		expect(j.margin).toBeUndefined();
		expect((await knobs(t)).freeAnon).toBe(0);
	});
	it('once it is empty, starting needs an account', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0 });
		await expect(started(t)).rejects.toMatchObject({ data: { code: 'make.signIn' } });
	});
	it('an account gets at most freePerAccount signed-in generations, and failed ones do not count', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 10, freePerAccount: 2 });
		const ana = as(t, await spender(t, 10 * USD)), bo = as(t, await user(t, 10 * USD, 'bo@example.com', { spendFree: true }));
		for (const how of ['done', 'done'] as const) {
			const jobId = await started(ana);
			expect(await job(t, jobId)).toMatchObject({ free: 'account' });
			await end(t, jobId, how);
		}
		const paid = await job(t, await started(ana));
		expect(paid.free).toBeUndefined();
		expect(paid.margin).toBe(0);
		for (const how of ['done', 'failed'] as const) await end(t, await started(bo), how);
		expect(await job(t, await started(bo))).toMatchObject({ free: 'account' });
		expect((await knobs(t)).freeAccount).toBe(10 - 4);
	});
	describe('an account with credit', () => {
		it('pays, leaving the free pools, unless it chose spendFree', async () => {
			const t = convexTest(schema, modules);
			await settings(t, { freeAnon: 1, freeAccount: 1, dailyAllowance: 1 });
			const ana = as(t, await user(t, 10 * USD));
			expect(await ana.query(api.economy.me, {})).toMatchObject({ spendFree: false });
			expect((await job(t, await started(ana))).free).toBeUndefined();
			expect(await knobs(t)).toMatchObject({ freeAnon: 1, freeAccount: 1 });
			await ana.mutation(api.economy.setSpendFree, { on: true });
			expect(await job(t, await started(ana))).toMatchObject({ free: expect.any(String) });
		});
		it('too little for this one is given a free slot as before', async () => {
			const t = convexTest(schema, modules);
			await settings(t, { freeAnon: 1 });
			const ana = as(t, await user(t, 1));
			expect(await job(t, await started(ana))).toMatchObject({ free: 'anon' });
		});
	});
	it('a free start takes its slot from a counter, leaving the settings as they were', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 3 });
		const before = await t.run((ctx) => ctx.db.query('settings').first());
		await started(t);
		expect(await t.run((ctx) => ctx.db.query('settings').first())).toEqual(before);
		expect((await knobs(t)).freeAnon).toBe(2);
	});
	it('a free job that failed having spent something keeps its slot, from either pool', async () => {
		const t = convexTest(schema, modules), id = await user(t);
		await settings(t, { freeAnon: 1, freeAccount: 1 });
		await end(t, await started(t), 'failed', 0.1);
		expect((await knobs(t)).freeAnon).toBe(0);
		const mine = await started(as(t, id));
		await end(t, mine, 'failed', 0.1);
		expect((await knobs(t)).freeAccount).toBe(0);
		expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ freeUsed: 1 });
	});
	it('a free job that failed having spent nothing gives its slot back, to either pool', async () => {
		const t = convexTest(schema, modules), id = await user(t);
		await settings(t, { freeAnon: 1, freeAccount: 1 });
		const anon = await started(t);
		expect((await knobs(t)).freeAnon).toBe(0);
		await end(t, anon, 'failed');
		expect((await knobs(t)).freeAnon).toBe(1);
		await pool(t, 'freeAnon', 0);
		const mine = await started(as(t, id));
		expect(await job(t, mine)).toMatchObject({ free: 'account', userId: id });
		expect((await knobs(t)).freeAccount).toBe(0);
		await end(t, mine, 'failed');
		expect((await knobs(t)).freeAccount).toBe(1);
	});
	it('a paid start needs credit for its high plus the highs of the user\'s other running paid jobs', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
		const id = await user(t, high(0.5)), ana = as(t, id);
		expect(await job(t, await started(ana))).toMatchObject({ margin: 0.5, userId: id, estimate: { high: high(0.5) } });
		await expect(started(ana)).rejects.toMatchObject({ data: { code: 'make.noCredit', params: { amount: expect.stringMatching(/^\$/) } } });
		expect(await balance(t, id)).toBe(high(0.5));
	});
	it('prices a job without a gloss as offered, below one with it, and admits it at the price offered', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
		const ana = as(t, await user(t, 10 * USD)), { target: _, ...noTarget } = input;
		const ask = { lang: 'ja' as const, minutes: 90, srcChars: 0, trChars: 0, hasSrcSubs: false, hasTrSubs: false };
		const glossed = await ana.query(api.economy.offer, ask), alone = await ana.query(api.economy.offer, { ...ask, gloss: false });
		if (glossed.kind !== 'paid' || alone.kind !== 'paid') throw new Error('not paid');
		expect(alone.high).toBeLessThan(glossed.high);
		// Transcribed, and nothing to pair: no gloss and no influence.
		const q = jobQ({ ...ask, srcChars: undefined, addition: false, gloss: false }, DEFAULT_ESTIMATOR.cpm), p = predict(q, DEFAULT_ESTIMATOR);
		expect([p.gloss, p.influence]).toEqual([0, 0]);
		const jobId = await ana.mutation(api.jobs.create, { ...noTarget, gloss: false });
		await ana.mutation(api.jobs.uploadUrl, { jobId, key, role: 'audio', bytes: 1 });
		await ana.mutation(api.jobs.start, { jobId, key, upTo: alone.high });
		expect(await job(t, jobId)).toMatchObject({ estimate: { high: alone.high } });
	});
	describe('upTo, the high the user accepted', () => {
		const paid = async (t: T) => {
			await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
			const id = await user(t, 10 * USD);
			return { id, ana: as(t, id) };
		};
		const untouched = async (t: T, id: Id<'users'>) => {
			expect(await knobs(t)).toMatchObject({ freeAnon: 0, freeAccount: 0 });
			expect(await balance(t, id)).toBe(10 * USD);
			expect(await ledger(t)).toEqual([]);
		};
		it('refuses a paid start whose high is above it, writing nothing', async () => {
			const t = convexTest(schema, modules), { id, ana } = await paid(t);
			const jobId = await uploaded(ana);
			await expect(ana.mutation(api.jobs.start, { jobId, key, upTo: high(0.5) - 1 })).rejects.toMatchObject({ data: { code: 'make.costChanged' } });
			const j = await job(t, jobId);
			expect(j.status).toBe('uploading');
			expect(j.estimate).toBeUndefined();
			await untouched(t, id);
		});
		it('refuses a paid start when the user was shown it free (0)', async () => {
			const t = convexTest(schema, modules), { id, ana } = await paid(t);
			await expect(started(ana, 0)).rejects.toMatchObject({ data: { code: 'make.costChanged' } });
			await untouched(t, id);
		});
		it('admits a paid start at or under it, and without it as before', async () => {
			const t = convexTest(schema, modules), { ana } = await paid(t);
			for (const upTo of [high(0.5), high(0.5) + 1, undefined])
				expect(await job(t, await started(ana, upTo))).toMatchObject({ status: 'queued', margin: 0.5, estimate: { high: high(0.5) } });
		});
		it('does not stop a free start', async () => {
			const t = convexTest(schema, modules);
			await settings(t, { freeAnon: 1 });
			expect(await job(t, await started(t, 0))).toMatchObject({ status: 'queued', free: 'anon' });
		});
		it('applies to an added translation the same way', async () => {
			const t = convexTest(schema, modules), { id, ana } = await paid(t);
			const sourceId = await sourced(t);
			const add = { sourceId, fp: 'fingerprint', size: 100, key, target: 'en' };
			const addHigh = range(jobQ({ lang: 'ja', minutes: 90, hasSrcSubs: false, hasTrSubs: false, addition: true }, DEFAULT_ESTIMATOR.cpm), DEFAULT_ESTIMATOR, 0.5).high;
			await expect(ana.mutation(api.jobs.addTranslation, { ...add, upTo: 0 })).rejects.toMatchObject({ data: { code: 'make.costChanged' } });
			await expect(ana.mutation(api.jobs.addTranslation, { ...add, upTo: addHigh - 1 })).rejects.toMatchObject({ data: { code: 'make.costChanged' } });
			expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toEqual([]);
			await untouched(t, id);
			const jobId = await ana.mutation(api.jobs.addTranslation, { ...add, upTo: addHigh });
			expect(await job(t, jobId)).toMatchObject({ status: 'queued', margin: 0.5, estimate: { high: addHigh } });
			// Without upTo, as before; one at a time per source and language, so after that one ends.
			await end(t, jobId, 'failed');
			expect(await job(t, await ana.mutation(api.jobs.addTranslation, add))).toMatchObject({ status: 'queued', margin: 0.5 });
		});
	});
	it('starting uploaded subtitles needs their counted characters', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 10 });
		for (const [extra, roles] of [[{}, ['audio', 'src_subs']], [{ srcChars: 50 }, ['audio', 'src_subs', 'tr_subs']]] as const) {
			const jobId = await uploaded(t, extra, [...roles]);
			await expect(t.mutation(api.jobs.start, { jobId, key })).rejects.toMatchObject({ data: { code: 'make.reloadFile' } });
		}
		const jobId = await uploaded(t, { srcChars: 50, trChars: 40 }, ['audio', 'src_subs', 'tr_subs']);
		await t.mutation(api.jobs.start, { jobId, key });
		expect(await job(t, jobId)).toMatchObject({ status: 'queued', q: { srcChars: 50, srcGuessed: false, trChars: 40, translations: 2 } });
		expect((await knobs(t)).freeAnon).toBe(9);
	});
	it('an added translation is admitted like any other job', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0 });
		const sourceId = await sourced(t);
		const add = { sourceId, fp: 'fingerprint', size: 100, key, target: 'en' };
		await expect(t.mutation(api.jobs.addTranslation, add)).rejects.toMatchObject({ data: { code: 'make.signIn' } });
		await pool(t, 'freeAnon', 1);
		const jobId = await t.mutation(api.jobs.addTranslation, add);
		expect(await job(t, jobId)).toMatchObject({ free: 'anon', q: { srcGuessed: true, align: false, translations: 1 } });
		expect((await job(t, jobId)).q?.transcriber).toBeUndefined();
	});
});

describe('a job too long to be free', () => {
	const long = { lang: 'ja' as const, minutes: 90, srcChars: FREE_MAX_CHARS + 1, trChars: 0, hasSrcSubs: true, hasTrSubs: false };
	it('gets no free slot, and is offered at its price', async () => {
		const t = convexTest(schema, modules), id = await user(t, 1000 * USD);
		await settings(t, { freeAnon: 5, freeAccount: 5, freePerAccount: 5 });
		// Free at a quarter of that. (At the limit itself it is not: such a job is predicted far above FREE_MAX_USD, below.)
		expect(await t.query(api.economy.offer, { ...long, srcChars: FREE_MAX_CHARS / 4 })).toMatchObject({ kind: 'anon' });
		expect(await t.query(api.economy.offer, long)).toMatchObject({ kind: 'signIn', account: 0 });
		expect(await as(t, id).query(api.economy.offer, long)).toMatchObject({ kind: 'paid' });
		const who = as(t, id), jobId = await uploaded(who, { srcChars: FREE_MAX_CHARS + 1 }, ['audio', 'src_subs']);
		await who.mutation(api.jobs.start, { jobId, key });
		expect(await job(t, jobId)).toMatchObject({ status: 'queued', margin: expect.any(Number) });
		expect((await job(t, jobId)).free).toBeUndefined();
		expect((await knobs(t)).freeAnon).toBe(5);
	});
	it('adding to a source with more dialogue than that, however short its film, is offered and admitted at its price', async () => {
		const t = convexTest(schema, modules), id = await spender(t, 1000 * USD), who = as(t, id);
		await settings(t, { freeAnon: 5, freeAccount: 5, freePerAccount: 5 });
		const ask = { lang: 'ja' as const, minutes: 90, srcChars: FREE_MAX_CHARS + 1, trChars: 0, hasSrcSubs: false, hasTrSubs: false, addition: true };
		expect(await who.query(api.economy.offer, { ...ask, srcChars: FREE_MAX_CHARS / 4 })).toMatchObject({ kind: 'anon' });
		const offered = await who.query(api.economy.offer, ask);
		expect(offered).toMatchObject({ kind: 'paid' });
		const sourceId = await sourced(t), add = { sourceId, fp: 'fingerprint', size: 100, key, srcChars: FREE_MAX_CHARS + 1 };
		const gloss = await who.mutation(api.jobs.addTranslation, { ...add, target: 'en', upTo: 'high' in offered ? offered.high : 0 });
		expect(await job(t, gloss)).toMatchObject({ status: 'queued', margin: expect.any(Number), q: { srcChars: FREE_MAX_CHARS + 1, srcGuessed: false } });
		expect((await job(t, gloss)).free).toBeUndefined();
		const subtitles = await who.mutation(api.jobs.addTranslation, { ...add, target: 'de', kind: 'subtitles', trChars: 1000 });
		await who.mutation(api.jobs.uploadUrl, { jobId: subtitles, key, role: 'tr_subs', bytes: 1 });
		await who.mutation(api.jobs.start, { jobId: subtitles, key });
		expect(await job(t, subtitles)).toMatchObject({ status: 'queued', margin: expect.any(Number), q: { srcGuessed: false } });
		expect((await job(t, subtitles)).free).toBeUndefined();
		expect((await knobs(t)).freeAnon).toBe(5);
	});
	it('is refused without the credit', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 5 });
		const jobId = await uploaded(t, { trChars: FREE_MAX_CHARS + 1 }, ['audio', 'tr_subs']);
		await expect(t.mutation(api.jobs.start, { jobId, key })).rejects.toThrow();
		expect((await knobs(t)).freeAnon).toBe(5);
	});
});

describe('a job predicted to cost more than a free one may', () => {
	/** What the default estimator predicts such a job costs (USD, before any margin): what economy.ts goes by. */
	const predicted = (a: Parameters<typeof jobQ>[0]) => { const p = predict(jobQ(a, DEFAULT_ESTIMATOR.cpm), DEFAULT_ESTIMATOR); return KINDS.reduce((sum, k) => sum + p[k], 0) / USD; };
	// Transcribed, with subtitles supplied in the viewer's language: two translations to score. Its dialogue is guessed
	// from its minutes, which the limit on counted characters (FREE_MAX_CHARS) never looked at.
	const film = (minutes: number) => ({ lang: 'ja' as const, minutes, srcChars: 0, trChars: 1000, hasSrcSubs: false, hasTrSubs: true });
	// Supplied subtitles on both sides, of so many characters of spoken dialogue: under FREE_MAX_CHARS either way.
	const subtitled = (srcChars: number) => ({ lang: 'ja' as const, minutes: 120, srcChars, trChars: srcChars, hasSrcSubs: true, hasTrSubs: true });
	it('is measured by the estimator: these sizes are on either side of FREE_MAX_USD', () => {
		expect(FREE_MAX_USD).toBe(5);
		const q = (a: ReturnType<typeof film>) => ({ ...a, srcChars: a.hasSrcSubs ? a.srcChars : undefined, addition: false });
		expect(predicted(q(film(120)))).toBeLessThan(FREE_MAX_USD);
		expect(predicted(q(film(360)))).toBeGreaterThan(FREE_MAX_USD);
		expect(predicted(q(subtitled(50_000)))).toBeLessThan(FREE_MAX_USD);
		expect(predicted(q(subtitled(100_000)))).toBeGreaterThan(FREE_MAX_USD);
		expect(100_000).toBeLessThan(FREE_MAX_CHARS);
		// What the limit on characters alone let through: a job at it with two translations.
		expect(predicted(q(subtitled(FREE_MAX_CHARS)))).toBeGreaterThan(15);
	});
	it.each([['a six-hour film to transcribe', film(120), film(360)], ['long subtitles on both sides', subtitled(50_000), subtitled(100_000)]])(
		'gets no free slot and is offered at its price: %s', async (_, small, large) => {
			const t = convexTest(schema, modules), id = await spender(t, 1000 * USD);
			await settings(t, { freeAnon: 5, freeAccount: 5, freePerAccount: 5 });
			expect(await t.query(api.economy.offer, small)).toMatchObject({ kind: 'anon' });
			expect(await as(t, id).query(api.economy.offer, small)).toMatchObject({ kind: 'anon' });
			expect(await t.query(api.economy.offer, large)).toMatchObject({ kind: 'signIn', account: 0 });
			expect(await as(t, id).query(api.economy.offer, large)).toMatchObject({ kind: 'paid' });
		});
	it('is started as a paid job, taking no free slot, and refused without the credit', async () => {
		const t = convexTest(schema, modules), id = await user(t, 1000 * USD), who = as(t, id);
		await settings(t, { freeAnon: 5, freeAccount: 5, freePerAccount: 5 });
		const make = async (as: Who) => {
			const jobId = await as.mutation(api.jobs.create, { ...input, minutes: 360, trLanguage: 'es', trChars: 1000 });
			for (const role of ['audio', 'tr_subs'] as const) await as.mutation(api.jobs.uploadUrl, { jobId, key, role, bytes: 1 });
			return jobId;
		};
		const jobId = await make(who);
		await who.mutation(api.jobs.start, { jobId, key });
		expect(await job(t, jobId)).toMatchObject({ status: 'queued', margin: expect.any(Number), q: { minutes: 360, srcGuessed: true, translations: 2 } });
		expect((await job(t, jobId)).free).toBeUndefined();
		const anonymous = await make(t);
		await expect(t.mutation(api.jobs.start, { jobId: anonymous, key })).rejects.toThrow();
		expect((await knobs(t)).freeAnon).toBe(5);
	});
});

describe('settlement', () => {
	const paidSetup = async (t: T) => {
		await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
		const id = await user(t, 10 * USD);
		return { id, jobId: await started(as(t, id)) };
	};
	it('a done paid job is debited cost × (1 + margin), capped at its high, once', async () => {
		const t = convexTest(schema, modules), { id, jobId } = await paidSetup(t);
		expect(high(0.5)).toBeGreaterThan(150_000);
		await asDispatched(t, jobId);
		await t.mutation(internal.jobs.report, doneBatch(jobId, 0.1));
		expect(await job(t, jobId)).toMatchObject({ status: 'done', cost: 100_000, charged: 150_000 });
		await t.mutation(internal.jobs.report, doneBatch(jobId, 0.1)); // its retry
		await t.run(async (ctx) => { await settle(ctx, (await ctx.db.get(jobId))!, 'done'); });
		expect(await ledger(t)).toEqual([expect.objectContaining({ userId: id, delta: -150_000, kind: 'job', key: `job:${jobId}`, jobId })]);
		expect(await balance(t, id)).toBe(10 * USD - 150_000);
	});
	it('a done paid job that overran is debited its high', async () => {
		const t = convexTest(schema, modules), { id, jobId } = await paidSetup(t);
		await end(t, jobId, 'done', 5);
		expect(await job(t, jobId)).toMatchObject({ cost: 5 * USD, charged: high(0.5) });
		expect(await balance(t, id)).toBe(10 * USD - high(0.5));
	});
	it('a failed paid job is debited what it spent, as a done one', async () => {
		const t = convexTest(schema, modules), { id, jobId } = await paidSetup(t);
		await end(t, jobId, 'failed', 0.3);
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', cost: 300_000, charged: 450_000 });
		expect(await ledger(t)).toEqual([expect.objectContaining({ userId: id, delta: -450_000, kind: 'job', key: `job:${jobId}` })]);
		expect(await balance(t, id)).toBe(10 * USD - 450_000);
	});
	it('a failed paid job that spent nothing is debited nothing', async () => {
		const t = convexTest(schema, modules), { id, jobId } = await paidSetup(t);
		await end(t, jobId, 'failed');
		expect((await job(t, jobId)).charged).toBeUndefined();
		expect(await ledger(t)).toEqual([]);
		expect(await balance(t, id)).toBe(10 * USD);
	});
	describe('a job given subtitles, one of whose translations was skipped', () => {
		/** A paid job with translation subtitles in Spanish, as the pipeline finds it, having spent $0.10. */
		const withSubtitles = async (t: T) => {
			await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
			const id = await user(t, 10 * USD), who = as(t, id);
			const jobId = await who.mutation(api.jobs.create, { ...input, trLanguage: 'es', trChars: 1000 });
			for (const role of ['audio', 'tr_subs'] as const) await who.mutation(api.jobs.uploadUrl, { jobId, key, role, bytes: 1 });
			await who.mutation(api.jobs.start, { jobId, key });
			await asDispatched(t, jobId);
			await t.mutation(internal.jobs.report, { jobId, events: [spend(0.1)] });
			return { id, jobId };
		};
		const translations = (t: T) => t.run(async (ctx) => (await ctx.db.query('translations').collect()).map((x) => [x.kind, x.language]));
		const charged = async (t: T, id: Id<'users'>, jobId: Id<'jobs'>) => {
			expect(await job(t, jobId)).toMatchObject({ status: 'done', cost: 100_000, charged: 150_000 });
			expect(await ledger(t)).toEqual([expect.objectContaining({ userId: id, delta: -150_000, kind: 'job', key: `job:${jobId}` })]);
			expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ balance: 10 * USD - 150_000, held: 0 });
		};
		it('is done and charged with a source and a gloss though its subtitles were skipped', async () => {
			const t = convexTest(schema, modules), { id, jobId } = await withSubtitles(t);
			await deliver(t, jobId, [source(jobId), skipped('subtitles', 'es', 'subsCoverage'), gloss(jobId), DONE]);
			await charged(t, id, jobId);
			expect(await translations(t)).toEqual([['gloss', 'en']]);
			expect(await job(t, jobId)).toMatchObject({ skipped: { kind: 'subtitles', code: 'subsCoverage' } });
			expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'done', skippedCode: 'subsCoverage' });
		});
		it('is done and charged with a source and its subtitles though its gloss was skipped', async () => {
			const t = convexTest(schema, modules), { id, jobId } = await withSubtitles(t);
			await deliver(t, jobId, [source(jobId), subtitles(jobId, 'es'), skipped('gloss', 'en'), DONE]);
			await charged(t, id, jobId);
			expect(await translations(t)).toEqual([['subtitles', 'es']]);
			expect(await job(t, jobId)).toMatchObject({ skipped: { kind: 'gloss' } });
			expect(await t.query(api.jobs.get, { jobId })).not.toHaveProperty('skippedCode');
		});
		it('is failed and still charged when both were, its source staying alone', async () => {
			const t = convexTest(schema, modules), { id, jobId } = await withSubtitles(t);
			await deliver(t, jobId, [source(jobId), skipped('subtitles', 'es', 'subsCoverage'), skipped('gloss', 'en'), { type: 'failed', error: 'RuntimeError: no gloss' }]);
			const j = await job(t, jobId);
			expect(j).toMatchObject({ status: 'failed', cost: 100_000, charged: 150_000, error: 'RuntimeError: no gloss', skipped: { kind: 'gloss' }, entryId: expect.any(String) });
			expect(await ledger(t)).toEqual([expect.objectContaining({ userId: id, delta: -150_000, kind: 'job', key: `job:${jobId}` })]);
			expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ balance: 10 * USD - 150_000, held: 0 });
			expect(await t.run((ctx) => ctx.db.query('sources').collect())).toMatchObject([{ jobId, entryId: j.entryId }]);
			expect(await translations(t)).toEqual([]);
		});
	});
	it('a paid job is debited what it spent however it fails: stopped without reporting, or a source that can\'t publish', async () => {
		const t = convexTest(schema, modules), { id, jobId: stuck } = await paidSetup(t), refused = await started(as(t, id));
		await t.mutation(internal.jobs.report, { jobId: stuck, events: [spend(0.2)] });
		await t.mutation(internal.jobs.report, { jobId: refused, events: [spend(0.1), { ...source(refused), formatVersion: 3 }] });
		expect(await job(t, refused)).toMatchObject({ status: 'failed', error: expect.stringContaining('version 3') });
		vi.advanceTimersByTime(7 * 3_600_000);
		await t.mutation(internal.jobs.failStuck, {});
		expect(await job(t, stuck)).toMatchObject({ errorCode: 'noReport' });
		expect(await job(t, stuck)).toMatchObject({ status: 'failed', charged: 300_000 });
		expect(await job(t, refused)).toMatchObject({ status: 'failed', charged: 150_000 });
		expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ balance: 10 * USD - 450_000, held: 0 });
	});
	it('finish records costs by kind for every job, free ones too', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 1 });
		const jobId = await started(t);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.01), spend(0.002, 'gloss'), spend(0.0010004, 'gloss'), spend(0.004, 'influence')] });
		await end(t, jobId, 'done');
		const j = await job(t, jobId);
		expect(j).toMatchObject({ costs: { transcribe: 10_000, gloss: 3000, align: 0, readings: 0, influence: 4000 }, cost: 17_000 });
		expect(j.charged).toBeUndefined();
		expect(await ledger(t)).toEqual([]);
	});
	it('spend after the end updates costs but not the charge', async () => {
		const t = convexTest(schema, modules), { id, jobId } = await paidSetup(t);
		await end(t, jobId, 'done', 0.1);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.2, 'align')] });
		expect(await job(t, jobId)).toMatchObject({ costs: { transcribe: 100_000, align: 200_000 }, cost: 300_000, charged: 150_000 });
		expect(await ledger(t)).toHaveLength(1);
		expect(await balance(t, id)).toBe(10 * USD - 150_000);
	});
	it('skips the debit of a job whose account is gone, keeping the batch\'s spend', async () => {
		const t = convexTest(schema, modules), { id, jobId } = await paidSetup(t);
		await t.run((ctx) => ctx.db.delete(id));
		await end(t, jobId, 'done', 0.1);
		expect(await job(t, jobId)).toMatchObject({ status: 'done', cost: 100_000 });
		expect((await job(t, jobId)).charged).toBeUndefined();
		expect(await ledger(t)).toEqual([]);
		expect(await t.run((ctx) => ctx.db.query('spend').collect())).toHaveLength(1);
	});
	it('charges spend of a kind the estimator does not know', async () => {
		const t = convexTest(schema, modules), { id, jobId } = await paidSetup(t);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.02, 'mystery')] });
		await end(t, jobId, 'done', 0.1);
		const j = await job(t, jobId);
		expect(j).toMatchObject({ cost: 120_000, charged: 180_000 });
		expect(j.costs).not.toHaveProperty('mystery');
		expect(KINDS.reduce((s, k) => s + (j.costs![k] ?? 0), 0)).toBe(100_000);
		expect(await balance(t, id)).toBe(10 * USD - 180_000);
	});
	it('never charges a job from before the pools', async () => {
		const t = convexTest(schema, modules), id = await user(t, USD);
		await settings(t, { freeAnon: 1 });
		const jobId = await started(t);
		await t.run((ctx) => ctx.db.patch(jobId, { free: undefined, q: undefined, estimate: undefined, userId: id }));
		await end(t, jobId, 'done', 0.1);
		expect(await ledger(t)).toEqual([]);
		expect(await balance(t, id)).toBe(USD);
	});
});

describe('the fit', () => {
	/** A done job with a q and costs, transcribed over `minutes` at 3000 µUSD a minute. */
	const doneJob = (t: T, i: number) => t.run((ctx) => ctx.db.insert('jobs', { kind: 'entry', fp: `f${i}`, size: 1, lang: 'ja', title: `Film ${i}`, minutes: 10 + i, status: 'done',
		stages: [{ id: 'transcribe', name: 'Transcribe', where: 'archive', done: 10 + i, total: 10 + i, unit: 'min', state: 'done' }], inputs: [],
		q: { minutes: 10 + i, transcriber: 'microsoft/mai-transcribe-2', srcChars: 6000, srcGuessed: true, trChars: 0, align: false, aids: false, translations: 1 },
		costs: { transcribe: (10 + i) * 3000, gloss: 0, align: 0, readings: 0, influence: 0 }, cost: (10 + i) * 3000 }));
	it('refit stores a fit once 20 done jobs have costs, and leaves the estimator alone before', async () => {
		const t = convexTest(schema, modules);
		for (let i = 0; i < 19; i++) await doneJob(t, i);
		await t.mutation(internal.economy.refit, {});
		expect((await t.run((ctx) => ctx.db.query('settings').first()))?.estimator).toBeUndefined();
		await doneJob(t, 19);
		await t.mutation(internal.economy.refit, {});
		const e = (await knobs(t)).estimator!;
		expect(e.n).toBe(20);
		expect(e.rates['transcribe:microsoft/mai-transcribe-2']).toBeCloseTo(3000);
		expect(e.rates.align).toBe(DEFAULT_ESTIMATOR.rates.align); // no data (no aligned job): kept
	});
	it('refitNow fits the estimator now', async () => {
		const t = convexTest(schema, modules);
		for (let i = 0; i < 20; i++) await doneJob(t, i);
		await t.mutation(internal.economy.refitNow, {});
		expect((await knobs(t)).estimator?.n).toBe(20);
	});
	it('calibrationRows lists done jobs newest first with summed costs and their source\'s counts, a page at a time', async () => {
		const t = convexTest(schema, modules);
		const make = (i: number, status: 'done' | 'running' = 'done') => t.run(async (ctx) => {
			const entryId = await ctx.db.insert('entries', { no: i, title: `E${i}`, lang: 'ja', minutes: 10 });
			await ctx.db.insert('sources', { entryId, kind: 'transcript', object: `o${i}`, engine: { unknown: 'migrated' }, anchorOffsetSeconds: 0, cues: 100 + i, words: 1000 + i }); // migrated: no jobId
			const jobId = await ctx.db.insert('jobs', { kind: 'entry', fp: `c${i}`, size: 1, lang: 'ja', title: `Film ${i}`, minutes: 10 + i, status, stages: [], inputs: [], entryId, generated: ['src'] });
			for (const [kind, usd] of [['transcribe', 0.01], ['transcribe', 0.0025], ['align', 0.5]] as const) await ctx.db.insert('spend', { jobId, kind, usd, generated: false });
			return jobId;
		});
		const first = await make(1), second = await make(2);
		await make(3, 'running');
		const bare = await t.run((ctx) => ctx.db.insert('jobs', { kind: 'entry', fp: 'bare', size: 1, lang: 'ja', title: 'Bare', minutes: 5, status: 'done', stages: [], inputs: [] }));
		const page = await t.query(internal.economy.calibrationRows, {});
		expect(page.nextCursor).toBeNull();
		expect(page.rows.map((r) => r.jobId)).toEqual([bare, second, first]);
		expect(page.rows[1]).toMatchObject({ jobId: second, minutes: 12, lang: 'ja', generated: ['src'], srcCues: 102, words: 1002, costs: { transcribe: 12_500, align: 500_000 } });
		expect(page.rows[1]).toMatchObject({ hasTrSubs: false, createdAt: expect.any(Number) });
		expect(page.rows[0]).toMatchObject({ jobId: bare, costs: {} });
		expect(page.rows[0].srcCues).toBeUndefined();
	});
	it('calibrationRows reads the counts from the job\'s source row, or else the entry\'s first source', async () => {
		const t = convexTest(schema, modules);
		const { own, other } = await t.run(async (ctx) => {
			const entryId = await ctx.db.insert('entries', { no: 1, title: 'E', lang: 'ja', minutes: 10 });
			await ctx.db.insert('sources', { entryId, kind: 'transcript', object: 'first', engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 2 });
			const job = (fp: string) => ctx.db.insert('jobs', { kind: 'entry', fp, size: 1, lang: 'ja', title: 'F', minutes: 10, status: 'done', stages: [], inputs: [], entryId });
			const own = await job('own'), other = await job('other');
			await ctx.db.insert('sources', { entryId, kind: 'transcript', object: 'o', engine: {}, anchorOffsetSeconds: 0, cues: 70, words: 700, jobId: own });
			return { own, other };
		});
		const { rows } = await t.query(internal.economy.calibrationRows, {});
		expect(rows.find((r) => r.jobId === own)).toMatchObject({ srcCues: 70, words: 700 });
		expect(rows.find((r) => r.jobId === other)).toMatchObject({ srcCues: 1, words: 2 });
	});
	it('calibrationRows uses a job\'s own costs instead of its spend rows', async () => {
		const t = convexTest(schema, modules);
		const id = await t.run(async (ctx) => {
			const jobId = await ctx.db.insert('jobs', { kind: 'entry', fp: 'k', size: 1, lang: 'ja', title: 'K', minutes: 5, status: 'done', stages: [], inputs: [], trLanguage: 'en', startedAt: 7, costs: { align: 123, gloss: 45 } });
			await ctx.db.insert('spend', { jobId, kind: 'align', usd: 9, generated: false });
			return jobId;
		});
		const page = await t.query(internal.economy.calibrationRows, {});
		expect(page.rows.find((r) => r.jobId === id)).toMatchObject({ costs: { align: 123, gloss: 45 }, hasTrSubs: true, startedAt: 7 });
	});
	it('calibrationRows pages 50 jobs at a time', async () => {
		const t = convexTest(schema, modules);
		await t.run(async (ctx) => { for (let i = 0; i < 51; i++) await ctx.db.insert('jobs', { kind: 'entry', fp: `p${i}`, size: 1, lang: 'ja', title: `P${i}`, minutes: i, status: 'done', stages: [], inputs: [] }); });
		const one = await t.query(internal.economy.calibrationRows, {});
		expect(one.rows).toHaveLength(50);
		expect(one.nextCursor).toEqual(expect.any(String));
		const two = await t.query(internal.economy.calibrationRows, { cursor: one.nextCursor! });
		expect(two.rows.map((r) => r.minutes)).toEqual([0]);
		expect(two.nextCursor).toBeNull();
	});
	it('consoleEconomy lists jobs with their prediction and measured counts', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 7, margin: 0.25 });
		const id = await doneJob(t, 0);
		const old = await t.run((ctx) => ctx.db.insert('jobs', { kind: 'entry', fp: 'old', size: 1, lang: 'ja', title: 'Old', minutes: 5, status: 'done', stages: [], inputs: [] }));
		const q0 = (await job(t, id)).q!;
		const view = (await t.query(internal.economy.consoleEconomy, {}))!;
		expect(view).toMatchObject({ pools: { freeAnon: 7, freeAccount: 400, freePerAccount: 5 }, margin: 0.25, estimator: { n: 0 } });
		expect(view.jobs.map((j) => j.id)).not.toContain(old); // no q: not listed
		expect(view.jobs).toEqual([expect.objectContaining({ id, title: 'Film 0', status: 'done', cost: 30_000, pred: KINDS.reduce((s, k) => s + predict(q0, DEFAULT_ESTIMATOR)[k], 0), measured: { transcribed: 10, words: 0, pairs: 0 } })]);
	});
	it('settings.set refuses negative or fractional pool sizes', async () => {
		const t = convexTest(schema, modules);
		for (const bad of [{ freeAnon: -1 }, { freeAccount: 1.5 }, { freePerAccount: NaN }, { margin: -0.1 }])
			await expect(t.mutation(internal.settings.set, { ...bad })).rejects.toThrow();
		await t.mutation(internal.settings.set, { freeAnon: 0, freePerAccount: 3, margin: 0.5 });
		expect(await knobs(t)).toMatchObject({ freeAnon: 0, freePerAccount: 3, margin: 0.5 });
	});
});

describe('the daily allowance', () => {
	const used = (t: T) => t.run(async (ctx) => (await ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', 'freeDailyUsed')).unique())?.value);
	const offer = (t: T) => t.query(api.economy.offer, { lang: 'ja', minutes: 90, srcChars: 0, trChars: 0, hasSrcSubs: false, hasTrSubs: false });

	it('is used before the anonymous pool, and /get shows their sum', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { dailyAllowance: 1, freeAnon: 1 });
		expect(await offer(t)).toEqual({ kind: 'anon', left: 2 });
		expect(await job(t, await started(t))).toMatchObject({ free: 'daily' });
		expect(await used(t)).toBe(1);
		expect((await knobs(t)).freeAnon).toBe(1);
		expect(await offer(t)).toEqual({ kind: 'anon', left: 1 });
		expect(await job(t, await started(t))).toMatchObject({ free: 'anon' });
		expect((await knobs(t)).freeAnon).toBe(0);
		await expect(started(t)).rejects.toMatchObject({ data: { code: 'make.signIn' } });
	});
	it('starts at 20 and shows in the console', async () => {
		const t = convexTest(schema, modules);
		expect((await t.query(internal.economy.consoleEconomy, {})).pools).toMatchObject({ dailyAllowance: 20, freeDaily: 20 });
		await t.mutation(internal.settings.set, { dailyAllowance: 3 });
		expect((await t.query(internal.economy.consoleEconomy, {})).pools).toMatchObject({ dailyAllowance: 3, freeDaily: 3 });
		await expect(t.mutation(internal.settings.set, { dailyAllowance: -1 })).rejects.toThrow();
	});
	it('a failed job gives its slot back', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { dailyAllowance: 1 });
		const jobId = await started(t);
		await t.run(async (ctx) => { await settle(ctx, (await ctx.db.get(jobId))!, 'failed'); });
		expect(await used(t)).toBe(0);
	});
	it('comes back when the day changes in New Zealand, and only then', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { dailyAllowance: 2 });
		vi.setSystemTime(Date.UTC(2026, 10, 2, 10, 59)); // NZDT: 23:59 on the 2nd
		await t.mutation(internal.settings.resetDaily, {});
		await started(t);
		await t.mutation(internal.settings.resetDaily, {});
		expect(await used(t)).toBe(1);
		vi.setSystemTime(Date.UTC(2026, 10, 2, 11, 0)); // 00:00 on the 3rd
		await t.mutation(internal.settings.resetDaily, {});
		expect(await used(t)).toBe(0);
	});
	it('its day is the date in New Zealand, summer and winter', () => {
		expect(nzDay(Date.UTC(2026, 11, 31, 10, 59))).toBe('2026-12-31');
		expect(nzDay(Date.UTC(2026, 11, 31, 11, 0))).toBe('2027-01-01');
		expect(nzDay(Date.UTC(2026, 5, 30, 11, 59))).toBe('2026-06-30');
		expect(nzDay(Date.UTC(2026, 5, 30, 12, 0))).toBe('2026-07-01');
	});
});

describe('supported accounts', () => {
	const asked = { lang: 'ja' as const, minutes: 90, srcChars: 0, trChars: 0, hasSrcSubs: false, hasTrSubs: false };
	it('the supporter pays until the month\'s limit would be passed, then the account pays, and is told', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0 });
		const mum = await user(t, 100 * USD, 'mum@example.com'), kid = await user(t, 10 * USD, 'kid@example.com');
		// The kid's own credit would ask; supporting anyway.
		expect(await as(t, mum).mutation(api.supports.add, { email: 'Kid@Example.com', limit: high(0) + USD / 2 })).toBe('hasCredit');
		expect(await as(t, mum).mutation(api.supports.add, { email: 'Kid@Example.com', limit: high(0) + USD / 2, anyway: true })).toBe('added');
		const first = await started(as(t, kid));
		expect(await job(t, first)).toMatchObject({ userId: kid, payer: mum });
		expect(await as(t, kid).query(api.economy.offer, asked)).toMatchObject({ kind: 'paid', usedUp: true, balance: 10 * USD });
		await end(t, first, 'done', 1);
		expect(await balance(t, mum)).toBe(100 * USD - USD);
		expect(await balance(t, kid)).toBe(10 * USD);
		expect(await as(t, mum).query(api.supports.mine, {})).toMatchObject({ supporting: [{ email: 'kid@example.com', spent: USD, signedUp: true }], supportedBy: null });
		// The second would pass the limit: the kid's own.
		const second = await started(as(t, kid));
		expect((await job(t, second)).payer).toBeUndefined();
		await end(t, second, 'done', 1);
		expect(await balance(t, kid)).toBe(9 * USD);
		expect((await as(t, kid).query(api.supports.mine, {}))!.supportedBy).toMatchObject({ email: 'mum@example.com', usedUp: false });
	});
	it('an email nobody has signed up with is supported once they do; one account has one supporter', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0 });
		const mum = await user(t, 100 * USD, 'mum@example.com'), dad = await user(t, 100 * USD, 'dad@example.com');
		expect(await as(t, mum).mutation(api.supports.add, { email: 'kid@example.com', limit: 50 * USD })).toBe('notSignedUp');
		await expect(as(t, dad).mutation(api.supports.add, { email: 'kid@example.com', limit: USD })).rejects.toMatchObject({ data: { code: 'support.taken' } });
		await expect(as(t, mum).mutation(api.supports.add, { email: 'mum@example.com', limit: USD })).rejects.toMatchObject({ data: { code: 'support.self' } });
		const kid = await user(t, 0, 'kid@example.com');
		expect(await job(t, await started(as(t, kid)))).toMatchObject({ payer: mum });
		const [s] = (await as(t, mum).query(api.supports.mine, {}))!.supporting;
		await expect(as(t, dad).mutation(api.supports.stop, { id: s._id })).rejects.toMatchObject({ data: { code: 'support.notYours' } });
		await as(t, mum).mutation(api.supports.stop, { id: s._id });
		expect(await as(t, kid).query(api.economy.offer, asked)).toEqual(expect.not.objectContaining({ usedUp: true }));
	});
});

describe('what /get and /you show', () => {
	const ask = { lang: 'ja' as const, minutes: 90, srcChars: 0, trChars: 0, hasSrcSubs: false, hasTrSubs: false };
	it('offer says anon, then account, then signIn or paid, as start would decide', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 2, freeAccount: 10, freePerAccount: 1, margin: 0.5 });
		const id = await spender(t, high(0.5)), ana = as(t, id);
		expect(await t.query(api.economy.offer, ask)).toEqual({ kind: 'anon', left: 2 });
		await started(t);
		expect(await t.query(api.economy.offer, ask)).toEqual({ kind: 'anon', left: 1 });
		await started(t);
		expect(await t.query(api.economy.offer, ask)).toEqual({ kind: 'signIn', account: 1 });
		await expect(started(t)).rejects.toMatchObject({ data: { code: 'make.signIn' } });
		expect(await ana.query(api.economy.offer, ask)).toEqual({ kind: 'account', left: 1 });
		expect(await job(t, await started(ana))).toMatchObject({ free: 'account' });
		const { low } = range(jobQ({ ...ask, addition: false }, DEFAULT_ESTIMATOR.cpm), DEFAULT_ESTIMATOR, 0.5);
		expect(await ana.query(api.economy.offer, ask)).toEqual({ kind: 'paid', low, high: high(0.5), balance: high(0.5) });
		expect(await job(t, await started(ana))).toMatchObject({ margin: 0.5, estimate: { low, high: high(0.5) } });
		// That job's high is now held, so the next one can't be covered, and the balance shown is what's left of it.
		expect(await ana.query(api.economy.offer, ask)).toEqual({ kind: 'credit', low, high: high(0.5), balance: 0, need: 4 * USD }); // need: the least top-up (MIN_TOPUP)
		await expect(started(ana)).rejects.toMatchObject({ data: { code: 'make.noCredit' } });
		// Counted subtitles make it cheaper than the guess from minutes.
		await pool(t, 'freeAccount', 0);
		const counted = await ana.query(api.economy.offer, { ...ask, srcChars: 100, hasSrcSubs: true });
		expect(counted).toMatchObject({ kind: 'credit' });
		expect('high' in counted && counted.high).toBeLessThan(high(0.5));
	});
	it('prices an addition as start would decide it', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
		const ask = { lang: 'ja' as const, minutes: 90, srcChars: 0, trChars: 0, hasSrcSubs: false, hasTrSubs: false };
		const addHigh = range(jobQ({ ...ask, addition: true }, DEFAULT_ESTIMATOR.cpm), DEFAULT_ESTIMATOR, 0.5).high;
		const ana = as(t, await user(t, addHigh));
		const offered = await ana.query(api.economy.offer, { ...ask, addition: true });
		expect(offered).toMatchObject({ kind: 'paid', high: addHigh });
		expect(addHigh).toBeLessThan(high(0.5)); // not priced as making the film
		const sourceId = await sourced(t);
		const jobId = await ana.mutation(api.jobs.addTranslation, { sourceId, fp: 'fingerprint', size: 100, key, target: 'en', upTo: 'high' in offered ? offered.high : 0 });
		expect(await job(t, jobId)).toMatchObject({ status: 'queued', margin: 0.5, estimate: { high: addHigh } });
	});
	describe('adding subtitles from the video', () => {
		const add = (sourceId: Id<'sources'>) => ({ sourceId, fp: 'fingerprint', size: 100, key, target: 'en', kind: 'subtitles' as const, trChars: 1000 });
		const ask = { lang: 'ja' as const, minutes: 90, srcChars: 0, trChars: 1000, hasSrcSubs: false, hasTrSubs: true, addition: true };
		const uploadedAddition = async (who: { mutation: TestConvex<typeof schema>['mutation'] }, sourceId: Id<'sources'>) => {
			const jobId = await who.mutation(api.jobs.addTranslation, add(sourceId));
			await who.mutation(api.jobs.uploadUrl, { jobId, key, role: 'tr_subs', bytes: 1 });
			return jobId;
		};
		it('costs the influences on the track\'s dialogue or the source\'s, whichever is more, one translation, and no gloss', () => {
			const rates = DEFAULT_ESTIMATOR.rates, guessed = Math.round(90 * DEFAULT_ESTIMATOR.cpm);
			const q = jobQ({ ...ask, trChars: guessed + 1000 }, DEFAULT_ESTIMATOR.cpm);
			expect(q).toMatchObject({ trChars: guessed + 1000, srcChars: guessed, translations: 1, align: false, aids: false, noGloss: true });
			expect(predict(q, DEFAULT_ESTIMATOR)).toEqual({ transcribe: 0, gloss: 0, align: 0, readings: 0, influence: (guessed + 1000) * rates.influence });
		});
		it('prices a few characters of track, one cue spanning the film, by the source: pairing merges every cue it overlaps', () => {
			const tiny = jobQ({ ...ask, trChars: 5 }, DEFAULT_ESTIMATOR.cpm), guessed = Math.round(90 * DEFAULT_ESTIMATOR.cpm);
			expect(tiny.trChars).toBe(5);
			expect(predict(tiny, DEFAULT_ESTIMATOR).influence).toBe(guessed * DEFAULT_ESTIMATOR.rates.influence);
			const gloss = range(jobQ({ ...ask, trChars: 0, hasTrSubs: false }, DEFAULT_ESTIMATOR.cpm), DEFAULT_ESTIMATOR, 0.5).high;
			// As much as the gloss's influences: all that's less is the gloss itself.
			expect(range(tiny, DEFAULT_ESTIMATOR, 0.5).high).toBeGreaterThan(gloss * 0.98);
		});
		it('leaves an ordinary addition\'s price as it was', () => {
			const q = jobQ({ ...ask, trChars: 0, hasTrSubs: false }, DEFAULT_ESTIMATOR.cpm);
			expect(q).not.toHaveProperty('noGloss');
			expect(predict(q, DEFAULT_ESTIMATOR).gloss).toBeGreaterThan(0);
		});
		it('is offered as start decides it, and start holds to the high accepted', async () => {
			const t = convexTest(schema, modules);
			await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
			const addHigh = range(jobQ(ask, DEFAULT_ESTIMATOR.cpm), DEFAULT_ESTIMATOR, 0.5).high;
			const id = await user(t, addHigh), ana = as(t, id);
			expect(await ana.query(api.economy.offer, ask)).toMatchObject({ kind: 'paid', high: addHigh });
			const sourceId = await sourced(t), jobId = await uploadedAddition(ana, sourceId);
			expect((await job(t, jobId)).estimate).toBeUndefined(); // nothing is held for it until it starts
			expect((await t.run((ctx) => ctx.db.get(id)))!.held ?? 0).toBe(0);
			for (const upTo of [0, addHigh - 1]) await expect(ana.mutation(api.jobs.start, { jobId, key, upTo })).rejects.toMatchObject({ data: { code: 'make.costChanged' } });
			await ana.mutation(api.jobs.start, { jobId, key, upTo: addHigh });
			expect(await job(t, jobId)).toMatchObject({ status: 'queued', margin: 0.5, estimate: { high: addHigh } });
		});
		it('charges nothing when it fails, as a wrong key does, before anything is spent', async () => {
			const t = convexTest(schema, modules);
			await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
			const id = await user(t, 100 * USD), ana = as(t, id), sourceId = await sourced(t), jobId = await uploadedAddition(ana, sourceId);
			await ana.mutation(api.jobs.start, { jobId, key });
			expect((await t.run((ctx) => ctx.db.get(id)))!.held).toBeGreaterThan(0);
			await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error: 'ValueError: this video\'s key doesn\'t open the learnsub' }] });
			expect((await t.run((ctx) => ctx.db.get(id)))).toMatchObject({ balance: 100 * USD, held: 0 });
			expect(await job(t, jobId)).toMatchObject({ status: 'failed', cost: 0 });
			expect((await job(t, jobId)).charged).toBeUndefined();
			expect(await t.run((ctx) => ctx.db.query('ledger').collect())).toEqual([]);
		});
		it('takes a free slot only as it starts, and gives it back when it fails', async () => {
			const t = convexTest(schema, modules);
			await settings(t, { freeAnon: 2 });
			const sourceId = await sourced(t), jobId = await uploadedAddition(t, sourceId);
			expect((await knobs(t)).freeAnon).toBe(2);
			await t.mutation(api.jobs.start, { jobId, key });
			expect((await knobs(t)).freeAnon).toBe(1);
			await end(t, jobId, 'failed');
			expect((await knobs(t)).freeAnon).toBe(2);
		});
		it('a statement line names only its film: it isn\'t a gloss', async () => {
			const t = convexTest(schema, modules);
			await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
			const id = await user(t, 100 * USD), ana = as(t, id), sourceId = await sourced(t);
			const jobId = await uploadedAddition(ana, sourceId);
			await t.run((ctx) => post(ctx, { userId: id, delta: -1, kind: 'job', key: `job:${jobId}`, jobId }));
			const line = (await ana.query(api.economy.statement, {})).find((l) => l.jobId === jobId);
			expect(line).toMatchObject({ title: 'Film' });
			expect(line).not.toHaveProperty('target');
		});
	});
	it('calibration marks an added gloss or added subtitles as an addition, and nothing else', async () => {
		const t = convexTest(schema, modules);
		const sourceId = await sourced(t), entryId = (await t.run((ctx) => ctx.db.get(sourceId)))!.entryId;
		const row = { fp: 'f', size: 1, lang: 'ja' as const, title: 'F', minutes: 1, status: 'done' as const, stages: [], inputs: [], entryId };
		const gloss = await t.run((ctx) => ctx.db.insert('jobs', { ...row, kind: 'gloss', sourceId })), subtitles = await t.run((ctx) => ctx.db.insert('jobs', { ...row, kind: 'subtitles', sourceId }));
		const made = await t.run((ctx) => ctx.db.insert('jobs', { ...row, kind: 'entry' })), joined = await t.run((ctx) => ctx.db.insert('jobs', { ...row, kind: 'source', anchorOffsetSeconds: 0 }));
		const { rows } = await t.query(internal.economy.calibrationRows, {});
		expect(Object.fromEntries(rows.map((r) => [r.jobId, r.addition]))).toEqual({ [gloss]: true, [subtitles]: true, [made]: false, [joined]: false });
	});
	it('calibration reads an addition\'s words and cues from the source it was added to', async () => {
		const t = convexTest(schema, modules);
		const first = await sourced(t), entryId = (await t.run((ctx) => ctx.db.get(first)))!.entryId;
		const second = await t.run((ctx) => ctx.db.insert('sources', { entryId, kind: 'subtitles', object: 'second.lse', engine: {}, anchorOffsetSeconds: 0, cues: 77, words: 88 }));
		const jobId = await t.run((ctx) => ctx.db.insert('jobs', { kind: 'gloss', fp: 'f', size: 1, lang: 'ja', title: 'F', minutes: 1, status: 'done', stages: [], inputs: [], entryId, sourceId: second }));
		const { rows } = await t.query(internal.economy.calibrationRows, {});
		expect(rows.find((r) => r.jobId === jobId)).toMatchObject({ srcCues: 77, words: 88, addition: true });
	});
	it('a statement line says which language a gloss added to an entry was in', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
		const id = await user(t, 100 * USD), ana = as(t, id);
		const sourceId = await sourced(t);
		const added = await ana.mutation(api.jobs.addTranslation, { sourceId, fp: 'fingerprint', size: 100, key, target: 'de' });
		const made = await started(ana);
		await t.run((ctx) => Promise.all([added, made].map((jobId) => post(ctx, { userId: id, delta: -1, kind: 'job', key: `job:${jobId}`, jobId }))));
		const lines = await ana.query(api.economy.statement, {});
		expect(lines.find((l) => l.jobId === added)).toMatchObject({ title: 'Film', target: 'de' });
		expect(lines.find((l) => l.jobId === made)).not.toHaveProperty('target');
	});
	it('a statement line of a Taiwan gloss says so beside its language, charged as any added gloss', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
		const id = await user(t, 100 * USD), ana = as(t, id);
		const sourceId = await sourced(t);
		const taiwan = await ana.mutation(api.jobs.addTranslation, { sourceId, fp: 'fingerprint', size: 100, key, target: 'zh', targetRegion: 'TW' });
		const german = await ana.mutation(api.jobs.addTranslation, { sourceId, fp: 'fingerprint', size: 100, key, target: 'de' });
		const [tw, de] = await t.run((ctx) => Promise.all([ctx.db.get(taiwan), ctx.db.get(german)]));
		expect([tw!.estimate, tw!.q, tw!.free]).toEqual([de!.estimate, de!.q, de!.free]);
		expect(tw!.estimate).toBeDefined();
		await t.run((ctx) => Promise.all([taiwan, german].map((jobId) => post(ctx, { userId: id, delta: -1, kind: 'job', key: `job:${jobId}`, jobId }))));
		const lines = await ana.query(api.economy.statement, {});
		expect(lines.find((l) => l.jobId === taiwan)).toMatchObject({ title: 'Film', target: 'zh', targetRegion: 'TW' });
		expect(lines.find((l) => l.jobId === german)).not.toHaveProperty('targetRegion');
	});
	it('an account\'s free generations left are capped by what the pool has left', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 2, freePerAccount: 5 });
		const ana = as(t, await user(t));
		expect(await ana.query(api.economy.offer, ask)).toEqual({ kind: 'account', left: 2 });
		await started(ana);
		expect(await ana.query(api.economy.offer, ask)).toEqual({ kind: 'account', left: 1 });
		// A signed-out visitor is told what an account would get, or nothing when the pool is empty.
		expect(await t.query(api.economy.offer, ask)).toEqual({ kind: 'signIn', account: 1 });
		await pool(t, 'freeAccount', 0);
		expect(await t.query(api.economy.offer, ask)).toEqual({ kind: 'signIn', account: 0 });
	});
	it('the paid offer\'s balance is what\'s left after the user\'s running paid jobs', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 0, margin: 0.5 });
		const id = await user(t, 3 * high(0.5)), ana = as(t, id);
		expect(await ana.query(api.economy.offer, ask)).toMatchObject({ kind: 'paid', balance: 3 * high(0.5) });
		await started(ana);
		expect(await ana.query(api.economy.offer, ask)).toMatchObject({ kind: 'paid', high: high(0.5), balance: 2 * high(0.5) });
		await started(ana);
		expect(await ana.query(api.economy.offer, ask)).toMatchObject({ kind: 'paid', balance: high(0.5) });
		await started(ana);
		expect(await ana.query(api.economy.offer, ask)).toMatchObject({ kind: 'credit', high: high(0.5), balance: 0, need: 4 * USD }); // need: the least top-up (MIN_TOPUP)
		expect(await balance(t, id)).toBe(3 * high(0.5));
	});
	it('history lists only the caller\'s jobs', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 10 });
		const ana = as(t, await user(t)), bo = as(t, await user(t, 0, 'bo@example.com'));
		const mine = await started(ana);
		await end(t, mine, 'done');
		await started(bo);
		expect(await t.query(api.economy.history, {})).toEqual([]);
		const rows = await ana.query(api.economy.history, {});
		expect(rows).toEqual([{ _id: mine, _creationTime: expect.any(Number), title: 'Film', status: 'done', estimate: expect.any(Object), free: true, entryNo: expect.any(Number) }]);
	});
	it('history says which language a gloss added to an entry was in, as the statement does', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 10 });
		const ana = as(t, await user(t)), sourceId = await sourced(t);
		const added = await ana.mutation(api.jobs.addTranslation, { sourceId, fp: 'fingerprint', size: 100, key, target: 'de' });
		const made = await started(ana);
		const rows = await ana.query(api.economy.history, {});
		expect(rows.find((r) => r._id === added)).toMatchObject({ title: 'Film', target: 'de' });
		expect(rows.find((r) => r._id === made)).not.toHaveProperty('target');
	});
	it('history says a gloss added in Taiwan\'s words was, beside its language', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 10 });
		const ana = as(t, await user(t)), sourceId = await sourced(t);
		const taiwan = await ana.mutation(api.jobs.addTranslation, { sourceId, fp: 'fingerprint', size: 100, key, target: 'zh', targetRegion: 'TW' });
		const german = await ana.mutation(api.jobs.addTranslation, { sourceId, fp: 'fingerprint', size: 100, key, target: 'de' });
		const rows = await ana.query(api.economy.history, {});
		expect(rows.find((r) => r._id === taiwan)).toMatchObject({ title: 'Film', target: 'zh', targetRegion: 'TW' });
		expect(rows.find((r) => r._id === german)).not.toHaveProperty('targetRegion');
	});
	it('history gives a done job\'s entry number, and none for a failed one', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 10 });
		const ana = as(t, await user(t));
		const done = await started(ana), failed = await started(ana);
		await end(t, done, 'done');
		const entryId = (await t.run((ctx) => ctx.db.get(done)))!.entryId!;
		await t.run((ctx) => ctx.db.patch(failed, { entryId }));
		await end(t, failed, 'failed');
		const rows = await ana.query(api.economy.history, {});
		expect(rows.find((r) => r._id === done)?.entryNo).toBe((await t.run((ctx) => ctx.db.get(entryId)))!.no);
		expect(rows.find((r) => r._id === failed)?.entryNo).toBeUndefined();
	});
	it('statement lines name their job\'s film', async () => {
		const t = convexTest(schema, modules);
		await settings(t, { freeAnon: 0, freeAccount: 0 });
		const id = await user(t, 10 * USD), ana = as(t, id);
		const jobId = await started(ana);
		await end(t, jobId, 'done', 0.1);
		await t.mutation(internal.economy.grant, { email: 'ana@example.com', amount: USD });
		const lines = await ana.query(api.economy.statement, {});
		expect(lines).toEqual(expect.arrayContaining([
			expect.objectContaining({ kind: 'grant', delta: USD }),
			expect.objectContaining({ kind: 'job', delta: -100_000, jobId, title: 'Film' })
		]));
		expect(lines.find((l) => l.kind === 'grant')).not.toHaveProperty('title');
	});
});

describe('jobQ', () => {
	it('guesses source characters from minutes when there are none', () => {
		expect(jobQ({ lang: 'ja', minutes: 10, hasSrcSubs: false, hasTrSubs: false, addition: false }, 600))
			.toEqual({ minutes: 10, transcriber: 'microsoft/mai-transcribe-2', srcChars: 6000, srcGuessed: true, trChars: 0, align: false, aids: false, translations: 1 });
	});
	it('takes counted characters from supplied subtitles', () => {
		expect(jobQ({ lang: 'ru', minutes: 10, srcChars: 5000, trChars: 4000, hasSrcSubs: true, hasTrSubs: true, addition: false }, 600))
			.toEqual({ minutes: 10, srcChars: 5000, srcGuessed: false, trChars: 4000, align: true, aids: true, translations: 2 });
	});
	it('times a Cantonese transcript with the aligner, and prices Qwen', () => {
		const q = jobQ({ lang: 'yue', minutes: 10, hasSrcSubs: false, hasTrSubs: false, addition: false }, 600);
		expect(q).toEqual({ minutes: 10, transcriber: 'qwen/qwen3-asr-1.7b', srcChars: 6000, srcGuessed: true, trChars: 0, align: true, aids: false, translations: 1 });
		const p = predict(q, DEFAULT_ESTIMATOR);
		expect([p.transcribe, p.align]).toEqual([5400, 410 * 10 + 4000]);
		expect(jobQ({ lang: 'yue', minutes: 10, srcChars: 5000, hasSrcSubs: false, hasTrSubs: false, addition: true }, 600).align).toBe(false);
		expect(jobQ({ lang: 'zh', minutes: 10, hasSrcSubs: false, hasTrSubs: false, addition: false }, 600))
			.toEqual({ minutes: 10, transcriber: 'microsoft/mai-transcribe-2', srcChars: 6000, srcGuessed: true, trChars: 0, align: false, aids: false, translations: 1 });
	});
	it('prices every other language as before Cantonese was spoken, to the µUSD', () => {
		const est = (a: { lang: string; srcChars?: number; hasSrcSubs: boolean; addition: boolean }) =>
			predict(jobQ({ minutes: 10, hasTrSubs: false, ...a }, 600), DEFAULT_ESTIMATOR);
		expect(est({ lang: 'zh', hasSrcSubs: false, addition: false })).toEqual({ transcribe: 20000, align: 0, gloss: 3000, readings: 0, influence: 240000 });
		expect(est({ lang: 'zh', srcChars: 5000, hasSrcSubs: true, addition: false })).toEqual({ transcribe: 0, align: 8100, gloss: 2500, readings: 0, influence: 200000 });
		expect(est({ lang: 'zh', srcChars: 5000, hasSrcSubs: false, addition: true })).toEqual({ transcribe: 0, align: 0, gloss: 2500, readings: 0, influence: 200000 });
		expect(est({ lang: 'ja', srcChars: 5000, hasSrcSubs: true, addition: false })).toEqual({ transcribe: 0, align: 8100, gloss: 2500, readings: 0, influence: 200000 });
		expect(est({ lang: 'ja', srcChars: 5000, hasSrcSubs: false, addition: true })).toEqual({ transcribe: 0, align: 0, gloss: 2500, readings: 0, influence: 200000 });
		expect(est({ lang: 'yue', srcChars: 5000, hasSrcSubs: false, addition: true })).toEqual({ transcribe: 0, align: 0, gloss: 2500, readings: 0, influence: 200000 });
	});
});
