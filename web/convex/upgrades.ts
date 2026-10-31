/** Deployment/admin-only: opening the archive to check it, and a pause on starting jobs. No public function exposes
 * original file keys. */
import { internalAction, internalMutation, internalQuery, type DatabaseReader } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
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
