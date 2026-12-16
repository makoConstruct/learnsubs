import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import type { Doc, Id, TableNames } from './_generated/dataModel';
import schema from './schema';
import { DEFAULT_SPEND_CAP_USD } from './settings';
import { jobQ } from './economy';
import { deliver, DONE, entryEvents, gloss, layered, objectOf, skipped, source, subtitles } from './jobs.fixture';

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
	'./console.ts': () => import('./console'), './http.ts': () => import('./http')
};
const key = 'a'.repeat(64);
const input = { fp: 'private-fingerprint', size: 100, lang: 'ja' as const, title: 'Film', minutes: 90, audioTrack: 0, key, ...layered };
const HOUR = 3_600_000;
const outputs = (jobId: Id<'jobs'>) => (['source', 'subtitles', 'gloss'] as const).map((role) => objectOf(jobId, role));
const streams = { type: 'video/x-matroska', seconds: 5400, audio: [{ number: 1, codec: 'A_AAC', language: 'jpn', channels: 2 }],
	subtitles: [{ number: 2, codec: 'S_TEXT/UTF8', language: 'jpn', name: 'Full', default: true, forced: false }],
	subtitlesProbed: true, spoken: { track: 2 }, translation: { file: 'en.srt' } };

beforeEach(() => { vi.useFakeTimers(); deleted.length = 0; vi.stubEnv('PIPELINE_FORMAT_VERSION', '5'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

/** A job the pipeline is working on, with an upload, a protected key and a media registration to clean up. */
async function running(t: TestConvex<typeof schema>, more: { target?: string; trLanguage?: string } = {}) {
	const jobId = await t.mutation(api.jobs.create, { ...input, ...more });
	await t.run(async (ctx) => {
		await ctx.db.patch(jobId, { status: 'running', startedAt: Date.now(), inputs: [{ role: 'audio', key: `jobs/${jobId}/audio` }] });
		await ctx.db.insert('jobProtectedKeys', { jobId, wrappedKey: 'wrapped', context: `job:${jobId}` });
	});
	return jobId;
}
const done = entryEvents;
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
		expect(await rows(t, 'jobRuns')).toMatchObject([{ jobId, run: 'abc123', seq: 2 }]);
	});
	it('leaves the job as it was for a batch of log lines alone', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, run: 'abc', seq: 1, events: [{ type: 'stage', id: 'gloss', done: 1, total: 4 }] });
		const before = await job(t, jobId);
		await t.mutation(internal.jobs.report, { jobId, run: 'abc', seq: 2, events: [{ type: 'log', stage: 'gloss', text: 'line' }] });
		expect(await job(t, jobId)).toEqual(before);
		expect(await rows(t, 'jobLog')).toHaveLength(1);
	});
	it('accepts a new run from its first batch, and legacy batches without a seq every time', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, run: 'aaaa', seq: 5, events: [spend(0.01)] });
		await t.mutation(internal.jobs.report, { jobId, run: 'bbbb', seq: 1, events: [spend(0.02)] });
		expect(await rows(t, 'jobRuns')).toMatchObject([{ run: 'bbbb', seq: 1 }]);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.03)] });
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.03)] });
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.01, 0.02, 0.03, 0.03]);
	});
	it('fails the job, keeping the batch\'s spend, when its source can\'t make an entry', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.run((ctx) => ctx.db.patch(jobId, { formatVersion: 3 }));
		await t.mutation(internal.jobs.report, { jobId, run: 'abc', seq: 1, events: [spend(0.5), ...done(jobId)] });
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: expect.stringMatching(/version 5 learnsub instead of version 3/), inputs: [] });
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.5]);
		expect(await rows(t, 'entries')).toEqual([]);
		expect(await rows(t, 'jobKeys')).toEqual([]);
		expect(await rows(t, 'jobProtectedKeys')).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('fails a job whose source is stored under another name, publishing nothing', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await deliver(t, jobId, [{ ...source(jobId), key: 'learnsubs/jobs/someone-else/source.lse' }]);
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: expect.stringMatching(/another name/) });
		expect(await rows(t, 'entries')).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it.each([
		['another job\'s name', (jobId: Id<'jobs'>) => ({ ...gloss(jobId), key: 'learnsubs/jobs/someone-else/gloss.lse' })],
		['the other kind\'s name', (jobId: Id<'jobs'>) => ({ ...gloss(jobId), key: objectOf(jobId, 'subtitles') })],
		['its source\'s name', (jobId: Id<'jobs'>) => ({ ...gloss(jobId), key: objectOf(jobId, 'source') })]
	])('fails a job whose translation is stored under %s: its source stays, alone', async (_, wrong) => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await deliver(t, jobId, [source(jobId), wrong(jobId), DONE]);
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: expect.stringMatching(/another name/) });
		expect(await rows(t, 'sources')).toMatchObject([{ jobId, object: objectOf(jobId, 'source') }]);
		expect(await rows(t, 'translations')).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('fails a job that says done without any translation', async () => {
		const t = convexTest(schema, modules), sourced = await running(t), bare = await running(t);
		await deliver(t, sourced, [source(sourced), DONE]);
		await deliver(t, bare, [DONE]);
		const ended = await job(t, sourced);
		expect(ended).toMatchObject({ status: 'failed', error: 'The pipeline ended without a translation.', entryId: expect.any(String) });
		expect(await job(t, bare)).toMatchObject({ status: 'failed', error: 'The pipeline ended without a source.' });
		for (const id of [sourced, bare]) expect(await job(t, id)).not.toHaveProperty('charged');
		// The source it stored stays, alone.
		expect(await rows(t, 'entries')).toMatchObject([{ _id: ended!.entryId }]);
		expect(await rows(t, 'sources')).toMatchObject([{ jobId: sourced, entryId: ended!.entryId }]);
		expect(await rows(t, 'translations')).toEqual([]);
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		expect(deleted.filter((k) => k.startsWith('learnsubs/')).sort()).toEqual([objectOf(sourced, 'subtitles'), objectOf(sourced, 'gloss'), ...outputs(bare)].sort());
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('never publishes a second source for a job', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await deliver(t, jobId, [source(jobId), gloss(jobId)]);
		const before = { entries: await rows(t, 'entries'), sources: await rows(t, 'sources'), translations: await rows(t, 'translations') };
		// As a rerun that didn't ask what was published would: its words aren't the ones the gloss refers to.
		await deliver(t, jobId, [{ ...source(jobId), kind: 'transcript', cues: 9, words: 9 }, DONE]);
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: 'The pipeline made a second source for this job.', entryId: before.entries[0]._id });
		expect({ entries: await rows(t, 'entries'), sources: await rows(t, 'sources'), translations: await rows(t, 'translations') }).toEqual(before);
		expect(before.sources).toMatchObject([{ jobId, kind: 'subtitles', words: 5 }]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(deleted.filter((k) => k.startsWith('learnsubs/'))).toEqual([objectOf(jobId, 'subtitles'), objectOf(jobId, 'subtitles')]);
	});
	it('refuses a translation in a language the job did not ask for', async () => {
		const t = convexTest(schema, modules);
		const refused = async (more: { target?: string; trLanguage?: string }, wrong: (jobId: Id<'jobs'>) => ReturnType<typeof gloss | typeof subtitles>) => {
			const jobId = await running(t, more);
			await deliver(t, jobId, [source(jobId), wrong(jobId), DONE]);
			expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: 'The pipeline made a translation this job did not ask for.' });
			return jobId;
		};
		const glossed = await refused({ target: 'en' }, (jobId) => gloss(jobId, 'fr'));
		await refused({ target: 'en', trLanguage: 'es' }, (jobId) => subtitles(jobId, 'en')); // subtitles in the gloss's language, not their own
		await refused({ target: 'en', trLanguage: 'es' }, (jobId) => gloss(jobId, 'es')); // and a gloss in the subtitles'
		await refused({ target: 'en' }, (jobId) => subtitles(jobId, 'en')); // subtitles from a job that was given none
		await refused({ target: 'zh' }, (jobId) => gloss(jobId, 'zh', 2, 'TW')); // a new job glosses without a region
		await refused({ target: 'en', trLanguage: 'es' }, (jobId) => ({ ...subtitles(jobId, 'es'), region: 'TW' })); // and subtitles never have one
		expect(await rows(t, 'translations')).toEqual([]);
		// Each source stays, alone, and its entry opens.
		expect(await rows(t, 'sources')).toHaveLength(6);
		expect((await t.query(api.entries.layers, { entryId: (await job(t, glossed))!.entryId! })).sources).toMatchObject([{ translations: [] }]);
		const asked = await running(t, { target: 'en', trLanguage: 'es' });
		await deliver(t, asked, [source(asked), subtitles(asked, 'es'), gloss(asked, 'en'), DONE]);
		expect((await job(t, asked))?.status).toBe('done');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('publishes subtitles and a gloss added to a source in one job, and nothing else of it', async () => {
		const t = convexTest(schema, modules), made = await running(t);
		await deliver(t, made, entryEvents(made));
		const sourceId = (await rows(t, 'sources'))[0]._id, add = { sourceId, fp: input.fp, size: input.size, key };
		// Subtitles in the film's language, or none counted, aren't added.
		await expect(t.mutation(api.jobs.addTranslation, { ...add, target: 'de', trLanguage: 'ja', trChars: 10 })).rejects.toMatchObject({ data: { code: 'make.badSubtitleLanguage' } });
		await expect(t.mutation(api.jobs.addTranslation, { ...add, target: 'de', trLanguage: 'es' })).rejects.toMatchObject({ data: { code: 'make.reloadFile' } });
		// Nor subtitles in a language the source has them in, nor a gloss in one it has.
		await expect(t.mutation(api.jobs.addTranslation, { ...add, target: 'en', trLanguage: 'es', trChars: 10 })).rejects.toMatchObject({ data: { code: 'make.alreadyHasGloss' } });
		const both = await t.mutation(api.jobs.addTranslation, { ...add, target: 'de', trLanguage: 'es', trChars: 10 });
		expect(await job(t, both)).toMatchObject({ kind: 'gloss', target: 'de', trLanguage: 'es', status: 'uploading' });
		expect((await job(t, both))!.stages.map((s) => s.id)).toEqual(['extract', 'gloss', 'pair', 'influence']);
		await t.mutation(api.jobs.uploadUrl, { jobId: both, key, role: 'tr_subs', bytes: 1 });
		await t.mutation(api.jobs.start, { jobId: both, key });
		expect(await job(t, both)).toMatchObject({ status: 'queued', q: { translations: 2, trChars: 10 } });
		expect((await job(t, both))!.q).not.toHaveProperty('noGloss');
		// One at a time per language: either of its two.
		for (const target of ['es', 'de'])
			await expect(t.mutation(api.jobs.addTranslation, { ...add, target })).rejects.toMatchObject({ data: { code: 'make.glossInProgress' } });
		await t.run((ctx) => ctx.db.patch(both, { status: 'running' }));
		await deliver(t, both, [subtitles(both, 'es'), gloss(both, 'de'), DONE]);
		expect(await job(t, both)).toMatchObject({ status: 'done' });
		expect((await rows(t, 'translations')).filter((x) => x.jobId === both).map((x) => [x.kind, x.language, x.sourceId])).toEqual([['subtitles', 'es', sourceId], ['gloss', 'de', sourceId]]);
		// Its translations, in their own languages only.
		const again = await t.mutation(api.jobs.addTranslation, { ...add, target: 'fr', trLanguage: 'it', trChars: 10 });
		await t.run((ctx) => ctx.db.patch(again, { status: 'running', startedAt: Date.now() }));
		await deliver(t, again, [subtitles(again, 'fr'), DONE]);
		expect(await job(t, again)).toMatchObject({ status: 'failed', error: 'The pipeline made something other than this translation.' });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('prices a source\'s subtitles alone, a gloss alone, and both', () => {
		const add = { lang: 'ja', minutes: 90, srcChars: 1000, trChars: 500, hasSrcSubs: false, addition: true };
		expect(jobQ({ ...add, hasTrSubs: true }, 300)).toMatchObject({ translations: 1, noGloss: true });
		expect(jobQ({ ...add, hasTrSubs: false }, 300)).toMatchObject({ translations: 1 });
		expect(jobQ({ ...add, hasTrSubs: true, gloss: true }, 300)).toMatchObject({ translations: 2, trChars: 500 });
		expect(jobQ({ ...add, hasTrSubs: true, gloss: true }, 300)).not.toHaveProperty('noGloss');
	});
	it('refuses a translation that comes before its source', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await deliver(t, jobId, [gloss(jobId), source(jobId)]);
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: 'The pipeline made a translation before its source.' });
		expect(await rows(t, 'entries')).toEqual([]);
		expect(await rows(t, 'translations')).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('records a skipped translation, but not one the job has published', async () => {
		const t = convexTest(schema, modules), jobId = await running(t, { trLanguage: 'es' }), signed = 'https://bucket.invalid/jobs/x/tr_subs?X-Amz-Signature=secret';
		await deliver(t, jobId, [source(jobId), { ...skipped('subtitles', 'es', 'subsCoverage'), error: `Refused: GET ${signed} covers too little` }]);
		expect(await job(t, jobId)).toMatchObject({ status: 'running', skipped: { kind: 'subtitles', code: 'subsCoverage', error: 'Refused: GET [url] covers too little' } });
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'running', skippedCode: 'subsCoverage' });
		// The pipeline says a translation was skipped when it couldn't confirm its report was delivered: this one was.
		await deliver(t, jobId, [gloss(jobId), skipped('gloss', 'en'), DONE]);
		expect(await job(t, jobId)).toMatchObject({ status: 'done', skipped: { kind: 'subtitles' } });
		expect(await rows(t, 'translations')).toMatchObject([{ kind: 'gloss', language: 'en', current: true }]);
		// A skipped gloss has no words on the job's page: only the skipped subtitles' code is given out.
		const other = await running(t, { trLanguage: 'es' });
		await deliver(t, other, [source(other), subtitles(other, 'es'), skipped('gloss', 'en', 'freeLimit'), DONE]);
		expect(await job(t, other)).toMatchObject({ status: 'done', skipped: { kind: 'gloss', code: 'freeLimit' } });
		expect(await t.query(api.jobs.get, { jobId: other })).not.toHaveProperty('skippedCode');
		expect(JSON.stringify(await t.query(api.jobs.get, { jobId: other }))).not.toContain('could not be made');
		// A rerun can make what its first run went on without: then nothing was skipped.
		const rerun = await running(t, { trLanguage: 'es' });
		await deliver(t, rerun, [source(rerun), skipped('subtitles', 'es', 'subsCoverage'), gloss(rerun)]);
		expect(await job(t, rerun)).toMatchObject({ status: 'running', skipped: { kind: 'subtitles' } });
		await deliver(t, rerun, [subtitles(rerun, 'es'), DONE]);
		expect(await job(t, rerun)).toMatchObject({ status: 'done' });
		expect(await job(t, rerun)).not.toHaveProperty('skipped');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('marks every stage done when the job is, whatever a skipped translation left running', async () => {
		const t = convexTest(schema, modules), jobId = await running(t, { trLanguage: 'es' });
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'stage', id: 'gloss', done: 3, total: 40 }] });
		expect((await job(t, jobId))!.stages.find((s) => s.id === 'gloss')).toMatchObject({ state: 'active', done: 3, total: 40 });
		await deliver(t, jobId, [source(jobId), subtitles(jobId, 'es'), skipped('gloss', 'en'), DONE]);
		const ended = await job(t, jobId);
		expect(ended!.status).toBe('done');
		expect(ended!.stages.map((s) => s.state)).toEqual(ended!.stages.map(() => 'done'));
		expect(ended!.stages.map((s) => s.id)).toEqual(['extract', 'transcribe', 'align', 'gloss', 'pair', 'influence']);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('lets the first ending of a batch win', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [...done(jobId), DONE, { type: 'failed', error: 'late' }, { type: 'stage', id: 'gloss' }, spend(0.1)] });
		const ended = await job(t, jobId);
		expect(ended).toMatchObject({ status: 'done', entryId: expect.any(String) });
		expect(ended?.error).toBeUndefined();
		expect(await rows(t, 'entries')).toHaveLength(1);
		expect(await rows(t, 'entryKeys')).toEqual([expect.objectContaining({ entryId: ended!.entryId, wrappedKey: 'wrapped' })]);
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.1]);

		const other = await running(t);
		await t.mutation(internal.jobs.report, { jobId: other, events: [{ type: 'failed', error: 'boom' }, { type: 'stage', id: 'gloss', done: 1 }, ...done(other)] });
		expect(await job(t, other)).toMatchObject({ status: 'failed', error: 'boom' });
		expect(await rows(t, 'entries')).toHaveLength(1);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('ignores reports for a job that hasn\'t started', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'stage', id: 'gloss' }, ...done(jobId)] });
		expect(await job(t, jobId)).toMatchObject({ status: 'uploading' });
		expect(await rows(t, 'entries')).toEqual([]);
		expect(await rows(t, 'jobKeys')).toHaveLength(1);
	});
	it('records spend that arrives after the job ended, and nothing else', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error: 'boom' }] });
		await t.mutation(internal.jobs.report, { jobId, run: 'cafe', seq: 1, events: [spend(0.2), { type: 'log', stage: 'x', text: 'after' }, { type: 'stage', id: 'gloss' }, skipped('gloss', 'en'), ...done(jobId)] });
		await t.mutation(internal.jobs.report, { jobId, run: 'cafe', seq: 1, events: [spend(0.2)] }); // its retry
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: 'boom' });
		expect(await rows(t, 'jobRuns')).toMatchObject([{ seq: 1 }]);
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.2]);
		expect(await rows(t, 'jobLog')).toEqual([]);
		expect(await rows(t, 'entries')).toEqual([]);
		expect(await job(t, jobId)).not.toHaveProperty('skipped');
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
		expect(await job(t, stuck)).toMatchObject({ status: 'failed', error: 'The pipeline stopped without reporting.', errorCode: 'noReport', inputs: [] });
		expect((await job(t, fresh))?.status).toBe('running');
		expect((await job(t, uploading))?.status).toBe('uploading');
		expect((await rows(t, 'jobKeys')).map((r) => r.jobId).sort()).toEqual([fresh, uploading].sort());
		expect((await rows(t, 'jobProtectedKeys')).map((r) => r.jobId)).toEqual([fresh]);
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		expect(deleted).toEqual([`jobs/${stuck}/audio`, ...outputs(stuck)]);
		await vi.advanceTimersByTimeAsync(HOUR); await t.finishInProgressScheduledFunctions();
		expect(deleted).toEqual([`jobs/${stuck}/audio`, ...outputs(stuck), `jobs/${stuck}/audio`, ...outputs(stuck)]); // again, after late PUTs
	});
	it('stores the code of a failure its page says why, beside the English detail, and none for any other', async () => {
		const t = convexTest(schema, modules), coded = await running(t), plain = await running(t);
		await t.mutation(internal.jobs.report, { jobId: coded, events: [{ type: 'failed', error: 'Refused: the audio is 10.0 min long', code: 'audioLonger' }] });
		await t.mutation(internal.jobs.report, { jobId: plain, events: [{ type: 'failed', error: 'RuntimeError: boom' }] });
		expect(await t.query(api.jobs.get, { jobId: coded })).toMatchObject({ status: 'failed', error: 'Refused: the audio is 10.0 min long', errorCode: 'audioLonger' });
		expect(await t.query(api.jobs.get, { jobId: plain })).toMatchObject({ status: 'failed', error: 'RuntimeError: boom' });
		expect(await job(t, plain)).not.toHaveProperty('errorCode');
		const cancelled = await t.mutation(api.jobs.create, input), expired = await t.mutation(api.jobs.create, { ...input, fp: 'other' });
		await t.mutation(api.jobs.cancelUpload, { jobId: cancelled, key });
		await t.mutation(internal.jobs.expireUpload, { jobId: expired });
		expect(await job(t, cancelled)).toMatchObject({ status: 'failed', error: 'Upload cancelled.', errorCode: 'cancelled' });
		expect(await job(t, expired)).toMatchObject({ status: 'failed', errorCode: 'expired' });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('keeps a failed job\'s subtitle uploads for reports, and deletes them two weeks later', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		const subs = [`jobs/${jobId}/src_subs`, `jobs/${jobId}/tr_subs`];
		await t.run((ctx) => ctx.db.patch(jobId, { inputs: [{ role: 'audio', key: `jobs/${jobId}/audio` }, ...subs.map((key, i) => ({ role: ['src_subs', 'tr_subs'][i], key }))] }));
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error: 'boom' }] });
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', inputs: [], retained: subs });
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		await vi.advanceTimersByTimeAsync(HOUR); await t.finishInProgressScheduledFunctions();
		expect(deleted).toEqual([`jobs/${jobId}/audio`, ...outputs(jobId), `jobs/${jobId}/audio`, ...outputs(jobId)]);
		const scheduled = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
		expect(scheduled.filter((f) => f.name.includes('dropRetained'))).toEqual([expect.objectContaining({ args: [{ jobId }], scheduledTime: expect.any(Number) })]);
		await t.mutation(internal.jobs.dropRetained, { jobId });
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		expect(deleted.slice(8)).toEqual(subs);
		expect(await job(t, jobId)).not.toHaveProperty('retained');
	});
	it('deletes an uploaded layer no row points at when the job ends', async () => {
		const t = convexTest(schema, modules), failed = await running(t), refused = await running(t), late = await running(t), ok = await running(t), part = await running(t);
		const stored = (jobId: Id<'jobs'>) => deleted.filter((k) => k.includes(jobId) && k.startsWith('learnsubs/'));
		await t.mutation(internal.jobs.report, { jobId: failed, events: [{ type: 'failed', error: 'could not be reported' }] });
		await deliver(t, refused, [{ ...source(refused), key: 'elsewhere' }]);
		await t.mutation(internal.jobs.report, { jobId: late, events: [{ type: 'failed', error: 'boom' }, ...done(late)] });
		// Done, having uploaded subtitles it never got to report; and failed after its source.
		await deliver(t, ok, done(ok));
		await deliver(t, part, [source(part), { type: 'failed', error: 'boom' }]);
		const check = () => {
			for (const id of [failed, refused, late]) expect(stored(id)).toEqual(outputs(id));
			expect(stored(ok)).toEqual([objectOf(ok, 'subtitles')]);
			expect(stored(part)).toEqual([objectOf(part, 'subtitles'), objectOf(part, 'gloss')]);
		};
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		check();
		// Every object left is one a row points at, and every row's object is left.
		const named = [...await rows(t, 'sources'), ...await rows(t, 'translations')].map((row) => row.object);
		expect(named.sort()).toEqual([objectOf(ok, 'source'), objectOf(ok, 'gloss'), objectOf(part, 'source')].sort());
		expect(deleted.filter((k) => named.includes(k))).toEqual([]);
		deleted.length = 0; // and again, after a late upload through a URL already issued
		await vi.advanceTimersByTimeAsync(HOUR); await t.finishInProgressScheduledFunctions();
		check();
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('keeps the source when the job then fails, and charges what it spent', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		// A paid job, as economy.ts admit leaves one: its high held against the balance.
		const userId = await t.run((ctx) => ctx.db.insert('users', { balance: 5_000_000, held: 1_000_000 }));
		await t.run((ctx) => ctx.db.patch(jobId, { userId, margin: 0.5, estimate: { low: 1, high: 1_000_000 } }));
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.25)] });
		await deliver(t, jobId, [source(jobId), skipped('gloss', 'en'), { type: 'failed', error: 'RuntimeError: the gloss could not be written' }]);
		const ended = (await job(t, jobId))!, entryId = ended.entryId!;
		expect(ended).toMatchObject({ status: 'failed', error: 'RuntimeError: the gloss could not be written', cost: 250_000, skipped: { kind: 'gloss' } });
		expect(ended).toMatchObject({ charged: 375_000 });
		expect(await t.run((ctx) => ctx.db.get(userId))).toMatchObject({ balance: 5_000_000 - 375_000, held: 0 });
		// Its entry stays, with its source alone, its key and its file: it opens, and a later job can add its gloss.
		expect(await rows(t, 'entries')).toMatchObject([{ _id: entryId, no: 1 }]);
		expect(await rows(t, 'sources')).toMatchObject([{ entryId, jobId, object: objectOf(jobId, 'source') }]);
		expect(await rows(t, 'translations')).toEqual([]);
		expect(await rows(t, 'entryKeys')).toMatchObject([{ entryId, wrappedKey: 'wrapped' }]);
		expect(await rows(t, 'files')).toMatchObject([{ entryId, fp: input.fp }]);
		expect(await rows(t, 'jobKeys')).toEqual([]);
		expect(await rows(t, 'jobProtectedKeys')).toEqual([]);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', entryId });
		expect((await t.query(api.entries.layers, { entryId })).sources).toMatchObject([{ translations: [] }]);
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		await vi.advanceTimersByTimeAsync(HOUR); await t.finishInProgressScheduledFunctions();
		const unpublished = [objectOf(jobId, 'subtitles'), objectOf(jobId, 'gloss')];
		expect(deleted).toEqual([`jobs/${jobId}/audio`, ...unpublished, `jobs/${jobId}/audio`, ...unpublished]);
		// The same when the pipeline stops without a word.
		const stuck = await running(t);
		await deliver(t, stuck, [source(stuck)]);
		vi.advanceTimersByTime(7 * HOUR);
		await t.mutation(internal.jobs.failStuck, {});
		expect(await job(t, stuck)).toMatchObject({ status: 'failed', errorCode: 'noReport', entryId: expect.any(String) });
		expect((await rows(t, 'sources')).map((s) => s.jobId)).toEqual([jobId, stuck]);
		deleted.length = 0;
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		expect(deleted).toEqual([`jobs/${stuck}/audio`, objectOf(stuck, 'subtitles'), objectOf(stuck, 'gloss')]);
	});
	/** A paid job, as economy.ts admit leaves one: its high held against the balance, and $0.25 spent. */
	const paid = async (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => {
		const userId = await t.run((ctx) => ctx.db.insert('users', { balance: 5_000_000, held: 1_000_000 }));
		await t.run((ctx) => ctx.db.patch(jobId, { userId, margin: 0.5, estimate: { low: 1, high: 1_000_000 } }));
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.25)] });
		return userId;
	};
	const charged = async (t: TestConvex<typeof schema>, jobId: Id<'jobs'>, userId: Id<'users'>) => {
		const ended = (await job(t, jobId))!;
		expect(ended).toMatchObject({ status: 'done', cost: 250_000, charged: 375_000, finishedAt: Date.now(), inputs: [] });
		// Its page shows an error only for a failed job: this one has none.
		for (const field of ['error', 'errorCode', 'retained']) expect(ended).not.toHaveProperty(field);
		expect(ended.stages.map((s) => s.state)).toEqual(ended.stages.map(() => 'done'));
		expect(await rows(t, 'ledger')).toMatchObject([{ userId, delta: -375_000, kind: 'job', key: `job:${jobId}` }]);
		expect(await t.run((ctx) => ctx.db.get(userId))).toMatchObject({ balance: 5_000_000 - 375_000, held: 0 });
		expect(await rows(t, 'jobKeys')).toEqual([]);
	};
	it('ends a job done and charged when the pipeline fails after its source and a translation, with the detail in its log', async () => {
		const t = convexTest(schema, modules), jobId = await running(t), userId = await paid(t, jobId);
		const signed = 'https://callback.invalid/pipeline?token=secret';
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'stage', id: 'influence', done: 2, total: 9 }] });
		await deliver(t, jobId, [source(jobId), gloss(jobId), { type: 'failed', error: `RuntimeError: the finished job could not be reported to ${signed}`, code: 'someCode' }]);
		await charged(t, jobId, userId);
		expect(await rows(t, 'jobLog')).toMatchObject([{ jobId, stage: 'influence', kind: 'warn', text: 'RuntimeError: the finished job could not be reported to [url]' }]);
		expect((await t.query(api.jobs.log, { jobId })).map((l) => l.text)).toEqual(['RuntimeError: the finished job could not be reported to [url]']);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'done', sourceId: (await rows(t, 'sources'))[0]._id });
		expect(await rows(t, 'translations')).toMatchObject([{ jobId, kind: 'gloss', current: true }]);
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		expect(deleted).toEqual([`jobs/${jobId}/audio`, objectOf(jobId, 'subtitles')]);
		// So does an added translation that was published before its job failed.
		const sourceId = (await rows(t, 'sources'))[0]._id;
		const added = await t.mutation(api.jobs.addTranslation, { sourceId, fp: input.fp, size: input.size, key, target: 'de' });
		await deliver(t, added, [gloss(added, 'de'), { type: 'failed', error: 'boom' }]);
		expect(await job(t, added)).toMatchObject({ status: 'done' });
		expect(await job(t, added)).not.toHaveProperty('error');
		expect((await t.query(api.jobs.log, { jobId: added })).map((l) => [l.kind, l.text])).toEqual([['warn', 'boom']]);
		// One that published nothing fails with the pipeline's words, as ever.
		const nothing = await t.mutation(api.jobs.addTranslation, { sourceId, fp: input.fp, size: input.size, key, target: 'fr' });
		await deliver(t, nothing, [{ type: 'failed', error: 'boom', code: 'freeLimit' }]);
		expect(await job(t, nothing)).toMatchObject({ status: 'failed', error: 'boom', errorCode: 'freeLimit' });
		expect(await t.query(api.jobs.log, { jobId: nothing })).toEqual([]);
	});
	describe('a job the pipeline never took', () => {
		const MINUTE = 60_000;
		/** A job started so long ago that hasn't reported: `dispatch` as the dispatch left it, unset when it never ran. */
		const queued = async (t: TestConvex<typeof schema>, dispatch?: 'sent' | 'uncertain', fp = 'queued') => {
			const jobId = await t.mutation(api.jobs.create, { ...input, fp });
			await t.run((ctx) => ctx.db.patch(jobId, { status: 'queued', startedAt: Date.now(), inputs: [{ role: 'audio', key: `jobs/${jobId}/audio` }], ...(dispatch && { dispatch }) }));
			return jobId;
		};
		it.each([['whose dispatch never ran', undefined], ['whose dispatch got no answer', 'uncertain' as const]])('fails after 20 minutes, with nothing charged: one %s', async (_, dispatch) => {
			const t = convexTest(schema, modules), jobId = await queued(t, dispatch);
			vi.advanceTimersByTime(19 * MINUTE);
			await t.mutation(internal.jobs.failStuck, {});
			expect((await job(t, jobId))?.status).toBe('queued');
			vi.advanceTimersByTime(2 * MINUTE);
			await t.mutation(internal.jobs.failStuck, {});
			expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: 'The pipeline never took the job.', errorCode: 'noReport', inputs: [] });
			expect((await job(t, jobId))?.charged).toBeUndefined();
			await t.finishAllScheduledFunctions(vi.runAllTimers);
		});
		it('waits for one the pipeline took, which may be waiting its turn there, as long as for any job', async () => {
			const t = convexTest(schema, modules), jobId = await queued(t, 'sent');
			vi.advanceTimersByTime(3 * HOUR);
			await t.mutation(internal.jobs.failStuck, {});
			expect((await job(t, jobId))?.status).toBe('queued');
			vi.advanceTimersByTime(4 * HOUR);
			await t.mutation(internal.jobs.failStuck, {});
			expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: 'The pipeline stopped without reporting.', errorCode: 'noReport' });
			await t.finishAllScheduledFunctions(vi.runAllTimers);
		});
		it('waits for one that has reported, whatever its dispatch heard', async () => {
			const t = convexTest(schema, modules), jobId = await queued(t, 'uncertain');
			await t.mutation(internal.jobs.report, { jobId, run: 'run1', seq: 1, events: [{ type: 'log', stage: 'gloss', text: 'here' }] });
			vi.advanceTimersByTime(30 * MINUTE);
			await t.mutation(internal.jobs.failStuck, {});
			expect((await job(t, jobId))?.status).not.toBe('failed');
		});
		it('gives a free job\'s slot back', async () => {
			const t = convexTest(schema, modules), jobId = await queued(t);
			await t.run(async (ctx) => { await ctx.db.patch(jobId, { free: 'anon' }); await ctx.db.insert('counters', { name: 'freeAnon', value: 4 }); });
			vi.advanceTimersByTime(21 * MINUTE);
			await t.mutation(internal.jobs.failStuck, {});
			expect((await t.run((ctx) => ctx.db.query('counters').collect())).find((c) => c.name === 'freeAnon')?.value).toBe(5);
			await t.finishAllScheduledFunctions(vi.runAllTimers);
		});
	});
	it('ends a job done and charged when the pipeline stops without reporting after its source and a translation', async () => {
		const t = convexTest(schema, modules), jobId = await running(t, { trLanguage: 'es' }), userId = await paid(t, jobId);
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'stage', id: 'gloss', done: 1, total: 4 }] });
		await deliver(t, jobId, [source(jobId), subtitles(jobId, 'es')]);
		vi.advanceTimersByTime(7 * HOUR);
		await t.mutation(internal.jobs.failStuck, {});
		await charged(t, jobId, userId);
		expect(await rows(t, 'jobLog')).toMatchObject([{ jobId, stage: 'gloss', kind: 'warn', text: 'The pipeline stopped without reporting.' }]);
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		expect(deleted).toEqual([`jobs/${jobId}/audio`, objectOf(jobId, 'gloss')]);
		// A job from before jobs said their kind published nothing this way: it fails, and doesn't stop the sweep.
		const old = await t.run((ctx) => ctx.db.insert('jobs', { fp: 'old', size: 1, lang: 'ja', title: 'Old', minutes: 9, status: 'running', stages: [], inputs: [], startedAt: Date.now() }));
		const stuck = await running(t);
		vi.advanceTimersByTime(7 * HOUR);
		await t.mutation(internal.jobs.failStuck, {});
		for (const id of [old, stuck]) expect(await job(t, id)).toMatchObject({ status: 'failed', errorCode: 'noReport' });
	});
	it('signs no upload over a layer the job has published', async () => {
		const t = convexTest(schema, modules), jobId = await running(t, { trLanguage: 'es' });
		const ask = (roles: string[]) => t.mutation(internal.jobs.outputUploadUrls, { jobId, roles });
		expect(Object.keys(await ask(['source', 'subtitles', 'gloss'])).sort()).toEqual(['gloss', 'source', 'subtitles']);
		await deliver(t, jobId, [source(jobId)]);
		await expect(ask(['source'])).rejects.toThrow(/source is published/);
		await expect(ask(['gloss', 'source'])).rejects.toThrow(/source is published/); // none of a request that names one
		expect(await ask(['gloss'])).toEqual({ gloss: { key: objectOf(jobId, 'gloss'), url: `https://objects/${objectOf(jobId, 'gloss')}?put` } });
		expect(Object.keys(await ask(['subtitles', 'gloss'])).sort()).toEqual(['gloss', 'subtitles']);
		await deliver(t, jobId, [gloss(jobId)]);
		await expect(ask(['gloss'])).rejects.toThrow(/gloss is published/);
		expect(Object.keys(await ask(['subtitles']))).toEqual(['subtitles']);
		// An added translation's job stores under its own keys: another job's layers on the source don't refuse it.
		const sourceId = (await rows(t, 'sources'))[0]._id;
		await deliver(t, jobId, [{ type: 'done' }]);
		const added = await t.mutation(api.jobs.addTranslation, { sourceId, fp: input.fp, size: input.size, key, target: 'de' });
		const urls = await t.mutation(internal.jobs.outputUploadUrls, { jobId: added, roles: ['gloss'] });
		expect(urls).toMatchObject({ gloss: { key: objectOf(added, 'gloss') } });
		await deliver(t, added, [gloss(added, 'de')]);
		await expect(t.mutation(internal.jobs.outputUploadUrls, { jobId: added, roles: ['gloss'] })).rejects.toThrow(/gloss is published/);
		expect((await rows(t, 'translations')).map((x) => x.object)).toEqual([objectOf(jobId, 'gloss'), objectOf(added, 'gloss')]);
	});
	it('names a job\'s output objects by role, and no others', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		const urls = await t.mutation(internal.jobs.outputUploadUrls, { jobId, roles: ['source', 'subtitles', 'gloss', 'translation-0', 'learnsub', 'constructor'] });
		expect(Object.fromEntries(Object.entries(urls).map(([role, u]) => [role, (u as { key: string }).key]))).toEqual({
			source: objectOf(jobId, 'source'), subtitles: objectOf(jobId, 'subtitles'), gloss: objectOf(jobId, 'gloss') });
		// Its debug artefact has a name of its own, which no layer takes and a rerun stores over.
		const debug = { debug: { key: `learnsubs/jobs/${jobId}/debug.lse`, url: `https://objects/learnsubs/jobs/${jobId}/debug.lse?put` } };
		expect(await t.mutation(internal.jobs.outputUploadUrls, { jobId, roles: ['debug'] })).toEqual(debug);
		await deliver(t, jobId, [source(jobId)]);
		expect(await t.mutation(internal.jobs.outputUploadUrls, { jobId, roles: ['debug'] })).toEqual(debug);
	});
	it('keeps nothing from a cancelled upload or a finished job', async () => {
		const t = convexTest(schema, modules);
		const uploading = await t.mutation(api.jobs.create, input);
		await t.mutation(api.jobs.uploadUrl, { jobId: uploading, key, role: 'src_subs', bytes: 1 });
		await t.mutation(api.jobs.cancelUpload, { jobId: uploading, key });
		const ok = await running(t);
		await t.run((ctx) => ctx.db.patch(ok, { inputs: [{ role: 'src_subs', key: `jobs/${ok}/src_subs` }] }));
		await deliver(t, ok, done(ok));
		for (const id of [uploading, ok]) expect(await job(t, id)).not.toHaveProperty('retained');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(deleted).toEqual(expect.arrayContaining([`jobs/${uploading}/src_subs`, `jobs/${ok}/src_subs`]));
	});
	it('deletes a job\'s log and last batch a month after it ends', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, run: 'abc', seq: 1, events: [{ type: 'log', stage: 'x', text: 'line' }, { type: 'failed', error: 'boom' }] });
		// Fake timers can't hold a month (setTimeout's limit is 24.8 days): check the schedule, then run it.
		const scheduled = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
		expect(scheduled.filter((f) => f.name.includes('deleteLog'))).toEqual([expect.objectContaining({ args: [{ jobId }], scheduledTime: Date.now() + 30 * 24 * HOUR })]);
		expect(await rows(t, 'jobLog')).toHaveLength(1);
		await t.mutation(internal.jobs.deleteLog, { jobId });
		expect(await rows(t, 'jobLog')).toEqual([]);
		expect(await rows(t, 'jobRuns')).toEqual([]);
	});
});

describe('how much a job can bring', () => {
	it('uploads are of a stated size, within what can be processed, and one too large says so in the viewer\'s language', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await expect(t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'audio' })).rejects.toThrow(/make.reloadFile/);
		await expect(t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'audio', bytes: 2 ** 28 + 1 })).rejects.toMatchObject({ data: { code: 'make.fileTooLarge' } });
		await expect(t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'src_subs', bytes: 2 ** 26 + 1 })).rejects.toMatchObject({ data: { code: 'make.fileTooLarge' } });
		await expect(t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'signs', bytes: 2 * 2 ** 20 + 1 })).rejects.toMatchObject({ data: { code: 'make.fileTooLarge' } });
		expect(await t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'signs', bytes: 2 * 2 ** 20 })).toMatchObject({ key: `jobs/${jobId}/signs` });
		await expect(t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'audio', bytes: -1 })).rejects.toThrow(/bad size/);
		expect(await t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'audio', bytes: 2 ** 28 })).toMatchObject({ key: `jobs/${jobId}/audio` });
	});
	it('text no file has, and more dialogue than can be processed, are refused, the dialogue with a catalogue code', async () => {
		const t = convexTest(schema, modules);
		for (const bad of [{ fp: 'x'.repeat(201) }, { title: 'x'.repeat(301) }, { size: -1 }])
			await expect(t.mutation(api.jobs.create, { ...input, ...bad })).rejects.toThrow(/bad file/);
		await expect(t.mutation(api.jobs.create, { ...input, trChars: 5_000_001 })).rejects.toMatchObject({ data: { code: 'make.subsTooLong' } });
		await t.mutation(api.jobs.create, { ...input, trChars: 5_000_000 });
	});
});

describe('the browser that made a job', () => {
	it('needs the original file key to upload or start', async () => {
		vi.stubEnv('PIPELINE_URL', ''); // dispatch then fails the job without leaving the test
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await t.run((ctx) => ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [] }));
		const wrong = 'b'.repeat(64);
		await expect(t.mutation(api.jobs.uploadUrl, { jobId, key: wrong, role: 'audio', bytes: 1 })).rejects.toThrow(/original file key/);
		expect(await t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'audio', bytes: 1 })).toMatchObject({ key: `jobs/${jobId}/audio` });
		await expect(t.mutation(api.jobs.start, { jobId, key: wrong })).rejects.toThrow(/original file key/);
		expect((await job(t, jobId))?.status).toBe('uploading');
		await t.mutation(api.jobs.start, { jobId, key });
		expect((await job(t, jobId))?.status).toBe('queued');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('keeps a small summary of the video\'s streams, and refuses a large one', async () => {
		const t = convexTest(schema, modules);
		const jobId = await t.mutation(api.jobs.create, { ...input, streams });
		expect((await job(t, jobId))?.streams).toEqual(streams);
		const many = { ...streams, subtitles: Array.from({ length: 33 }, () => streams.subtitles[0]) };
		await expect(t.mutation(api.jobs.create, { ...input, streams: many })).rejects.toThrow(/bad streams/);
		await expect(t.mutation(api.jobs.create, { ...input, streams: { ...streams, type: 'x'.repeat(121) } })).rejects.toThrow(/bad streams/);
	});
	it.each([0, -1, 361, NaN, Infinity])('refuses a job of %s minutes', async (minutes) => {
		const t = convexTest(schema, modules);
		await expect(t.mutation(api.jobs.create, { ...input, minutes })).rejects.toThrow(/make\.badLength/);
	});
	it('is shown the job without its fingerprint, storage keys or pipeline bookkeeping', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.run((ctx) => ctx.db.patch(jobId, { dispatch: 'sent',
			streams, retained: ['jobs/x/src_subs'] }));
		const shown = await t.query(api.jobs.get, { jobId });
		expect(shown).toMatchObject({ status: 'running', audioTrack: 0 });
		for (const field of ['fp', 'inputs', 'size', 'dispatch', 'streams', 'retained']) expect(shown).not.toHaveProperty(field);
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
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(3)] });
		expect((await t.query(internal.settings.get, {}))).toMatchObject({ lockAll: false, spendCapUsd: null });
		await expect(t.mutation(internal.settings.set, { spendCapUsd: -1 })).rejects.toThrow(/positive/);
		await t.mutation(internal.settings.set, { spendCapUsd: 5 });
		await t.mutation(internal.jobs.report, { jobId, events: [spend(1)] });
		expect(await t.query(internal.settings.get, {})).toMatchObject({ lockAll: false, spendCapUsd: 5 });
		await t.mutation(internal.jobs.report, { jobId, events: [spend(1.5)] });
		expect(await t.query(internal.settings.get, {})).toMatchObject({ lockAll: true });
		expect(await t.query(api.settings.open, {})).toMatchObject({ jobs: false });
		await t.mutation(internal.settings.set, { spendCapUsd: null });
		expect(await t.query(internal.settings.get, {})).toMatchObject({ spendCapUsd: null });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('has a cap when none is set: the default', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		expect(await t.query(internal.settings.get, {})).toMatchObject({ spendCapUsd: null, defaultSpendCapUsd: DEFAULT_SPEND_CAP_USD });
		expect(DEFAULT_SPEND_CAP_USD).toBe(20);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(DEFAULT_SPEND_CAP_USD - 1)] });
		expect(await t.query(internal.settings.get, {})).toMatchObject({ lockAll: false });
		await t.mutation(internal.jobs.report, { jobId, events: [spend(1.5)] });
		expect(await t.query(internal.settings.get, {})).toMatchObject({ lockAll: true, spendCapUsd: null });
		expect(await t.query(api.settings.open, {})).toMatchObject({ jobs: false });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('goes by a cap that is set, above the default or below', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.settings.set, { spendCapUsd: DEFAULT_SPEND_CAP_USD * 2 });
		await t.mutation(internal.jobs.report, { jobId, events: [spend(DEFAULT_SPEND_CAP_USD + 5)] });
		expect(await t.query(internal.settings.get, {})).toMatchObject({ lockAll: false });
		await t.mutation(internal.settings.set, { spendCapUsd: null }); // back to the default, which the hour is already over
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.01)] });
		expect(await t.query(internal.settings.get, {})).toMatchObject({ lockAll: true });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('counts only the last hour\'s spend towards the cap, and lets older minutes go', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.settings.set, { spendCapUsd: 5 });
		await t.mutation(internal.jobs.report, { jobId, events: [spend(4)] });
		vi.setSystemTime(Date.now() + 62 * 60_000);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(2)] });
		expect(await t.query(internal.settings.get, {})).toMatchObject({ lockAll: false });
		expect((await t.run((ctx) => ctx.db.query('spendMinutes').collect())).map((m) => m.usd)).toEqual([2]);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(3)] });
		expect(await t.query(internal.settings.get, {})).toMatchObject({ lockAll: true });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('totals each job\'s spend in the console, over the window it shows', async () => {
		const t = convexTest(schema, modules), old = await running(t);
		await t.mutation(internal.jobs.report, { jobId: old, events: [spend(1)] });
		vi.advanceTimersByTime(100 * 24 * HOUR);
		const jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.25), { ...spend(0.5), generated: true }, { type: 'generated', sides: ['src'] }] });
		const fromDay = Math.floor(Date.now() / (24 * HOUR)) - 90 + 1;
		expect(await t.query(internal.console.spend, { fromDay })).toMatchObject({ total: 0.75, generated: 0.5 });
		// The old job is outside the window but still unfinished, so it's listed after the newer one and not counted.
		expect(await t.query(internal.console.films, { since: fromDay * 24 * HOUR })).toMatchObject({
			jobs: 1, more: false, films: [{ id: jobId, usd: 0.75 }, { id: old, usd: 1 }], genJobs: [{ id: jobId, usd: 0.5 }]
		});
	});
});
