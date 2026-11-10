import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { wrapKey } from '../src/lib/media/key-envelope';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';
const deleted = vi.hoisted(() => [] as string[]);
vi.mock('./r2', () => ({ r2: { getUrl: async (key:string) => `https://objects/${key}`, generateUploadUrl: async (key:string) => ({ key, url:`https://upload/${key}` }), deleteObject: async (_:unknown, key:string) => { deleted.push(key); } } }));
const modules = { './_generated/server.js': () => import('./_generated/server'), './upgrades.ts': () => import('./upgrades'), './entries.ts': () => import('./entries'), './settings.ts': () => import('./settings'), './jobs.ts': () => import('./jobs') };
const entry = { no:1, title:'Film', lang:'ja' as const, minutes:1 };
const fileKey='b'.repeat(64), secret='c'.repeat(64);
const version=LAYERS_VERSION;
beforeEach(() => { deleted.length = 0; vi.stubEnv('LIBRARY_KEY_SECRET',secret); });
afterEach(() => { vi.unstubAllEnvs(); });
/** An entry with its retained key. */
async function sealedEntry(t:TestConvex<typeof schema>){
 const entryId=await t.run(ctx=>ctx.db.insert('entries',entry));
 const context=`entry:${entryId}`,wrappedKey=await wrapKey(fileKey,secret,context);
 await t.run(ctx=>ctx.db.insert('entryKeys',{entryId,wrappedKey,context}));
 return entryId;
}

describe('what a release reads of the archive', () => {
 it('says which entries have layers and a retained key', async()=>{
  const t=convexTest(schema,modules),layered=await sealedEntry(t);
  await t.run(ctx=>ctx.db.insert('sources',{entryId:layered,kind:'subtitles',object:'x',engine:{},anchorOffsetSeconds:0,cues:1,words:1}));
  await t.run(ctx=>ctx.db.insert('entries',{...entry,no:2}));
  const {entries:[a,b],cursor}=await t.query(internal.upgrades.inventory,{});
  expect(a).toMatchObject({no:1,layers:true,retainedKey:true});
  expect(b).toMatchObject({no:2,layers:false,retainedKey:false});
  expect(cursor).toBeNull();
 });
 it('signs the layers viewers read, with the retained key, and no layer of a replaced translation',async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  await t.run(async ctx=>{
   const sourceId=await ctx.db.insert('sources',{entryId,kind:'subtitles',object:'s.lse',engine:{},anchorOffsetSeconds:0,cues:1,words:1});
   for(const [object,current] of [['old.lse',false],['new.lse',true]] as const)
    await ctx.db.insert('translations',{sourceId,entryId,kind:'gloss',language:'fr',object,engine:{},cues:1,units:1,current});
  });
  expect(await t.action(internal.upgrades.layers,{entryId})).toEqual({key:fileKey,sources:[{source:'https://objects/s.lse',translations:['https://objects/new.lse']}]});
 });
 it('refuses to sign layers with no retained key',async()=>{
  const t=convexTest(schema,modules),entryId=await t.run(ctx=>ctx.db.insert('entries',entry));
  await expect(t.action(internal.upgrades.layers,{entryId})).rejects.toThrow(/retained/);
 });
});
describe('a pause on starting jobs', () => {
 it('owns its release pause without changing manual settings',async()=>{
  const t=convexTest(schema,modules);
  expect(await t.query(api.settings.open,{})).toMatchObject({jobs:true,upgrading:false});
  await t.mutation(internal.upgrades.beginRelease,{version,owner:'deploy-a'});
  expect(await t.query(api.settings.open,{})).toMatchObject({jobs:false,transcribe:false,upgrading:true}); // /get says it's being upgraded, not switched off
  await expect(t.mutation(internal.upgrades.beginRelease,{version,owner:'deploy-b'})).rejects.toThrow(/another/);
  await expect(t.mutation(internal.upgrades.endRelease,{owner:'deploy-b'})).rejects.toThrow(/another/);
  await t.run(ctx=>ctx.db.insert('settings',{lockAll:true,lockTranscribe:false,notifyOnUse:false,milestoneAt:[]}));
  await t.mutation(internal.upgrades.endRelease,{owner:'deploy-a'});
  expect(await t.query(api.settings.open,{})).toMatchObject({jobs:false,transcribe:false,upgrading:false});
 });
 it('counts the jobs a pause waits for',async()=>{
  const t=convexTest(schema,modules);
  const job={kind:'entry' as const,fp:'f',size:1,lang:'ja' as const,title:'F',minutes:1,stages:[],inputs:[]};
  await t.run(async ctx=>{ await ctx.db.insert('jobs',{...job,status:'running'}); await ctx.db.insert('jobs',{...job,status:'done'}); });
  expect(await t.query(internal.upgrades.releaseStatus,{})).toMatchObject({active:1,lock:null});
 });
});
