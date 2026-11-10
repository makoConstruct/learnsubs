import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import type { Doc, Id, TableNames } from './_generated/dataModel';
import schema from './schema';
import { layered, layersDone, gloss, objectOf } from './jobs.fixture';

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
const outputs = (jobId: Id<'jobs'>) => ['source', 'translation-0', 'translation-1'].map((role) => objectOf(jobId, role));
const streams = { type: 'video/x-matroska', seconds: 5400, audio: [{ number: 1, codec: 'A_AAC', language: 'jpn', channels: 2 }],
	subtitles: [{ number: 2, codec: 'S_TEXT/UTF8', language: 'jpn', name: 'Full', default: true, forced: false }],
	subtitlesProbed: true, spoken: { track: 2 }, translation: { file: 'en.srt' } };

beforeEach(() => { vi.useFakeTimers(); deleted.length = 0; vi.stubEnv('PIPELINE_FORMAT_VERSION', '5'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

/** A job the pipeline is working on, with an upload, a protected key and a media registration to clean up. */
async function running(t: TestConvex<typeof schema>) {
	const jobId = await t.mutation(api.jobs.create, input);
	await t.run(async (ctx) => {
		await ctx.db.patch(jobId, { status: 'running', startedAt: Date.now(), inputs: [{ role: 'audio', key: `jobs/${jobId}/audio` }] });
		await ctx.db.insert('jobProtectedKeys', { jobId, wrappedKey: 'wrapped', context: `job:${jobId}` });
	});
	return jobId;
}
const done = layersDone;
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
	it('fails the job, keeping the batch\'s spend, when a done can\'t make an entry', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.run((ctx) => ctx.db.patch(jobId, { formatVersion: 3 }));
		await t.mutation(internal.jobs.report, { jobId, run: 'abc', seq: 1, events: [spend(0.5), done(jobId)] });
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: expect.stringMatching(/version 5 learnsub instead of version 3/), inputs: [] });
		expect((await rows(t, 'spend')).map((r) => r.usd)).toEqual([0.5]);
		expect(await rows(t, 'entries')).toEqual([]);
		expect(await rows(t, 'jobKeys')).toEqual([]);
		expect(await rows(t, 'jobProtectedKeys')).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it.each([
		['the source', (d: ReturnType<typeof done>) => ({ ...d, source: { ...d.source, key: 'learnsubs/jobs/someone-else/source.lse' } })],
		['a translation', (d: ReturnType<typeof done>) => ({ ...d, translations: [{ ...d.translations[0], key: 'learnsubs/jobs/someone-else/translation-0.lse' }] })],
		['a translation out of its place', (d: ReturnType<typeof done>) => ({ ...d, translations: [{ ...d.translations[0], key: d.translations[0].key.replace('-0', '-1') }] })]
	])('fails a done with %s stored under another name', async (_, wrong) => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [wrong(done(jobId))] });
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: expect.stringMatching(/another name/) });
		expect(await rows(t, 'entries')).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('fails a new job\'s done with no source, or no translation', async () => {
		const t = convexTest(schema, modules), bare = await running(t), silent = await running(t), three = await running(t);
		const { source: _, ...sourceless } = done(bare);
		await t.mutation(internal.jobs.report, { jobId: bare, events: [sourceless] });
		await t.mutation(internal.jobs.report, { jobId: silent, events: [{ ...done(silent), translations: [] }] });
		await t.mutation(internal.jobs.report, { jobId: three, events: [{ ...done(three), translations: [gloss(three, 'en', 0), gloss(three, 'de', 1), gloss(three, 'fr', 2)] }] });
		for (const id of [bare, silent, three]) expect((await job(t, id))?.status).toBe('failed');
		expect(await rows(t, 'entries')).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('lets the first ending of a batch win', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [done(jobId), done(jobId), { type: 'failed', error: 'late' }, { type: 'stage', id: 'gloss' }, spend(0.1)] });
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
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: 'boom' });
		expect(await rows(t, 'jobRuns')).toMatchObject([{ seq: 1 }]);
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
	it('leaves none of a failed job\'s output objects: nothing it uploaded publishes', async () => {
		const t = convexTest(schema, modules), failed = await running(t), refused = await running(t), late = await running(t), ok = await running(t);
		await t.mutation(internal.jobs.report, { jobId: failed, events: [{ type: 'failed', error: 'could not be reported' }] });
		await t.mutation(internal.jobs.report, { jobId: refused, events: [{ ...done(refused), source: { ...done(refused).source, key: 'elsewhere' } }] });
		await t.mutation(internal.jobs.report, { jobId: late, events: [{ type: 'failed', error: 'boom' }, done(late)] });
		await t.mutation(internal.jobs.report, { jobId: ok, events: [done(ok)] });
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		for (const id of [failed, refused, late]) expect(deleted).toEqual(expect.arrayContaining(outputs(id)));
		expect(deleted.filter((k) => k.includes(ok) && k.startsWith('learnsubs/'))).toEqual([]);
		expect(await rows(t, 'entries')).toHaveLength(1);
		expect(await rows(t, 'sources')).toHaveLength(1);
		deleted.length = 0; // and again, after a late upload through a URL already issued
		await vi.advanceTimersByTimeAsync(HOUR); await t.finishInProgressScheduledFunctions();
		for (const id of [failed, refused, late]) expect(deleted).toEqual(expect.arrayContaining(outputs(id)));
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('names a job\'s output objects by role, and no others', async () => {
		const t = convexTest(schema, modules), jobId = await running(t);
		const urls = await t.mutation(internal.jobs.outputUploadUrls, { jobId, roles: ['source', 'translation-0', 'translation-1', 'translation-2', 'learnsub'] });
		expect(Object.fromEntries(Object.entries(urls).map(([role, u]) => [role, (u as { key: string }).key]))).toEqual({
			source: objectOf(jobId, 'source'), 'translation-0': objectOf(jobId, 'translation-0'), 'translation-1': objectOf(jobId, 'translation-1') });
	});
	it('keeps nothing from a cancelled upload or a finished job', async () => {
		const t = convexTest(schema, modules);
		const uploading = await t.mutation(api.jobs.create, input);
		await t.mutation(api.jobs.uploadUrl, { jobId: uploading, key, role: 'src_subs', bytes: 1 });
		await t.mutation(api.jobs.cancelUpload, { jobId: uploading, key });
		const ok = await running(t);
		await t.run((ctx) => ctx.db.patch(ok, { inputs: [{ role: 'src_subs', key: `jobs/${ok}/src_subs` }] }));
		await t.mutation(internal.jobs.report, { jobId: ok, events: [done(ok)] });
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
		await t.run((ctx) => ctx.db.patch(jobId, { run: 'abc', seq: 3, dispatch: 'sent',
			streams, retained: ['jobs/x/src_subs'] }));
		const shown = await t.query(api.jobs.get, { jobId });
		expect(shown).toMatchObject({ status: 'running', audioTrack: 0 });
		for (const field of ['fp', 'inputs', 'size', 'run', 'seq', 'dispatch', 'streams', 'retained']) expect(shown).not.toHaveProperty(field);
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
	it('totals each job\'s spend in the console, over at most 90 days', async () => {
		const t = convexTest(schema, modules), old = await running(t);
		await t.mutation(internal.jobs.report, { jobId: old, events: [spend(1)] });
		vi.advanceTimersByTime(100 * 24 * HOUR);
		const jobId = await running(t);
		await t.mutation(internal.jobs.report, { jobId, events: [spend(0.25), { ...spend(0.5), generated: true }, { type: 'generated', sides: ['src'] }] });
		const s = await t.query(internal.console.spend, { days: 1000 });
		expect(s).toMatchObject({ total: 0.75, generated: 0.5, jobs: 1, films: [{ id: jobId, usd: 0.75 }], genJobs: [{ id: jobId, usd: 0.5 }] });
	});
});
