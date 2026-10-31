/** Deployment/admin-only archive migrations. No public function exposes original file keys. */
import { internalAction, internalMutation, internalQuery, type DatabaseReader } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import type { Doc, Id } from './_generated/dataModel';
import { unwrapKey } from '../src/lib/media/key-envelope';
import { r2 } from './r2';
import { getSettings } from './settings';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';

const targetArgs = { entryId: v.id('entries'), version: v.number() };
const STALE_ATTEMPT = 86400_000, LATE_UPLOAD_CLEANUP = 3600_000;
const NOT_SEALED='Only a sealed learnsub can become layers.',NO_KEY='Missing retained original file key.';
function target(version: number) {
 if (version !== LAYERS_VERSION) throw new Error('Unsupported target learnsub version.');
}
async function retainedKey(db: DatabaseReader, entryId: Id<'entries'>) {
 return await db.query('entryKeys').withIndex('by_entry', q => q.eq('entryId', entryId)).unique()
  ?? await db.query('entryMedia').withIndex('by_entry', q => q.eq('entryId', entryId)).unique();
}
export const inventory = internalQuery({
 args: { version: v.number(), entry: v.optional(v.number()), cursor: v.optional(v.string()) },
 handler: async (ctx, { version, entry, cursor }) => {
  target(version);
  const page = entry === undefined
   ? await ctx.db.query('entries').paginate({numItems:100,cursor:cursor ?? null})
   : { page: await ctx.db.query('entries').withIndex('by_no', q=>q.eq('no',entry)).collect(),isDone:true,continueCursor:'' };
  return { entries: await Promise.all(page.page.map(async e => {
   const job=await ctx.db.query('jobs').withIndex('by_entry',q=>q.eq('entryId',e._id)).first();
   // An entry with a source is migrated, whatever its version. Layers are always sealed.
   const ready=!!await ctx.db.query('sources').withIndex('by_entry',q=>q.eq('entryId',e._id)).first(),sealed=ready || !!e.sealed;
   return {id:e._id,no:e.no,version:e.formatVersion ?? 1,timingsKey:e.timingsKey,sealed,
    generated:e.generated ?? job?.generated,audioTrack:e.audioTrack ?? job?.audioTrack,ready,
    blocked:!sealed ? NOT_SEALED : !await retainedKey(ctx.db,e._id) ? NO_KEY : undefined};
  })), cursor:page.isDone ? null : page.continueCursor };
 }
});
export const source = internalQuery({args:targetArgs,handler:async(ctx,{entryId,version})=>{
 target(version);
 const entry=await ctx.db.get(entryId);
 if(!entry) throw new Error('Entry does not exist.');
 const job=await ctx.db.query('jobs').withIndex('by_entry',q=>q.eq('entryId',entryId)).first();
 return {entry,protectedKey:await retainedKey(ctx.db,entryId),generated:entry.generated ?? job?.generated,audioTrack:entry.audioTrack ?? job?.audioTrack};
}});
export const reserve = internalMutation({args:{...targetArgs,sourceKey:v.string(),outputKey:v.string(),objects:v.array(v.string())},handler:async(ctx,a)=>{
 target(a.version);
 const e=await ctx.db.get(a.entryId);
 if(!e || e.timingsKey!==a.sourceKey) throw new Error('Source changed; retry the entry.');
 if(await ctx.db.query('sources').withIndex('by_entry',q=>q.eq('entryId',a.entryId)).first()) throw new Error('Entry already has a source.');
 if(!e.sealed) throw new Error(NOT_SEALED);
 if(!await retainedKey(ctx.db,a.entryId)) throw new Error(NO_KEY);
 if(!a.outputKey.startsWith(`learnsubs/layers/${a.entryId}/`) || !a.outputKey.endsWith('/') || a.objects.some(k=>!k.startsWith(a.outputKey))) throw new Error('Invalid layer object.');
 // A prepare that never committed leaves its attempt, and maybe uploaded objects. This entry's earlier ones are
 // superseded now (their commits would fail), and any other a day old is abandoned: its upload URLs long expired.
 const superseded=await ctx.db.query('upgradeAttempts').withIndex('by_entry_version',q=>q.eq('entryId',a.entryId)).take(20);
 const expired=(await ctx.db.query('upgradeAttempts').order('asc').take(20)).filter(r=>r._creationTime<Date.now()-STALE_ATTEMPT);
 const stale=[...new Map([...superseded,...expired].map(r=>[r._id,r])).values()];
 for(const r of stale) await ctx.db.delete(r._id);
 if(stale.length){
  const keys=stale.flatMap(r=>r.objects ?? [r.outputKey]); // rows from before `objects` named their one object
  await ctx.scheduler.runAfter(0,internal.upgrades.deleteObjects,{keys});
  // Issued upload URLs stay valid for 15 minutes: delete again once a late upload has landed.
  await ctx.scheduler.runAfter(LATE_UPLOAD_CLEANUP,internal.upgrades.deleteObjects,{keys});
 }
 await ctx.db.insert('upgradeAttempts',{...a,sourceVersion:e.formatVersion ?? 1});
}});
export const deleteObjects=internalAction({args:{keys:v.array(v.string())},handler:async(ctx,{keys})=>{
 for(const key of keys) await r2.deleteObject(ctx,key);
}});
const secret=()=>{
 if(!/^[a-f0-9]{64}$/.test(process.env.LIBRARY_KEY_SECRET ?? '')) throw new Error('Library key secret is not configured.');
 return process.env.LIBRARY_KEY_SECRET!;
};
type Inspected = {sourceKey:string;sourceVersion:number;sourceUrl:string;sealed:boolean;key?:string;generated?:string[];audioTrack?:number};
export const inspect = internalAction({args:targetArgs,handler:async(ctx,a):Promise<Inspected>=>{
 target(a.version);
 const s=await ctx.runQuery(internal.upgrades.source,a);
 // An entry a job made from layers has no old file, and needs no inspecting: it's `ready`.
 if(!s.entry.timingsKey) throw new Error('This entry has no old file.');
 let key:string|undefined;
 if(s.entry.sealed){
  if(!s.protectedKey) throw new Error(NO_KEY);
  key=await unwrapKey(s.protectedKey.wrappedKey,secret(),s.protectedKey.context);
 }
 return {sourceKey:s.entry.timingsKey,sourceVersion:s.entry.formatVersion ?? 1,sourceUrl:await r2.getUrl(s.entry.timingsKey),sealed:!!s.entry.sealed,key,
  generated:s.generated,audioTrack:s.audioTrack};
}});
export const layerObjects = internalQuery({args:{entryId:v.id('entries')},handler:async(ctx,{entryId})=>{
 const sources=await ctx.db.query('sources').withIndex('by_entry',q=>q.eq('entryId',entryId)).collect();
 return {protectedKey:await retainedKey(ctx.db,entryId),sources:await Promise.all(sources.map(async s=>({source:s.object,
  translations:(await ctx.db.query('translations').withIndex('by_source',q=>q.eq('sourceId',s._id)).collect()).filter(x=>x.current).map(x=>x.object)})))};
}});
/** The layers viewers read, signed, and the key that opens them. */
export const layers = internalAction({args:targetArgs,handler:async(ctx,a):Promise<{key:string;sources:{source:string;translations:string[]}[]}>=>{
 target(a.version);
 const {protectedKey,sources}=await ctx.runQuery(internal.upgrades.layerObjects,{entryId:a.entryId});
 if(!protectedKey) throw new Error(NO_KEY);
 return {key:await unwrapKey(protectedKey.wrappedKey,secret(),protectedKey.context),sources:await Promise.all(sources.map(async s=>({source:await r2.getUrl(s.source),
  translations:await Promise.all(s.translations.map(k=>r2.getUrl(k)))})))};
}});
type Prepared = {uploads:{role:string;key:string;url:string}[]};
export const prepare = internalAction({args:{...targetArgs,sourceKey:v.string(),translations:v.number()},handler:async(ctx,{translations,...a}):Promise<Prepared>=>{
 target(a.version);
 if(!Number.isSafeInteger(translations) || translations<1) throw new Error('A learnsub has at least one translation.');
 const outputKey=`learnsubs/layers/${a.entryId}/${crypto.randomUUID()}/`;
 const roles=['source',...Array.from({length:translations},(_,i)=>`translation-${i}`)],objects=roles.map(role=>`${outputKey}${role}.lse`);
 await ctx.runMutation(internal.upgrades.reserve,{...a,outputKey,objects});
 return {uploads:await Promise.all(roles.map(async(role,i)=>({role,key:objects[i],url:(await r2.generateUploadUrl(objects[i])).url})))};
}});
const MIGRATED={unknown:'migrated'};
/** Inserts an entry's source and translations, in file order: `_creationTime` is the order they list in. The old file and
 * fields stay as they are: they're the way back, until the old layout is dropped. */
export const commit = internalMutation({args:{entryId:v.id('entries'),sourceKey:v.string(),
 source:v.object({object:v.string(),cues:v.number(),words:v.number()}),
 translations:v.array(v.object({object:v.string(),kind:v.union(v.literal('gloss'),v.literal('subtitles')),language:v.string(),cues:v.number(),units:v.number()}))},handler:async(ctx,a)=>{
 const existing=await ctx.db.query('sources').withIndex('by_entry',q=>q.eq('entryId',a.entryId)).first();
 if(existing){
  if(existing.object===a.source.object) return {sourceId:existing._id};
  throw new Error('A different source is already published.');
 }
 const objects=[a.source.object,...a.translations.map(t=>t.object)];
 const attempt=await ctx.db.query('upgradeAttempts').withIndex('by_entry_version',q=>q.eq('entryId',a.entryId).eq('version',LAYERS_VERSION)).first();
 if(!attempt || attempt.sourceKey!==a.sourceKey || objects.some(k=>!k.startsWith(`learnsubs/layers/${a.entryId}/`)) || JSON.stringify(attempt.objects)!==JSON.stringify(objects))
  throw new Error('Output was not prepared for this entry.');
 const e=await ctx.db.get(a.entryId);
 if(!e || e.timingsKey!==a.sourceKey || (e.formatVersion ?? 1)!==attempt.sourceVersion) throw new Error('Source changed; retry the entry.');
 const job=await ctx.db.query('jobs').withIndex('by_entry',q=>q.eq('entryId',a.entryId)).first();
 const sourceId=await ctx.db.insert('sources',{entryId:a.entryId,kind:(e.generated ?? job?.generated)?.includes('src') ? 'transcript' : 'subtitles',
  object:a.source.object,engine:MIGRATED,anchorOffsetSeconds:0,cues:a.source.cues,words:a.source.words});
 for(const t of a.translations) await ctx.db.insert('translations',{sourceId,entryId:a.entryId,kind:t.kind,language:t.language,object:t.object,engine:MIGRATED,cues:t.cues,units:t.units,current:true});
 await ctx.db.delete(attempt._id);
 return {sourceId};
}});
export const beginRelease=internalMutation({args:{version:v.number(),owner:v.string()},handler:async(ctx,a)=>{
 target(a.version);
 if(!a.owner.trim()) throw new Error('Release owner is required.');
 const lock=await ctx.db.query('releaseLocks').first();
 if(lock){if(lock.owner!==a.owner || lock.version!==a.version) throw new Error('A release is owned by another deployment.');}
 else await ctx.db.insert('releaseLocks',a);
}});
export const releaseStatus=internalQuery({args:{},handler:async(ctx)=>{
 const active=await Promise.all(['queued','running'].map(status=>ctx.db.query('jobs').withIndex('by_status',q=>q.eq('status',status as Doc<'jobs'>['status'])).collect()));
 return {lock:await ctx.db.query('releaseLocks').first(),minimumClientVersion:(await getSettings(ctx.db)).minimumClientVersion ?? 1,activeJobs:active.flat().map(j=>({id:j._id,status:j.status})),active:active.flat().length};
}});
export const endRelease=internalMutation({args:{owner:v.string(),activate:v.optional(v.boolean())},handler:async(ctx,{owner,activate})=>{
 const lock=await ctx.db.query('releaseLocks').first();
 if(!lock) return;
 if(lock.owner!==owner) throw new Error('The release belongs to another deployment.');
 if(activate){
  const settings=await getSettings(ctx.db);
  if(settings._id) await ctx.db.patch(settings._id,{minimumClientVersion:lock.version});
  else { const {_id,...rest}=settings; await ctx.db.insert('settings',{...rest,minimumClientVersion:lock.version}); }
 }
 await ctx.db.delete(lock._id);
}});
