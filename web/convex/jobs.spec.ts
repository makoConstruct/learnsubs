import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { ConvexError } from 'convex/values';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { keyId, unwrapKey } from '../src/lib/media/key-envelope';
import { seal } from '../src/lib/sealed';
import { SPOKEN } from '../src/lib/languages';
import { sourceOffset } from '../src/lib/learnsub/source-choice';
import { asDispatched, deliver, DONE, entryEvents, GLOSS_ENGINE, gloss, layered, objectOf, source, SOURCE_ENGINE, subtitles, SUBTITLES_ENGINE } from './jobs.fixture';

// These tests exercise real Convex validators, transactions and indexes, never storage or the pipeline.
const uploadedObjects = vi.hoisted(() => new Map<string, string>());
vi.mock('./r2', () => ({ r2: { getUrl: async (key:string)=>`https://objects/${key}`, deleteObject: async (_ctx: unknown, key: string) => { uploadedObjects.delete(key); },
	generateUploadUrl: async (key: string) => ({ key, url: `https://objects/${key}?put` }) } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./jobs.ts': () => import('./jobs'),
	'./entries.ts': () => import('./entries'),
	'./settings.ts': () => import('./settings'),
	'./compatibility.ts': () => import('./compatibility'),
	'./http.ts': () => import('./http')
};
const jobInput = {
	fp: 'test-fingerprint', size: 100, lang: 'ja' as const,
	title: 'Test film', minutes: 90
};
const createInput = { ...jobInput, key: 'a'.repeat(64), ...layered }; // synthetic file-key fixture
const entryInput = {
	no: 1, title: jobInput.title, lang: jobInput.lang, minutes: jobInput.minutes
};
const reloadMessage = /make\.reloadAudio/;

beforeEach(() => { vi.useFakeTimers(); uploadedObjects.clear(); vi.stubEnv('PIPELINE_FORMAT_VERSION', '5'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function playbackLookups(t: TestConvex<typeof schema>, entry: Doc<'entries'>) {
	return Promise.all([
		t.query(api.entries.byNo, { no: entry.no }),
		t.query(api.entries.byId, { id: entry._id }),
		t.query(api.entries.byFile, { fp: jobInput.fp }).then((rows) => rows[0].entry)
	]);
}

async function oldEntry(t: TestConvex<typeof schema>, audioTrack?: number): Promise<Doc<'entries'>> {
	return t.run(async (ctx) => {
		const entryId = await ctx.db.insert('entries', { ...entryInput, ...(audioTrack === undefined ? {} : { audioTrack }) });
		await ctx.db.insert('sources', { entryId, kind: 'subtitles', object: 'learnsubs/layers/source.lse', engine: {}, anchorOffsetSeconds: 0, cues: 2, words: 4 });
		await ctx.db.insert('files', { fp: jobInput.fp, size: jobInput.size, entryId });
		return (await ctx.db.get(entryId))!;
	});
}

async function oldJob(t: TestConvex<typeof schema>, entryId: Id<'entries'>, audioTrack?: number): Promise<void> {
	await t.run(async (ctx) => {
		await ctx.db.insert('jobs', {
			...jobInput, kind: 'entry', entryId, status: 'done', stages: [],
			inputs: [{ role: 'audio', key: 'private-input-fixture' }],
			...(audioTrack === undefined ? {} : { audioTrack })
		});
	});
}

async function privateUpload(t: TestConvex<typeof schema>, jobId: Id<'jobs'>) {
	const key = `jobs/${jobId}/audio`;
	uploadedObjects.set(key, 'private audio');
	await t.run(async (ctx) => {
		await ctx.db.patch(jobId, { inputs: [{ role: 'audio', key }] });
		await ctx.db.insert('jobMedia', { jobId, wrappedKey: 'private encrypted key', context: `job:${jobId}`,
			profile: { version: 1, video: { start: 0, end: 90 }, audio: { start: 0, end: 90, track: 0, language: 'ja' } },
			reference: { version: 1, windows: [{ start: 0, duration: 30, hashes: [1, 2, 3] }] } });
	});
	return key;
}

describe('abandoned upload cleanup', () => {
	it('requires the original key to cancel and preserves private material on rejection', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		await privateUpload(t, jobId);
		await expect(t.mutation(api.jobs.cancelUpload, { jobId, key: 'b'.repeat(64) })).rejects.toThrow(/original file key/i);
		expect((await t.query(api.jobs.get, { jobId }))?.status).toBe('uploading');
		expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toHaveLength(1);
		expect(await t.run((ctx) => ctx.db.query('jobMedia').collect())).toHaveLength(1);
		expect([...uploadedObjects.values()]).toEqual(['private audio']);
	});
	it('cancels uploading work, deletes private references and cleans objects including late signed PUTs', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		const objectKey = await privateUpload(t, jobId);
		expect(await t.mutation(api.jobs.cancelUpload, { jobId, key: createInput.key })).toBe(true);
		expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ status: 'failed', error: 'Upload cancelled.', finishedAt: Date.now(), inputs: [] });
		expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toEqual([]);
		expect(await t.run((ctx) => ctx.db.query('jobMedia').collect())).toEqual([]);
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		expect(uploadedObjects.size).toBe(0);
		uploadedObjects.set(objectKey, 'late PUT from issued URL');
		await vi.advanceTimersByTimeAsync(3_600_000); await t.finishInProgressScheduledFunctions();
		expect(uploadedObjects.size).toBe(0);
		expect(await t.mutation(api.jobs.cancelUpload, { jobId, key: createInput.key })).toBe(false);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('deletes an abandoned upload a week after it ended, and never a job that started', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		await privateUpload(t, jobId);
		await t.mutation(api.jobs.cancelUpload, { jobId, key: createInput.key });
		await vi.advanceTimersByTimeAsync(7 * 86_400_000 - 1); await t.finishInProgressScheduledFunctions();
		expect(await t.run((ctx) => ctx.db.get(jobId))).not.toBeNull();
		await vi.advanceTimersByTimeAsync(1); await t.finishInProgressScheduledFunctions();
		expect(await t.run((ctx) => ctx.db.get(jobId))).toBeNull();
		const started = await t.run((ctx) => ctx.db.insert('jobs', { ...jobInput, kind: 'entry', status: 'failed', stages: [], inputs: [], startedAt: 1 }));
		await t.mutation(internal.jobs.deleteAbandoned, { jobId: started });
		expect(await t.run((ctx) => ctx.db.get(started))).not.toBeNull();
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it.each(['queued', 'running', 'done'] as const)('does not cancel or expire a %s job', async (status) => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		await privateUpload(t, jobId);
		await t.run((ctx) => ctx.db.patch(jobId, { status }));
		expect(await t.mutation(api.jobs.cancelUpload, { jobId, key: createInput.key })).toBe(false);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect((await t.query(api.jobs.get, { jobId }))?.status).toBe(status);
		expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toHaveLength(1);
		expect(await t.run((ctx) => ctx.db.query('jobMedia').collect())).toHaveLength(1);
		expect([...uploadedObjects.values()]).toEqual(['private audio']);
	});
	it('expires an abandoned upload after 24 hours without a browser callback', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		await privateUpload(t, jobId);
		await vi.advanceTimersByTimeAsync(86_400_000 - 1); await t.finishInProgressScheduledFunctions();
		expect((await t.query(api.jobs.get, { jobId }))?.status).toBe('uploading');
		await vi.advanceTimersByTimeAsync(1); await t.finishInProgressScheduledFunctions();
		expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ status: 'failed', error: 'Upload expired. Select your file again to try again.', inputs: [] });
		expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toEqual([]);
		expect(await t.run((ctx) => ctx.db.query('jobMedia').collect())).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(uploadedObjects.size).toBe(0);
	});
});

describe('job audio-selection metadata', () => {
	it.each([0, 7])('accepts original container track %i when creating a job', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack });
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ audioTrack, status: 'uploading' });
	});

	it.each([undefined, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, -Infinity])(
		'rejects absent or invalid selection %s with stale-client guidance and no job',
		async (audioTrack) => {
			const t = convexTest(schema, modules);
			const creation = t.mutation(api.jobs.create, { ...createInput, ...(audioTrack === undefined ? {} : { audioTrack }) });
			await expect(creation).rejects.toThrow(ConvexError);
			await expect(creation).rejects.toThrow(reloadMessage);
			expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toEqual([]);
			expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toEqual([]);
		}
	);

	it.each([0, 7])('persists job track %i in the entry made by a done report', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack });
		await asDispatched(t, jobId);
		await deliver(t, jobId, entryEvents(jobId));
		const job = await t.query(api.jobs.get, { jobId });
		expect(job?.status).toBe('done');
		const entry = await t.run((ctx) => ctx.db.get(job!.entryId!));
		expect(entry).toMatchObject({ title: jobInput.title, audioTrack });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});

describe('entry playback audio-selection lookup', () => {
	it.each([0, 7])('recovers track %i from an associated job through all playback queries', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t);
		// An unrelated job must not supply the metadata.
		await t.run((ctx) => ctx.db.insert('jobs', { ...jobInput, kind: 'entry', audioTrack: 3, status: 'done', stages: [], inputs: [] }));
		await oldJob(t, entry._id, audioTrack);
		for (const result of await playbackLookups(t, entry)) {
			expect(result).toEqual({ ...entry, audioTrack, words: 4 }); // no private job fields
		}
		expect((await t.query(api.entries.byFile, { fp: jobInput.fp }))[0].audioTrack).toBe(audioTrack);
		expect(await t.run((ctx) => ctx.db.get(entry._id))).toEqual(entry); // read-only fallback, no migration
	});

	it.each([0, 7])('keeps an entry\'s explicit track %i instead of replacing it from its job', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t, audioTrack);
		await oldJob(t, entry._id, audioTrack === 0 ? 7 : 0);
		for (const result of await playbackLookups(t, entry)) expect(result).toEqual({ ...entry, words: 4 });
		expect((await t.query(api.entries.byFile, { fp: jobInput.fp }))[0].audioTrack).toBe(audioTrack);
	});

	it.each([false, true])('leaves legacy metadata unchanged (associated legacy job: %s)', async (hasJob) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t);
		if (hasJob) await oldJob(t, entry._id);
		for (const result of await playbackLookups(t, entry)) expect(result).toEqual({ ...entry, words: 4 });
		expect((await t.query(api.entries.byFile, { fp: jobInput.fp }))[0].audioTrack).toBeNull();
	});
});

describe('versioned generation and independent retained keys',()=>{
 it('tells only whoever has the video that a file is the job\'s',async()=>{
  const t=convexTest(schema,modules),jobId=await t.run(ctx=>ctx.db.insert('jobs',{...jobInput,kind:'entry',status:'done',stages:[],inputs:[]}));
  expect(await t.query(api.jobs.isFile,{jobId,fp:'another-file'})).toBe(false);
  expect(await t.query(api.jobs.isFile,{jobId,fp:jobInput.fp})).toBe(true);
 });
 it('fails a source that would be published without its original key kept',async()=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0});
  await t.run(ctx=>ctx.db.patch(jobId,{status:'running'}));
  await deliver(t,jobId,[source(jobId)]);
  expect(await t.query(api.jobs.get,{jobId})).toMatchObject({status:'failed',error:expect.stringMatching(/protected original file key/)});
  expect(await t.run(ctx=>ctx.db.query('entries').collect())).toEqual([]);
  expect(await t.run(ctx=>ctx.db.query('sources').collect())).toEqual([]);
  expect(await t.run(ctx=>ctx.db.query('jobKeys').collect())).toEqual([]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
 });
 it('protects the file key before dispatch, without needing audio fingerprint registration',async()=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0,target:'de',trLanguage:'en'});
  await t.run(ctx=>ctx.db.patch(jobId,{status:'queued',inputs:[{role:'audio',key:'audio'},{role:'tr_subs',key:'subs'}]}));
  const secret='c'.repeat(64); vi.stubEnv('LIBRARY_KEY_SECRET',secret);vi.stubEnv('PIPELINE_URL','https://pipeline.invalid');vi.stubEnv('PIPELINE_SECRET','fixture');
  const send=vi.fn(async (_url:unknown,opts:RequestInit)=>{
   const stored=await t.run(ctx=>ctx.db.query('jobProtectedKeys').unique());
   expect(await unwrapKey(stored!.wrappedKey,secret,stored!.context)).toBe(createInput.key);
   const body=JSON.parse(opts.body as string);
   expect(body).toMatchObject({formatVersion:5,target:'de',trLanguage:'en',minutes:90,inputs:{audio:'https://objects/audio',tr_subs:'https://objects/subs'}});
   expect(body).not.toHaveProperty('base');
   expect(opts).toMatchObject({redirect:'error',signal:expect.any(AbortSignal)});
   return new Response('{}');
  });
  vi.stubGlobal('fetch',send);
  await t.action(internal.jobs.dispatch,{jobId});expect(send).toHaveBeenCalledTimes(1);
  expect(await t.run(ctx=>ctx.db.get(jobId))).toMatchObject({status:'queued',dispatch:'sent'});
 });
 it('requires a job to say which language to gloss in',async()=>{
  const t=convexTest(schema,modules);
  await expect(t.mutation(api.jobs.create,{...jobInput,key:createInput.key,audioTrack:0,formatVersion:5})).rejects.toThrow(/make\.reloadLanguage/);
  await expect(t.mutation(api.jobs.create,{...createInput,audioTrack:0,target:'xx'})).rejects.toThrow(/make\.reloadLanguage/);
  await expect(t.mutation(api.jobs.create,{...createInput,audioTrack:0,trLanguage:'xx'})).rejects.toThrow(/make\.badSubtitleLanguage/);
 });
 it('refuses translation subtitles in the spoken language, as an addition does',async()=>{
  const t=convexTest(schema,modules);
  await expect(t.mutation(api.jobs.create,{...createInput,audioTrack:0,trLanguage:'ja'})).rejects.toMatchObject({data:{code:'make.badSubtitleLanguage'}});
  await t.mutation(api.jobs.create,{...createInput,audioTrack:0,trLanguage:'en'});
 });
 it('fails before contacting paid services when key protection is unavailable',async()=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0});
  await t.run(ctx=>ctx.db.patch(jobId,{status:'queued'}));
  vi.stubEnv('LIBRARY_KEY_SECRET','');vi.stubEnv('PIPELINE_URL','https://pipeline.invalid');vi.stubEnv('PIPELINE_SECRET','fixture');
  const send=vi.fn();vi.stubGlobal('fetch',send);
  await t.action(internal.jobs.dispatch,{jobId});
  expect(send).not.toHaveBeenCalled();
  expect(await t.query(api.jobs.get,{jobId})).toMatchObject({status:'failed'});
  expect(await t.run(ctx=>ctx.db.query('jobKeys').collect())).toEqual([]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
 });
 it('blocks starts during the independent deployment pause',async()=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0});
  await t.run(async ctx=>{
   await ctx.db.patch(jobId,{inputs:[{role:'audio',key:'audio'}]});
   await ctx.db.insert('releaseLocks',{version:2,owner:'deployment'});
  });
  await expect(t.mutation(api.jobs.start,{jobId,key:createInput.key})).rejects.toThrow(/make\.upgrading/);
  expect((await t.query(api.jobs.get,{jobId}))?.status).toBe('uploading');
 });
 it('refuses to start a job from before layers, a tab mid-upload at the release, and charges nothing',async()=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0});
  await t.run(ctx=>ctx.db.patch(jobId,{formatVersion:3,inputs:[{role:'audio',key:'audio'}]}));
  const state=()=>t.run(async ctx=>[await ctx.db.query('counters').collect(),await ctx.db.query('ledger').collect(),await ctx.db.system.query('_scheduled_functions').collect()]);
  const before=await state();
  await expect(t.mutation(api.jobs.start,{jobId,key:createInput.key})).rejects.toThrow(/make\.reloadFile/);
  expect((await t.query(api.jobs.get,{jobId}))?.status).toBe('uploading');
  expect(await state()).toEqual(before); // no pool slot, no charge, no dispatch
  await t.finishAllScheduledFunctions(vi.runAllTimers);
 });
 it('retains the protected original key even without fingerprint registration',async()=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0});
  await t.run(ctx=>ctx.db.patch(jobId,{status:'queued'}));
  await t.mutation(internal.jobs.protectKey,{jobId,wrappedKey:'wrapped fixture',context:`job:${jobId}`});
  await t.mutation(internal.jobs.report,{jobId,events:[{type:'generated',sides:['gloss']},...entryEvents(jobId)]}); // all in one batch: they apply in order
  const job=await t.query(api.jobs.get,{jobId});
  expect(await t.run(ctx=>ctx.db.query('entryKeys').collect())).toEqual([expect.objectContaining({entryId:job!.entryId!,wrappedKey:'wrapped fixture'})]);
  expect(await t.run(ctx=>ctx.db.query('jobKeys').collect())).toEqual([]);
  expect(await t.run(ctx=>ctx.db.query('jobProtectedKeys').collect())).toEqual([]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
 });
});

describe('spoken languages', () => {
	it('accepts every language the pipeline speaks and nothing else', async () => {
		const t = convexTest(schema, modules);
		for (const lang of SPOKEN) await t.mutation(api.jobs.create, { ...createInput, lang, fp: `fp-${lang}`, audioTrack: 0 });
		await expect(t.mutation(api.jobs.create, { ...createInput, lang: 'xx' as 'ja', fp: 'fp-xx', audioTrack: 0 })).rejects.toThrow(/Validator/);
	});
});

describe('publishing a new job', () => {
	const make = async (t: TestConvex<typeof schema>, more: { target?: string; trLanguage?: string } = {}) => {
		const jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 3, ...more });
		await asDispatched(t, jobId);
		return jobId;
	};
	const row = <T extends 'sources' | 'translations' | 'entryKeys' | 'entryMedia' | 'jobProtectedKeys' | 'jobMedia' | 'jobKeys' | 'files'>(t: TestConvex<typeof schema>, table: T) =>
		t.run((ctx) => ctx.db.query(table).collect());

	it('publishes the entry when the source arrives, before any translation', async () => {
		const t = convexTest(schema, modules), jobId = await make(t);
		await privateUpload(t, jobId);
		await deliver(t, jobId, [source(jobId)]);
		const { status, entryId } = (await t.query(api.jobs.get, { jobId }))!;
		expect(status).toBe('running');
		expect(await t.run((ctx) => ctx.db.get(entryId!))).toMatchObject({ no: 1, title: jobInput.title, lang: 'ja', audioTrack: 3 });
		const [made] = await row(t, 'sources');
		expect(made).toMatchObject({ entryId, jobId, kind: 'subtitles', object: objectOf(jobId, 'source'), engine: SOURCE_ENGINE, anchorOffsetSeconds: 0, cues: 4, words: 5 });
		expect(await row(t, 'translations')).toEqual([]);
		// It opens from now on: for its own file, and, its key and reference being the entry's already, for compatible
		// copies and later jobs, whatever becomes of this one.
		expect(await row(t, 'files')).toMatchObject([{ fp: jobInput.fp, entryId, audioTrack: 3, keyId: await keyId(createInput.key) }]);
		expect((await t.query(api.entries.byFile, { fp: jobInput.fp }))[0].entry).toMatchObject({ _id: entryId, words: 5 });
		expect(await row(t, 'entryKeys')).toMatchObject([{ entryId, wrappedKey: 'protected-fixture', context: `job:${jobId}` }]);
		expect(await row(t, 'entryMedia')).toMatchObject([{ entryId, wrappedKey: 'private encrypted key', context: `job:${jobId}` }]);
		expect(await row(t, 'jobProtectedKeys')).toEqual([]);
		expect(await row(t, 'jobMedia')).toEqual([]);
		expect(await row(t, 'jobKeys')).toHaveLength(1); // the job goes on: its translations are sealed with it
		// A source with no translation yet lists and opens as one.
		const layers = await t.query(api.entries.layers, { entryId: entryId! });
		expect(layers.sources).toMatchObject([{ _id: made._id, kind: 'subtitles', cues: 4, words: 5, translations: [] }]);
		expect(await t.query(api.entries.layerUrls, { sourceId: made._id })).toEqual({ source: `https://objects/${objectOf(jobId, 'source')}`, translations: [] });
		expect(await t.query(api.entries.totals, {})).toEqual({ count: 1, words: 5 });
	});
	it('adds each translation as it arrives, with its job and engine, and is done when the pipeline says so', async () => {
		const t = convexTest(schema, modules), jobId = await make(t, { target: 'de', trLanguage: 'es' });
		await deliver(t, jobId, [source(jobId), subtitles(jobId, 'es', 7)]);
		const [made] = await row(t, 'sources'), { status, entryId } = (await t.query(api.jobs.get, { jobId }))!;
		expect(status).toBe('running');
		expect(await row(t, 'translations')).toMatchObject([
			{ sourceId: made._id, entryId, jobId, kind: 'subtitles', language: 'es', object: objectOf(jobId, 'subtitles'), engine: SUBTITLES_ENGINE, cues: 7, units: 3, current: true }]);
		await deliver(t, jobId, [gloss(jobId, 'de'), DONE]);
		expect((await t.query(api.jobs.get, { jobId }))!.status).toBe('done');
		expect(await row(t, 'sources')).toEqual([made]);
		expect(await row(t, 'translations')).toMatchObject([
			{ sourceId: made._id, entryId, jobId, kind: 'subtitles', language: 'es', object: objectOf(jobId, 'subtitles'), engine: SUBTITLES_ENGINE, cues: 7, units: 3, current: true },
			{ sourceId: made._id, entryId, jobId, kind: 'gloss', language: 'de', object: objectOf(jobId, 'gloss'), engine: GLOSS_ENGINE, cues: 2, units: 3, current: true }]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('lists translations subtitles first', async () => {
		const t = convexTest(schema, modules), jobId = await make(t, { target: 'de', trLanguage: 'es' });
		// The gloss can come first: a rerun makes the subtitles its first run gave up on after the gloss it published.
		await deliver(t, jobId, [source(jobId), gloss(jobId, 'de'), subtitles(jobId, 'es'), DONE]);
		expect((await row(t, 'translations')).map((x) => x.kind)).toEqual(['gloss', 'subtitles']);
		const { entryId } = (await t.query(api.jobs.get, { jobId }))!, [listed] = (await t.query(api.entries.layers, { entryId: entryId! })).sources;
		expect(listed.translations.map((x) => [x.kind, x.language])).toEqual([['subtitles', 'es'], ['gloss', 'de']]);
		// The URLs are matched to that list by place.
		expect((await t.query(api.entries.layerUrls, { sourceId: listed._id }))!.translations).toEqual(
			[objectOf(jobId, 'subtitles'), objectOf(jobId, 'gloss')].map((object) => `https://objects/${object}`));
		// So are translations added later, each kind in the order it was made.
		const add = async (kind: 'gloss' | 'subtitles', target: string) => {
			const added = await t.mutation(api.jobs.addTranslation, { sourceId: listed._id, fp: jobInput.fp, size: jobInput.size, key: createInput.key, target, kind, ...(kind === 'subtitles' && { trChars: 10 }) });
			await t.run((ctx) => ctx.db.patch(added, { status: 'running' }));
			await deliver(t, added, [kind === 'gloss' ? gloss(added, target) : subtitles(added, target), DONE]);
		};
		await add('gloss', 'fr'); await add('subtitles', 'it');
		const [again] = (await t.query(api.entries.layers, { entryId: entryId! })).sources;
		expect(again.translations.map((x) => [x.kind, x.language])).toEqual([['subtitles', 'es'], ['subtitles', 'it'], ['gloss', 'de'], ['gloss', 'fr']]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('refuses a gloss added to a source whose job is still running', async () => {
		const t = convexTest(schema, modules), jobId = await make(t);
		await deliver(t, jobId, [source(jobId)]);
		const [{ _id: sourceId }] = await row(t, 'sources');
		const add = (target: string, kind: 'gloss' | 'subtitles' = 'gloss') =>
			t.mutation(api.jobs.addTranslation, { sourceId, fp: jobInput.fp, size: jobInput.size, key: createInput.key, target, kind, ...(kind === 'subtitles' && { trChars: 10 }) });
		// The Watch page offers a gloss in any language the source lacks, the one on its way included.
		await expect(add('en')).rejects.toMatchObject({ data: { code: 'make.glossInProgress' } });
		await expect(add('de')).rejects.toMatchObject({ data: { code: 'make.glossInProgress' } });
		await expect(add('de', 'subtitles')).rejects.toMatchObject({ data: { code: 'make.glossInProgress' } });
		await t.run((ctx) => ctx.db.patch(jobId, { status: 'queued' })); // as it is until its first stage reports
		await expect(add('de')).rejects.toMatchObject({ data: { code: 'make.glossInProgress' } });
		expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toHaveLength(1);
		await deliver(t, jobId, [gloss(jobId), DONE]);
		await expect(add('en')).rejects.toMatchObject({ data: { code: 'make.alreadyHasGloss' } });
		expect(await add('de')).toBeDefined();
		// A job that failed after its source leaves it open to additions: that is how it gets its gloss.
		const failed = await make(t);
		await deliver(t, failed, [source(failed), { type: 'failed', error: 'boom' }]);
		const alone = (await row(t, 'sources')).find((s) => s.jobId === failed)!._id;
		expect(await t.mutation(api.jobs.addTranslation, { sourceId: alone, fp: jobInput.fp, size: jobInput.size, key: createInput.key, target: 'en' })).toBeDefined();
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('keeps no file name: the job and its entry show none', async () => {
		const t = convexTest(schema, modules), jobId = await make(t);
		await deliver(t, jobId, entryEvents(jobId));
		const job = (await t.query(api.jobs.get, { jobId }))!;
		expect(job.status).toBe('done');
		expect(job).not.toHaveProperty('fileName');
		expect(await t.run((ctx) => ctx.db.get(job.entryId!))).not.toHaveProperty('edition');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('counts its source in the totals', async () => {
		const t = convexTest(schema, modules), jobId = await make(t);
		await deliver(t, jobId, entryEvents(jobId));
		const entry = await t.run(async (ctx) => (await ctx.db.query('entries').first())!);
		expect(entry).toMatchObject({ audioTrack: 3 });
		expect(await t.query(api.entries.totals, {})).toEqual({ count: 1, words: 5 });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('shows no job, engine or object through layers', async () => {
		const t = convexTest(schema, modules), jobId = await make(t);
		await deliver(t, jobId, entryEvents(jobId));
		const { entryId } = (await t.query(api.jobs.get, { jobId }))!;
		const layers = await t.query(api.entries.layers, { entryId: entryId! });
		expect(layers.sources[0].translations).toHaveLength(1);
		expect(JSON.stringify(layers)).not.toMatch(/jobId|engine|object|\.lse/);
		expect(JSON.stringify(layers)).not.toContain(jobId);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('takes an entry out with every layer\'s object', async () => {
		const t = convexTest(schema, modules), jobId = await make(t);
		await deliver(t, jobId, entryEvents(jobId));
		await t.mutation(internal.entries.retire, { no: 1 });
		expect(await t.run((ctx) => ctx.db.query('sources').collect())).toEqual([]);
		const scheduled = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
		expect(scheduled.find((f) => f.name.includes('deleteObjects'))?.args).toEqual([{ keys: [objectOf(jobId, 'source'), objectOf(jobId, 'gloss')] }]);
	});
});

describe('a new job without a gloss', () => {
	const { target: _, ...noTarget } = createInput;
	const create = (t: TestConvex<typeof schema>, more: { trLanguage?: string; target?: string; targetRegion?: string } = {}) =>
		t.mutation(api.jobs.create, { ...noTarget, audioTrack: 0, gloss: false, ...more });
	const translations = (t: TestConvex<typeof schema>) => t.run((ctx) => ctx.db.query('translations').collect());

	it('has no gloss language, runs no gloss stage, and tells the pipeline so', async () => {
		const t = convexTest(schema, modules), alone = await create(t), withSubs = await create(t, { trLanguage: 'en' });
		const stored = (jobId: Id<'jobs'>) => t.run((ctx) => ctx.db.get(jobId));
		expect(await stored(alone)).toMatchObject({ kind: 'entry', gloss: false });
		expect(await stored(alone)).not.toHaveProperty('target');
		expect((await stored(alone))!.stages.map((s) => s.id)).toEqual(['extract', 'transcribe', 'align']);
		expect((await stored(withSubs))!.stages.map((s) => s.id)).toEqual(['extract', 'transcribe', 'align', 'pair', 'influence']);
		vi.stubEnv('LIBRARY_KEY_SECRET', 'c'.repeat(64)); vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
		const bodies: Record<string, unknown>[] = [];
		vi.stubGlobal('fetch', vi.fn(async (_url: unknown, opts: RequestInit) => { bodies.push(JSON.parse(opts.body as string)); return new Response('{}'); }));
		await t.run((ctx) => ctx.db.patch(alone, { status: 'queued' }));
		await t.action(internal.jobs.dispatch, { jobId: alone });
		expect(bodies[0]).toMatchObject({ job_id: alone, kind: 'entry', gloss: false });
		expect(bodies[0]).not.toHaveProperty('target');
	});

	it('is refused with a gloss language, before any job is made', async () => {
		const t = convexTest(schema, modules);
		for (const refused of [{ target: 'en' }, { targetRegion: 'TW' }])
			await expect(create(t, refused)).rejects.toMatchObject({ data: { code: 'make.reloadLanguage' } });
		expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toEqual([]);
	});

	it('is done with its source alone, which opens with no translation', async () => {
		const t = convexTest(schema, modules), jobId = await create(t);
		await asDispatched(t, jobId);
		await deliver(t, jobId, [source(jobId), DONE]);
		const { status, entryId } = (await t.query(api.jobs.get, { jobId }))!;
		expect(status).toBe('done');
		expect((await t.query(api.entries.layers, { entryId: entryId! })).sources).toMatchObject([{ translations: [] }]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('is done with its source when the subtitles it was given fail', async () => {
		const t = convexTest(schema, modules), jobId = await create(t, { trLanguage: 'en' });
		await asDispatched(t, jobId);
		await deliver(t, jobId, [source(jobId), { type: 'skipped', kind: 'subtitles', language: 'en', error: 'Refused: no dialogue' }, { type: 'failed', error: 'Refused: no dialogue' }]);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'done' });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('fails when the pipeline makes a gloss anyway, publishing none', async () => {
		const t = convexTest(schema, modules), jobId = await create(t);
		await asDispatched(t, jobId);
		await deliver(t, jobId, [source(jobId), gloss(jobId, 'en'), DONE]);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: 'The pipeline made a translation this job did not ask for.' });
		expect(await translations(t)).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});

describe('adding a translation to a source', () => {
	const key = 'b'.repeat(64);
	/** A sealed entry with a source and a subtitles and gloss translation, both English. */
	const make = (t: TestConvex<typeof schema>) => t.run(async (ctx) => {
		const translations = [{ kind: 'subtitles' as const, language: 'en', cues: 2 }, { kind: 'gloss' as const, language: 'en', cues: 2 }];
		const entryId = await ctx.db.insert('entries', { no: 1, title: jobInput.title, lang: jobInput.lang, minutes: jobInput.minutes });
		const sourceId = await ctx.db.insert('sources', { entryId, kind: 'transcript', object: 'learnsubs/stored/source.lse', engine: { unknown: 'migrated' }, anchorOffsetSeconds: 0, cues: 2, words: 4 });
		for (const x of translations) await ctx.db.insert('translations', { sourceId, entryId, ...x, object: `learnsubs/stored/${x.kind}.lse`, engine: { unknown: 'migrated' }, units: 2, current: true });
		return { entryId, sourceId };
	});
	const ask = (t: TestConvex<typeof schema>, sourceId: Id<'sources'>, target = 'de') =>
		t.mutation(api.jobs.addTranslation, { sourceId, fp: jobInput.fp, size: jobInput.size, key, target });
	const translations = (t: TestConvex<typeof schema>) => t.run((ctx) => ctx.db.query('translations').collect());

	it('refuses a language it can\'t gloss in, a gloss the source already has, and a source that\'s gone', async () => {
		const t = convexTest(schema, modules), { sourceId } = await make(t);
		await expect(ask(t, sourceId, 'xx')).rejects.toThrow(/make\.glossLanguage/);
		await expect(ask(t, sourceId, 'en')).rejects.toThrow(/make\.alreadyHasGloss/);
		await t.run((ctx) => ctx.db.delete(sourceId));
		await expect(ask(t, sourceId)).rejects.toThrow(/make\.gone/);
	});

	it('doesn\'t count another kind, or a gloss that isn\'t current, as having the gloss', async () => {
		const t = convexTest(schema, modules), { sourceId } = await make(t);
		await t.run(async (ctx) => {
			const [subtitles, old] = await ctx.db.query('translations').collect();
			await ctx.db.patch(subtitles._id, { language: 'de' });
			await ctx.db.patch(old._id, { current: false });
		});
		expect(await ask(t, sourceId, 'de')).toBeDefined(); // /watch hides it for subtitles in the viewer's language; the server doesn't
		expect(await ask(t, sourceId, 'en')).toBeDefined();
	});

	it('refuses a second job for a source and language while the first runs, other languages and sources aside, and respects the console lock', async () => {
		const t = convexTest(schema, modules), { sourceId } = await make(t), other = await make(t);
		const first = await ask(t, sourceId);
		await expect(ask(t, sourceId)).rejects.toThrow(/make\.glossInProgress/);
		expect(await ask(t, sourceId, 'es')).toBeDefined();
		expect(await ask(t, other.sourceId)).toBeDefined();
		await t.mutation(internal.jobs.report, { jobId: first, events: [{ type: 'failed', error: 'boom' }] });
		expect(await ask(t, sourceId)).toBeDefined(); // once it ended
		await t.mutation(internal.settings.set, { lockAll: true });
		await expect(ask(t, sourceId, 'fr')).rejects.toThrow(/make\.off/);
	});

	it('sends the pipeline the source\'s object and the language, without protecting the key again', async () => {
		const t = convexTest(schema, modules), { entryId, sourceId } = await make(t), jobId = await ask(t, sourceId);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'queued', target: 'de', entryId, sourceId, kind: 'gloss',
			stages: [{ id: 'gloss' }, { id: 'pair' }, { id: 'influence' }] });
		vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
		const send = vi.fn(async (_url: unknown, opts: RequestInit) => {
			expect(JSON.parse(opts.body as string)).toMatchObject({ job_id: jobId, lang: 'ja', key, formatVersion: 5, target: 'de',
				base: 'https://objects/learnsubs/stored/source.lse', inputs: {} });
			return new Response('{}');
		});
		vi.stubGlobal('fetch', send);
		await t.action(internal.jobs.dispatch, { jobId });
		expect(send).toHaveBeenCalledTimes(1);
		expect(await t.run((ctx) => ctx.db.query('jobProtectedKeys').collect())).toEqual([]);
	});

	it('fails instead of sending a source that was taken out', async () => {
		const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await ask(t, sourceId);
		await t.run((ctx) => ctx.db.delete(sourceId));
		vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
		const send = vi.fn(); vi.stubGlobal('fetch', send);
		await t.action(internal.jobs.dispatch, { jobId });
		expect(send).not.toHaveBeenCalled();
		expect((await t.query(api.jobs.get, { jobId }))?.status).toBe('failed');
	});

	it('inserts one translation, leaving the source as it was, and keeps the entry\'s list right', async () => {
		const t = convexTest(schema, modules), { entryId, sourceId } = await make(t), jobId = await ask(t, sourceId);
		const before = await t.run((ctx) => ctx.db.get(sourceId));
		await deliver(t, jobId, [gloss(jobId, 'de'), DONE]);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'done', entryId });
		expect(await t.run((ctx) => ctx.db.get(sourceId))).toEqual(before);
		expect(await t.run((ctx) => ctx.db.query('sources').collect())).toHaveLength(1);
		expect(await t.run((ctx) => ctx.db.query('entries').collect())).toHaveLength(1);
		expect((await translations(t)).at(-1)).toMatchObject({ sourceId, entryId, jobId, kind: 'gloss', language: 'de', object: objectOf(jobId, 'gloss'), engine: GLOSS_ENGINE, current: true });
		expect((await t.query(api.entries.layers, { entryId })).sources[0].translations.map((x) => [x.kind, x.language])).toEqual([['subtitles', 'en'], ['gloss', 'en'], ['gloss', 'de']]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('publishes two additions in different languages, listed in the order they were made', async () => {
		const t = convexTest(schema, modules), { entryId, sourceId } = await make(t);
		const de = await ask(t, sourceId, 'de'), es = await ask(t, sourceId, 'es');
		await deliver(t, es, [gloss(es, 'es'), DONE]); // whichever ends first comes first
		await deliver(t, de, [gloss(de, 'de'), DONE]);
		expect((await t.query(api.jobs.get, { jobId: de }))?.status).toBe('done');
		expect((await t.query(api.jobs.get, { jobId: es }))?.status).toBe('done');
		const listed = (await t.query(api.entries.layers, { entryId })).sources[0].translations;
		expect(listed.map((x) => x.language)).toEqual(['en', 'en', 'es', 'de']);
		const urls = await t.query(api.entries.layerUrls, { sourceId });
		expect(urls!.translations.slice(2)).toEqual([`https://objects/${objectOf(es, 'gloss')}`, `https://objects/${objectOf(de, 'gloss')}`]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('makes a new gloss current, keeping the older one stored but not shown', async () => {
		const t = convexTest(schema, modules), { entryId, sourceId } = await make(t), jobId = await ask(t, sourceId);
		const old = await t.run((ctx) => ctx.db.insert('translations', { sourceId, entryId, kind: 'gloss', language: 'de', object: 'learnsubs/stored/old-de.lse', engine: {}, cues: 2, units: 2, current: true }));
		await deliver(t, jobId, [gloss(jobId, 'de'), DONE]);
		expect(await t.run((ctx) => ctx.db.get(old))).toMatchObject({ current: false, object: 'learnsubs/stored/old-de.lse' });
		expect((await translations(t)).filter((x) => x.language === 'de' && x.current)).toMatchObject([{ jobId }]);
		const urls = await t.query(api.entries.layerUrls, { sourceId });
		expect(urls!.translations).toContain(`https://objects/${objectOf(jobId, 'gloss')}`);
		expect(urls!.translations).not.toContain('https://objects/learnsubs/stored/old-de.lse');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it.each([
		['a source', (jobId: Id<'jobs'>) => source(jobId)],
		['another language', (jobId: Id<'jobs'>) => gloss(jobId, 'fr')],
		['subtitles', (jobId: Id<'jobs'>) => subtitles(jobId, 'de')]
	])('fails an addition that reports %s, publishing nothing', async (_, wrong) => {
		const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await ask(t, sourceId);
		await deliver(t, jobId, [wrong(jobId), DONE]);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: 'The pipeline made something other than this translation.' });
		expect(await translations(t)).toHaveLength(2);
		expect(await t.run((ctx) => ctx.db.query('sources').collect())).toHaveLength(1);
		expect(await t.run((ctx) => ctx.db.query('entries').collect())).toHaveLength(1);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('fails an addition that reports a second translation, and one that says done with none: the one it published stays', async () => {
		const t = convexTest(schema, modules), { sourceId } = await make(t), two = await ask(t, sourceId), none = await ask(t, sourceId, 'es');
		for (const jobId of [two, none]) uploadedObjects.set(objectOf(jobId, 'gloss'), 'sealed');
		await deliver(t, two, [gloss(two, 'de'), gloss(two, 'fr'), DONE]);
		await deliver(t, none, [DONE]);
		expect(await t.query(api.jobs.get, { jobId: two })).toMatchObject({ status: 'failed', error: 'The pipeline made something other than this translation.' });
		expect(await t.query(api.jobs.get, { jobId: none })).toMatchObject({ status: 'failed', error: 'The pipeline ended without its translation.' });
		expect((await translations(t)).slice(2)).toMatchObject([{ jobId: two, language: 'de', current: true }]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect([...uploadedObjects.keys()]).toEqual([objectOf(two, 'gloss')]);
	});

	it('fails an addition whose source was taken out while it ran, leaving none of its objects', async () => {
		const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await ask(t, sourceId);
		await t.run(async (ctx) => {
			for (const x of await ctx.db.query('translations').collect()) await ctx.db.delete(x._id);
			await ctx.db.delete(sourceId);
		});
		uploadedObjects.set(objectOf(jobId, 'gloss'), 'sealed');
		await deliver(t, jobId, [gloss(jobId, 'de'), DONE]);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: expect.stringMatching(/taken out/) });
		expect(await translations(t)).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(uploadedObjects.size).toBe(0);
	});

	it('leaves none of a failed addition\'s objects, and still lets a job fail for its own reasons', async () => {
		const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await ask(t, sourceId);
		uploadedObjects.set(objectOf(jobId, 'gloss'), 'sealed');
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error: 'could not be reported' }] });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(uploadedObjects.size).toBe(0);
		expect(await translations(t)).toHaveLength(2);
	});

	describe('in Taiwan\'s words', () => {
		const askTaiwan = (t: TestConvex<typeof schema>, sourceId: Id<'sources'>) =>
			t.mutation(api.jobs.addTranslation, { sourceId, fp: jobInput.fp, size: jobInput.size, key, target: 'zh', targetRegion: 'TW' });
		/** A current Chinese gloss of the source, mainland's or (`region`) Taiwan's. */
		const chinese = (t: TestConvex<typeof schema>, entryId: Id<'entries'>, sourceId: Id<'sources'>, name: string, region?: string) =>
			t.run((ctx) => ctx.db.insert('translations', { sourceId, entryId, kind: 'gloss', language: 'zh', ...(region !== undefined && { region }), object: `learnsubs/stored/${name}.lse`,
				engine: {}, cues: 2, units: 2, current: true }));
		const zh = async (t: TestConvex<typeof schema>) => (await translations(t)).filter((x) => x.language === 'zh');

		it('publishes beside a current mainland gloss, both current', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await make(t);
			await chinese(t, entryId, sourceId, 'mainland');
			const jobId = await askTaiwan(t, sourceId);
			await deliver(t, jobId, [gloss(jobId, 'zh', 2, 'TW'), DONE]);
			expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'done' });
			expect((await zh(t)).map((x) => [x.region, x.current])).toEqual([[undefined, true], ['TW', true]]);
			expect((await zh(t))[0]).not.toHaveProperty('region');
			await t.finishAllScheduledFunctions(vi.runAllTimers);
		});

		it('is refused while one is current, a mainland one still allowed beside it', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await make(t);
			await chinese(t, entryId, sourceId, 'taiwan', 'TW');
			await expect(askTaiwan(t, sourceId)).rejects.toThrow(/make\.alreadyHasGloss/);
			expect(await ask(t, sourceId, 'zh')).toBeDefined();
		});

		it('waits for a mainland gloss\'s job on the source, and a mainland gloss for its', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t);
			const mainland = await ask(t, sourceId, 'zh');
			await expect(askTaiwan(t, sourceId)).rejects.toThrow(/make\.glossInProgress/);
			await t.mutation(internal.jobs.report, { jobId: mainland, events: [{ type: 'failed', error: 'boom' }] });
			await askTaiwan(t, sourceId);
			await expect(ask(t, sourceId, 'zh')).rejects.toThrow(/make\.glossInProgress/);
		});

		it('replaces only the Taiwan gloss, and a newer mainland one only the mainland gloss', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await make(t);
			const mainland = await chinese(t, entryId, sourceId, 'mainland');
			const taiwanJob = await askTaiwan(t, sourceId), taiwan = await chinese(t, entryId, sourceId, 'taiwan', 'TW');
			await deliver(t, taiwanJob, [gloss(taiwanJob, 'zh', 2, 'TW'), DONE]);
			expect((await zh(t)).map((x) => [x._id === mainland || x._id === taiwan ? x.object : x.jobId, x.region, x.current])).toEqual([
				['learnsubs/stored/mainland.lse', undefined, true], ['learnsubs/stored/taiwan.lse', 'TW', false], [taiwanJob, 'TW', true]]);

			const other = await make(t), mainlandJob = await ask(t, other.sourceId, 'zh');
			const old = await chinese(t, other.entryId, other.sourceId, 'old-mainland'), kept = await chinese(t, other.entryId, other.sourceId, 'other-taiwan', 'TW');
			await deliver(t, mainlandJob, [gloss(mainlandJob, 'zh'), DONE]);
			const rows = (await zh(t)).filter((x) => x.sourceId === other.sourceId);
			expect(rows.map((x) => [x._id === old || x._id === kept ? x.object : x.jobId, x.region, x.current])).toEqual([
				['learnsubs/stored/old-mainland.lse', undefined, false], ['learnsubs/stored/other-taiwan.lse', 'TW', true], [mainlandJob, undefined, true]]);
			await t.finishAllScheduledFunctions(vi.runAllTimers);
		});

		it('is refused for a language without the region, a region the language hasn\'t, and subtitles', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t);
			const add = (target: string, targetRegion: string, more: { kind?: 'subtitles'; trChars?: number } = {}) =>
				t.mutation(api.jobs.addTranslation, { sourceId, fp: jobInput.fp, size: jobInput.size, key, target, targetRegion, ...more });
			for (const refused of [add('de', 'TW'), add('zh', 'HK'), add('zh', 'TW', { kind: 'subtitles', trChars: 1000 })])
				await expect(refused).rejects.toMatchObject({ data: { code: 'make.glossLanguage' } });
			expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toEqual([]);
		});

		it('sends the pipeline its region, and its page the region beside the language; a job without one sends none', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t), other = await make(t);
			const taiwan = await askTaiwan(t, sourceId), plain = await ask(t, other.sourceId, 'zh');
			expect(await t.query(api.jobs.get, { jobId: taiwan })).toMatchObject({ target: 'zh', targetRegion: 'TW' });
			expect(await t.query(api.jobs.get, { jobId: plain })).not.toHaveProperty('targetRegion');
			vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
			const bodies: Record<string, unknown>[] = [];
			vi.stubGlobal('fetch', vi.fn(async (_url: unknown, opts: RequestInit) => { bodies.push(JSON.parse(opts.body as string)); return new Response('{}'); }));
			await t.action(internal.jobs.dispatch, { jobId: taiwan });
			await t.action(internal.jobs.dispatch, { jobId: plain });
			expect(bodies[0]).toMatchObject({ job_id: taiwan, target: 'zh', targetRegion: 'TW' });
			expect(bodies[1]).toMatchObject({ job_id: plain, target: 'zh' });
			expect(bodies[1]).not.toHaveProperty('targetRegion');
		});

		it('fails a Taiwan job answered without the region, and a mainland job answered with it, publishing nothing', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t), other = await make(t);
			const taiwan = await askTaiwan(t, sourceId), mainland = await ask(t, other.sourceId, 'zh');
			await deliver(t, taiwan, [gloss(taiwan, 'zh'), DONE]);
			await deliver(t, mainland, [gloss(mainland, 'zh', 2, 'TW'), DONE]);
			for (const jobId of [taiwan, mainland])
				expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: 'The pipeline made something other than this translation.' });
			expect(await zh(t)).toEqual([]);
			await t.finishAllScheduledFunctions(vi.runAllTimers);
		});

		describe('as a new learnsub\'s gloss', () => {
			/** A new job glossing in Chinese, in Taiwan's words unless `more` says otherwise, as the pipeline finds it. */
			const create = (t: TestConvex<typeof schema>, more: { target?: string; targetRegion?: string; trLanguage?: string } = {}) =>
				t.mutation(api.jobs.create, { ...createInput, audioTrack: 0, target: 'zh', targetRegion: 'TW', ...more });
			const running = async (t: TestConvex<typeof schema>, more: { trLanguage?: string } = {}) => {
				const jobId = await create(t, more);
				await asDispatched(t, jobId);
				return jobId;
			};

			it('stores the region on the job, its page and what the pipeline is sent; a job without one has none', async () => {
				const t = convexTest(schema, modules), taiwan = await create(t), plain = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0, target: 'zh' });
				expect(await t.query(api.jobs.get, { jobId: taiwan })).toMatchObject({ kind: 'entry', target: 'zh', targetRegion: 'TW' });
				expect(await t.query(api.jobs.get, { jobId: plain })).toMatchObject({ kind: 'entry', target: 'zh' });
				expect(await t.query(api.jobs.get, { jobId: plain })).not.toHaveProperty('targetRegion');
				expect(await t.run((ctx) => ctx.db.get(plain))).not.toHaveProperty('targetRegion');
				vi.stubEnv('LIBRARY_KEY_SECRET', 'c'.repeat(64)); vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
				const bodies: Record<string, unknown>[] = [];
				vi.stubGlobal('fetch', vi.fn(async (_url: unknown, opts: RequestInit) => { bodies.push(JSON.parse(opts.body as string)); return new Response('{}'); }));
				for (const jobId of [taiwan, plain]) {
					await t.run((ctx) => ctx.db.patch(jobId, { status: 'queued' }));
					await t.action(internal.jobs.dispatch, { jobId });
				}
				expect(bodies[0]).toMatchObject({ job_id: taiwan, kind: 'entry', target: 'zh', targetRegion: 'TW' });
				expect(bodies[1]).toMatchObject({ job_id: plain, kind: 'entry', target: 'zh' });
				expect(bodies[1]).not.toHaveProperty('targetRegion');
			});

			it('is refused for a language without the region and a region the language hasn\'t, before any job is made', async () => {
				const t = convexTest(schema, modules);
				for (const refused of [{ target: 'en' }, { targetRegion: 'XX' }, { targetRegion: '' }])
					await expect(create(t, refused)).rejects.toMatchObject({ data: { code: 'make.reloadLanguage' } });
				expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toEqual([]);
				expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toEqual([]);
			});

			it('publishes a gloss in the region\'s words beside subtitles in none\'s', async () => {
				const t = convexTest(schema, modules), jobId = await running(t, { trLanguage: 'de' });
				await deliver(t, jobId, [source(jobId), subtitles(jobId, 'de'), gloss(jobId, 'zh', 2, 'TW'), DONE]);
				expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'done' });
				expect((await translations(t)).map((x) => [x.kind, x.language, x.region, x.current, x.jobId])).toEqual([
					['subtitles', 'de', undefined, true, jobId], ['gloss', 'zh', 'TW', true, jobId]]);
				expect((await translations(t))[0]).not.toHaveProperty('region');
				await t.finishAllScheduledFunctions(vi.runAllTimers);
			});

			it('fails a job answered with a gloss in no region\'s words, publishing no gloss', async () => {
				const t = convexTest(schema, modules), jobId = await running(t);
				await deliver(t, jobId, [source(jobId), gloss(jobId, 'zh'), DONE]);
				expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: 'The pipeline made a translation this job did not ask for.' });
				expect(await zh(t)).toEqual([]);
				await t.finishAllScheduledFunctions(vi.runAllTimers);
			});

			it('fails a job made without a region answered with a gloss in the region\'s words, publishing no translation', async () => {
				const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0, target: 'zh' });
				await asDispatched(t, jobId);
				await deliver(t, jobId, [source(jobId), gloss(jobId, 'zh', 2, 'TW'), DONE]);
				expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: 'The pipeline made a translation this job did not ask for.' });
				expect(await translations(t)).toEqual([]);
				await t.finishAllScheduledFunctions(vi.runAllTimers);
			});
		});
	});

	describe('from the video\'s own subtitle track', () => {
		const addSubtitles = (t: TestConvex<typeof schema>, sourceId: Id<'sources'>, o: { target?: string; trChars?: number } = {}) =>
			t.mutation(api.jobs.addTranslation, { sourceId, fp: jobInput.fp, size: jobInput.size, key, target: 'de', kind: 'subtitles', trChars: 1000, ...o });
		const uploaded = async (t: TestConvex<typeof schema>, sourceId: Id<'sources'>, o: { target?: string; trChars?: number } = {}) => {
			const jobId = await addSubtitles(t, sourceId, o);
			await t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'tr_subs', bytes: 1 });
			return jobId;
		};
		const started = async (t: TestConvex<typeof schema>, sourceId: Id<'sources'>, o: { target?: string; trChars?: number } = {}) => {
			const jobId = await uploaded(t, sourceId, o);
			await t.mutation(api.jobs.start, { jobId, key });
			return jobId;
		};
		const row = (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => t.run((ctx) => ctx.db.get(jobId));

		it('waits for its upload, having admitted nothing, then starts as an addition with no gloss', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await make(t), jobId = await addSubtitles(t, sourceId);
			expect(await row(t, jobId)).toMatchObject({ kind: 'subtitles', status: 'uploading', sourceId, entryId, target: 'de', trLanguage: 'de', trChars: 1000 });
			expect((await row(t, jobId))!.estimate).toBeUndefined();
			await expect(t.mutation(api.jobs.start, { jobId, key })).rejects.toThrow(/no subtitles uploaded/);
			await t.mutation(api.jobs.uploadUrl, { jobId, key, role: 'tr_subs', bytes: 1 });
			await t.mutation(api.jobs.start, { jobId, key });
			expect(await row(t, jobId)).toMatchObject({ status: 'queued', q: { trChars: 1000, noGloss: true, translations: 1, align: false, aids: false } });
			expect((await row(t, jobId))!.q!.transcriber).toBeUndefined();
			expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ kind: 'subtitles',
				stages: [{ id: 'extract', state: 'done' }, { id: 'pair' }, { id: 'influence' }] });
		});

		it('takes nothing but its subtitles and their signs', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await addSubtitles(t, sourceId);
			for (const role of ['audio', 'src_subs'] as const)
				await expect(t.mutation(api.jobs.uploadUrl, { jobId, key, role, bytes: 1 })).rejects.toThrow(/subtitles/);
			for (const role of ['tr_subs', 'signs'] as const)
				expect(await t.mutation(api.jobs.uploadUrl, { jobId, key, role, bytes: 1 })).toMatchObject({ key: `jobs/${jobId}/${role}` });
			await t.mutation(api.jobs.start, { jobId, key });
			expect((await t.query(api.jobs.get, { jobId }))!.stages.find((s) => s.id === 'extract')).toMatchObject({ state: 'done', done: 1, total: 1 });
		});

		it('refuses a source that\'s gone, a second in the language, the spoken language, what isn\'t a translation language and uncounted text', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t);
			await expect(addSubtitles(t, sourceId, { target: 'en' })).rejects.toMatchObject({ data: { code: 'make.alreadyHasSubtitles', params: { language: 'en' } } });
			await expect(addSubtitles(t, sourceId, { target: 'ja' })).rejects.toMatchObject({ data: { code: 'make.badSubtitleLanguage' } });
			await expect(addSubtitles(t, sourceId, { target: 'xx' })).rejects.toMatchObject({ data: { code: 'make.badSubtitleLanguage' } });
			for (const trChars of [undefined, 0, -1, 1.5]) await expect(addSubtitles(t, sourceId, { trChars })).rejects.toMatchObject({ data: { code: 'make.reloadFile' } });
			await t.run((ctx) => ctx.db.delete(sourceId));
			await expect(addSubtitles(t, sourceId)).rejects.toMatchObject({ data: { code: 'make.gone' } });
		});

		it('is allowed beside a gloss in the language, and a gloss beside it', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t);
			await t.run(async (ctx) => { for (const x of await ctx.db.query('translations').collect()) if (x.kind === 'subtitles') await ctx.db.patch(x._id, { language: 'fr' }); });
			expect(await addSubtitles(t, sourceId, { target: 'en' })).toBeDefined();
			await expect(addSubtitles(t, sourceId, { target: 'fr' })).rejects.toMatchObject({ data: { code: 'make.alreadyHasSubtitles' } });
		});

		it('waits for a job on the source and language, of either kind', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t), glossing = await ask(t, sourceId);
			await expect(addSubtitles(t, sourceId)).rejects.toMatchObject({ data: { code: 'make.glossInProgress' } });
			await t.mutation(internal.jobs.report, { jobId: glossing, events: [{ type: 'failed', error: 'boom' }] });
			await started(t, sourceId);
			await expect(addSubtitles(t, sourceId)).rejects.toMatchObject({ data: { code: 'make.glossInProgress' } });
			await expect(ask(t, sourceId)).rejects.toMatchObject({ data: { code: 'make.glossInProgress' } });
		});

		it('checks again at start, which comes after the upload', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t);
			const [first, second] = [await uploaded(t, sourceId), await uploaded(t, sourceId)]; // neither has started
			await t.mutation(api.jobs.start, { jobId: first, key });
			await expect(t.mutation(api.jobs.start, { jobId: second, key })).rejects.toMatchObject({ data: { code: 'make.glossInProgress' } });
			await deliver(t, first, [subtitles(first), DONE]);
			await expect(t.mutation(api.jobs.start, { jobId: second, key })).rejects.toMatchObject({ data: { code: 'make.alreadyHasSubtitles', params: { language: 'de' } } });
			const third = await uploaded(t, sourceId, { target: 'es' });
			await t.run((ctx) => ctx.db.delete(sourceId));
			await expect(t.mutation(api.jobs.start, { jobId: third, key })).rejects.toMatchObject({ data: { code: 'make.gone' } });
		});

		it('sends the pipeline the source\'s object, its upload and the characters it was started for', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await started(t, sourceId);
			vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
			const send = vi.fn(async (_url: unknown, opts: RequestInit) => {
				expect(JSON.parse(opts.body as string)).toMatchObject({ key, target: 'de', trLanguage: 'de', trChars: 1000, base: 'https://objects/learnsubs/stored/source.lse',
					inputs: { tr_subs: `https://objects/jobs/${jobId}/tr_subs` } });
				return new Response('{}');
			});
			vi.stubGlobal('fetch', send);
			await t.action(internal.jobs.dispatch, { jobId });
			expect(send).toHaveBeenCalledTimes(1);
		});

		it('publishes one current translation of kind subtitles, which leaves the gloss in the language alone', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await make(t), glossed = await ask(t, sourceId);
			await deliver(t, glossed, [gloss(glossed, 'de'), DONE]);
			const jobId = await started(t, sourceId);
			await deliver(t, jobId, [subtitles(jobId), DONE]);
			expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'done', entryId, sourceId });
			const added = (await translations(t)).filter((x) => x.language === 'de');
			expect(added.map((x) => [x.kind, x.current])).toEqual([['gloss', true], ['subtitles', true]]);
			expect(added[1]).toMatchObject({ sourceId, jobId, object: objectOf(jobId, 'subtitles'), engine: SUBTITLES_ENGINE });
			expect(added[1].engine).not.toHaveProperty('gloss');
		});

		it('fails a report of a gloss instead, and an ordinary addition reporting subtitles', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await started(t, sourceId), glossing = await ask(t, sourceId, 'es');
			await deliver(t, jobId, [gloss(jobId, 'de'), DONE]);
			await deliver(t, glossing, [subtitles(glossing, 'es'), DONE]);
			for (const id of [jobId, glossing]) expect(await t.query(api.jobs.get, { jobId: id })).toMatchObject({ status: 'failed', error: 'The pipeline made something other than this translation.' });
			expect(await translations(t)).toHaveLength(2);
		});

		it('fails a report of its subtitles with a region', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await started(t, sourceId);
			await deliver(t, jobId, [{ ...subtitles(jobId), region: 'TW' }, DONE]);
			expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: 'The pipeline made something other than this translation.' });
			expect(await translations(t)).toHaveLength(2);
		});

		it('leaves none of a failed job\'s objects: its output at once, its upload after the time reports keep it', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await started(t, sourceId);
			uploadedObjects.set(objectOf(jobId, 'subtitles'), 'sealed');
			uploadedObjects.set(`jobs/${jobId}/tr_subs`, 'text');
			await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error: 'this video\'s key doesn\'t open the learnsub' }] });
			await t.finishAllScheduledFunctions(vi.runAllTimers);
			expect(uploadedObjects.size).toBe(0);
			expect(await translations(t)).toHaveLength(2);
		});

		it('can be cancelled, or expire, as any upload can, costing nothing and blocking nothing', async () => {
			const t = convexTest(schema, modules), { sourceId } = await make(t), cancelled = await uploaded(t, sourceId);
			uploadedObjects.set(`jobs/${cancelled}/tr_subs`, 'text');
			expect(await t.mutation(api.jobs.cancelUpload, { jobId: cancelled, key })).toBe(true);
			expect(await row(t, cancelled)).toMatchObject({ status: 'failed', inputs: [] });
			const expired = await uploaded(t, sourceId);
			await t.mutation(internal.jobs.expireUpload, { jobId: expired });
			expect(await row(t, expired)).toMatchObject({ status: 'failed', inputs: [] });
			await t.finishAllScheduledFunctions(vi.runAllTimers);
			expect(uploadedObjects.size).toBe(0);
			expect(await row(t, cancelled)).toBeNull(); // gone with the week an abandoned upload is kept
			expect(await addSubtitles(t, sourceId)).toBeDefined();
		});
	});
});

describe('making a new source in a family', () => {
	const key = 'b'.repeat(64), anchorOffsetSeconds = 1.5;
	/** A family with one source, of which the job's file is a compatible copy on track 3. */
	const family = (t: TestConvex<typeof schema>) => t.run(async (ctx) => {
		const entryId = await ctx.db.insert('entries', { no: 1, title: 'Family title', year: 1999, lang: 'ja', minutes: 90, audioTrack: 1 });
		const sourceId = await ctx.db.insert('sources', { entryId, kind: 'transcript', object: 'learnsubs/stored/source.lse', engine: { unknown: 'migrated' }, anchorOffsetSeconds: 0, cues: 2, words: 4 });
		await ctx.db.insert('files', { fp: jobInput.fp, size: jobInput.size, entryId, audioTrack: 3, subtitleOffsetSeconds: anchorOffsetSeconds, wrappedKey: 'wrapped', keyId: 'k' });
		await ctx.db.insert('counters', { name: 'entry_no', value: 1 });
		return { entryId, sourceId };
	});
	const ask = (t: TestConvex<typeof schema>, entryId: Id<'entries'>, more = {}) =>
		t.mutation(api.jobs.create, { ...createInput, key, audioTrack: 3, entryId, anchorOffsetSeconds, ...more });
	const rows = <T extends 'sources' | 'translations' | 'entries' | 'files' | 'entryKeys' | 'entryMedia'>(t: TestConvex<typeof schema>, table: T) => t.run((ctx) => ctx.db.query(table).collect());
	const row = (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => t.run((ctx) => ctx.db.get(jobId));
	const started = async (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => {
		await t.run((ctx) => ctx.db.patch(jobId, { inputs: [{ role: 'audio', key: 'audio' }] }));
		await t.mutation(api.jobs.start, { jobId, key });
	};

	it('takes the work, title and year from the entry, whatever the form says', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t);
		const work = await t.run((ctx) => ctx.db.insert('works', { kind: 'movie', title: 'Family title', search: 'Family title', updatedAt: 1 }));
		await t.run((ctx) => ctx.db.patch(entryId, { workId: work }));
		const jobId = await ask(t, entryId, { title: 'Not this', year: 2020 });
		expect(await row(t, jobId)).toMatchObject({ entryId, workId: work, title: 'Family title', year: 1999, anchorOffsetSeconds, status: 'uploading' });
		expect((await t.query(api.jobs.get, { jobId }))!.kind).toBe('source');
	});
	it('stores the region a new version\'s gloss is made in, as a new film\'s', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t);
		const jobId = await ask(t, entryId, { target: 'zh', targetRegion: 'TW' });
		expect(await row(t, jobId)).toMatchObject({ entryId, target: 'zh', targetRegion: 'TW' });
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ kind: 'source', target: 'zh', targetRegion: 'TW' });
	});
	it('refuses an identity, another language, a track the file has no row for, a file that isn\'t a member, and an entry that\'s gone', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t);
		await expect(ask(t, entryId, { identity: { title: 'x', kind: 'movie', unverified: true } })).rejects.toThrow(/make\.oneIdentity/);
		await expect(ask(t, entryId, { lang: 'fr' })).rejects.toThrow(/make\.reloadLanguage/);
		await expect(ask(t, entryId, { audioTrack: 4 })).rejects.toThrow(/make\.reloadAudio/);
		await expect(ask(t, entryId, { fp: 'another-file' })).rejects.toThrow(/make\.reloadAudio/);
		await t.run((ctx) => ctx.db.delete(entryId));
		await expect(ask(t, entryId)).rejects.toThrow(/make\.gone/);
		expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toEqual([]);
	});
	it('takes a row with no track known for any track', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t);
		await t.run(async (ctx) => { for (const f of await ctx.db.query('files').collect()) await ctx.db.patch(f._id, { audioTrack: undefined }); });
		await expect(ask(t, entryId, { audioTrack: 4 })).resolves.toBeDefined();
	});
	it('refuses an offset that isn\'t a number, one past what copies can differ by, or one with no family', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t);
		for (const anchorOffsetSeconds of [Infinity, NaN, 1e300, 6.001, -6.001]) await expect(ask(t, entryId, { anchorOffsetSeconds })).rejects.toThrow(/make\.reloadFile/);
		for (const anchorOffsetSeconds of [6, -6]) await expect(ask(t, entryId, { anchorOffsetSeconds })).resolves.toBeDefined();
		await expect(t.mutation(api.jobs.create, { ...createInput, audioTrack: 3, anchorOffsetSeconds })).rejects.toThrow(/bad offset/);
	});
	it('is estimated and admitted as a new family is, for the same inputs', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t);
		const inFamily = await ask(t, entryId), anew = await t.mutation(api.jobs.create, { ...createInput, key, audioTrack: 3 });
		await started(t, inFamily); await started(t, anew);
		const [a, b] = [await row(t, inFamily), await row(t, anew)];
		expect(a!.q).toEqual(b!.q);
		expect(a!.estimate).toEqual(b!.estimate);
		expect(a!.free).toEqual(b!.free);
		expect(a!.stages).toEqual(b!.stages);
	});
	it('sends the pipeline the first source to check the key against, without protecting the key again', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t), jobId = await ask(t, entryId);
		await started(t, jobId);
		vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
		const send = vi.fn(async (_url: unknown, opts: RequestInit) => {
			expect(JSON.parse(opts.body as string)).toMatchObject({ job_id: jobId, lang: 'ja', key, base: 'https://objects/learnsubs/stored/source.lse',
				inputs: { audio: 'https://objects/audio' } });
			return new Response('{}');
		});
		vi.stubGlobal('fetch', send);
		await t.action(internal.jobs.dispatch, { jobId });
		expect(send).toHaveBeenCalledTimes(1);
		expect(await rows(t, 'entryKeys')).toEqual([]);
		expect(await t.run((ctx) => ctx.db.query('jobProtectedKeys').collect())).toEqual([]);
	});
	it('publishes a second source with its translations on the entry, with no new number, row or totals', async () => {
		const t = convexTest(schema, modules), { entryId, sourceId } = await family(t), jobId = await ask(t, entryId);
		await t.run(async (ctx) => {
			await ctx.db.insert('counters', { name: 'entries', value: 1 });
			await ctx.db.insert('counters', { name: 'entry_words', value: 4 });
		});
		await started(t, jobId);
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'stage', id: 'gloss' }, ...entryEvents(jobId)] });
		const job = await t.query(api.jobs.get, { jobId });
		expect(job).toMatchObject({ status: 'done', entryId, kind: 'source' });
		const sources = await rows(t, 'sources');
		expect(sources.map((s) => s._id)[0]).toBe(sourceId);
		expect(sources[1]).toMatchObject({ entryId, jobId, kind: 'subtitles', object: objectOf(jobId, 'source'), anchorOffsetSeconds });
		expect(await rows(t, 'translations')).toMatchObject([{ sourceId: sources[1]._id, entryId, jobId, language: 'en', current: true }]);
		const entries = await rows(t, 'entries');
		expect(entries).toMatchObject([{ no: 1, title: 'Family title' }]);
		expect(await rows(t, 'files')).toHaveLength(1);
		expect(await rows(t, 'entryMedia')).toEqual([]);
		expect(await rows(t, 'entryKeys')).toEqual([]);
		const count = (name: string) => t.run(async (ctx) => (await ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', name)).unique())?.value);
		expect([await count('entry_no'), await count('entries'), await count('entry_words')]).toEqual([1, 1, 4]);
		// Its page opens what it made, and the first source still lists first.
		expect(job!.sourceId).toBe(sources[1]._id);
		expect((await t.query(api.entries.layers, { entryId })).sources.map((s) => s._id)).toEqual([sourceId, sources[1]._id]);
		expect((await t.query(api.entries.byFile, { fp: jobInput.fp, keyId: 'k' }))[0].entry.words).toBe(4);
	});
	it('never publishes a second source for a job in a family either, and keeps the first with what was made of it', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t), jobId = await ask(t, entryId);
		await started(t, jobId);
		await deliver(t, jobId, [source(jobId), gloss(jobId)]);
		const before = [await rows(t, 'sources'), await rows(t, 'translations')];
		await deliver(t, jobId, [{ ...source(jobId), words: 9 }]);
		expect(await row(t, jobId)).toMatchObject({ status: 'failed', error: 'The pipeline made a second source for this job.', entryId });
		expect([await rows(t, 'sources'), await rows(t, 'translations')]).toEqual(before);
		expect(before[0]).toHaveLength(2);
	});
	it('gives a viewer on the same file no offset to apply', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t), jobId = await ask(t, entryId);
		await started(t, jobId);
		await deliver(t, jobId, entryEvents(jobId));
		const access = (await t.query(api.compatibility.fileAccess, { entryId, fp: jobInput.fp, keyId: 'k' }))!;
		const { sources } = await t.query(api.entries.layers, { entryId });
		const made = sources.find((s) => s.anchorOffsetSeconds === anchorOffsetSeconds)!;
		expect(sourceOffset(access.subtitleOffsetSeconds, made.anchorOffsetSeconds)).toBe(0);
		expect(sourceOffset(access.subtitleOffsetSeconds, sources[0].anchorOffsetSeconds)).toBe(anchorOffsetSeconds);
		const job = (await t.query(api.jobs.get, { jobId }))!;
		expect(job.memberOffsetSeconds).toBe(anchorOffsetSeconds);
	});
	it('records an offset of 0 when none is sent', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t);
		const jobId = await t.mutation(api.jobs.create, { ...createInput, key, audioTrack: 3, entryId });
		expect((await row(t, jobId))!.anchorOffsetSeconds).toBe(0);
	});
	describe('an entry with no track recovering it from a job', () => {
		const trackless = async (t: TestConvex<typeof schema>) => {
			const { entryId } = await family(t);
			await t.run(async (ctx) => {
				await ctx.db.patch(entryId, { audioTrack: undefined });
				for (const f of await ctx.db.query('files').collect()) await ctx.db.patch(f._id, { audioTrack: undefined });
			});
			return entryId;
		};
		const track = async (t: TestConvex<typeof schema>, entryId: Id<'entries'>) => (await t.query(api.entries.byId, { id: entryId }))?.audioTrack;
		const insert = (t: TestConvex<typeof schema>, entryId: Id<'entries'>, audioTrack: number, kind: Doc<'jobs'>['kind'], more: object = {}) => t.run((ctx) =>
			ctx.db.insert('jobs', { ...jobInput, kind, entryId, audioTrack, status: 'done', stages: [], inputs: [], ...more }));

		it('takes nothing from a stranger\'s new source, started or finished', async () => {
			const t = convexTest(schema, modules), entryId = await trackless(t), jobId = await ask(t, entryId, { audioTrack: 9 });
			expect(await track(t, entryId)).toBeUndefined();
			await started(t, jobId);
			await deliver(t, jobId, entryEvents(jobId));
			expect((await row(t, jobId))!.status).toBe('done');
			expect(await track(t, entryId)).toBeUndefined();
		});
		it('takes nothing from an added gloss or added subtitles', async () => {
			const t = convexTest(schema, modules), entryId = await trackless(t);
			const sourceId = (await rows(t, 'sources'))[0]._id;
			await insert(t, entryId, 9, 'gloss', { sourceId });
			await insert(t, entryId, 8, 'subtitles', { sourceId });
			expect(await track(t, entryId)).toBeUndefined();
		});
		it('takes it from the job that made the entry, past those that joined it first', async () => {
			const t = convexTest(schema, modules), entryId = await trackless(t);
			await insert(t, entryId, 9, 'source', { anchorOffsetSeconds: 0 });
			await insert(t, entryId, 4, 'entry');
			expect(await track(t, entryId)).toBe(4);
		});
		it('takes nothing from a job that hasn\'t finished', async () => {
			const t = convexTest(schema, modules), entryId = await trackless(t);
			await insert(t, entryId, 4, 'entry', { status: 'running' });
			expect(await track(t, entryId)).toBeUndefined();
		});
	});
	it('tells a new source\'s page its own member\'s offset, when the fingerprint has another copy\'s row too', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t);
		await t.run(async (ctx) => {
			for (const f of await ctx.db.query('files').collect()) await ctx.db.patch(f._id, { subtitleOffsetSeconds: -3 }); // the oldest row is another copy's
			await ctx.db.insert('files', { fp: jobInput.fp, size: jobInput.size, entryId, audioTrack: 3, subtitleOffsetSeconds: anchorOffsetSeconds, wrappedKey: 'mine', keyId: 'mine' });
		});
		const jobId = await ask(t, entryId);
		await started(t, jobId);
		await deliver(t, jobId, entryEvents(jobId));
		expect((await t.query(api.jobs.get, { jobId }))!.memberOffsetSeconds).toBe(anchorOffsetSeconds);
	});
	it('tells a job\'s page the offset of the member an addition came from', async () => {
		const t = convexTest(schema, modules), { sourceId } = await family(t);
		const jobId = await t.mutation(api.jobs.addTranslation, { sourceId, fp: jobInput.fp, size: jobInput.size, key, target: 'de' });
		expect((await t.query(api.jobs.get, { jobId }))!.memberOffsetSeconds).toBeUndefined(); // not until it's done
		await deliver(t, jobId, [gloss(jobId, 'de'), DONE]);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ sourceId, memberOffsetSeconds: anchorOffsetSeconds, kind: 'gloss' });
	});
	it('fails without charging when the entry goes before it starts', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t), jobId = await ask(t, entryId);
		await t.mutation(internal.entries.remove, { no: 1 });
		await t.run((ctx) => ctx.db.patch(jobId, { inputs: [{ role: 'audio', key: 'audio' }] }));
		await expect(t.mutation(api.jobs.start, { jobId, key })).rejects.toThrow(/make\.gone/);
		expect(await row(t, jobId)).toMatchObject({ status: 'uploading' });
		expect((await row(t, jobId))!.q).toBeUndefined();
	});
	it('fails instead of sending, without a charge, when the entry went since it started', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t), jobId = await ask(t, entryId);
		await started(t, jobId);
		await t.mutation(internal.entries.remove, { no: 1 });
		vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
		const send = vi.fn(); vi.stubGlobal('fetch', send);
		await t.action(internal.jobs.dispatch, { jobId });
		expect(send).not.toHaveBeenCalled();
		const job = await row(t, jobId);
		expect(job).toMatchObject({ status: 'failed' });
		expect(job!.charged).toBeUndefined();
		expect(await t.run((ctx) => ctx.db.query('jobProtectedKeys').collect())).toEqual([]);
		expect(await rows(t, 'entries')).toEqual([]);
	});
	it('fails at publishing, charged what it spent but without a new entry, when the entry went while it ran', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t), jobId = await ask(t, entryId);
		const { _id: user } = await t.run(async (ctx) => ({ _id: await ctx.db.insert('users', { balance: 1_000_000_000 } as never) }));
		await started(t, jobId);
		await t.run((ctx) => ctx.db.patch(jobId, { status: 'running', userId: user, margin: 0.5, free: undefined, estimate: { low: 1, high: 1_000_000 } as never }));
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'spend', kind: 'gloss', usd: 1 }] });
		await t.mutation(internal.entries.remove, { no: 1 });
		await deliver(t, jobId, entryEvents(jobId));
		const job = await row(t, jobId);
		expect(job).toMatchObject({ status: 'failed', charged: 1_000_000 });
		expect(await rows(t, 'entries')).toEqual([]);
		expect(await rows(t, 'sources')).toEqual([]);
		expect(await t.run(async (ctx) => (await ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', 'entry_no')).unique())?.value)).toBe(1);
	});
	it('goes like any other abandoned upload, a week after it\'s cancelled', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t), jobId = await ask(t, entryId);
		await t.mutation(api.jobs.cancelUpload, { jobId, key });
		await t.mutation(internal.jobs.deleteAbandoned, { jobId });
		expect(await row(t, jobId)).toBeNull();
	});
	it('doesn\'t take a reference it was sent as the anchor\'s', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t), jobId = await ask(t, entryId);
		await started(t, jobId);
		await t.run((ctx) => ctx.db.insert('jobMedia', { jobId, wrappedKey: 'w', context: 'c', profile: { version: 1, video: { start: 0, end: 1 }, audio: { start: 0, end: 1, track: 3, language: 'ja' } }, reference: { version: 1, windows: [] } }));
		await deliver(t, jobId, entryEvents(jobId));
		expect(await rows(t, 'entryMedia')).toEqual([]);
		expect(await t.run((ctx) => ctx.db.query('jobMedia').collect())).toEqual([]);
	});
});

describe('a job\'s kind', () => {
	const key = 'b'.repeat(64);
	/** An entry with one source, of which the job's file is a member on track 3. */
	const family = (t: TestConvex<typeof schema>) => t.run(async (ctx) => {
		const entryId = await ctx.db.insert('entries', { no: 1, title: 'Family title', lang: 'ja', minutes: 90, audioTrack: 3 });
		const sourceId = await ctx.db.insert('sources', { entryId, kind: 'transcript', object: 'learnsubs/stored/source.lse', engine: {}, anchorOffsetSeconds: 0, cues: 2, words: 4 });
		await ctx.db.insert('files', { fp: jobInput.fp, size: jobInput.size, entryId, audioTrack: 3, subtitleOffsetSeconds: 0 });
		return { entryId, sourceId };
	});
	const made = (t: TestConvex<typeof schema>, more = {}) => t.mutation(api.jobs.create, { ...createInput, key, audioTrack: 3, ...more });
	const added = (t: TestConvex<typeof schema>, sourceId: Id<'sources'>, kind: 'gloss' | 'subtitles', target: string) =>
		t.mutation(api.jobs.addTranslation, { sourceId, fp: jobInput.fp, size: jobInput.size, key, target, kind, ...(kind === 'subtitles' && { trChars: 1000 }) });
	const row = (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => t.run((ctx) => ctx.db.get(jobId));

	it('a new job is an entry job', async () => {
		const t = convexTest(schema, modules), jobId = await made(t);
		expect(await row(t, jobId)).toMatchObject({ kind: 'entry' });
		expect((await row(t, jobId))!.generateGloss).toBeUndefined();
		const shown = (await t.query(api.jobs.get, { jobId }))!;
		expect(shown.kind).toBe('entry');
		for (const gone of ['addition', 'addsSubtitles', 'inFamily']) expect(shown).not.toHaveProperty(gone);
	});
	it('a job in a family is a source job', async () => {
		const t = convexTest(schema, modules), { entryId } = await family(t), jobId = await made(t, { entryId });
		expect(await row(t, jobId)).toMatchObject({ kind: 'source', entryId });
		expect((await t.query(api.jobs.get, { jobId }))!.kind).toBe('source');
	});
	it('an added gloss and added subtitles say so', async () => {
		const t = convexTest(schema, modules), { sourceId } = await family(t);
		const gloss = await added(t, sourceId, 'gloss', 'de'), subtitles = await added(t, sourceId, 'subtitles', 'fr');
		expect(await row(t, gloss)).toMatchObject({ kind: 'gloss', sourceId });
		expect(await row(t, subtitles)).toMatchObject({ kind: 'subtitles', sourceId, trLanguage: 'fr' });
		expect((await t.query(api.jobs.get, { jobId: gloss }))!.kind).toBe('gloss');
		expect((await t.query(api.jobs.get, { jobId: subtitles }))!.kind).toBe('subtitles');
		for (const jobId of [gloss, subtitles]) expect((await row(t, jobId))!.generateGloss).toBeUndefined();
	});
	it('the pipeline is sent the job\'s kind', async () => {
		const t = convexTest(schema, modules), { entryId, sourceId } = await family(t);
		vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture'); vi.stubEnv('LIBRARY_KEY_SECRET', 'c'.repeat(64));
		const sent: unknown[] = [];
		vi.stubGlobal('fetch', vi.fn(async (_url: unknown, opts: RequestInit) => { sent.push(JSON.parse(opts.body as string).kind); return new Response('{}'); }));
		const entry = await made(t), source = await made(t, { entryId });
		const gloss = await added(t, sourceId, 'gloss', 'de'), subtitles = await added(t, sourceId, 'subtitles', 'fr');
		for (const jobId of [entry, source]) await t.run((ctx) => ctx.db.patch(jobId, { status: 'queued', inputs: [{ role: 'audio', key: 'audio' }] }));
		await t.run((ctx) => ctx.db.patch(subtitles, { status: 'queued', inputs: [{ role: 'tr_subs', key: 'subs' }] }));
		for (const jobId of [entry, source, gloss, subtitles]) await t.action(internal.jobs.dispatch, { jobId });
		expect(sent).toEqual(['entry', 'source', 'gloss', 'subtitles']);
	});
});

describe('what a job has published, for its rerun', () => {
	const made = async (t: TestConvex<typeof schema>, more: { target?: string; trLanguage?: string } = {}) => {
		const jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0, ...more });
		await asDispatched(t, jobId);
		return jobId;
	};
	const published = (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => t.query(internal.jobs.published, { jobId });
	const resume = (t: TestConvex<typeof schema>, jobId: Id<'jobs'>, secret = 'pipeline-secret') =>
		t.fetch('/pipeline/resume', { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify({ job_id: jobId }) });

	it('tells a rerun what its job has published', async () => {
		const t = convexTest(schema, modules), jobId = await made(t, { target: 'de', trLanguage: 'es' });
		const signed = `https://objects/${objectOf(jobId, 'source')}`;
		await deliver(t, jobId, [source(jobId)]);
		expect(await published(t, jobId)).toEqual({ source: signed, translations: [] });
		await deliver(t, jobId, [subtitles(jobId, 'es')]);
		// One replaced since is still the job's: a rerun doesn't make it again.
		await t.run(async (ctx) => { for (const x of await ctx.db.query('translations').collect()) await ctx.db.patch(x._id, { current: false }); });
		expect(await published(t, jobId)).toEqual({ source: signed, translations: ['subtitles'] });
		// The pipeline asks over its callback, with its secret.
		vi.stubEnv('PIPELINE_SECRET', 'pipeline-secret');
		expect((await resume(t, jobId, 'pipeline-secreT')).status).toBe(401);
		const answer = await resume(t, jobId);
		expect(answer.status).toBe(200);
		expect(await answer.json()).toEqual({ source: signed, translations: ['subtitles'] });
		// A job that ended has nothing to resume.
		await deliver(t, jobId, [gloss(jobId, 'de'), DONE]);
		expect(await published(t, jobId)).toBeNull();
		// An added translation has no source of its own: only its translation, once published.
		const [made_] = await t.run((ctx) => ctx.db.query('sources').collect());
		const added = await t.mutation(api.jobs.addTranslation, { sourceId: made_._id, fp: jobInput.fp, size: jobInput.size, key: createInput.key, target: 'fr' });
		expect(await published(t, added)).toEqual({ source: null, translations: [] });
		await deliver(t, added, [gloss(added, 'fr')]);
		expect(await published(t, added)).toEqual({ source: null, translations: ['gloss'] });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('tells a fresh job nothing is published', async () => {
		const t = convexTest(schema, modules), jobId = await made(t), other = await made(t, { trLanguage: 'es' });
		// Another job's source and translation aren't this one's.
		await deliver(t, other, [source(other), gloss(other)]);
		expect(await published(t, jobId)).toEqual({ source: null, translations: [] });
		vi.stubEnv('PIPELINE_SECRET', 'pipeline-secret');
		expect(await (await resume(t, jobId)).json()).toEqual({ source: null, translations: [] });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('refuses a rerun of a job that has ended or not started, before it does anything', async () => {
		vi.stubEnv('PIPELINE_SECRET', 'pipeline-secret');
		const t = convexTest(schema, modules), done = await made(t), failed = await made(t, { trLanguage: 'es' });
		await deliver(t, done, entryEvents(done));
		await deliver(t, failed, [source(failed), { type: 'failed', error: 'boom' }]);
		const uploading = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		for (const jobId of [done, failed, uploading]) {
			expect(await published(t, jobId)).toBeNull();
			const answer = await resume(t, jobId);
			expect(answer.status).toBe(409);
			expect(await answer.text()).toBe('the job is not running');
		}
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});

describe('stage times', () => {
	it('stamps a stage when it starts and when it is done, once', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		await asDispatched(t, jobId);
		const stage = async (id: string) => (await t.query(api.jobs.get, { jobId }))!.stages.find((s) => s.id === id)!;
		const report = (e: { id: string; state?: 'active' | 'done'; done?: number; total?: number }) =>
			t.mutation(internal.jobs.report, { jobId, events: [{ type: 'stage', ...e }] });
		const t0 = Date.now(), at = (s: number) => t0 + s * 1000;
		await report({ id: 'transcribe', state: 'active', total: 90 });
		expect(await stage('transcribe')).toMatchObject({ state: 'active', startedAt: at(0) });
		expect((await stage('transcribe')).finishedAt).toBeUndefined();
		vi.advanceTimersByTime(1000);
		await report({ id: 'transcribe', state: 'active', done: 30 });
		vi.advanceTimersByTime(1000);
		await report({ id: 'transcribe', state: 'done', done: 90 });
		expect(await stage('transcribe')).toMatchObject({ state: 'done', startedAt: at(0), finishedAt: at(2) });
		// Reported again, as a rerun's would be: neither changes.
		vi.advanceTimersByTime(1000);
		await report({ id: 'transcribe', state: 'active', done: 0 });
		await report({ id: 'transcribe', state: 'done', done: 90 });
		expect(await stage('transcribe')).toMatchObject({ startedAt: at(0), finishedAt: at(2) });
		// Done without being reported active first: started then too.
		await report({ id: 'align', done: 5, total: 5 });
		expect(await stage('align')).toMatchObject({ state: 'done', startedAt: at(3), finishedAt: at(3) });
		// The job ending done finishes a stage still running; one that never ran gets no times from it.
		vi.advanceTimersByTime(1000);
		await report({ id: 'gloss', state: 'active' });
		vi.advanceTimersByTime(1000);
		await deliver(t, jobId, entryEvents(jobId));
		const job = (await t.query(api.jobs.get, { jobId }))!;
		expect(job.status).toBe('done');
		expect(await stage('gloss')).toMatchObject({ state: 'done', startedAt: at(4), finishedAt: at(5) });
		for (const id of ['pair', 'influence']) {
			expect(await stage(id)).toMatchObject({ state: 'done' });
			expect(await stage(id)).not.toHaveProperty('startedAt');
			expect(await stage(id)).not.toHaveProperty('finishedAt');
		}
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});

describe('translation subtitles\' language', () => {
	it('refuses to start a job given translation subtitles without saying their language', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0, trChars: 10 });
		for (const role of ['audio', 'tr_subs'] as const) await t.mutation(api.jobs.uploadUrl, { jobId, key: createInput.key, role, bytes: 1 });
		await expect(t.mutation(api.jobs.start, { jobId, key: createInput.key })).rejects.toMatchObject({ data: { code: 'make.badSubtitleLanguage' } });
		expect((await t.run((ctx) => ctx.db.get(jobId)))!.status).toBe('uploading');
		await t.run((ctx) => ctx.db.patch(jobId, { trLanguage: 'es' }));
		await t.mutation(api.jobs.start, { jobId, key: createInput.key });
		expect((await t.run((ctx) => ctx.db.get(jobId)))!.status).toBe('queued');
	});
});

describe('the film\'s signs', () => {
	it('go to the pipeline with a job\'s other inputs, and aren\'t counted as a file extracted', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0, srcChars: 10 });
		for (const role of ['audio', 'src_subs', 'signs'] as const) await t.mutation(api.jobs.uploadUrl, { jobId, key: createInput.key, role, bytes: 1 });
		await t.mutation(api.jobs.start, { jobId, key: createInput.key });
		expect((await t.query(api.jobs.get, { jobId }))!.stages.find((s) => s.id === 'extract')).toMatchObject({ state: 'done', done: 2, total: 2 });
		vi.stubEnv('LIBRARY_KEY_SECRET', 'c'.repeat(64)); vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
		const send = vi.fn(async (_url: unknown, _opts: RequestInit) => new Response('{}'));
		vi.stubGlobal('fetch', send);
		await t.action(internal.jobs.dispatch, { jobId });
		expect(JSON.parse(send.mock.calls[0][1].body as string).inputs).toEqual({
			audio: `https://objects/jobs/${jobId}/audio`, src_subs: `https://objects/jobs/${jobId}/src_subs`, signs: `https://objects/jobs/${jobId}/signs` });
	});
});

describe('watching a job', () => {
	it('watch returns only rows after its cursors', async () => {
		const t = convexTest(schema, modules);
		const jobId = await t.run((ctx) => ctx.db.insert('jobs', { ...jobInput, kind: 'entry', status: 'running', stages: [], inputs: [] }));
		const lines = await t.run(async (ctx) => {
			const ids = [];
			for (const text of ['one', 'two', 'three']) ids.push(await ctx.db.insert('jobLog', { jobId, t: 1, stage: 'fetch', text, kind: '' }));
			for (const usd of [0.1, 0.2]) await ctx.db.insert('spend', { jobId, kind: 'gloss', usd, generated: true });
			return Promise.all(ids.map(async (id) => (await ctx.db.get(id))!));
		});
		const seen = (await t.query(internal.jobs.watch, { jobId, logAfter: lines[1]._creationTime }))!;
		expect(seen.log.map((l) => l.text)).toEqual(['three']);
		expect(seen.spend.map((s) => s.usd)).toEqual([0.1, 0.2]);
		expect(seen.logAfter).toBe(lines[2]._creationTime);
		expect(seen.spendAfter).toBe(seen.spend[1]._creationTime);
		const again = (await t.query(internal.jobs.watch, { jobId, logAfter: seen.logAfter, spendAfter: seen.spendAfter }))!;
		expect([again.log, again.spend, again.logAfter, again.spendAfter]).toEqual([[], [], seen.logAfter, seen.spendAfter]);
	});
});
