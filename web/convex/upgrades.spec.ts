import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { wrapKey } from '../src/lib/media/key-envelope';
import { seal, unseal } from '../src/lib/sealed';
import { assembleTimings, type SourceLayer, type TranslationLayer } from '../src/lib/learnsub/layers';
import { runLibraryUpgrade, type UpgradeBackend } from '../src/lib/learnsub/upgrade-library';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';
const deleted = vi.hoisted(() => [] as string[]);
vi.mock('./r2', () => ({ r2: { getUrl: async (key:string) => `https://objects/${key}`, generateUploadUrl: async (key:string) => ({ key, url:`https://upload/${key}` }), deleteObject: async (_:unknown, key:string) => { deleted.push(key); } } }));
const modules = { './_generated/server.js': () => import('./_generated/server'), './upgrades.ts': () => import('./upgrades'), './entries.ts': () => import('./entries'), './settings.ts': () => import('./settings'), './jobs.ts': () => import('./jobs') };
const entry = { no:1, title:'Film', lang:'ja' as const, edition:'copy', minutes:1, srcCues:1, enCues:1, words:2, units:1, timingsKey:'original.lse', formatVersion:3, sealed:true, search:'Film' };
const fileKey='b'.repeat(64), secret='c'.repeat(64);
const version=LAYERS_VERSION;
beforeEach(() => { deleted.length = 0; vi.stubEnv('LIBRARY_KEY_SECRET',secret); });
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
/** An entry with its retained key. */
async function sealedEntry(t:TestConvex<typeof schema>,more:Partial<typeof entry> & {generated?:('src'|'en'|'gloss')[]}={}){
 const entryId=await t.run(ctx=>ctx.db.insert('entries',{...entry,...more}));
 const context=`entry:${entryId}`,wrappedKey=await wrapKey(fileKey,secret,context);
 await t.run(ctx=>ctx.db.insert('entryKeys',{entryId,wrappedKey,context}));
 return entryId;
}
const prepared=(t:TestConvex<typeof schema>,entryId:Id<'entries'>,translations=2)=>t.action(internal.upgrades.prepare,{entryId,version,sourceKey:entry.timingsKey,translations});
/** Commit arguments for a prepared attempt's objects, in file order: a French then a German, which isn't language order. */
function commitArgs(entryId:Id<'entries'>,uploads:{role:string;key:string}[]){
 const [source,...translations]=uploads;
 return {entryId,sourceKey:entry.timingsKey,source:{object:source.key,cues:7,words:9},
  translations:translations.map((u,i)=>({object:u.key,kind:(i?'gloss':'subtitles') as 'gloss'|'subtitles',language:['fr','de','ar'][i],cues:i+1,units:i+11}))};
}
const rows=(t:TestConvex<typeof schema>)=>t.run(async ctx=>({sources:await ctx.db.query('sources').collect(),translations:await ctx.db.query('translations').collect(),attempts:await ctx.db.query('upgradeAttempts').collect()}));

describe('migrating the archive to layers', () => {
 it('previews protected entries without reserving uploads or changing records', async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  expect(await t.action(internal.upgrades.inspect,{entryId,version})).toMatchObject({key:fileKey,sealed:true,sourceKey:entry.timingsKey});
  expect(await rows(t)).toEqual({sources:[],translations:[],attempts:[]});
  expect(await t.run(ctx=>ctx.db.get(entryId))).toMatchObject(entry);
 });
 it('is current once it has a source', async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  const ready=async()=>(await t.query(internal.upgrades.inventory,{version})).entries[0];
  expect(await ready()).toMatchObject({ready:false,version:3,sealed:true});
  expect((await ready()).blocked).toBeUndefined();
  await t.run(ctx=>ctx.db.patch(entryId,{formatVersion:4})); // a version alone doesn't make layers
  expect((await ready()).ready).toBe(false);
  await t.run(ctx=>ctx.db.insert('sources',{entryId,kind:'subtitles',object:'x',engine:{},anchorOffsetSeconds:0,cues:1,words:1}));
  expect((await ready()).ready).toBe(true);
  await t.run(ctx=>ctx.db.patch(entryId,{sealed:undefined})); // layers are sealed whatever the old field says
  expect(await ready()).toMatchObject({ready:true,sealed:true});
  expect((await ready()).blocked).toBeUndefined();
 });
 it('blocks what can\'t become sealed layers', async()=>{
  const t=convexTest(schema,modules);
  const unsealed=await t.run(ctx=>ctx.db.insert('entries',{...entry,no:1,sealed:false}));
  const keyless=await t.run(ctx=>ctx.db.insert('entries',{...entry,no:2}));
  const {entries:[a,b]}=await t.query(internal.upgrades.inventory,{version});
  expect(a).toMatchObject({sealed:false,blocked:expect.stringMatching(/sealed/)});
  expect(b).toMatchObject({sealed:true,blocked:expect.stringMatching(/key/)});
  await expect(prepared(t,unsealed)).rejects.toThrow(/sealed/);
  await expect(prepared(t,keyless)).rejects.toThrow(/key/);
  expect((await rows(t)).attempts).toEqual([]);
 });
 it('takes only the layers version', async()=>{
  const t=convexTest(schema,modules);
  await expect(t.query(internal.upgrades.inventory,{version:3})).rejects.toThrow(/target/);
  await expect(t.mutation(internal.upgrades.beginRelease,{version:3,owner:'a'})).rejects.toThrow(/target/);
 });
 it('gives one upload per layer, under the entry\'s own prefix', async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  const {uploads}=await prepared(t,entryId,2);
  expect(uploads.map(u=>u.role)).toEqual(['source','translation-0','translation-1']);
  const prefix=uploads[0].key.slice(0,uploads[0].key.lastIndexOf('/')+1);
  expect(prefix).toMatch(new RegExp(`^learnsubs/layers/${entryId}/[0-9a-f-]{36}/$`));
  for(const u of uploads){ expect(u.key.startsWith(prefix)).toBe(true); expect(u.url).toBe(`https://upload/${u.key}`); }
  expect(new Set(uploads.map(u=>u.key)).size).toBe(3);
  expect((await rows(t)).attempts).toMatchObject([{entryId,version,sourceKey:entry.timingsKey,sourceVersion:3,outputKey:prefix,objects:uploads.map(u=>u.key)}]);
  await expect(prepared(t,entryId,0)).rejects.toThrow(/translation/);
 });
 it('reserves only objects under the entry\'s own prefix', async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t),other=await sealedEntry(t,{no:2});
  const reserve=(outputKey:string,objects:string[])=>t.mutation(internal.upgrades.reserve,{entryId,version,sourceKey:entry.timingsKey,outputKey,objects});
  await expect(reserve(`learnsubs/revisions/${entryId}/x/`,[`learnsubs/revisions/${entryId}/x/source.lse`])).rejects.toThrow(/Invalid/);
  await expect(reserve(`learnsubs/layers/${other}/x/`,[`learnsubs/layers/${other}/x/source.lse`])).rejects.toThrow(/Invalid/);
  await expect(reserve(`learnsubs/layers/${entryId}/x/`,[`learnsubs/layers/${entryId}/y/source.lse`])).rejects.toThrow(/Invalid/);
  expect((await rows(t)).attempts).toEqual([]);
 });
 it('refuses a file that changed since it was read', async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  await expect(t.action(internal.upgrades.prepare,{entryId,version,sourceKey:'an-older-file',translations:1})).rejects.toThrow(/changed/);
 });
 it('commits the rows atomically and leaves the old file and fields alone', async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t,{generated:['src','gloss']});
  const before=await t.run(ctx=>ctx.db.get(entryId));
  const {uploads}=await prepared(t,entryId,2);
  await t.mutation(internal.upgrades.commit,commitArgs(entryId,uploads));
  const {sources,translations,attempts}=await rows(t);
  expect(sources).toHaveLength(1);
  const [s]=sources;
  expect(s).toMatchObject({entryId,kind:'transcript',object:uploads[0].key,engine:{unknown:'migrated'},anchorOffsetSeconds:0,cues:7,words:9});
  expect(s.jobId).toBeUndefined();
  expect(translations).toMatchObject([
   {sourceId:s._id,entryId,kind:'subtitles',language:'fr',object:uploads[1].key,engine:{unknown:'migrated'},cues:1,units:11,current:true},
   {sourceId:s._id,entryId,kind:'gloss',language:'de',object:uploads[2].key,engine:{unknown:'migrated'},cues:2,units:12,current:true}
  ]);
  expect(translations.every(x=>x.jobId===undefined)).toBe(true);
  expect(attempts).toEqual([]);
  expect(await t.run(ctx=>ctx.db.get(entryId))).toEqual(before);
  expect((await t.query(internal.upgrades.inventory,{version})).entries[0].ready).toBe(true);
 });
 it('inserts translations in file order, so the UI lists them in it', async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  const {uploads}=await prepared(t,entryId,3);
  await t.mutation(internal.upgrades.commit,commitArgs(entryId,uploads));
  const {sources:[listed]}=await t.query(api.entries.layers,{entryId});
  expect(listed.translations.map(x=>x.language)).toEqual(['fr','de','ar']);
  const {translations}=await rows(t), created=translations.map(x=>x._creationTime);
  expect(created).toEqual([...created].sort((a,b)=>a-b));
  expect(new Set(created).size).toBe(3);
 });
 it.each([[['src'],'transcript'],[['en','gloss'],'subtitles'],[[],'subtitles'],[undefined,'subtitles']] as const)('kind for generated %j is %s',async(generated,kind)=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t,generated?{generated:[...generated]}:{});
  const {uploads}=await prepared(t,entryId,1);
  await t.mutation(internal.upgrades.commit,commitArgs(entryId,uploads));
  expect((await rows(t)).sources[0].kind).toBe(kind);
 });
 it('takes generated from the entry\'s job when the entry has none',async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  await t.run(ctx=>ctx.db.insert('jobs',{fp:'x',size:1,fileName:'f',lang:'ja',title:'F',minutes:1,status:'done',stages:[],inputs:[],entryId,generated:['src']}));
  const {uploads}=await prepared(t,entryId,1);
  await t.mutation(internal.upgrades.commit,commitArgs(entryId,uploads));
  expect((await rows(t)).sources[0].kind).toBe('transcript');
 });
 it('makes no duplicate rows on a second commit', async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  const {uploads}=await prepared(t,entryId,2),args=commitArgs(entryId,uploads);
  const first=await t.mutation(internal.upgrades.commit,args);
  expect(await t.mutation(internal.upgrades.commit,args)).toEqual(first);
  expect(await rows(t)).toMatchObject({sources:[{}],translations:[{},{}]});
  await expect(t.mutation(internal.upgrades.commit,{...args,source:{...args.source,object:`learnsubs/layers/${entryId}/other/source.lse`}})).rejects.toThrow(/different/);
  await expect(prepared(t,entryId,2)).rejects.toThrow(/already/);
  expect(await rows(t)).toMatchObject({sources:[{}],translations:[{},{}],attempts:[]});
 });
 it('refuses keys that are forged, moved, missing or from another entry', async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t),other=await sealedEntry(t,{no:2});
  const refused=async(args:ReturnType<typeof commitArgs>)=>expect(t.mutation(internal.upgrades.commit,args)).rejects.toThrow(/prepared/);
  await refused(commitArgs(entryId,[{role:'source',key:'forged'},{role:'translation-0',key:'forged-2'}]));
  const {uploads}=await prepared(t,entryId,2),good=commitArgs(entryId,uploads),{uploads:theirs}=await prepared(t,other,2);
  await refused({...good,source:{...good.source,object:`learnsubs/layers/${entryId}/not-prepared/source.lse`}});
  await refused({...good,source:{...good.source,object:theirs[0].key}});
  await refused({...good,translations:good.translations.slice(0,1)}); // would lose a translation
  await refused({...good,translations:[good.translations[1],good.translations[0]]});
  await refused({...good,translations:[...good.translations,{...good.translations[0],object:`${uploads[1].key}-extra`}]});
  expect((await rows(t)).sources).toEqual([]);
  await t.mutation(internal.upgrades.commit,good);
  expect((await rows(t)).sources).toHaveLength(1);
 });
 it('refuses a commit if the old file changed since prepare, and writes nothing', async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  const {uploads}=await prepared(t,entryId,2);
  await t.run(ctx=>ctx.db.patch(entryId,{timingsKey:'changed'}));
  await expect(t.mutation(internal.upgrades.commit,commitArgs(entryId,uploads))).rejects.toThrow(/changed/);
  expect(await rows(t)).toMatchObject({sources:[],translations:[]});
 });
 it('owns its release pause without changing manual settings',async()=>{
  const t=convexTest(schema,modules);
  await t.mutation(internal.upgrades.beginRelease,{version,owner:'deploy-a'});
  expect(await t.query(api.settings.open,{})).toMatchObject({jobs:false,transcribe:false});
  await expect(t.mutation(internal.upgrades.beginRelease,{version,owner:'deploy-b'})).rejects.toThrow(/another/);
  await expect(t.mutation(internal.upgrades.endRelease,{owner:'deploy-b'})).rejects.toThrow(/another/);
  await t.run(ctx=>ctx.db.insert('settings',{lockAll:true,lockTranscribe:false,notifyOnUse:false,milestoneAt:[]}));
  await t.mutation(internal.upgrades.endRelease,{owner:'deploy-a'});
  expect(await t.query(api.settings.open,{})).toMatchObject({jobs:false,transcribe:false});
 });
 it('activates the client gate only after a successful release and rejects old uploads',async()=>{
  vi.stubEnv('PIPELINE_FORMAT_VERSION', '4');
  const t=convexTest(schema,modules),input={fp:'fp',size:10,fileName:'a.mkv',lang:'ja' as const,title:'Film',minutes:1,audioTrack:0,key:'a'.repeat(64),formatVersion:4,target:'en'};
  const old=await t.mutation(api.jobs.create,input);
  await t.run(ctx=>ctx.db.patch(old,{inputs:[{role:'audio',key:'audio'}]}));
  await t.mutation(internal.upgrades.beginRelease,{version,owner:'failed'});
  await t.mutation(internal.upgrades.endRelease,{owner:'failed'});
  expect((await t.query(internal.upgrades.releaseStatus,{})).minimumClientVersion).toBe(1);
  await t.mutation(internal.upgrades.beginRelease,{version,owner:'success'});
  await t.mutation(internal.upgrades.endRelease,{owner:'success',activate:true});
  expect((await t.query(internal.upgrades.releaseStatus,{})).minimumClientVersion).toBe(4);
  // The last release's clients go, and a job from a client now behind the gate can't start.
  await t.run(ctx=>ctx.db.patch(old,{formatVersion:3}));
  await expect(t.mutation(api.jobs.create,{...input,formatVersion:3})).rejects.toThrow(/make\.reload/);
  await expect(t.mutation(api.jobs.start,{jobId:old,key:input.key})).rejects.toThrow(/make\.reload/);
  const current=await t.mutation(api.jobs.create,input);
  expect(await t.run(ctx=>ctx.db.get(current))).toMatchObject({formatVersion:4});
 });
 it('copes with an entry a job made from layers, which has no old file',async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  await t.run(async ctx=>{
   await ctx.db.patch(entryId,{timingsKey:undefined,formatVersion:4});
   await ctx.db.insert('sources',{entryId,kind:'subtitles',object:'learnsubs/jobs/j/source.lse',engine:{},anchorOffsetSeconds:0,cues:1,words:1});
  });
  expect((await t.query(internal.upgrades.inventory,{version})).entries).toMatchObject([{id:entryId,ready:true,sealed:true}]);
  await expect(t.action(internal.upgrades.inspect,{entryId,version})).rejects.toThrow(/no old file/);
  await expect(t.mutation(internal.upgrades.reserve,{entryId,version,sourceKey:'learnsubs/x.lse',outputKey:`learnsubs/layers/${entryId}/a/`,objects:[]})).rejects.toThrow();
 });
 it('cleans up attempts that prepared without committing, and all their objects',async()=>{
  vi.useFakeTimers();
  const t=convexTest(schema,modules),entryId=await sealedEntry(t),other=await sealedEntry(t,{no:2}),legacy=await sealedEntry(t,{no:3});
  const abandoned=await prepared(t,other,1);
  // From before an attempt listed its objects: its one object was its outputKey.
  await t.run(ctx=>ctx.db.insert('upgradeAttempts',{entryId:legacy,version:3,sourceKey:entry.timingsKey,sourceVersion:2,outputKey:'learnsubs/revisions/old.lse'}));
  vi.advanceTimersByTime(2*86400_000);
  const first=await prepared(t,entryId,2);
  // The retry supersedes this entry's first attempt, and the ones a day old are abandoned.
  const retry=await prepared(t,entryId,2);
  expect((await rows(t)).attempts.map(a=>a.objects)).toEqual([retry.uploads.map(u=>u.key)]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const keys=(u:{uploads:{key:string}[]})=>u.uploads.map(x=>x.key);
  // Twice: once now, and again once a late upload through a still-valid URL has landed.
  const each=[...keys(abandoned),...keys(first),'learnsubs/revisions/old.lse'];
  expect(deleted.sort()).toEqual([...each,...each].sort());
  await expect(t.mutation(internal.upgrades.commit,commitArgs(entryId,first.uploads))).rejects.toThrow(/prepared/);
  await t.mutation(internal.upgrades.commit,commitArgs(entryId,retry.uploads));
  expect((await rows(t)).attempts).toEqual([]);
  for(const k of keys(retry)) expect(deleted).not.toContain(k);
 });
 it('resumes after an upload with no commit',async()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date']});
  const t=convexTest(schema,modules),entryId=await sealedEntry(t,{generated:['src','gloss']});
  const original={format:'learnsub-timings',version:3,lang:'ja',source:{cues:[[0,1000,'a']],texts:['猫']},
   translations:[{kind:'subtitles',language:'fr',provenance:'provided',cues:[[0,1000,'b']],texts:['Chat'],units:[{start:0,end:1,src:[[0,[0,1],0,1]],tr:[[0,[0,4]]],influence:[[1]]}]},
    {kind:'gloss',language:'de',provenance:'generated',cues:[[0,1000,'c']],texts:['Katze'],units:[{start:0,end:1,src:[[0,[0,1],0,1]],tr:[[0,[0,5]]],influence:null}]}]};
  const objects=new Map<string,Blob>([[entry.timingsKey,await seal(original,fileKey)]]);
  let losesCommit=true;
  const id=(x:string)=>x as Id<'entries'>;
  const backend:UpgradeBackend={
   inventory:a=>t.query(internal.upgrades.inventory,a),
   inspect:a=>t.action(internal.upgrades.inspect,{...a,entryId:id(a.entryId)}),
   layers:a=>t.action(internal.upgrades.layers,{...a,entryId:id(a.entryId)}),
   prepare:a=>t.action(internal.upgrades.prepare,{...a,entryId:id(a.entryId)}),
   commit:async a=>{ if(losesCommit) throw new Error('interrupted'); return t.mutation(internal.upgrades.commit,{...a,entryId:id(a.entryId),translations:a.translations as never}); }
  };
  const transport:typeof fetch=async(url,o)=>{
   const key=String(url).replace(/^https:\/\/(objects|upload)\//,'');
   if(o?.method==='PUT'){objects.set(key,o.body as Blob);return new Response('');}
   return objects.has(key)?new Response(objects.get(key)):new Response('',{status:404});
  };
  expect(await runLibraryUpgrade(backend,{apply:true,requireCurrent:true},transport)).toMatchObject({blocked:1,ok:false});
  const firstKeys=[...objects.keys()].filter(k=>k!==entry.timingsKey);
  expect(firstKeys).toHaveLength(3); // a source and two translations reached R2, and nothing says so
  expect(await rows(t)).toMatchObject({sources:[],translations:[]});
  losesCommit=false;
  expect(await runLibraryUpgrade(backend,{apply:true,requireCurrent:true},transport)).toMatchObject({upgraded:1,blocked:0,ok:true});
  const {sources,translations,attempts}=await rows(t);
  expect(sources).toHaveLength(1);
  expect(translations).toHaveLength(2);
  expect(attempts).toEqual([]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(deleted.sort()).toEqual([...firstKeys,...firstKeys].sort());
  for(const row of [...sources,...translations]) expect(firstKeys).not.toContain(row.object);
  // What viewers will read is the original, and the old object and field are still the way back.
  const open=async(k:string)=>await unseal(await objects.get(k)!.arrayBuffer(),fileKey);
  expect(assembleTimings({lang:'ja',source:await open(sources[0].object) as SourceLayer,translations:await Promise.all(translations.map(async x=>await open(x.object) as TranslationLayer))})).toEqual(original);
  expect(objects.has(entry.timingsKey)).toBe(true);
  expect((await t.run(ctx=>ctx.db.get(entryId)))!.timingsKey).toBe(entry.timingsKey);
  expect(await runLibraryUpgrade(backend,{apply:true,requireCurrent:true},transport)).toMatchObject({current:1,upgraded:0,ok:true});
  expect((await rows(t)).sources).toHaveLength(1);
 });
 it('signs the layers viewers read, with the retained key, and no layer of a replaced translation',async()=>{
  const t=convexTest(schema,modules),entryId=await sealedEntry(t);
  await t.run(async ctx=>{
   const sourceId=await ctx.db.insert('sources',{entryId,kind:'subtitles',object:'s.lse',engine:{},anchorOffsetSeconds:0,cues:1,words:1});
   for(const [object,current] of [['old.lse',false],['new.lse',true]] as const)
    await ctx.db.insert('translations',{sourceId,entryId,kind:'gloss',language:'fr',object,engine:{},cues:1,units:1,current});
  });
  expect(await t.action(internal.upgrades.layers,{entryId,version})).toEqual({key:fileKey,sources:[{source:'https://objects/s.lse',translations:['https://objects/new.lse']}]});
 });
});
