/** Deployment/admin-only archive migrations. No public function exposes original file keys. */
import { internalAction, internalMutation, internalQuery, type DatabaseReader } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import type { Doc, Id } from './_generated/dataModel';
import { unwrapKey } from '../src/lib/media/key-envelope';
import { r2 } from './r2';
import { getSettings } from './settings';
import { CURRENT_VERSION } from '../src/lib/learnsub/versions';

const targetArgs = { entryId: v.id('entries'), version: v.number() };
const STALE_ATTEMPT = 86400_000, LATE_UPLOAD_CLEANUP = 3600_000;
function target(version: number) {
 if (version !== CURRENT_VERSION) throw new Error('Unsupported target learnsub version.');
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
   const revision=await ctx.db.query('entryRevisions').withIndex('by_entry_version',q=>q.eq('entryId',e._id).eq('version',version)).unique();
   const job=await ctx.db.query('jobs').withIndex('by_entry',q=>q.eq('entryId',e._id)).first();
   return {id:e._id,no:e.no,version:e.formatVersion ?? 1,timingsKey:e.timingsKey,sealed:!!e.sealed,
    generated:e.generated ?? job?.generated,audioTrack:e.audioTrack ?? job?.audioTrack,
    ready:!!revision || (e.formatVersion ?? 1)===version,
    blocked:e.sealed && !await retainedKey(ctx.db,e._id) ? 'Missing retained original file key.' : undefined};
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
export const reserve = internalMutation({args:{...targetArgs,sourceKey:v.string(),sourceVersion:v.number(),outputKey:v.string()},handler:async(ctx,a)=>{
 target(a.version);
 const e=await ctx.db.get(a.entryId);
 if(!e || e.timingsKey!==a.sourceKey || (e.formatVersion ?? 1)!==a.sourceVersion) throw new Error('Source changed; retry the entry.');
 if(a.sourceVersion>=a.version) throw new Error('Entry is already current or newer.');
 if(!a.outputKey.startsWith(`learnsubs/revisions/${a.entryId}/v${a.version}/`)) throw new Error('Invalid revision object.');
 // A prepare that never committed leaves its attempt, and maybe an uploaded object. This entry's earlier ones are
 // superseded now (their commits would fail), and any other a day old is abandoned: its upload URL long expired.
 const superseded=await ctx.db.query('upgradeAttempts').withIndex('by_entry_version',q=>q.eq('entryId',a.entryId).eq('version',a.version)).take(20);
 const expired=(await ctx.db.query('upgradeAttempts').order('asc').take(20)).filter(r=>r._creationTime<Date.now()-STALE_ATTEMPT);
 const stale=[...new Map([...superseded,...expired].map(r=>[r._id,r])).values()];
 for(const r of stale) await ctx.db.delete(r._id);
 if(stale.length){
  const keys=stale.map(r=>r.outputKey);
  await ctx.scheduler.runAfter(0,internal.upgrades.deleteObjects,{keys});
  // Issued upload URLs stay valid for 15 minutes: delete again once a late upload has landed.
  await ctx.scheduler.runAfter(LATE_UPLOAD_CLEANUP,internal.upgrades.deleteObjects,{keys});
 }
 await ctx.db.insert('upgradeAttempts',a);
}});
export const deleteObjects=internalAction({args:{keys:v.array(v.string())},handler:async(ctx,{keys})=>{
 for(const key of keys) await r2.deleteObject(ctx,key);
}});
type Inspected = {sourceKey:string;sourceVersion:number;sourceUrl:string;sealed:boolean;key?:string;generated?:string[];audioTrack?:number};
export const inspect = internalAction({args:targetArgs,handler:async(ctx,a):Promise<Inspected>=>{
 target(a.version);
 const s=await ctx.runQuery(internal.upgrades.source,a);
 let key:string|undefined;
 if(s.entry.sealed){
  if(!s.protectedKey) throw new Error('Missing retained original file key.');
  if(!/^[a-f0-9]{64}$/.test(process.env.LIBRARY_KEY_SECRET ?? '')) throw new Error('Library key secret is not configured.');
  key=await unwrapKey(s.protectedKey.wrappedKey,process.env.LIBRARY_KEY_SECRET!,s.protectedKey.context);
 }
 return {sourceKey:s.entry.timingsKey,sourceVersion:s.entry.formatVersion ?? 1,sourceUrl:await r2.getUrl(s.entry.timingsKey),sealed:!!s.entry.sealed,key,
  generated:s.generated,audioTrack:s.audioTrack};
}});
type Prepared = Inspected & {uploadUrl:string;outputKey:string};
export const prepare = internalAction({args:targetArgs,handler:async(ctx,a):Promise<Prepared>=>{
 const s=await ctx.runAction(internal.upgrades.inspect,a);
 const outputKey=`learnsubs/revisions/${a.entryId}/v${a.version}/${crypto.randomUUID()}.${s.sealed?'lse':'json'}`;
 await ctx.runMutation(internal.upgrades.reserve,{...a,sourceKey:s.sourceKey,sourceVersion:s.sourceVersion,outputKey});
 const upload=await r2.generateUploadUrl(outputKey);
 return {...s,uploadUrl:upload.url,outputKey};
}});
export const commit = internalMutation({args:{...targetArgs,sourceKey:v.string(),outputKey:v.string(),sha256:v.string()},handler:async(ctx,a)=>{
 target(a.version);
 if(!/^[a-f0-9]{64}$/.test(a.sha256)) throw new Error('Invalid verified SHA256 digest.');
 const existing=await ctx.db.query('entryRevisions').withIndex('by_entry_version',q=>q.eq('entryId',a.entryId).eq('version',a.version)).unique();
 if(existing){
  if(existing.sha256===a.sha256) return {version:existing.version,timingsKey:existing.timingsKey};
  throw new Error('A different revision is already published.');
 }
 const attempt=await ctx.db.query('upgradeAttempts').withIndex('by_output',q=>q.eq('outputKey',a.outputKey)).unique();
 if(!attempt || attempt.entryId!==a.entryId || attempt.version!==a.version || attempt.sourceKey!==a.sourceKey) throw new Error('Output was not prepared for this entry.');
 const e=await ctx.db.get(a.entryId);
 if(!e || e.timingsKey!==a.sourceKey || (e.formatVersion ?? 1)!==attempt.sourceVersion) throw new Error('Source changed; retry the entry.');
 const original=await ctx.db.query('entryRevisions').withIndex('by_entry_version',q=>q.eq('entryId',a.entryId).eq('version',attempt.sourceVersion)).unique();
 if(!original) await ctx.db.insert('entryRevisions',{entryId:a.entryId,version:attempt.sourceVersion,timingsKey:e.timingsKey,sealed:!!e.sealed});
 await ctx.db.insert('entryRevisions',{entryId:a.entryId,version:a.version,timingsKey:a.outputKey,sealed:!!e.sealed,sha256:a.sha256});
 await ctx.db.patch(e._id,{timingsKey:a.outputKey,formatVersion:a.version});
 await ctx.db.delete(attempt._id);
 return {version:a.version,timingsKey:a.outputKey};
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
