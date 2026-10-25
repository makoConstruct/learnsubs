import { v } from 'convex/values';
import { userError } from './errors';
import { mutation, query, internalQuery, internalMutation, internalAction, type ActionCtx, type QueryCtx } from './_generated/server';
import type { Id } from './_generated/dataModel';
import { internal } from './_generated/api';
import { metadataValue } from './metadataModel';
import { ids, relatedIds, normalizeEntity, parseQid, entityProps, type Entity } from '../src/lib/library/wikidata';
import { metadataIn, trimMetadata, type WorkMetadata } from '../src/lib/library/metadata';

export const request = mutation({ args: { title: v.string(), language: v.optional(v.string()), locale: v.string() }, handler: async (ctx, a) => {
	const title = a.title.trim().replace(/\s+/g, ' ');
	if (!title || title.length > 200 || ![a.language, a.locale].every(l => l === undefined || /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(l))) throw userError('site.badLookup');
	const languages = a.language ? [a.language] : [], key = JSON.stringify([3, title, languages]);
	const old = await ctx.db.query('metadataLookups').withIndex('by_key', q => q.eq('key', key)).unique();
	if (old && old.expiresAt > Date.now() && old.status !== 'failed') return old._id;
	const pending = await ctx.db.query('metadataLookups').withIndex('by_status', q => q.eq('status', 'pending')).take(25);
	if (pending.length >= 25) throw userError('site.lookupBusy');
	const fields = { key, title, languages, searchMode: 'labels' as const, status: 'pending' as const, candidates: [], expiresAt: Date.now() + 300000 };
	const id = old?._id ?? await ctx.db.insert('metadataLookups', fields);
	if (old) await ctx.db.patch(id, { ...fields, error: undefined });
	await ctx.scheduler.runAfter(0, internal.metadata.resolve, { id });
	// A failed scheduled action must not strand a visible lookup indefinitely.
	await ctx.scheduler.runAfter(301000, internal.metadata.expire, { id });
	return id;
} });
async function lookupResult(ctx: QueryCtx, id: Id<'metadataLookups'>, language: string) {
	const lookup = await ctx.db.get(id);
	if (!lookup) return null;
	const hydrated = await Promise.all(lookup.candidates.map(async qid => {
		const entity = await ctx.db.query('metadataEntities').withIndex('by_qid', q => q.eq('qid', qid)).unique();
		if (!entity || entity.data.kind === 'unknown') return null;
		const work = await ctx.db.query('works').withIndex('by_wikidata', q => q.eq('wikidataId', qid)).first();
		// Whole titles and aliases: the picker ranks candidates by them.
		return { ...metadataIn(entity.data, language, true), ...(work ? { existingId: work._id } : {}) };
	}));
	const candidates = hydrated.filter(m => m !== null);
	return { status: lookup.status, candidates, ...(lookup.error ? { error: lookup.error } : {}) };
}
export const result = query({ args: { id: v.id('metadataLookups'), display: v.optional(v.string()) }, handler: (ctx, { id, display = 'en' }) => lookupResult(ctx, id, display.slice(0, 35)) });
/** Several lookups (a file's title in different languages) as one: pending until all finish, failed only if all fail. */
export const results = query({ args: { ids: v.array(v.id('metadataLookups')), display: v.optional(v.string()) }, handler: async (ctx, { ids, display = 'en' }) => {
	if (!ids.length || ids.length > 6) throw userError('site.titleCount');
	const all = (await Promise.all(ids.map(id => lookupResult(ctx, id, display.slice(0, 35))))).filter(r => r !== null);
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
class Expired extends Error {}
/** resolve checks a queued Wikidata request after 500 ms, then backs off to every 2 s. The broker runs one request a second. */
const pollDelay = (polls: number) => Math.min(2000, 500 * 1.5 ** polls);
/** The response to one cached Wikidata request: enqueued, then waited for by its (small) status until `deadline`, and
 * its payload read once it is done. A done row whose payload has gone is refreshed once. */
async function cached(ctx: ActionCtx, deadline: number, key: string, params: Record<string, string>, ttl: number) {
	const enqueue = async (stale: boolean) => {
		const id = await ctx.runMutation(internal.metadataBroker.enqueue, { key, params, ttl, ...(stale ? { stale } : {}) });
		if (!id) throw new Error('Metadata lookup is busy. Retry shortly or create unverified.');
		return id;
	};
	let id = await enqueue(false), refreshed = false;
	for (let polls = 0; ; polls++) {
		const record = await ctx.runQuery(internal.metadataBroker.poll, { id });
		if (record?.status === 'failed') throw new Error(record.error);
		if (record && 'data' in record) return record.data;
		if (record && 'stale' in record && !refreshed) { id = await enqueue(true); refreshed = true; continue; }
		if (!record || record.status === 'done') throw new Error('Metadata lookup failed.');
		if (Date.now() >= deadline) throw new Expired();
		await new Promise(resolve => setTimeout(resolve, Math.min(pollDelay(polls), deadline - Date.now())));
	}
}
/** Runs a lookup to the end in one action: its requests one after another, each response read once. A lookup still
 * waiting at its expiry fails as timed out; `expire` covers an action that dies first. */
export const resolve = internalAction({ args: { id: v.id('metadataLookups') }, handler: async (ctx, { id }) => {
	const lookup = await ctx.runQuery(internal.metadata.source, { id });
	if (!lookup || lookup.status !== 'pending') return;
	if (lookup.expiresAt <= Date.now()) { await ctx.runMutation(internal.metadata.expire, { id }); return; }
	// expiresAt is at most 300 s after the request, well inside an action's 600 s limit.
	const request = (key: string, params: Record<string, string>, ttl: number) => cached(ctx, lookup.expiresAt, key, params, ttl);
	try {
		const direct = parseQid(lookup.title), hits = new Set<string>();
		if (direct) hits.add(direct);
		else if (lookup.searchMode === 'labels') {
			// inlabel searches labels and aliases in every language unless @language is supplied.
			// Strip query delimiters so user input cannot introduce CirrusSearch operators.
			const text = lookup.title.replace(/["\\@]/g, ' ').trim();
			if (!text) throw new Error('Enter a searchable title.');
			const search = `inlabel:"${text}${lookup.languages.length ? `@${lookup.languages.join(',')}` : ''}"`;
			const data = await request(`labels:${search}`, { action: 'query', list: 'search', srsearch: search, srnamespace: '0', srlimit: '30', srprop: '' }, 86400000);
			for (const hit of data.query.search) if (parseQid(hit.title)) hits.add(hit.title);
		} else for (const language of lookup.languages) {
			const data = await request(`search:${language}:${lookup.title}`, { action: 'wbsearchentities', search: lookup.title, language, uselang: lookup.languages.at(-1)!, type: 'item', limit: '10' }, 86400000);
			for (const hit of data.search) if (parseQid(hit.id)) hits.add(hit.id);
		}
		const entities: Record<string, Entity> = {};
		// Each pass asks only for what normalizeEntity reads of it (entityProps). Passes run widest first, so an entity
		// already loaded has everything a later pass would fetch.
		async function hydrate(wanted: string[], props: string) {
			const missing = [...new Set(wanted)].filter(q => !entities[q]).sort();
			// Small batches keep multilingual cache documents below Convex's size limit.
			for (let start = 0; start < missing.length; start += 10) {
				const batch = missing.slice(start, start + 10).join('|');
				const data = await request(`entities:${props}:${batch}`, { action: 'wbgetentities', ids: batch, props }, 7 * 86400000);
				Object.assign(entities, data.entities);
			}
		}
		await hydrate([...hits], entityProps.work);
		// Resolve related labels and original-language codes, then the type ancestry only.
		await hydrate([...new Set([...hits].flatMap(q => relatedIds(entities[q])))].slice(0, 100), entityProps.related);
		let layer = [...hits].flatMap(q => ids(entities[q], 'P31'));
		const seen = new Set<string>();
		for (let depth = 0; depth < 6 && seen.size < 100; depth++) {
			layer = [...new Set(layer)].filter(q => !seen.has(q)).slice(0, 100 - seen.size);
			if (!layer.length) break;
			// The works' own types can be their genres too (anime, documentary): if the cap above left any out, load
			// them with labels here.
			await hydrate(layer, depth === 0 ? entityProps.related : entityProps.ancestry); layer.forEach(q => seen.add(q)); layer = layer.flatMap(q => ids(entities[q], 'P279'));
		}
		const candidates: WorkMetadata[] = [...hits].flatMap(q => { const data = normalizeEntity(q, entities, Date.now()); return data ? [data] : []; });
		await ctx.runMutation(internal.metadata.complete, { id, candidates });
	} catch (error) {
		if (error instanceof Expired) await ctx.runMutation(internal.metadata.expire, { id });
		else await ctx.runMutation(internal.metadata.complete, { id, error: error instanceof Error ? error.message : 'Metadata lookup failed.' });
	}
} });

/** Once, after names were first kept only in languages a viewer can have (trimMetadata): trims what was stored before,
 * a page per transaction. `npx convex run metadata:trimStored '{"table":"works"}'`, then with "metadataEntities". */
export const trimStored = internalMutation({ args: { table: v.union(v.literal('works'), v.literal('metadataEntities')), cursor: v.optional(v.string()) }, handler: async (ctx, { table, cursor }) => {
	const page = await ctx.db.query(table).paginate({ numItems: 50, cursor: cursor ?? null });
	for (const row of page.page) {
		const metadata = 'data' in row ? row.data : row.metadata;
		if (!metadata) continue;
		const trimmed = trimMetadata(metadata);
		if (JSON.stringify(trimmed) !== JSON.stringify(metadata)) await ctx.db.patch(row._id, 'data' in row ? { data: trimmed } : { metadata: trimmed });
	}
	if (!page.isDone) await ctx.scheduler.runAfter(0, internal.metadata.trimStored, { table, cursor: page.continueCursor });
} });
