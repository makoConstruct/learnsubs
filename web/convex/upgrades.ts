/** Deployment/admin-only: opening the archive to check it, a pause on starting jobs, and the archive's move to format 5.
 * No public function exposes original file keys. */
import { internalAction, internalMutation, internalQuery, type DatabaseReader } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from './_generated/dataModel';
import { unwrapKey } from '../src/lib/media/key-envelope';
import { r2 } from './r2';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';

const NO_KEY='Missing retained original file key.';
async function retainedKey(db: DatabaseReader, entryId: Id<'entries'>) {
 return await db.query('entryKeys').withIndex('by_entry', q => q.eq('entryId', entryId)).unique()
  ?? await db.query('entryMedia').withIndex('by_entry', q => q.eq('entryId', entryId)).unique();
}
export const inventory = internalQuery({
 args: { cursor: v.optional(v.string()) },
 handler: async (ctx, { cursor }) => {
  const page = await ctx.db.query('entries').paginate({numItems:100,cursor:cursor ?? null});
  return { entries: await Promise.all(page.page.map(async e => ({id:e._id,no:e.no,
   layers:!!await ctx.db.query('sources').withIndex('by_entry',q=>q.eq('entryId',e._id)).first(),
   retainedKey:!!await retainedKey(ctx.db,e._id)}))), cursor:page.isDone ? null : page.continueCursor };
 }
});
export const deleteObjects=internalAction({args:{keys:v.array(v.string())},handler:async(ctx,{keys})=>{
 for(const key of keys) await r2.deleteObject(ctx,key);
}});
const secret=()=>{
 if(!/^[a-f0-9]{64}$/.test(process.env.LIBRARY_KEY_SECRET ?? '')) throw new Error('Library key secret is not configured.');
 return process.env.LIBRARY_KEY_SECRET!;
};
export const layerObjects = internalQuery({args:{entryId:v.id('entries')},handler:async(ctx,{entryId})=>{
 const sources=await ctx.db.query('sources').withIndex('by_entry',q=>q.eq('entryId',entryId)).collect();
 return {protectedKey:await retainedKey(ctx.db,entryId),sources:await Promise.all(sources.map(async s=>({source:s.object,
  translations:(await ctx.db.query('translations').withIndex('by_source',q=>q.eq('sourceId',s._id)).collect()).filter(x=>x.current).map(x=>x.object)})))};
}});
/** The layers viewers read, signed, and the key that opens them. */
export const layers = internalAction({args:{entryId:v.id('entries')},handler:async(ctx,a):Promise<{key:string;sources:{source:string;translations:string[]}[]}>=>{
 const {protectedKey,sources}=await ctx.runQuery(internal.upgrades.layerObjects,{entryId:a.entryId});
 if(!protectedKey) throw new Error(NO_KEY);
 return {key:await unwrapKey(protectedKey.wrappedKey,secret(),protectedKey.context),sources:await Promise.all(sources.map(async s=>({source:await r2.getUrl(s.source),
  translations:await Promise.all(s.translations.map(k=>r2.getUrl(k)))})))};
}});
export const beginRelease=internalMutation({args:{version:v.number(),owner:v.string()},handler:async(ctx,a)=>{
 if(a.version!==LAYERS_VERSION) throw new Error('Unsupported target learnsub version.');
 if(!a.owner.trim()) throw new Error('Release owner is required.');
 const lock=await ctx.db.query('releaseLocks').first();
 if(lock){if(lock.owner!==a.owner || lock.version!==a.version) throw new Error('A release is owned by another deployment.');}
 else await ctx.db.insert('releaseLocks',a);
}});
export const releaseStatus=internalQuery({args:{},handler:async(ctx)=>{
 const active=await Promise.all(['queued','running'].map(status=>ctx.db.query('jobs').withIndex('by_status',q=>q.eq('status',status as Doc<'jobs'>['status'])).collect()));
 return {lock:await ctx.db.query('releaseLocks').first(),activeJobs:active.flat().map(j=>({id:j._id,status:j.status})),active:active.flat().length};
}});
export const endRelease=internalMutation({args:{owner:v.string()},handler:async(ctx,{owner})=>{
 const lock=await ctx.db.query('releaseLocks').first();
 if(!lock) return;
 if(lock.owner!==owner) throw new Error('The release belongs to another deployment.');
 await ctx.db.delete(lock._id);
}});

// The cutover to format 5 (scripts/library-format5.ts, which a release runs). A layer is immutable, so its format 5 form
// is a new object beside it, `<name>.5.lse` for `<name>.lse`, and a row is pointed at that only after the stored bytes
// have been read back and checked. The name is the record of it: a row at a `.5.lse` object has been rewritten, and its
// format 4 object is the same name without `.5`. That is deleted only after a release has opened every entry and its
// new site is live.
const REWRITTEN='.5.lse';
const successor=(object:string)=>{
 if(!object.endsWith('.lse')) throw new ConvexError('One of its layers is stored under a name the rewrite can make no new name from.');
 return `${object.slice(0,-'.lse'.length)}${REWRITTEN}`;
};
const predecessor=(object:string)=>`${object.slice(0,-REWRITTEN.length)}.lse`;
/** Every layer row of an entry, current or not: its sources, then their translations, each in the order it was made. */
async function layerRows(db:DatabaseReader,entryId:Id<'entries'>){
 const sources=await db.query('sources').withIndex('by_entry',q=>q.eq('entryId',entryId)).collect();
 const translations=await db.query('translations').withIndex('by_entry',q=>q.eq('entryId',entryId)).collect();
 return [...sources.map(s=>({table:'sources' as const,id:s._id,kind:s.kind,object:s.object})),
  ...translations.map(t=>({table:'translations' as const,id:t._id,kind:t.kind,object:t.object}))];
}
export const format5Entries=internalQuery({args:{cursor:v.optional(v.string())},handler:async(ctx,{cursor})=>{
 const page=await ctx.db.query('entries').paginate({numItems:100,cursor:cursor ?? null});
 return {entries:page.page.map(e=>({id:e._id,no:e.no})),cursor:page.isDone ? null : page.continueCursor};
}});
export const format5Rows=internalQuery({args:{entryId:v.id('entries')},handler:async(ctx,{entryId})=>{
 const all=await layerRows(ctx.db,entryId),named=new Set(all.map(r=>r.object));
 const rows=all.filter(r=>!r.object.endsWith(REWRITTEN)).map(r=>({...r,next:successor(r.object)}));
 // Nothing is ever stored over an object a layer names.
 if(rows.some(r=>named.has(r.next))) throw new ConvexError('One of its layers already names the object another would be rewritten to.');
 return {protectedKey:rows.length ? await retainedKey(ctx.db,entryId) : null,rows};
}});
type Format5Row={table:'sources'|'translations';id:string;kind:string;object:string;next:string;get:string;put:string;check:string};
/** The layers of an entry still to rewrite, each with where its format 5 form goes (`next`) and signed URLs to read it
 * (`get`), to store the new one (`put`) and to read that back (`check`); and the key that opens them. Rows already at a
 * format 5 object are left out, and with none left no key is opened. */
export const format5Layers=internalAction({args:{entryId:v.id('entries')},handler:async(ctx,{entryId}):Promise<{key:string|null;rows:Format5Row[]}>=>{
 const {protectedKey,rows}=await ctx.runQuery(internal.upgrades.format5Rows,{entryId});
 if(!rows.length) return {key:null,rows:[]};
 if(!protectedKey) throw new ConvexError('It has no retained key.');
 return {key:await unwrapKey(protectedKey.wrappedKey,secret(),protectedKey.context),rows:await Promise.all(rows.map(async r=>({...r,
  get:await r2.getUrl(r.object),put:(await r2.generateUploadUrl(r.next)).url,check:await r2.getUrl(r.next)})))};
}});
const repointed=v.union(v.object({table:v.literal('sources'),id:v.id('sources'),object:v.string()}),
 v.object({table:v.literal('translations'),id:v.id('translations'),object:v.string()}));
/** Points an entry's rows at their format 5 objects, all in one transaction: every row of the entry is at one afterwards,
 * or nothing changes. It refuses a row that no longer names the object its format 5 one was made from, and anything at
 * all unless the pause on starting jobs is held and no job is queued or running: a job reads the layers of the entry it
 * adds to, and publishes into them. Doing it again changes nothing. */
export const format5Repoint=internalMutation({args:{rows:v.array(repointed)},handler:async(ctx,{rows})=>{
 if(!rows.length) return;
 if(!await ctx.db.query('releaseLocks').first()) throw new ConvexError('The pause on starting jobs is not held.');
 for(const status of ['queued','running'] as const)
  if(await ctx.db.query('jobs').withIndex('by_status',q=>q.eq('status',status)).first()) throw new ConvexError('A job is queued or running.');
 const CHANGED='One of its layers changed since it was read.';
 let entryId:Id<'entries'>|undefined;
 for(const r of rows){
  const row=await ctx.db.get(r.id);
  if(!row) throw new ConvexError(CHANGED);
  if((entryId ??= row.entryId)!==row.entryId) throw new ConvexError('The layers of one entry are repointed at a time.');
  // A row at a format 5 object stays there: only its own name is taken for it, which changes nothing.
  if(!r.object.endsWith(REWRITTEN) || (row.object!==r.object && (row.object.endsWith(REWRITTEN) || !row.object.endsWith('.lse') || successor(row.object)!==r.object))) throw new ConvexError(CHANGED);
 }
 const given=new Set<string>(rows.map(r=>r.id));
 if((await layerRows(ctx.db,entryId!)).some(r=>!given.has(r.id) && !r.object.endsWith(REWRITTEN))) throw new ConvexError('Not every layer of the entry was rewritten.');
 for(const r of rows) await ctx.db.patch(r.id,{object:r.object});
}});
export const format5Old=internalQuery({args:{cursor:v.optional(v.string())},handler:async(ctx,{cursor})=>{
 const page=await ctx.db.query('entries').paginate({numItems:100,cursor:cursor ?? null});
 const old=new Set<string>();
 for(const e of page.page){
  const objects=(await layerRows(ctx.db,e._id)).map(r=>r.object),named=new Set(objects);
  // Not one a row of the entry still names (each entry's objects are its own: jobs.ts OUTPUT_KEYS).
  for(const object of objects) if(object.endsWith(REWRITTEN) && !named.has(predecessor(object))) old.add(predecessor(object));
 }
 return {old:[...old],cursor:page.isDone ? null : page.continueCursor};
}});
/** Deletes the format 4 object of each row that is at its format 5 one, a page of entries at a time, and says which. Run
 * only after a release has opened every entry, as its last step (release.ts `prune`). An object already gone is deleted
 * again, harmlessly. */
export const format5Cleanup=internalAction({args:{cursor:v.optional(v.string())},handler:async(ctx,{cursor}):Promise<{deleted:string[];cursor:string|null}>=>{
 const page=await ctx.runQuery(internal.upgrades.format5Old,cursor ? {cursor} : {});
 for(const key of page.old) await r2.deleteObject(ctx,key);
 return {deleted:page.old,cursor:page.cursor};
}});
/** Gives each job from before jobs said their kind the one the site read from its other fields until then (economy.ts
 * kindOf throws without one), and drops the fields only that reading used. A job added subtitles to a source if it
 * didn't say `generateGloss`: only a gloss, and a new job, ever did. */
export const labelJobs=internalMutation({args:{cursor:v.optional(v.string())},handler:async(ctx,{cursor})=>{
 const page=await ctx.db.query('jobs').paginate({numItems:100,cursor:cursor ?? null});
 let labelled=0;
 for(const job of page.page){
  if(job.kind!==undefined) continue;
  const kind=job.sourceId!==undefined ? (job.generateGloss ? 'gloss' : 'subtitles') : job.baseEntry!==undefined ? 'gloss'
   : job.anchorOffsetSeconds!==undefined ? 'source' : 'entry';
  await ctx.db.patch(job._id,{kind,generateGloss:undefined,baseEntry:undefined,baseKey:undefined});
  labelled++;
 }
 return {labelled,cursor:page.isDone ? null : page.continueCursor};
}});
