import { ConvexError, v } from 'convex/values';
import { mutation, query, internalQuery, internalMutation, internalAction, type ActionCtx, type QueryCtx } from './_generated/server';
import type { Id } from './_generated/dataModel';
import { internal } from './_generated/api';
import { metadataValue } from './metadataModel';
import { ids, relatedIds, normalizeEntity, parseQid, type Entity } from '../src/lib/library/wikidata';
import type { WorkMetadata } from '../src/lib/library/metadata';

export const request = mutation({ args: { title: v.string(), language: v.optional(v.string()), locale: v.string() }, handler: async (ctx, a) => {
	const title = a.title.trim().replace(/\s+/g, ' ');
	if (!title || title.length > 200 || ![a.language, a.locale].every(l => l === undefined || /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(l))) throw new ConvexError('Enter a title and valid search language code.');
	const languages = a.language ? [a.language] : [], key = JSON.stringify([3, title, languages]);
	const old = await ctx.db.query('metadataLookups').withIndex('by_key', q => q.eq('key', key)).unique();
	if (old && old.expiresAt > Date.now() && old.status !== 'failed') return old._id;
	const pending = await ctx.db.query('metadataLookups').withIndex('by_status', q => q.eq('status', 'pending')).take(25);
	if (pending.length >= 25) throw new ConvexError('Metadata lookup is busy. Retry shortly or create unverified.');
	const fields = { key, title, languages, searchMode: 'labels' as const, status: 'pending' as const, candidates: [], expiresAt: Date.now() + 300000 };
	const id = old?._id ?? await ctx.db.insert('metadataLookups', fields);
	if (old) await ctx.db.patch(id, { ...fields, error: undefined });
	await ctx.scheduler.runAfter(0, internal.metadata.resolve, { id });
	// A failed scheduled action must not strand a visible lookup indefinitely.
	await ctx.scheduler.runAfter(301000, internal.metadata.expire, { id });
	return id;
} });
async function lookupResult(ctx: QueryCtx, id: Id<'metadataLookups'>) {
	const lookup = await ctx.db.get(id);
	if (!lookup) return null;
	const hydrated = await Promise.all(lookup.candidates.map(async qid => {
		const entity = await ctx.db.query('metadataEntities').withIndex('by_qid', q => q.eq('qid', qid)).unique();
		if (!entity || entity.data.kind === 'unknown') return null;
		const work = await ctx.db.query('works').withIndex('by_wikidata', q => q.eq('wikidataId', qid)).first();
		return { ...entity.data, ...(work ? { existingId: work._id } : {}) };
	}));
	const candidates = hydrated.filter(m => m !== null);
	return { status: lookup.status, candidates, ...(lookup.error ? { error: lookup.error } : {}) };
}
export const result = query({ args: { id: v.id('metadataLookups') }, handler: (ctx, { id }) => lookupResult(ctx, id) });
/** Several lookups (a file's title in different languages) as one: pending until all finish, failed only if all fail. */
export const results = query({ args: { ids: v.array(v.id('metadataLookups')) }, handler: async (ctx, { ids }) => {
	if (!ids.length || ids.length > 6) throw new ConvexError('Search between one and six titles.');
	const all = (await Promise.all(ids.map(id => lookupResult(ctx, id)))).filter(r => r !== null);
	if (!all.length) return null;
	const candidates = [...new Map(all.flatMap(r => r.candidates).map(c => [c.qid, c])).values()];
	const failed = all.filter(r => r.status === 'failed');
	const status = all.some(r => r.status === 'pending') ? 'pending' as const : failed.length === all.length ? 'failed' as const : 'done' as const;
	return { status, candidates, ...(status === 'failed' && failed[0].error ? { error: failed[0].error } : {}) };
} });
export const source = internalQuery({ args: { id: v.id('metadataLookups') }, handler: (ctx, a) => ctx.db.get(a.id) });
export const expire = internalMutation({ args: { id: v.id('metadataLookups') }, handler: async (ctx, { id }) => {
	const lookup = await ctx.db.get(id);
	if (lookup?.status === 'pending' && lookup.expiresAt <= Date.now()) await ctx.db.patch(id, { status: 'failed', error: 'Lookup timed out. Retry or create unverified.' });
} });
export const complete = internalMutation({ args: { id: v.id('metadataLookups'), candidates: v.optional(v.array(metadataValue)), error: v.optional(v.string()) }, handler: async (ctx, a) => {
	const lookup = await ctx.db.get(a.id);
	if (!lookup || lookup.status !== 'pending') return;
	for (const data of a.candidates ?? []) {
		if (!data.qid) continue;
		const old = await ctx.db.query('metadataEntities').withIndex('by_qid', q => q.eq('qid', data.qid!)).unique();
		if (old) await ctx.db.patch(old._id, { data }); else await ctx.db.insert('metadataEntities', { qid: data.qid, data });
	}
	await ctx.db.patch(a.id, { status: a.error ? 'failed' : 'done', candidates: (a.candidates ?? []).flatMap(m => m.qid ? [m.qid] : []), ...(a.error ? { error: a.error } : {}), expiresAt: Date.now() + (a.error ? 15000 : a.candidates?.length ? 86400000 : 900000) });
	console.info('wikidata.lookup', { status: a.error ? 'failed' : 'done', candidates: a.candidates?.length ?? 0, elapsedMs: Date.now() - lookup._creationTime });
} });
class Pending extends Error {}
async function cached(ctx: ActionCtx, key: string, params: Record<string, string>, ttl: number) {
	const id = await ctx.runMutation(internal.metadataBroker.enqueue, { key, params, ttl });
	if (!id) throw new Error('Metadata lookup is busy. Retry shortly or create unverified.');
	const record = await ctx.runQuery(internal.metadataBroker.read, { id });
	if (record?.status === 'failed') throw new Error(record.error);
	if (record?.status !== 'done') throw new Pending();
	return record.data;
}
export const resolve = internalAction({ args: { id: v.id('metadataLookups') }, handler: async (ctx, { id }) => {
	const lookup = await ctx.runQuery(internal.metadata.source, { id });
	if (!lookup || lookup.status !== 'pending') return;
	if (lookup.expiresAt <= Date.now()) { await ctx.runMutation(internal.metadata.expire, { id }); return; }
	try {
		const direct = parseQid(lookup.title), hits = new Set<string>();
		if (direct) hits.add(direct);
		else if (lookup.searchMode === 'labels') {
			// inlabel searches labels and aliases in every language unless @language is supplied.
			// Strip query delimiters so user input cannot introduce CirrusSearch operators.
			const text = lookup.title.replace(/["\\@]/g, ' ').trim();
			if (!text) throw new Error('Enter a searchable title.');
			const search = `inlabel:"${text}${lookup.languages.length ? `@${lookup.languages.join(',')}` : ''}"`;
			const data = await cached(ctx, `labels:${search}`, { action: 'query', list: 'search', srsearch: search, srnamespace: '0', srlimit: '30', srprop: '' }, 86400000);
			for (const hit of data.query.search) if (parseQid(hit.title)) hits.add(hit.title);
		} else for (const language of lookup.languages) {
			const data = await cached(ctx, `search:${language}:${lookup.title}`, { action: 'wbsearchentities', search: lookup.title, language, uselang: lookup.languages.at(-1)!, type: 'item', limit: '10' }, 86400000);
			for (const hit of data.search) if (parseQid(hit.id)) hits.add(hit.id);
		}
		const entities: Record<string, Entity> = {};
		async function hydrate(wanted: string[]) {
			const missing = [...new Set(wanted)].filter(q => !entities[q]).sort();
			// Small batches keep multilingual cache documents below Convex's size limit.
			for (let start = 0; start < missing.length; start += 10) {
				const batch = missing.slice(start, start + 10).join('|');
				const data = await cached(ctx, `entities:${batch}`, { action: 'wbgetentities', ids: batch, props: 'labels|aliases|descriptions|claims' }, 7 * 86400000);
				Object.assign(entities, data.entities);
			}
		}
		await hydrate([...hits]);
		// Resolve related labels and original-language codes, then the type ancestry only.
		await hydrate([...hits].flatMap(q => relatedIds(entities[q])).slice(0, 100));
		let layer = [...hits].flatMap(q => ids(entities[q], 'P31'));
		const seen = new Set<string>();
		for (let depth = 0; depth < 6 && seen.size < 100; depth++) {
			layer = [...new Set(layer)].filter(q => !seen.has(q)).slice(0, 100 - seen.size);
			if (!layer.length) break;
			await hydrate(layer); layer.forEach(q => seen.add(q)); layer = layer.flatMap(q => ids(entities[q], 'P279'));
		}
		const candidates: WorkMetadata[] = [...hits].flatMap(q => { const data = normalizeEntity(q, entities, Date.now()); return data ? [data] : []; });
		await ctx.runMutation(internal.metadata.complete, { id, candidates });
	} catch (error) {
		if (error instanceof Pending) await ctx.scheduler.runAfter(1500, internal.metadata.resolve, { id });
		else await ctx.runMutation(internal.metadata.complete, { id, error: error instanceof Error ? error.message : 'Metadata lookup failed.' });
	}
} });
