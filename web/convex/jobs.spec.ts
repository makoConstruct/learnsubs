import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { ConvexError } from 'convex/values';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { unwrapKey } from '../src/lib/media/key-envelope';
import { seal } from '../src/lib/sealed';
import { SPOKEN } from '../src/lib/languages';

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
const createInput = { ...jobInput, key: 'a'.repeat(64) }; // synthetic file-key fixture
const entryMeta = { edition: 'Test edition', srcCues: 2, enCues: 2, words: 4, units: 2 };
const entryInput = {
	...entryMeta, no: 1, title: jobInput.title, lang: jobInput.lang, minutes: jobInput.minutes,
	timingsKey: 'learnsubs/test.lse'
};
const reloadMessage = /make\.reloadAudio/;

beforeEach(() => { vi.useFakeTimers(); uploadedObjects.clear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function playbackLookups(t: TestConvex<typeof schema>, entry: Doc<'entries'>) {
	return Promise.all([
		t.query(api.entries.byNo, { no: entry.no }),
		t.query(api.entries.byId, { id: entry._id }),
		t.query(api.entries.byFile, { fp: jobInput.fp })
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
		await t.run((ctx) => ctx.db.patch(jobId, { status: 'running' }));
		await t.mutation(internal.jobs.report, {
			jobId, events: [{ type: 'done', timingsKey: `learnsubs/${jobId}.lse`, entry: entryMeta }]
		});
		const job = await t.query(api.jobs.get, { jobId });
		expect(job?.status).toBe('done');
		const entry = await t.run((ctx) => ctx.db.get(job!.entryId!));
		expect(entry).toMatchObject({ ...entryInput, timingsKey: `learnsubs/${jobId}.lse`, audioTrack, sealed: true });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('still completes a legacy job without audio-selection metadata', async () => {
		const t = convexTest(schema, modules);
		const jobId = await t.run((ctx) => ctx.db.insert('jobs', { ...jobInput, status: 'running', stages: [], inputs: [] }));
		await t.mutation(internal.jobs.report, {
			jobId, events: [{ type: 'done', timingsKey: `learnsubs/${jobId}.lse`, entry: entryMeta }]
		});
		const job = await t.query(api.jobs.get, { jobId });
		expect(job?.status).toBe('done');
		const entry = await t.run((ctx) => ctx.db.get(job!.entryId!));
		expect(entry?.audioTrack).toBeUndefined();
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
		expect(await t.run((ctx) => ctx.db.get(entry._id))).toEqual(entry); // read-only fallback, no migration
	});

	it.each([0, 7])('keeps an entry\'s explicit track %i instead of replacing it from its job', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t, audioTrack);
		await oldJob(t, entry._id, audioTrack === 0 ? 7 : 0);
		for (const result of await playbackLookups(t, entry)) expect(result).toEqual(entry);
	});

	it.each([false, true])('leaves legacy metadata unchanged (associated legacy job: %s)', async (hasJob) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t);
		if (hasJob) await oldJob(t, entry._id);
		for (const result of await playbackLookups(t, entry)) expect(result).toEqual(entry);
	});
});

describe('versioned generation and independent retained keys',()=>{
 beforeEach(() => vi.stubEnv('PIPELINE_FORMAT_VERSION', '2'));
 it.each([false, undefined])('stores mandatory gloss for v2 creation with request %s',async(generateGloss)=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0,formatVersion:2,...(generateGloss===undefined?{}:{generateGloss})});
  expect(await t.run(ctx=>ctx.db.get(jobId))).toMatchObject({formatVersion:2,generateGloss:true});
 });
 it.each([false, undefined])('enforces mandatory gloss when starting existing v2 uploads with request %s',async(generateGloss)=>{
  const t=convexTest(schema,modules),jobId=await t.run(async ctx=>{
   await ctx.db.insert('settings',{lockAll:false,lockTranscribe:false,notifyOnUse:false,milestoneAt:[]});
   const jobId=await ctx.db.insert('jobs',{...jobInput,formatVersion:2,...(generateGloss===undefined?{}:{generateGloss}),status:'uploading',stages:[],inputs:[{role:'audio',key:'a'},{role:'en_subs',key:'en'}]});
   await ctx.db.insert('jobKeys',{jobId,key:createInput.key});
   return jobId;
  });
  await t.mutation(api.jobs.start,{jobId,key:createInput.key});
  expect(await t.run(ctx=>ctx.db.get(jobId))).toMatchObject({status:'queued',generateGloss:true});
 });
 it.each([
  {formatVersion:2 as const,generateGloss:false,expected:true},
  {formatVersion:2 as const,generateGloss:undefined,expected:true},
  {formatVersion:1 as const,generateGloss:false,expected:false},
  {formatVersion:undefined,generateGloss:undefined,expected:false},
 ])('dispatches gloss=$expected for stored version=$formatVersion request=$generateGloss',async({formatVersion,generateGloss,expected})=>{
  const t=convexTest(schema,modules),inputs=[{role:'audio' as const,key:'a'},{role:'en_subs' as const,key:'en'}];
  const jobId=await t.run(ctx=>ctx.db.insert('jobs',{...jobInput,...(formatVersion===undefined?{}:{formatVersion}),...(generateGloss===undefined?{}:{generateGloss}),status:'queued',stages:[],inputs}));
  expect(await t.mutation(internal.jobs._inputs,{jobId})).toMatchObject({formatVersion:formatVersion??1,generateGloss:expected,inputs});
 });
 it('gives a legacy job\'s unsealed outputs only to whoever has its video, and never archives them',async()=>{
  const t=convexTest(schema,modules),jobId=await t.run(ctx=>ctx.db.insert('jobs',{...jobInput,status:'done',stages:[],inputs:[],outputs:[{role:'timings',key:'old.json'}]}));
  expect(await t.query(api.jobs.outputUrls,{jobId,fp:'another-file'})).toBeNull();
  expect(await t.query(api.jobs.outputUrls,{jobId,fp:jobInput.fp})).toEqual({timings:'https://objects/old.json'});
  expect(await t.query(api.jobs.isFile,{jobId,fp:'another-file'})).toBe(false);
  expect(await t.query(api.jobs.isFile,{jobId,fp:jobInput.fp})).toBe(true);
 });
 it('fails a v2 completion that would discard its original key',async()=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0,formatVersion:2});
  await t.run(ctx=>ctx.db.patch(jobId,{status:'running'}));
  await t.mutation(internal.jobs.report,{jobId,events:[{type:'done',formatVersion:2,timingsKey:`learnsubs/${jobId}.lse`,entry:entryMeta}]});
  expect(await t.query(api.jobs.get,{jobId})).toMatchObject({status:'failed',error:expect.stringMatching(/protected original file key/)});
  expect(await t.run(ctx=>ctx.db.query('entries').collect())).toEqual([]);
  expect(await t.run(ctx=>ctx.db.query('jobKeys').collect())).toEqual([]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
 });
 it('protects the file key before dispatch, without needing audio fingerprint registration',async()=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0,generateGloss:true,formatVersion:2});
  await t.run(ctx=>ctx.db.patch(jobId,{status:'queued',inputs:[{role:'audio',key:'audio'},{role:'en_subs',key:'english'}]}));
  const secret='c'.repeat(64); vi.stubEnv('LIBRARY_KEY_SECRET',secret);vi.stubEnv('PIPELINE_URL','https://pipeline.invalid');vi.stubEnv('PIPELINE_SECRET','fixture');
  const send=vi.fn(async (_url:unknown,opts:RequestInit)=>{
   const stored=await t.run(ctx=>ctx.db.query('jobProtectedKeys').unique());
   expect(await unwrapKey(stored!.wrappedKey,secret,stored!.context)).toBe(createInput.key);
   expect(JSON.parse(opts.body as string)).toMatchObject({formatVersion:2,generateGloss:true,minutes:90,inputs:{audio:'https://objects/audio',en_subs:'https://objects/english'}});
   expect(opts).toMatchObject({redirect:'error',signal:expect.any(AbortSignal)});
   return new Response('{}');
  });
  vi.stubGlobal('fetch',send);
  await t.action(internal.jobs.dispatch,{jobId});expect(send).toHaveBeenCalledTimes(1);
  expect(await t.run(ctx=>ctx.db.get(jobId))).toMatchObject({status:'queued',dispatch:'sent'});
 });
 it('requires a v3 job to say which language to gloss in, and sends it with the subtitles\' language',async()=>{
  vi.stubEnv('PIPELINE_FORMAT_VERSION','3');
  const t=convexTest(schema,modules);
  await expect(t.mutation(api.jobs.create,{...createInput,audioTrack:0,formatVersion:3})).rejects.toThrow(/make\.reloadLanguage/);
  await expect(t.mutation(api.jobs.create,{...createInput,audioTrack:0,formatVersion:3,target:'xx'})).rejects.toThrow(/make\.reloadLanguage/);
  await expect(t.mutation(api.jobs.create,{...createInput,audioTrack:0,formatVersion:2,target:'de'})).rejects.toThrow(/make\.reloadLanguage/);
  const jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0,formatVersion:3,target:'de',trLanguage:'en'});
  await t.run(ctx=>ctx.db.patch(jobId,{status:'queued',inputs:[{role:'audio',key:'audio'},{role:'tr_subs',key:'subs'}]}));
  vi.stubEnv('LIBRARY_KEY_SECRET','c'.repeat(64));vi.stubEnv('PIPELINE_URL','https://pipeline.invalid');vi.stubEnv('PIPELINE_SECRET','fixture');
  const send=vi.fn(async (_url:unknown,opts:RequestInit)=>{
   expect(JSON.parse(opts.body as string)).toMatchObject({formatVersion:3,generateGloss:true,target:'de',trLanguage:'en',inputs:{audio:'https://objects/audio',tr_subs:'https://objects/subs'}});
   return new Response('{}');
  });
  vi.stubGlobal('fetch',send);
  await t.action(internal.jobs.dispatch,{jobId});expect(send).toHaveBeenCalledTimes(1);
 });
 it('serves an older learnsub to a newer client, which upgrades it as it loads',async()=>{
  const t=convexTest(schema,modules),entryId=await t.run(ctx=>ctx.db.insert('entries',{...entryInput,formatVersion:2}));
  expect(await t.query(api.entries.timingsUrl,{id:entryId,version:3})).toBe('https://objects/learnsubs/test.lse');
  expect(await t.query(api.entries.timingsUrl,{id:entryId,version:1})).toBeNull();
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
 it('passes an explicit gloss request while preserving uploaded English',async()=>{
  const t=convexTest(schema,modules), jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0,generateGloss:true});
  await t.run(ctx=>ctx.db.patch(jobId,{inputs:[{role:'audio',key:'a'},{role:'en_subs',key:'en'}]}));
  expect(await t.mutation(internal.jobs._inputs,{jobId})).toMatchObject({generateGloss:true,inputs:[{role:'audio',key:'a'},{role:'en_subs',key:'en'}]});
 });
 it('retains the protected original key even without fingerprint registration',async()=>{
  const t=convexTest(schema,modules),jobId=await t.mutation(api.jobs.create,{...createInput,audioTrack:0,formatVersion:2});
  await t.run(ctx=>ctx.db.patch(jobId,{status:'queued'}));
  await t.mutation(internal.jobs.protectKey,{jobId,wrappedKey:'wrapped fixture',context:`job:${jobId}`});
  await t.mutation(internal.jobs.report,{jobId,events:[{type:'generated',sides:['gloss']},{type:'done',formatVersion:2,timingsKey:`learnsubs/${jobId}.lse`,entry:entryMeta}]});
  const job=await t.query(api.jobs.get,{jobId});
  expect(await t.run(ctx=>ctx.db.get(job!.entryId!))).toMatchObject({formatVersion:2,generated:['gloss']});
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

describe('adding a translation to an entry', () => {
	const key = 'b'.repeat(64);
	const current = { ...entryInput, formatVersion: 3, sealed: true, timingsKey: 'learnsubs/base.lse',
		translations: [{ kind: 'subtitles' as const, language: 'en', cues: 2 }, { kind: 'gloss' as const, language: 'en', cues: 2 }] };
	const make = (t: TestConvex<typeof schema>, fields: Partial<Doc<'entries'>> = {}) => t.run((ctx) => ctx.db.insert('entries', { ...current, ...fields }));
	const ask = (t: TestConvex<typeof schema>, entryId: Id<'entries'>, target = 'de') =>
		t.mutation(api.jobs.addTranslation, { entryId, fp: jobInput.fp, size: jobInput.size, key, target });

	it('refuses a language it can\'t gloss in, one the entry already has, and an entry that isn\'t current', async () => {
		const t = convexTest(schema, modules), entryId = await make(t);
		await expect(ask(t, entryId, 'xx')).rejects.toThrow(/make\.glossLanguage/);
		await expect(ask(t, entryId, 'en')).rejects.toThrow(/make\.alreadyHasGloss/);
		await expect(ask(t, await make(t, { formatVersion: 2 }), 'de')).rejects.toThrow(/make\.needsUpgrade/);
		await expect(ask(t, await make(t, { sealed: false }), 'de')).rejects.toThrow(/make\.needsUpgrade/);
	});

	it('refuses a second addition to an entry while the first runs, and respects the console lock', async () => {
		const t = convexTest(schema, modules), entryId = await make(t);
		await ask(t, entryId);
		await expect(ask(t, entryId)).rejects.toThrow(/make\.glossInProgress/);
		// Another language too: only one can publish over the entry, so the other's paid work would be thrown away.
		await expect(ask(t, entryId, 'es')).rejects.toThrow(/make\.glossInProgress/);
		await t.mutation(internal.settings.set, { lockAll: true });
		await expect(ask(t, await make(t), 'fr')).rejects.toThrow(/make\.off/);
	});

	it('sends the pipeline the entry\'s file and the language, without protecting the key again', async () => {
		const t = convexTest(schema, modules), entryId = await make(t), jobId = await ask(t, entryId);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'queued', target: 'de', baseEntry: entryId,
			stages: [{ id: 'gloss' }, { id: 'pair' }, { id: 'influence' }] });
		vi.stubEnv('PIPELINE_URL', 'https://pipeline.invalid'); vi.stubEnv('PIPELINE_SECRET', 'fixture');
		const send = vi.fn(async (_url: unknown, opts: RequestInit) => {
			expect(JSON.parse(opts.body as string)).toMatchObject({ job_id: jobId, lang: 'ja', key, formatVersion: 3, target: 'de',
				base: 'https://objects/learnsubs/base.lse', inputs: {} });
			return new Response('{}');
		});
		vi.stubGlobal('fetch', send);
		await t.action(internal.jobs.dispatch, { jobId });
		expect(send).toHaveBeenCalledTimes(1);
		expect(await t.run((ctx) => ctx.db.query('jobProtectedKeys').collect())).toEqual([]);
	});

	const done = (jobId: Id<'jobs'>) => ({ type: 'done' as const, formatVersion: 3 as const, timingsKey: `learnsubs/${jobId}.lse`,
		entry: { ...entryMeta, translations: [...current.translations, { kind: 'gloss' as const, language: 'de', cues: 2 }] } });

	it('publishes the learnsub with the new gloss on the same entry', async () => {
		const t = convexTest(schema, modules), entryId = await make(t), jobId = await ask(t, entryId);
		await t.run((ctx) => ctx.db.insert('entryRevisions', { entryId, version: 3, timingsKey: 'learnsubs/base.lse', sealed: true, sha256: 'f'.repeat(64) }));
		await t.mutation(internal.jobs.report, { jobId, events: [done(jobId)] });
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'done', entryId });
		const entry = await t.run((ctx) => ctx.db.get(entryId));
		expect(entry).toMatchObject({ timingsKey: `learnsubs/${jobId}.lse`, no: current.no });
		expect(entry!.translations!.map((x) => x.language)).toEqual(['en', 'en', 'de']);
		expect(await t.run((ctx) => ctx.db.query('entries').collect())).toHaveLength(1);
		const revision = await t.run((ctx) => ctx.db.query('entryRevisions').unique());
		expect(revision).toMatchObject({ version: 3, timingsKey: `learnsubs/${jobId}.lse` });
		expect(revision).not.toHaveProperty('sha256');
		expect(await t.query(api.entries.timingsUrl, { id: entryId, version: 3 })).toBe(`https://objects/learnsubs/${jobId}.lse`);
		uploadedObjects.set('learnsubs/base.lse', 'the replaced learnsub');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(uploadedObjects.has('learnsubs/base.lse')).toBe(false);
	});

	it('fails instead of overwriting when the entry changed while the gloss was made', async () => {
		const t = convexTest(schema, modules), entryId = await make(t), jobId = await ask(t, entryId);
		await t.run((ctx) => ctx.db.patch(entryId, { timingsKey: 'learnsubs/other.lse' }));
		await t.mutation(internal.jobs.report, { jobId, events: [done(jobId)] });
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: expect.stringMatching(/changed/) });
		expect(await t.run((ctx) => ctx.db.get(entryId))).toMatchObject({ timingsKey: 'learnsubs/other.lse' });
	});
});
