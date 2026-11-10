import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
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

describe('the rewrite of the archive to format 5', () => {
 const job={fp:'f',size:1,lang:'ja' as const,title:'F',minutes:1,stages:[],inputs:[]};
 const sourceRow=(entryId:Id<'entries'>,object:string,kind:'subtitles'|'transcript'='subtitles')=>({entryId,kind,object,engine:{},anchorOffsetSeconds:0,cues:1,words:1});
 const translationRow=(entryId:Id<'entries'>,sourceId:Id<'sources'>,object:string,current=true,kind:'gloss'|'subtitles'='gloss')=>({sourceId,entryId,kind,language:'fr',object,engine:{},cues:1,units:1,current});
 /** An entry with a subtitles source, its gloss, and the gloss that one replaced. */
 async function threeLayers(t:TestConvex<typeof schema>,name='a'){
  const entryId=await sealedEntry(t);
  return {entryId,...await t.run(async ctx=>{
   const source=await ctx.db.insert('sources',sourceRow(entryId,`${name}/source.lse`));
   const old=await ctx.db.insert('translations',translationRow(entryId,source,`${name}/old.lse`,false));
   const gloss=await ctx.db.insert('translations',translationRow(entryId,source,`${name}/gloss.lse`));
   return {source,old,gloss};
  })};
 }
 const objects=(t:TestConvex<typeof schema>)=>t.run(async ctx=>[...await ctx.db.query('sources').collect(),...await ctx.db.query('translations').collect()].map(r=>r.object).sort());
 const paused=(t:TestConvex<typeof schema>)=>t.mutation(internal.upgrades.beginRelease,{version,owner:'me'});

 it('pages through the entries by id and number',async()=>{
  const t=convexTest(schema,modules),a=await sealedEntry(t),b=await t.run(ctx=>ctx.db.insert('entries',{...entry,no:2}));
  expect(await t.query(internal.upgrades.format5Entries,{})).toEqual({entries:[{id:a,no:1},{id:b,no:2}],cursor:null});
 });
 it('signs every layer of an entry, current or not, with where its format 5 one goes, and gives the retained key',async()=>{
  const t=convexTest(schema,modules),{entryId,source,old,gloss}=await threeLayers(t);
  const transcript=await t.run(ctx=>ctx.db.insert('sources',sourceRow(entryId,'a/second.lse','transcript')));
  const subtitles=await t.run(ctx=>ctx.db.insert('translations',translationRow(entryId,transcript,'a/subtitles.lse',true,'subtitles')));
  const row=(table:string,id:string,kind:string,name:string)=>({table,id,kind,object:`a/${name}.lse`,next:`a/${name}.5.lse`,
   get:`https://objects/a/${name}.lse`,put:`https://upload/a/${name}.5.lse`,check:`https://objects/a/${name}.5.lse`});
  expect(await t.action(internal.upgrades.format5Layers,{entryId})).toEqual({key:fileKey,rows:[
   row('sources',source,'subtitles','source'),row('sources',transcript,'transcript','second'),
   row('translations',old,'gloss','old'),row('translations',gloss,'gloss','gloss'),row('translations',subtitles,'subtitles','subtitles')]});
 });
 it('leaves out layers already rewritten',async()=>{
  const t=convexTest(schema,modules),{entryId,source,gloss}=await threeLayers(t);
  await t.run(async ctx=>{ await ctx.db.patch(source,{object:'a/source.5.lse'}); await ctx.db.patch(gloss,{object:'a/gloss.5.lse'}); });
  const {rows}=await t.action(internal.upgrades.format5Layers,{entryId});
  expect(rows.map(r=>[r.object,r.next])).toEqual([['a/old.lse','a/old.5.lse']]);
 });
 it('opens no key for an entry with nothing left to rewrite, even one that has none',async()=>{
  const t=convexTest(schema,modules),entryId=await t.run(ctx=>ctx.db.insert('entries',entry));
  await t.run(ctx=>ctx.db.insert('sources',sourceRow(entryId,'a/source.5.lse')));
  expect(await t.action(internal.upgrades.format5Layers,{entryId})).toEqual({key:null,rows:[]});
 });
 it('refuses to sign layers to rewrite for an entry with no retained key, or under a name it could not make a new one from',async()=>{
  const t=convexTest(schema,modules),keyless=await t.run(ctx=>ctx.db.insert('entries',entry));
  await t.run(ctx=>ctx.db.insert('sources',sourceRow(keyless,'a/source.lse')));
  await expect(t.action(internal.upgrades.format5Layers,{entryId:keyless})).rejects.toThrow(/retained/);
  const odd=await sealedEntry(t);
  await t.run(ctx=>ctx.db.insert('sources',sourceRow(odd,'b/source.bin')));
  await expect(t.action(internal.upgrades.format5Layers,{entryId:odd})).rejects.toThrow(/name/);
 });
 it('never signs an upload over an object a layer names',async()=>{
  const t=convexTest(schema,modules),{entryId}=await threeLayers(t);
  await t.run(async ctx=>{ const s=await ctx.db.insert('sources',sourceRow(entryId,'a/old.5.lse')); return s; });
  await expect(t.action(internal.upgrades.format5Layers,{entryId})).rejects.toThrow(/already names/);
 });

 it('points all of an entry\'s rows at their format 5 layers together, and a second time changes nothing',async()=>{
  const t=convexTest(schema,modules),{source,old,gloss}=await threeLayers(t);
  await paused(t);
  const rows=[{table:'sources' as const,id:source,object:'a/source.5.lse'},{table:'translations' as const,id:old,object:'a/old.5.lse'},{table:'translations' as const,id:gloss,object:'a/gloss.5.lse'}];
  await t.mutation(internal.upgrades.format5Repoint,{rows});
  expect(await objects(t)).toEqual(['a/gloss.5.lse','a/old.5.lse','a/source.5.lse']);
  await t.mutation(internal.upgrades.format5Repoint,{rows});
  expect(await objects(t)).toEqual(['a/gloss.5.lse','a/old.5.lse','a/source.5.lse']);
  expect(await t.run(async ctx=>(await ctx.db.get(old))!.current)).toBe(false);
 });
 it('refuses to leave an entry half rewritten',async()=>{
  const t=convexTest(schema,modules),{source,gloss}=await threeLayers(t);
  await paused(t);
  await expect(t.mutation(internal.upgrades.format5Repoint,{rows:[{table:'sources',id:source,object:'a/source.5.lse'},{table:'translations',id:gloss,object:'a/gloss.5.lse'}]}))
   .rejects.toThrow(/every layer/);
  expect(await objects(t)).toEqual(['a/gloss.lse','a/old.lse','a/source.lse']);
 });
 it('refuses rows of two entries at once, a row that is gone, and a name that isn\'t the row\'s own format 5 one',async()=>{
  const t=convexTest(schema,modules),a=await threeLayers(t,'a'),b=await t.run(ctx=>ctx.db.insert('entries',{...entry,no:2}));
  const other=await t.run(ctx=>ctx.db.insert('sources',sourceRow(b,'b/source.lse')));
  await paused(t);
  const all=[{table:'sources' as const,id:a.source,object:'a/source.5.lse'},{table:'translations' as const,id:a.old,object:'a/old.5.lse'},{table:'translations' as const,id:a.gloss,object:'a/gloss.5.lse'}];
  await expect(t.mutation(internal.upgrades.format5Repoint,{rows:[...all,{table:'sources',id:other,object:'b/source.5.lse'}]})).rejects.toThrow(/one entry/);
  await expect(t.mutation(internal.upgrades.format5Repoint,{rows:[all[0],all[1],{...all[2],object:'a/source.5.lse'}]})).rejects.toThrow(/changed/);
  await expect(t.mutation(internal.upgrades.format5Repoint,{rows:[all[0],all[1],{...all[2],object:'a/gloss.lse'}]})).rejects.toThrow(/changed/);
  // The row was given another object since its layer was read.
  await t.run(ctx=>ctx.db.patch(a.gloss,{object:'a/newer.lse'}));
  await expect(t.mutation(internal.upgrades.format5Repoint,{rows:all})).rejects.toThrow(/changed/);
  await t.run(ctx=>ctx.db.delete(a.gloss));
  await expect(t.mutation(internal.upgrades.format5Repoint,{rows:all})).rejects.toThrow(/changed/);
  expect(await objects(t)).toEqual(['a/old.lse','a/source.lse','b/source.lse']);
 });
 it('refuses to move a row that is already at a format 5 object to any other name',async()=>{
  const t=convexTest(schema,modules),{source,old,gloss}=await threeLayers(t);
  await paused(t);
  await t.mutation(internal.upgrades.format5Repoint,{rows:[{table:'sources',id:source,object:'a/source.5.lse'},{table:'translations',id:old,object:'a/old.5.lse'},{table:'translations',id:gloss,object:'a/gloss.5.lse'}]});
  // By hand: the name a second rewrite of the row would have. Taken, the cleanup would delete the object the row was at.
  await expect(t.mutation(internal.upgrades.format5Repoint,{rows:[{table:'sources',id:source,object:'a/source.5.5.lse'}]})).rejects.toThrow(/changed/);
  expect(await objects(t)).toEqual(['a/gloss.5.lse','a/old.5.lse','a/source.5.lse']);
  expect((await t.action(internal.upgrades.format5Cleanup,{})).deleted.sort()).toEqual(['a/gloss.lse','a/old.lse','a/source.lse']);
 });
 it('refuses to repoint without the pause on starting jobs, or while a job is queued or running',async()=>{
  const t=convexTest(schema,modules),{source,old,gloss}=await threeLayers(t);
  const rows=[{table:'sources' as const,id:source,object:'a/source.5.lse'},{table:'translations' as const,id:old,object:'a/old.5.lse'},{table:'translations' as const,id:gloss,object:'a/gloss.5.lse'}];
  await expect(t.mutation(internal.upgrades.format5Repoint,{rows})).rejects.toThrow(/pause/);
  await paused(t);
  for(const status of ['queued','running'] as const){
   const jobId=await t.run(ctx=>ctx.db.insert('jobs',{...job,kind:'entry',status}));
   await expect(t.mutation(internal.upgrades.format5Repoint,{rows})).rejects.toThrow(/queued or running/);
   await t.run(ctx=>ctx.db.delete(jobId));
  }
  expect(await objects(t)).toEqual(['a/gloss.lse','a/old.lse','a/source.lse']);
  // A job that has ended, or whose upload hasn't started it, holds nothing up.
  await t.run(async ctx=>{ for(const status of ['done','failed','uploading'] as const) await ctx.db.insert('jobs',{...job,kind:'entry',status}); });
  await t.mutation(internal.upgrades.format5Repoint,{rows});
  expect(await objects(t)).toEqual(['a/gloss.5.lse','a/old.5.lse','a/source.5.lse']);
 });

 it('deletes a format 4 object only for a row that points at its format 5 one',async()=>{
  const t=convexTest(schema,modules),{entryId,source,gloss}=await threeLayers(t);
  await t.run(async ctx=>{ await ctx.db.patch(source,{object:'a/source.5.lse'}); await ctx.db.patch(gloss,{object:'a/gloss.5.lse'}); });
  // `old` still names its format 4 object, and a layer made since the cutover never had another.
  await t.run(ctx=>ctx.db.insert('sources',sourceRow(entryId,'learnsubs/jobs/j/source.lse','transcript')));
  expect(await t.action(internal.upgrades.format5Cleanup,{})).toEqual({deleted:['a/source.lse','a/gloss.lse'],cursor:null});
  expect(deleted).toEqual(['a/source.lse','a/gloss.lse']);
 });
 it('keeps a format 4 object another row of the entry still names',async()=>{
  const t=convexTest(schema,modules),{entryId,source}=await threeLayers(t);
  await t.run(async ctx=>{
   await ctx.db.patch(source,{object:'a/source.5.lse'});
   await ctx.db.insert('sources',sourceRow(entryId,'a/source.lse'));
  });
  expect(await t.action(internal.upgrades.format5Cleanup,{})).toEqual({deleted:[],cursor:null});
  expect(deleted).toEqual([]);
 });
 it('deletes nothing in an archive with nothing rewritten, and nothing twice over for two rows of one object',async()=>{
  const t=convexTest(schema,modules),{entryId,source}=await threeLayers(t);
  expect(await t.action(internal.upgrades.format5Cleanup,{})).toEqual({deleted:[],cursor:null});
  await t.run(async ctx=>{ await ctx.db.patch(source,{object:'a/source.5.lse'}); await ctx.db.insert('sources',sourceRow(entryId,'a/source.5.lse')); });
  expect((await t.action(internal.upgrades.format5Cleanup,{})).deleted).toEqual(['a/source.lse']);
 });

 it.each([
  ['a new entry',{},'entry'],
  ['a new entry made when a gloss could be declined',{generateGloss:false},'entry'],
  ['a new source in a family',{anchorOffsetSeconds:0},'source'],
  ['a gloss added to a source',{sourced:true,generateGloss:true},'gloss'],
  ['subtitles added to a source, which never said generateGloss',{sourced:true},'subtitles'],
  ['a gloss added before sources',{based:true,baseKey:'old.lse'},'gloss']
 ] as const)('labels each old job\'s kind: %s',async(_,{sourced,based,...fields}:{sourced?:boolean;based?:boolean;generateGloss?:boolean;anchorOffsetSeconds?:number;baseKey?:string},kind)=>{
  const t=convexTest(schema,modules),{entryId,source}=await threeLayers(t);
  const jobId=await t.run(ctx=>ctx.db.insert('jobs',{...job,status:'done',...fields,...(sourced && {sourceId:source,entryId}),...(based && {baseEntry:entryId})}));
  expect(await t.mutation(internal.upgrades.labelJobs,{})).toEqual({labelled:1,cursor:null});
  const labelled=await t.run(ctx=>ctx.db.get(jobId));
  expect(labelled).toMatchObject({kind});
  for(const field of ['generateGloss','baseEntry','baseKey'] as const) expect(labelled).not.toHaveProperty(field);
  expect(await t.mutation(internal.upgrades.labelJobs,{})).toEqual({labelled:0,cursor:null});
 });
 it('leaves a job that says its kind as it is',async()=>{
  const t=convexTest(schema,modules),{entryId,source}=await threeLayers(t);
  const jobId=await t.run(ctx=>ctx.db.insert('jobs',{...job,status:'running',kind:'subtitles',sourceId:source,entryId,trLanguage:'fr'}));
  const before=await t.run(ctx=>ctx.db.get(jobId));
  expect(await t.mutation(internal.upgrades.labelJobs,{})).toEqual({labelled:0,cursor:null});
  expect(await t.run(ctx=>ctx.db.get(jobId))).toEqual(before);
 });
});

