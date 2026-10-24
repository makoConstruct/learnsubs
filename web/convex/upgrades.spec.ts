import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { wrapKey } from '../src/lib/media/key-envelope';
const deleted = vi.hoisted(() => [] as string[]);
vi.mock('./r2', () => ({ r2: { getUrl: async (key:string) => `https://objects/${key}`, generateUploadUrl: async (key:string) => ({ key, url:`https://upload/${key}` }), deleteObject: async (_:unknown, key:string) => { deleted.push(key); } } }));
const modules = { './_generated/server.js': () => import('./_generated/server'), './upgrades.ts': () => import('./upgrades'), './entries.ts': () => import('./entries'), './settings.ts': () => import('./settings'), './jobs.ts': () => import('./jobs') };
const entry = { no:1, title:'Film', lang:'ja' as const, edition:'copy', minutes:1, srcCues:1, enCues:1, words:2, units:1, timingsKey:'original.json', search:'Film' };
const digest = 'a'.repeat(64);
beforeEach(() => { deleted.length = 0; });
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
describe('permanent archive revisions', () => {
 it('previews protected entries without reserving uploads or changing records', async()=>{
  const t=convexTest(schema,modules),entryId=await t.run(ctx=>ctx.db.insert('entries',{...entry,sealed:true}));
  const key='b'.repeat(64),secret='c'.repeat(64),context=`entry:${entryId}`;
  vi.stubEnv('LIBRARY_KEY_SECRET',secret);
  try {
   const wrappedKey=await wrapKey(key,secret,context);
   await t.run(ctx=>ctx.db.insert('entryKeys',{entryId,wrappedKey,context}));
   expect(await t.action(internal.upgrades.inspect,{entryId,version:3})).toMatchObject({key,sealed:true,sourceKey:entry.timingsKey});
   expect(await t.run(ctx=>ctx.db.query('upgradeAttempts').collect())).toEqual([]);
   expect(await t.run(ctx=>ctx.db.query('entryRevisions').collect())).toEqual([]);
   expect(await t.run(ctx=>ctx.db.get(entryId))).toMatchObject(entry);
  } finally { vi.unstubAllEnvs(); }
 });
 it('preserves the old client URL, publishes once, and supports retry', async () => {
  const t = convexTest(schema, modules), entryId = await t.run(ctx => ctx.db.insert('entries', entry));
  expect((await t.query(internal.upgrades.inventory, {version:3})).entries[0]).toMatchObject({ready:false,version:1});
  const p = await t.action(internal.upgrades.prepare, {entryId,version:3});
  expect(p).toMatchObject({sourceKey:'original.json',sourceVersion:1,sealed:false});
  expect(p.key).toBeUndefined();
  const args = { entryId,version:3,sourceKey:p.sourceKey,outputKey:p.outputKey,sha256:digest };
  await t.mutation(internal.upgrades.commit,args); await t.mutation(internal.upgrades.commit,args);
  await expect(t.mutation(internal.upgrades.commit,{...args,sha256:'b'.repeat(64)})).rejects.toThrow(/different revision/);
  expect(await t.query(api.entries.timingsUrl,{id:entryId})).toBe('https://objects/original.json');
  expect(await t.query(api.entries.timingsUrl,{id:entryId,version:3})).toBe(`https://objects/${p.outputKey}`);
  expect(await t.run(ctx=>ctx.db.query('entryRevisions').collect())).toHaveLength(2);
  expect((await t.query(internal.upgrades.inventory,{version:3})).entries[0].ready).toBe(true);
 });
 it('rejects forged outputs, stale source, and missing sealed keys', async()=>{
  const t=convexTest(schema,modules), entryId=await t.run(ctx=>ctx.db.insert('entries',entry));
  await expect(t.mutation(internal.upgrades.commit,{entryId,version:3,sourceKey:entry.timingsKey,outputKey:'forged',sha256:digest})).rejects.toThrow(/prepared/);
  const p=await t.action(internal.upgrades.prepare,{entryId,version:3});
  await t.run(ctx=>ctx.db.patch(entryId,{timingsKey:'changed'}));
  await expect(t.mutation(internal.upgrades.commit,{entryId,version:3,sourceKey:p.sourceKey,outputKey:p.outputKey,sha256:digest})).rejects.toThrow(/changed/);
  await t.run(ctx=>ctx.db.patch(entryId,{sealed:true}));
  await expect(t.action(internal.upgrades.prepare,{entryId,version:3})).rejects.toThrow(/key/);
 });
 it('owns its release pause without changing manual settings',async()=>{
  const t=convexTest(schema,modules);
  await t.mutation(internal.upgrades.beginRelease,{version:3,owner:'deploy-a'});
  expect(await t.query(api.settings.open,{})).toMatchObject({jobs:false,transcribe:false});
  await expect(t.mutation(internal.upgrades.beginRelease,{version:3,owner:'deploy-b'})).rejects.toThrow(/another/);
  await expect(t.mutation(internal.upgrades.endRelease,{owner:'deploy-b'})).rejects.toThrow(/another/);
  await t.run(ctx=>ctx.db.insert('settings',{lockAll:true,lockTranscribe:false,notifyOnUse:false,milestoneAt:[]}));
  await t.mutation(internal.upgrades.endRelease,{owner:'deploy-a'});
  expect(await t.query(api.settings.open,{})).toMatchObject({jobs:false,transcribe:false});
 });
 it('activates the client gate only after a successful release and rejects old uploads',async()=>{
  vi.stubEnv('PIPELINE_FORMAT_VERSION', '3');
  const t=convexTest(schema,modules),input={fp:'fp',size:10,fileName:'a.mkv',lang:'ja' as const,title:'Film',minutes:1,audioTrack:0,key:'a'.repeat(64)};
  const old=await t.mutation(api.jobs.create,input);
  await t.run(ctx=>ctx.db.patch(old,{inputs:[{role:'audio',key:'audio'}]}));
  await t.mutation(internal.upgrades.beginRelease,{version:3,owner:'failed'});
  await t.mutation(internal.upgrades.endRelease,{owner:'failed'});
  expect((await t.query(internal.upgrades.releaseStatus,{})).minimumClientVersion).toBe(1);
  await t.mutation(internal.upgrades.beginRelease,{version:3,owner:'success'});
  await t.mutation(internal.upgrades.endRelease,{owner:'success',activate:true});
  expect((await t.query(internal.upgrades.releaseStatus,{})).minimumClientVersion).toBe(3);
  await expect(t.mutation(api.jobs.create,input)).rejects.toThrow(/make\.reload/);
  await expect(t.mutation(api.jobs.start,{jobId:old,key:input.key})).rejects.toThrow(/make\.reload/);
  const current=await t.mutation(api.jobs.create,{...input,formatVersion:3,target:'en'});
  expect(await t.run(ctx=>ctx.db.get(current))).toMatchObject({formatVersion:3});
 });
 it('cleans up attempts that prepared without committing, and their objects',async()=>{
  vi.useFakeTimers();
  const t=convexTest(schema,modules), entryId=await t.run(ctx=>ctx.db.insert('entries',entry)), other=await t.run(ctx=>ctx.db.insert('entries',{...entry,no:2}));
  const abandoned=await t.action(internal.upgrades.prepare,{entryId:other,version:3});
  vi.advanceTimersByTime(2*86400_000);
  const first=await t.action(internal.upgrades.prepare,{entryId,version:3});
  // The retry supersedes this entry's first attempt, and the other entry's, a day old, is abandoned.
  const retry=await t.action(internal.upgrades.prepare,{entryId,version:3});
  expect((await t.run(ctx=>ctx.db.query('upgradeAttempts').collect())).map(a=>a.outputKey)).toEqual([retry.outputKey]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(deleted.sort()).toEqual([abandoned.outputKey,abandoned.outputKey,first.outputKey,first.outputKey].sort());
  await expect(t.mutation(internal.upgrades.commit,{entryId,version:3,sourceKey:first.sourceKey,outputKey:first.outputKey,sha256:digest})).rejects.toThrow(/prepared/);
  await t.mutation(internal.upgrades.commit,{entryId,version:3,sourceKey:retry.sourceKey,outputKey:retry.outputKey,sha256:digest});
  expect(await t.run(ctx=>ctx.db.query('upgradeAttempts').collect())).toEqual([]);
  expect(deleted).not.toContain(retry.outputKey);
 });
});
