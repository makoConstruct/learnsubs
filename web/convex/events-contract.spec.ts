import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { asDispatched, objectOf } from './jobs.fixture';

// What the pipeline reports, as tests/events.json holds it (tests/test_events.py writes it from fake jobs, run as the
// pipeline runs them): each scenario's batches, fed as they were sent, through real validators.
vi.mock('./r2', () => ({ r2: {
	getUrl: async (key: string) => `https://objects/${key}`,
	deleteObject: async () => {},
	generateUploadUrl: async (key: string) => ({ key, url: `https://objects/${key}?put` })
} }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./jobs.ts': () => import('./jobs'), './entries.ts': () => import('./entries'),
	'./settings.ts': () => import('./settings'), './compatibility.ts': () => import('./compatibility'),
	'./push.ts': () => import('./push'), './console.ts': () => import('./console'), './http.ts': () => import('./http')
};
type Batch = FunctionArgs<typeof internal.jobs.report>['events'];
const EVENTS: Record<'entry with subtitles' | 'entry with skipped subtitles' | 'added gloss' | 'added Taiwan gloss' | 'failed after the source' | 'entry without a gloss', Batch[]> =
	JSON.parse(readFileSync('../tests/events.json', 'utf8'));
// The fake jobs' languages (test_events.py): a new entry's subtitles in English and its gloss in German, and a gloss in
// Spanish added to its source, and one in Chinese in Taiwan's words.
const TARGET = 'de', TR_LANGUAGE = 'en', ADDED = 'es', TAIWAN = { target: 'zh', targetRegion: 'TW' };
const key = 'a'.repeat(64);
const input = { fp: 'fingerprint', size: 100, lang: 'fr' as const, title: 'Film', minutes: 2, audioTrack: 0, key, formatVersion: 5 };

beforeEach(() => { vi.useFakeTimers(); vi.stubEnv('PIPELINE_FORMAT_VERSION', '5'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

/** The fake jobs' stored keys (stored/<role>, from the harness's upload URLs) as this job's own: what /pipeline/upload
 * would have signed for it. Any other key is left as it is, and fails the job. */
function keyed(jobId: Id<'jobs'>, e: Batch[number]): Batch[number] {
	if (!('key' in e)) return e;
	const role = /^stored\/(source|subtitles|gloss)$/.exec(e.key)?.[1] as 'source' | 'subtitles' | 'gloss' | undefined;
	return role ? { ...e, key: objectOf(jobId, role) } : e;
}

/** A scenario's batches, reported for `jobId` as one run sends them: numbered from 1. */
async function report(t: TestConvex<typeof schema>, jobId: Id<'jobs'>, batches: Batch[]) {
	for (const [i, events] of batches.entries())
		await t.mutation(internal.jobs.report, { jobId, run: 'f'.repeat(32), seq: i + 1, events: events.map((e) => keyed(jobId, e)) });
}

const entryJob = async (t: TestConvex<typeof schema>) => {
	const jobId = await t.mutation(api.jobs.create, { ...input, target: TARGET, trLanguage: TR_LANGUAGE });
	await asDispatched(t, jobId);
	return jobId;
};
const job = (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => t.run((ctx) => ctx.db.get(jobId));
const layers = (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => t.run(async (ctx) => ({
	sources: (await ctx.db.query('sources').collect()).filter((s) => s.object === objectOf(jobId, 'source')).map((s) => s.kind),
	translations: (await ctx.db.query('translations').collect()).filter((x) => x.jobId === jobId).map((x) => [x.kind, x.language])
}));

describe('the events the pipeline reports (tests/events.json)', () => {
	it('end a new entry with its subtitles and gloss done', async () => {
		const t = convexTest(schema, modules), jobId = await entryJob(t);
		await report(t, jobId, EVENTS['entry with subtitles']);
		expect(await job(t, jobId)).toMatchObject({ status: 'done', generated: ['gloss'] });
		expect(await job(t, jobId)).not.toHaveProperty('skipped');
		expect(await layers(t, jobId)).toEqual({ sources: ['subtitles'], translations: [['subtitles', TR_LANGUAGE], ['gloss', TARGET]] });
		// Each layer keeps the commit the deploy said the pipeline was made from.
		const commits = await t.run(async (ctx) => [...await ctx.db.query('sources').collect(), ...await ctx.db.query('translations').collect()].map((x) => x.commit));
		expect(commits).toEqual(Array(3).fill('0123456789abcdef0123456789abcdef01234567'));
		// The source keeps how well its subtitles fit the audio.
		expect((await t.run((ctx) => ctx.db.query('sources').collect())).map((s) => s.check)).toEqual([{ fit: 0.9, confidence: 0.6 }]);
		// Spend arrives with the rest.
		expect((await t.run((ctx) => ctx.db.query('spend').collect())).map((s) => s.kind).sort()).toEqual(['gloss', 'influence', 'readings']);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('end a new entry whose subtitles were skipped done, saying why', async () => {
		const t = convexTest(schema, modules), jobId = await entryJob(t);
		await report(t, jobId, EVENTS['entry with skipped subtitles']);
		expect(await job(t, jobId)).toMatchObject({ status: 'done', skipped: { kind: 'subtitles', code: 'subsCoverage' } });
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'done', skippedCode: 'subsCoverage' });
		expect(await layers(t, jobId)).toEqual({ sources: ['subtitles'], translations: [['gloss', TARGET]] });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('end an added gloss done', async () => {
		const t = convexTest(schema, modules), entry = await entryJob(t);
		await report(t, entry, EVENTS['entry with subtitles']);
		const [{ _id: sourceId }] = await t.run((ctx) => ctx.db.query('sources').collect());
		const jobId = await t.mutation(api.jobs.addTranslation, { sourceId, fp: input.fp, size: input.size, key, target: ADDED });
		await asDispatched(t, jobId);
		await report(t, jobId, EVENTS['added gloss']);
		expect(await job(t, jobId)).toMatchObject({ status: 'done', generated: ['gloss'] });
		expect(await layers(t, jobId)).toEqual({ sources: [], translations: [['gloss', ADDED]] });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('end an added Taiwan gloss done, its row in Chinese with its region', async () => {
		const t = convexTest(schema, modules), entry = await entryJob(t);
		await report(t, entry, EVENTS['entry with subtitles']);
		const [{ _id: sourceId }] = await t.run((ctx) => ctx.db.query('sources').collect());
		const jobId = await t.mutation(api.jobs.addTranslation, { sourceId, fp: input.fp, size: input.size, key, ...TAIWAN });
		await asDispatched(t, jobId);
		await report(t, jobId, EVENTS['added Taiwan gloss']);
		expect(await job(t, jobId)).toMatchObject({ status: 'done', generated: ['gloss'] });
		const rows = await t.run(async (ctx) => (await ctx.db.query('translations').collect()).filter((x) => x.jobId === jobId));
		expect(rows.map((x) => [x.kind, x.language, x.region, x.current])).toEqual([['gloss', TAIWAN.target, TAIWAN.targetRegion, true]]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('end a new entry without a gloss done, with its source alone', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...input, gloss: false });
		await asDispatched(t, jobId);
		await report(t, jobId, EVENTS['entry without a gloss']);
		expect(await job(t, jobId)).toMatchObject({ status: 'done', generated: [] });
		expect(await layers(t, jobId)).toEqual({ sources: ['subtitles'], translations: [] });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('fail a new entry whose only translation failed, keeping its source', async () => {
		const t = convexTest(schema, modules), jobId = await entryJob(t);
		await report(t, jobId, EVENTS['failed after the source']);
		expect(await job(t, jobId)).toMatchObject({ status: 'failed', error: 'RuntimeError: no answer', skipped: { kind: 'gloss' } });
		expect(await layers(t, jobId)).toEqual({ sources: ['subtitles'], translations: [] });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});
