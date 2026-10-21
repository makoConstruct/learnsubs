import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import type { Doc, Id, TableNames } from './_generated/dataModel';
import schema from './schema';

// Pipeline reports, job endings and the spend cap, against real validators, transactions and indexes.
const deleted = vi.hoisted(() => [] as string[]);
vi.mock('./r2', () => ({ r2: {
	getUrl: async (key: string) => `https://objects/${key}`,
	deleteObject: async (_ctx: unknown, key: string) => { deleted.push(key); },
	generateUploadUrl: async (key: string) => ({ key, url: `https://objects/${key}?put` })
} }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./jobs.ts': () => import('./jobs'), './entries.ts': () => import('./entries'),
	'./settings.ts': () => import('./settings'), './push.ts': () => import('./push'),
	'./console.ts': () => import('./console'), './http.ts': () => import('./http'), './economy.ts': () => import('./economy')
};
const key = 'a'.repeat(64);
const input = { fp: 'private-fingerprint', size: 100, fileName: 'film.mkv', lang: 'ja' as const, title: 'Film', minutes: 90, audioTrack: 0, key };
const entry = { edition: 'film.mkv', srcCues: 1, enCues: 1, words: 1, units: 1 };
const HOUR = 3_600_000;

beforeEach(() => { vi.useFakeTimers(); deleted.length = 0; vi.stubEnv('PIPELINE_FORMAT_VERSION', '2'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

/** A job the pipeline is working on, with an upload, a protected key and a media registration to clean up. */
async function running(t: TestConvex<typeof schema>, formatVersion?: 1 | 2) {
	const jobId = await t.mutation(api.jobs.create, { ...input, ...(formatVersion && { formatVersion }) });
	await t.run(async (ctx) => {
		await ctx.db.patch(jobId, { status: 'running', startedAt: Date.now(), inputs: [{ role: 'audio', key: `jobs/${jobId}/audio` }] });
		await ctx.db.insert('jobProtectedKeys', { jobId, wrappedKey: 'wrapped', context: `job:${jobId}` });
	});
	return jobId;
}
const done = (jobId: Id<'jobs'>, formatVersion?: 1 | 2) => ({ type: 'done' as const, timingsKey: `learnsubs/${jobId}.lse`, entry, ...(formatVersion && { formatVersion }) });
const spend = (usd: number) => ({ type: 'spend' as const, kind: 'transcribe', usd });
const rows = <T extends TableNames>(t: TestConvex<typeof schema>, table: T) =>
	t.run((ctx) => ctx.db.query(table).collect() as Promise<Doc<T>[]>);
const job = (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => t.run((ctx) => ctx.db.get(jobId));

describe('report batches', () => {
	it('applies a retried batch of a run once', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		const batch = { jobId, run: 'abc123', seq: 1, events: [spend(0.01), { type: 'log' as const, stage: 'transcribe', text: 'hello' }] };
		await t.mutation(internal.jobs.report, batch);
		await t.mutation(internal.jobs.report, batch);
		await t.mutation(internal.jobs.report, { ...batch, seq: 2, events: [spend(0.02)] });
		await t.mutation(internal.jobs.report, { ...batch, seq: 1 }); // stale
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.01, 0.02]);
		expect(await rows(t, 'jobLog')).toHaveLength(1);
		expect(await job(t, jobId)).toMatchObject({ run: 'abc123', seq: 2 });
	});
	it('accepts a new run from its first batch, and legacy batches without a seq every time', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, run: 'aaaa', seq: 5, events: [spend(0.01)] });
		await t.mutation(internal.jobs.report, { jobId, run: 'bbbb', seq: 1, events: [spend(0.02)] });
		expect(await job(t, jobId)).toMatchObject({ run: 'bbbb', seq: 1 });
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.03)] });
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.03)] });
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.01, 0.02, 0.03, 0.03]);
	});
	it('fails the job, keeping the batch\'s spend, when a done can\'t make an entry', async () => {
		const t = convexTest(schema, modules), jobId = await running(t, 2);
		await t.mutation(internal.jobs.report, { jobId, run: 'abc', seq: 1, events: [spend(0.5), done(jobId, 1)] });
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: expect.stringMatching(/version 1 learnsub instead of version 2/), inputs: [] });
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.5]);
		expect(await rows(t, 'entries')).toEqual([]);
		expect(await rows(t, 'jobKeys')).toEqual([]);
		expect(await rows(t, 'jobProtectedKeys')).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('fails a done whose learnsub is stored under another job\'s key', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [{ ...done(jobId), timingsKey: 'learnsubs/someone-else.lse' }] });
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: expect.stringMatching(/another name/) });
		expect(await rows(t, 'entries')).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('lets the first ending of a batch win', async () => {
		const t = convexTest(schema, modules), jobId = await running(t, 2);
		await t.mutation(internal.jobs.report, { jobId, events: [done(jobId, 2), done(jobId, 2), { type: 'failed', error: 'late' }, { type: 'stage', id: 'gloss' }, spend(0.1)] });
		const ended = await job(t, jobId);
		expect(ended).toMatchObject({ status: 'done', entryId: expect.any(String) });
		expect(ended?.error).toBeUndefined();
		expect(await rows(t, 'entries')).toHaveLength(1);
		expect(await rows(t, 'entryKeys')).toEqual([expect.objectContaining({ entryId: ended!.entryId, wrappedKey: 'wrapped' })]);
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.1]);

		const other = await running(t);
		await t.mutation(internal.jobs.report, { jobId: other, events: [{ type: 'failed', error: 'boom' }, { type: 'stage', id: 'gloss', done: 1 }, done(other)] });
		expect(await job(t, other)).toMatchObject({ status: 'failed', error: 'boom' });
		expect(await rows(t, 'entries')).toHaveLength(1);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('ignores reports for a job that hasn\'t started', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'stage', id: 'gloss' }, done(jobId)] });
		expect(await job(t, jobId)).toMatchObject({ status: 'uploading' });
		expect(await rows(t, 'entries')).toEqual([]);
		expect(await rows(t, 'jobKeys')).toHaveLength(1);
	});
	it('records spend that arrives after the job ended, and nothing else', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error: 'boom' }] });
		await t.mutation(internal.jobs.report, { jobId, run: 'cafe', seq: 1, events: [spend(0.2), { type: 'log', stage: 'x', text: 'after' }, { type: 'stage', id: 'gloss' }, done(jobId)] });
		await t.mutation(internal.jobs.report, { jobId, run: 'cafe', seq: 1, events: [spend(0.2)] }); // its retry
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: 'boom', seq: 1 });
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.2]);
		expect(await rows(t, 'jobLog')).toEqual([]);
		expect(await rows(t, 'entries')).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('keeps URLs out of stored errors and log lines', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		const signed = 'https://bucket.r2.cloudflarestorage.com/jobs/x/audio?X-Amz-Signature=secret';
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'log', stage: 'x', text: `GET ${signed} failed` }, { type: 'failed', error: `Client error for url '${signed}'` }] });
		expect((await t.query(api.jobs.get, { jobId }))?.error).toBe("Client error for url '[url]");
		expect((await t.query(api.jobs.log, { jobId }))[0].text).toBe('GET [url] failed');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});

describe('the /pipeline endpoint', () => {
	const post = (t: TestConvex<typeof schema>, body: unknown, secret = 'pipeline-secret') =>
		t.fetch('/pipeline', { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(body) });
	it('checks the secret and the batch shape before applying it', async () => {
		vi.stubEnv('PIPELINE_SECRET', 'pipeline-secret');
		const t = convexTest(schema, modules), jobId = await running(t);
		expect((await post(t, { job_id: jobId, events: [spend(1)] }, 'pipeline-secreT')).status).toBe(401);
		expect((await post(t, { job_id: jobId, run: 'abc', seq: 0, events: [spend(1)] })).status).toBe(400);
		expect((await post(t, { job_id: jobId, run: 'abc', events: [spend(1)] })).status).toBe(400);
		expect((await post(t, { job_id: jobId, run: 'abc', seq: 1, events: [spend(1)] })).status).toBe(204);
		expect((await post(t, { job_id: jobId, run: 'abc', seq: 1, events: [spend(1)] })).status).toBe(204);
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([1]);
	});
});

describe('job endings', () => {
	it('fails jobs the pipeline must have stopped running, as any other ending', async () => {
		const t = convexTest(schema, modules);
		const stuck = await running(t);
		vi.advanceTimersByTime(4 * HOUR);
		const fresh = await running(t);
		const uploading = await t.mutation(api.jobs.create, { ...input, fp: 'other' });
		vi.advanceTimersByTime(2.6 * HOUR);
		await t.mutation(internal.jobs.failStuck, {});
		expect(await job(t, stuck)).toMatchObject({ status: 'failed', error: 'The pipeline stopped without reporting.', inputs: [] });
		expect((await job(t, fresh))?.status).toBe('running');
		expect((await job(t, uploading))?.status).toBe('uploading');
		expect((await rows(t, 'jobKeys')).map((r) => r.jobId).sort()).toEqual([fresh, uploading].sort());
		expect((await rows(t, 'jobProtectedKeys')).map((r) => r.jobId)).toEqual([fresh]);
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		expect(deleted).toEqual([`jobs/${stuck}/audio`]);
		await vi.advanceTimersByTimeAsync(HOUR); await t.finishInProgressScheduledFunctions();
		expect(deleted).toEqual([`jobs/${stuck}/audio`, `jobs/${stuck}/audio`]); // again, after late PUTs
	});
	it('deletes a job\'s log a month after it ends', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'log', stage: 'x', text: 'line' }, { type: 'failed', error: 'boom' }] });
		// Fake timers can't hold a month (setTimeout's limit is 24.8 days): check the schedule, then run it.
		const scheduled = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
		expect(scheduled.filter((f) => f.name.includes('deleteLog'))).toEqual([expect.objectContaining({ args: [{ jobId }], scheduledTime: Date.now() + 30 * 24 * HOUR })]);
		expect(await rows(t, 'jobLog')).toHaveLength(1);
		await t.mutation(internal.jobs.deleteLog, { jobId });
		expect(await rows(t, 'jobLog')).toEqual([]);
	});
});

describe('the browser that made a job', () => {
	it('needs the original file key to upload or start', async () => {
		vi.stubEnv('PIPELINE_URL', ''); // dispatch then fails the job without leaving the test
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await t.run((ctx) => ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [] }));
		const wrong = 'b'.repeat(64);
		await expect(t.mutation(api.jobs.uploadUrl, { jobId, key: wrong, role: 'audio' })).rejects.toThrow(/original file key/);
		expect(await t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'audio' })).toMatchObject({ key: `jobs/${jobId}/audio` });
		await expect(t.mutation(api.jobs.start, { jobId, key: wrong })).rejects.toThrow(/original file key/);
		expect((await job(t, jobId))?.status).toBe('uploading');
		await t.mutation(api.jobs.start, { jobId, key });
		expect((await job(t, jobId))?.status).toBe('queued');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it.each([0, -1, 361, NaN, Infinity])('refuses a job of %s minutes', async (minutes) => {
		const t = convexTest(schema, modules);
		await expect(t.mutation(api.jobs.create, { ...input, minutes })).rejects.toThrow(/six hours/);
	});
	it('is shown the job without its fingerprint, storage keys or pipeline bookkeeping', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.run((ctx) => ctx.db.patch(jobId, { run: 'abc', seq: 3, dispatch: 'sent', outputs: [{ role: 'timings', key: 'old.json' }] }));
		const shown = await t.query(api.jobs.get, { jobId });
		expect(shown).toMatchObject({ status: 'running', fileName: 'film.mkv', audioTrack: 0 });
		for (const field of ['fp', 'inputs', 'outputs', 'size', 'run', 'seq', 'dispatch']) expect(shown).not.toHaveProperty(field);
		expect(JSON.stringify(shown)).not.toContain(input.fp);
	});
});

describe('dispatch', () => {
	beforeEach(() => {
		vi.stubEnv('LIBRARY_KEY_SECRET', 'c'.repeat(64)); vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
	});
	it.each([
		['an error status', async () => new Response('busy', { status: 503 })],
		['no answer', async () => { throw new TypeError('fetch failed'); }]
	])('keeps the job, as uncertain, after %s: Modal may be running it', async (_, answer) => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await t.run((ctx) => ctx.db.patch(jobId, { status: 'queued', inputs: [{ role: 'audio', key: 'audio' }] }));
		vi.stubGlobal('fetch', vi.fn(answer));
		await t.action(internal.jobs.dispatch, { jobId });
		expect(await job(t, jobId)).toMatchObject({ status: 'queued', dispatch: 'uncertain', inputs: [{ role: 'audio', key: 'audio' }] });
		expect(await rows(t, 'jobKeys')).toHaveLength(1);
	});
	it('fails the job when the pipeline refuses it: a 4xx comes before spawning', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await t.run((ctx) => ctx.db.patch(jobId, { status: 'queued', inputs: [{ role: 'audio', key: 'audio' }] }));
		vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 401 })));
		await t.action(internal.jobs.dispatch, { jobId });
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: 'The pipeline refused the job (401).' });
		expect(await rows(t, 'jobKeys')).toHaveLength(0);
	});
});

describe('spend', () => {
	it('switches everything off once the last hour\'s spend reaches the cap', async () => {
		vi.stubEnv('CONSOLE_KEY', 'console');
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(3)] });
		expect((await t.query(api.settings.get, { key: 'console' }))).toMatchObject({ lockAll: false, spendCapUsd: null });
		await expect(t.mutation(api.settings.set, { key: 'wrong', spendCapUsd: 5 })).rejects.toThrow(/console key/);
		await expect(t.mutation(api.settings.set, { key: 'console', spendCapUsd: -1 })).rejects.toThrow(/positive/);
		await t.mutation(api.settings.set, { key: 'console', spendCapUsd: 5 });
		await t.mutation(internal.jobs.report, { jobId, events: [spend(1)] });
		expect(await t.query(api.settings.get, { key: 'console' })).toMatchObject({ lockAll: false, spendCapUsd: 5 });
		await t.mutation(internal.jobs.report, { jobId, events: [spend(1.5)] });
		expect(await t.query(api.settings.get, { key: 'console' })).toMatchObject({ lockAll: true });
		expect(await t.query(api.settings.open, {})).toMatchObject({ jobs: false });
		await t.mutation(api.settings.set, { key: 'console', spendCapUsd: null });
		expect(await t.query(api.settings.get, { key: 'console' })).toMatchObject({ spendCapUsd: null });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('totals each job\'s spend in the console, over at most 90 days', async () => {
		vi.stubEnv('CONSOLE_KEY', 'console');
		const t = convexTest(schema, modules), old = await running(t);
		await t.mutation(internal.jobs.report, { jobId: old, events: [spend(1)] });
		vi.advanceTimersByTime(100 * 24 * HOUR);
		const jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.25), { ...spend(0.5), generated: true }, { type: 'generated', sides: ['src'] }] });
		expect(await t.query(api.console.spend, { key: 'wrong', days: 30 })).toBeNull();
		const s = await t.query(api.console.spend, { key: 'console', days: 1000 });
		expect(s).toMatchObject({ total: 0.75, generated: 0.5, jobs: 1, films: [{ id: jobId, usd: 0.75 }], genJobs: [{ id: jobId, usd: 0.5 }] });
	});
});

describe('the economy', () => {
	const USD = 1_000_000;
	const economy = (t: TestConvex<typeof schema>) =>
		t.run((ctx) => ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [], economy: true }));
	const account = (t: TestConvex<typeof schema>, balance: number) => t.run((ctx) => ctx.db.insert('users', { email: 'ana@example.com', balance }));
	const as = (t: TestConvex<typeof schema>, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
	const balance = async (t: TestConvex<typeof schema>, id: Id<'users'>) => (await t.run((ctx) => ctx.db.get(id)))!.balance;
	/** A job its maker has uploaded the audio for. */
	async function uploaded(t: TestConvex<typeof schema>, userId: Id<'users'>) {
		const jobId = await as(t, userId).mutation(api.jobs.create, input);
		await as(t, userId).mutation(api.jobs.uploadUrl, { jobId, key, role: 'audio' });
		return jobId;
	}

	it('needs an account to make a learnsub', async () => {
		const t = convexTest(schema, modules);
		await economy(t);
		await expect(t.mutation(api.jobs.create, input)).rejects.toThrow(/Sign in/);
	});
	it('charges the quote at start, and refunds it when the job fails', async () => {
		vi.stubEnv('PIPELINE_URL', ''); // dispatch fails the job
		const t = convexTest(schema, modules);
		await economy(t);
		const ana = await account(t, 2 * USD), jobId = await uploaded(t, ana);
		await expect(t.mutation(api.jobs.start, { jobId, key })).rejects.toThrow(/Sign in/);
		await as(t, ana).mutation(api.jobs.start, { jobId, key });
		const charged = await job(t, jobId);
		expect(charged).toMatchObject({ status: 'queued', userId: ana, cost: 90 * 8_000, price: 90 * 8_000 }); // transcribing: no src_subs
		expect(await balance(t, ana)).toBe(2 * USD - charged!.price!);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect((await job(t, jobId))?.status).toBe('failed');
		expect(await balance(t, ana)).toBe(2 * USD);
		expect((await rows(t, 'ledger')).map((l) => l.kind)).toEqual(['job.charge', 'job.refund']);
	});
	it('starts nothing without enough credits', async () => {
		const t = convexTest(schema, modules);
		await economy(t);
		const ana = await account(t, 1), jobId = await uploaded(t, ana);
		await expect(as(t, ana).mutation(api.jobs.start, { jobId, key })).rejects.toThrow(/Not enough credits/);
		expect((await job(t, jobId))?.status).toBe('uploading');
	});
	it('prices the entry a charged job makes, and opens it to its maker', async () => {
		const t = convexTest(schema, modules);
		const ana = await account(t, 0), jobId = await running(t);
		await t.run((ctx) => ctx.db.patch(jobId, { userId: ana, cost: USD, price: USD }));
		await t.mutation(internal.jobs.report, { jobId, events: [done(jobId)] });
		const { entryId } = (await job(t, jobId))!;
		expect((await t.run((ctx) => ctx.db.get(entryId!)))?.price).toBe(USD);
		expect(await rows(t, 'unlocks')).toMatchObject([{ userId: ana, entryId, n: 1, paid: USD }]);
		expect(await rows(t, 'ledger')).toEqual([]);
	});
	it('refunds a stuck job once', async () => {
		const t = convexTest(schema, modules);
		const ana = await account(t, 0), jobId = await running(t);
		await t.run((ctx) => ctx.db.patch(jobId, { userId: ana, cost: USD, price: USD }));
		vi.advanceTimersByTime(7 * HOUR);
		await t.mutation(internal.jobs.failStuck, {});
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'failed' as const, error: 'late' }] });
		expect(await balance(t, ana)).toBe(USD);
	});
});
