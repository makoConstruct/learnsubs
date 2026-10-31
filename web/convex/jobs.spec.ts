import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { ConvexError } from 'convex/values';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { unwrapKey } from '../src/lib/media/key-envelope';
import { seal } from '../src/lib/sealed';
import { SPOKEN } from '../src/lib/languages';
import { additionDone, asDispatched, GLOSS_ENGINE, gloss, layered, layersDone, objectOf, SOURCE_ENGINE } from './jobs.fixture';

// These tests exercise real Convex validators, transactions and indexes, never storage or the pipeline.
const uploadedObjects = vi.hoisted(() => new Map<string, string>());
vi.mock('./r2', () => ({ r2: { getUrl: async (key:string)=>`https://objects/${key}`, deleteObject: async (_ctx: unknown, key: string) => { uploadedObjects.delete(key); },
	generateUploadUrl: async (key: string) => ({ key, url: `https://objects/${key}?put` }) } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./jobs.ts': () => import('./jobs'),
	'./entries.ts': () => import('./entries'),
	'./settings.ts': () => import('./settings')
};
const jobInput = {
	fp: 'test-fingerprint', size: 100, fileName: 'film.mkv', lang: 'ja' as const,
	title: 'Test film', minutes: 90
};
const createInput = { ...jobInput, key: 'a'.repeat(64), ...layered }; // synthetic file-key fixture
const entryInput = {
	edition: 'Test edition', srcCues: 2, enCues: 2, words: 4, units: 2, no: 1, title: jobInput.title, lang: jobInput.lang, minutes: jobInput.minutes,
	timingsKey: 'learnsubs/test.lse'
};
const reloadMessage = /make\.reloadAudio/;

beforeEach(() => { vi.useFakeTimers(); uploadedObjects.clear(); vi.stubEnv('PIPELINE_FORMAT_VERSION', '4'); });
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
		await ctx.db.insert('files', { fp: jobInput.fp, size: jobInput.size, entryId });
		return (await ctx.db.get(entryId))!;
	});
}

async function oldJob(t: TestConvex<typeof schema>, entryId: Id<'entries'>, audioTrack?: number): Promise<void> {
	await t.run(async (ctx) => {
		await ctx.db.insert('jobs', {
			...jobInput, entryId, status: 'done', stages: [],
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
		const started = await t.run((ctx) => ctx.db.insert('jobs', { ...jobInput, status: 'failed', stages: [], inputs: [], startedAt: 1 }));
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
		await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
		const job = await t.query(api.jobs.get, { jobId });
		expect(job?.status).toBe('done');
		const entry = await t.run((ctx) => ctx.db.get(job!.entryId!));
		expect(entry).toMatchObject({ title: jobInput.title, audioTrack, sealed: true });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});

describe('entry playback audio-selection lookup', () => {
	it.each([0, 7])('recovers track %i from an associated job through all playback queries', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t);
		// An unrelated job must not supply the metadata.
		await t.run((ctx) => ctx.db.insert('jobs', { ...jobInput, audioTrack: 3, status: 'done', stages: [], inputs: [] }));
		await oldJob(t, entry._id, audioTrack);
		for (const result of await playbackLookups(t, entry)) {
			expect(result).toEqual({ ...entry, audioTrack }); // no private job fields
		}
		expect((await t.query(api.entries.byFile, { fp: jobInput.fp }))[0].audioTrack).toBe(audioTrack);
		expect(await t.run((ctx) => ctx.db.get(entry._id))).toEqual(entry); // read-only fallback, no migration
	});

	it.each([0, 7])('keeps an entry\'s explicit track %i instead of replacing it from its job', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t, audioTrack);
		await oldJob(t, entry._id, audioTrack === 0 ? 7 : 0);
		for (const result of await playbackLookups(t, entry)) expect(result).toEqual(entry);
		expect((await t.query(api.entries.byFile, { fp: jobInput.fp }))[0].audioTrack).toBe(audioTrack);
	});

	it.each([false, true])('leaves legacy metadata unchanged (associated legacy job: %s)', async (hasJob) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t);
		if (hasJob) await oldJob(t, entry._id);
		for (const result of await playbackLookups(t, entry)) expect(result).toEqual(entry);
		expect((await t.query(api.entries.byFile, { fp: jobInput.fp }))[0].audioTrack).toBeNull();
	});
});

describe('versioned generation and independent retained keys',()=>{
 it.each([false, undefined])('always glosses, whatever a job asks: request %s',async(generateGloss)=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0,...(generateGloss===undefined?{}:{generateGloss})});
  expect(await t.run(ctx=>ctx.db.get(jobId))).toMatchObject({formatVersion:4,generateGloss:true});
 });
 it('tells only whoever has the video that a file is the job\'s',async()=>{
  const t=convexTest(schema,modules),jobId=await t.run(ctx=>ctx.db.insert('jobs',{...jobInput,status:'done',stages:[],inputs:[]}));
  expect(await t.query(api.jobs.isFile,{jobId,fp:'another-file'})).toBe(false);
  expect(await t.query(api.jobs.isFile,{jobId,fp:jobInput.fp})).toBe(true);
 });
 it('fails a completion that would discard its original key',async()=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0});
  await t.run(ctx=>ctx.db.patch(jobId,{status:'running'}));
  await t.mutation(internal.jobs.report,{jobId,events:[layersDone(jobId)]});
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
   expect(body).toMatchObject({formatVersion:4,target:'de',trLanguage:'en',minutes:90,inputs:{audio:'https://objects/audio',tr_subs:'https://objects/subs'}});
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
  await expect(t.mutation(api.jobs.create,{...jobInput,key:createInput.key,audioTrack:0,formatVersion:4})).rejects.toThrow(/make\.reloadLanguage/);
  await expect(t.mutation(api.jobs.create,{...createInput,audioTrack:0,target:'xx'})).rejects.toThrow(/make\.reloadLanguage/);
  await expect(t.mutation(api.jobs.create,{...createInput,audioTrack:0,trLanguage:'xx'})).rejects.toThrow(/make\.badSubtitleLanguage/);
 });
 it('serves an older learnsub to a newer client, and nothing for an entry with no old file',async()=>{
  const t=convexTest(schema,modules),entryId=await t.run(ctx=>ctx.db.insert('entries',{...entryInput,formatVersion:2}));
  expect(await t.query(api.entries.timingsUrl,{id:entryId,version:3})).toBe('https://objects/learnsubs/test.lse');
  expect(await t.query(api.entries.timingsUrl,{id:entryId,version:1})).toBeNull();
  const layersOnly=await t.run(ctx=>ctx.db.insert('entries',{...entryInput,no:2,timingsKey:undefined,formatVersion:4}));
  expect(await t.query(api.entries.timingsUrl,{id:layersOnly,version:4})).toBeNull();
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
  await t.mutation(internal.jobs.report,{jobId,events:[{type:'generated',sides:['gloss']},layersDone(jobId)]});
  const job=await t.query(api.jobs.get,{jobId});
  expect(await t.run(ctx=>ctx.db.get(job!.entryId!))).toMatchObject({formatVersion:4,generated:['gloss']});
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
	const make = async (t: TestConvex<typeof schema>) => {
		const jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 3 });
		await asDispatched(t, jobId);
		return jobId;
	};
	const row = <T extends 'sources' | 'translations'>(t: TestConvex<typeof schema>, table: T) => t.run((ctx) => ctx.db.query(table).collect());

	it('creates the entry, one source and its translations in order, each with its job and engine', async () => {
		const t = convexTest(schema, modules), jobId = await make(t);
		const subtitles = { ...gloss(jobId, 'es', 0, 7), kind: 'subtitles' as const, provenance: 'provided' as const, engine: { pair: 'pairer', influence: 'jev' } };
		await t.mutation(internal.jobs.report, { jobId, events: [{ ...layersDone(jobId), translations: [subtitles, gloss(jobId, 'de', 1)] }] });
		const { status, entryId } = (await t.query(api.jobs.get, { jobId }))!;
		expect(status).toBe('done');
		const [source] = await row(t, 'sources');
		expect(source).toMatchObject({ entryId, jobId, kind: 'subtitles', object: objectOf(jobId, 'source'), engine: SOURCE_ENGINE, anchorOffsetSeconds: 0, cues: 4, words: 5 });
		expect(await row(t, 'translations')).toMatchObject([
			{ sourceId: source._id, entryId, jobId, kind: 'subtitles', language: 'es', object: objectOf(jobId, 'translation-0'), engine: subtitles.engine, cues: 7, units: 3, current: true },
			{ sourceId: source._id, entryId, jobId, kind: 'gloss', language: 'de', object: objectOf(jobId, 'translation-1'), engine: GLOSS_ENGINE, cues: 2, units: 3, current: true }]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('keeps the entry\'s summary, and gives it no old file', async () => {
		const t = convexTest(schema, modules), jobId = await make(t);
		await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
		const entry = await t.run(async (ctx) => (await ctx.db.query('entries').first())!);
		expect(entry).toMatchObject({ edition: 'film.mkv', srcCues: 4, enCues: 2, words: 5, units: 3, formatVersion: 4, sealed: true, audioTrack: 3,
			translations: [{ kind: 'gloss', language: 'en', cues: 2 }] });
		expect(entry.timingsKey).toBeUndefined();
		expect(await t.query(api.entries.totals, {})).toEqual({ count: 1, words: 5 });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('shows no job, engine or object through layers', async () => {
		const t = convexTest(schema, modules), jobId = await make(t);
		await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
		const { entryId } = (await t.query(api.jobs.get, { jobId }))!;
		const layers = await t.query(api.entries.layers, { entryId: entryId! });
		expect(layers.sources[0].translations).toHaveLength(1);
		expect(JSON.stringify(layers)).not.toMatch(/jobId|engine|object|\.lse/);
		expect(JSON.stringify(layers)).not.toContain(jobId);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('takes an entry out with every layer\'s object', async () => {
		const t = convexTest(schema, modules), jobId = await make(t);
		await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
		await t.mutation(internal.entries.retire, { no: 1 });
		expect(await t.run((ctx) => ctx.db.query('sources').collect())).toEqual([]);
		const scheduled = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
		expect(scheduled.find((f) => f.name.includes('deleteObjects'))?.args).toEqual([{ keys: [objectOf(jobId, 'source'), objectOf(jobId, 'translation-0')] }]);
	});
});

describe('adding a translation to a source', () => {
	const key = 'b'.repeat(64);
	/** A sealed entry with a source and a subtitles and gloss translation, both English. */
	const make = (t: TestConvex<typeof schema>) => t.run(async (ctx) => {
		const translations = [{ kind: 'subtitles' as const, language: 'en', cues: 2 }, { kind: 'gloss' as const, language: 'en', cues: 2 }];
		const entryId = await ctx.db.insert('entries', { ...entryInput, timingsKey: undefined, formatVersion: 4, sealed: true, translations });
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
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'queued', target: 'de', entryId, sourceId, addition: true,
			stages: [{ id: 'gloss' }, { id: 'pair' }, { id: 'influence' }] });
		vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
		const send = vi.fn(async (_url: unknown, opts: RequestInit) => {
			expect(JSON.parse(opts.body as string)).toMatchObject({ job_id: jobId, lang: 'ja', key, formatVersion: 4, target: 'de',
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
		await t.mutation(internal.jobs.report, { jobId, events: [additionDone(jobId)] });
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'done', entryId });
		expect(await t.run((ctx) => ctx.db.get(sourceId))).toEqual(before);
		expect(await t.run((ctx) => ctx.db.query('sources').collect())).toHaveLength(1);
		expect(await t.run((ctx) => ctx.db.query('entries').collect())).toHaveLength(1);
		expect((await translations(t)).at(-1)).toMatchObject({ sourceId, entryId, jobId, kind: 'gloss', language: 'de', object: objectOf(jobId, 'translation-0'), engine: GLOSS_ENGINE, current: true });
		expect((await t.run((ctx) => ctx.db.get(entryId)))!.translations!.map((x) => [x.kind, x.language])).toEqual([['subtitles', 'en'], ['gloss', 'en'], ['gloss', 'de']]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('publishes two additions in different languages, listed in the order they were made', async () => {
		const t = convexTest(schema, modules), { entryId, sourceId } = await make(t);
		const de = await ask(t, sourceId, 'de'), es = await ask(t, sourceId, 'es');
		await t.mutation(internal.jobs.report, { jobId: es, events: [additionDone(es, 'es')] }); // whichever ends first comes first
		await t.mutation(internal.jobs.report, { jobId: de, events: [additionDone(de, 'de')] });
		expect((await t.query(api.jobs.get, { jobId: de }))?.status).toBe('done');
		expect((await t.query(api.jobs.get, { jobId: es }))?.status).toBe('done');
		const listed = (await t.query(api.entries.layers, { entryId })).sources[0].translations;
		expect(listed.map((x) => x.language)).toEqual(['en', 'en', 'es', 'de']);
		const urls = await t.query(api.entries.layerUrls, { sourceId });
		expect(urls!.translations.slice(2)).toEqual([`https://objects/${objectOf(es, 'translation-0')}`, `https://objects/${objectOf(de, 'translation-0')}`]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('makes a new gloss current, keeping the older one stored but not shown', async () => {
		const t = convexTest(schema, modules), { entryId, sourceId } = await make(t), jobId = await ask(t, sourceId);
		const old = await t.run((ctx) => ctx.db.insert('translations', { sourceId, entryId, kind: 'gloss', language: 'de', object: 'learnsubs/stored/old-de.lse', engine: {}, cues: 2, units: 2, current: true }));
		await t.mutation(internal.jobs.report, { jobId, events: [additionDone(jobId)] });
		expect(await t.run((ctx) => ctx.db.get(old))).toMatchObject({ current: false, object: 'learnsubs/stored/old-de.lse' });
		expect((await translations(t)).filter((x) => x.language === 'de' && x.current)).toMatchObject([{ jobId }]);
		const urls = await t.query(api.entries.layerUrls, { sourceId });
		expect(urls!.translations).toContain(`https://objects/${objectOf(jobId, 'translation-0')}`);
		expect(urls!.translations).not.toContain('https://objects/learnsubs/stored/old-de.lse');
		expect((await t.run((ctx) => ctx.db.get(entryId)))!.translations!.filter((x) => x.language === 'de')).toHaveLength(1);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it.each([
		['a new source', (d: ReturnType<typeof additionDone>, jobId: Id<'jobs'>) => ({ ...d, source: layersDone(jobId).source })],
		['another language', (d: ReturnType<typeof additionDone>, jobId: Id<'jobs'>) => ({ ...d, translations: [gloss(jobId, 'fr')] })],
		['two translations', (d: ReturnType<typeof additionDone>, jobId: Id<'jobs'>) => ({ ...d, translations: [gloss(jobId, 'de'), gloss(jobId, 'es', 1)] })]
	])('fails an addition that reports %s, publishing nothing', async (_, wrong) => {
		const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await ask(t, sourceId);
		await t.mutation(internal.jobs.report, { jobId, events: [wrong(additionDone(jobId), jobId)] });
		expect((await t.query(api.jobs.get, { jobId }))?.status).toBe('failed');
		expect(await translations(t)).toHaveLength(2);
		expect(await t.run((ctx) => ctx.db.query('sources').collect())).toHaveLength(1);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('fails an addition whose source was taken out while it ran, leaving none of its objects', async () => {
		const t = convexTest(schema, modules), { sourceId } = await make(t), jobId = await ask(t, sourceId);
		await t.run(async (ctx) => {
			for (const x of await ctx.db.query('translations').collect()) await ctx.db.delete(x._id);
			await ctx.db.delete(sourceId);
		});
		uploadedObjects.set(objectOf(jobId, 'translation-0'), 'sealed');
		await t.mutation(internal.jobs.report, { jobId, events: [additionDone(jobId)] });
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: expect.stringMatching(/taken out/) });
		expect(await translations(t)).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(uploadedObjects.size).toBe(0);
	});

	it('leaves none of a failed addition\'s objects, and still lets a job fail for its own reasons', async () => {
		const t = convexTest(schema, modules), { entryId, sourceId } = await make(t), jobId = await ask(t, sourceId);
		uploadedObjects.set(objectOf(jobId, 'translation-0'), 'sealed');
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error: 'could not be reported' }] });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(uploadedObjects.size).toBe(0);
		expect(await translations(t)).toHaveLength(2);
		expect((await t.run((ctx) => ctx.db.get(entryId)))!.translations).toHaveLength(2);
	});

	it('still marks jobs from before sources as additions', async () => {
		const t = convexTest(schema, modules), { entryId } = await make(t);
		const jobId = await t.run((ctx) => ctx.db.insert('jobs', { ...jobInput, baseEntry: entryId, baseKey: 'learnsubs/old.lse', status: 'done', stages: [], inputs: [] }));
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ addition: true });
		const made = await t.run((ctx) => ctx.db.insert('jobs', { ...jobInput, status: 'done', stages: [], inputs: [] }));
		expect(await t.query(api.jobs.get, { jobId: made })).toMatchObject({ addition: false });
	});
});
