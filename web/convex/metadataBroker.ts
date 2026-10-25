/** One deployment-wide upstream queue. Only internal code supplies Wikimedia parameters. */
import { v } from 'convex/values';
import { internalMutation, internalQuery, internalAction, type DatabaseWriter } from './_generated/server';
import { internal } from './_generated/api';
import { retryDelay, compactEntities } from '../src/lib/library/wikidata';
import type { Doc, Id } from './_generated/dataModel';

function providerError(code: string | number): string {
	if (code === 'maxlag') return 'Wikidata is temporarily busy catching up on updates. Please try again shortly.';
	if (code === 'ratelimited' || code === 429) return 'Wikidata is limiting requests. Please wait a little and try again.';
	if (code === 401 || code === 403) return 'Wikidata refused this lookup. Please try again later.';
	if (typeof code === 'number' && code >= 500) return 'Wikidata is temporarily unavailable. Please try again shortly.';
	return 'Wikidata could not complete this lookup. Please try again later.';
}

/** Deletes a payload, tolerating one already gone (say, the table cleared by hand) so callers never get stuck on it. */
async function dropPayload(db: DatabaseWriter, id: Id<'metadataPayloads'> | undefined) {
	if (!id) return;
	// Deleting a missing document throws, so check first. This runs only when a request is refreshed or swept.
	if (await db.get(id)) await db.delete(id);
}
/** Queues a request, or returns the queued or cached one. `stale` (from a caller that found a done row's payload
 * missing) refreshes a done row as if it had expired. */
export const enqueue = internalMutation({ args: { key: v.string(), params: v.record(v.string(), v.string()), ttl: v.number(), stale: v.optional(v.boolean()) }, handler: async (ctx, { stale, ...a }) => {
	const old = await ctx.db.query('metadataRequests').withIndex('by_key', q => q.eq('key', a.key)).unique();
	// A done row without a payload predates metadataPayloads: refresh it like an expired one.
	const cached = old && old.expiresAt > Date.now() && (old.status === 'failed' || old.payloadId && !stale);
	if (old && (old.status === 'pending' || old.status === 'running' || cached)) return old._id;
	const pending = await ctx.db.query('metadataRequests').withIndex('by_status', q => q.eq('status', 'pending')).take(25);
	const running = await ctx.db.query('metadataRequests').withIndex('by_status', q => q.eq('status', 'running')).take(1);
	if (pending.length + running.length >= 25) return null;
	const fields = { ...a, status: 'pending' as const, attempts: 0, expiresAt: Date.now() + 300_000 };
	const id = old?._id ?? await ctx.db.insert('metadataRequests', fields);
	await dropPayload(ctx.db, old?.payloadId);
	if (old) await ctx.db.patch(id, { ...fields, payloadId: undefined, data: undefined, error: undefined });
	await ctx.scheduler.runAfter(0, internal.metadataBroker.pump, {});
	return id;
} });
type Poll = Pick<Doc<'metadataRequests'>, 'status' | 'attempts' | 'error'> & { data?: Doc<'metadataPayloads'>['data']; stale?: true };
/** A request's status, and its response once done: the payload is read only then, so a waiting caller reads it once.
 * A done row whose payload is missing reads as `stale`. */
export const poll = internalQuery({ args: { id: v.id('metadataRequests') }, handler: async (ctx, a): Promise<Poll | null> => {
	const request = await ctx.db.get(a.id);
	if (!request) return null;
	const status = { status: request.status, attempts: request.attempts, ...(request.error ? { error: request.error } : {}) };
	const payload = request.status === 'done' && request.payloadId ? await ctx.db.get(request.payloadId) : null;
	return { ...status, ...(payload ? { data: payload.data } : request.status === 'done' ? { stale: true as const } : {}) };
} });
export const claim = internalMutation({ args: {}, handler: async (ctx): Promise<{ request: Doc<'metadataRequests'>; token: number } | null> => {
	const now = Date.now();
	let state = await ctx.db.query('metadataBroker').unique();
	if (!state) { const id = await ctx.db.insert('metadataBroker', { nextAt: 0, leaseUntil: 0, token: 0 }); state = (await ctx.db.get(id))!; }
	if (state.active && state.leaseUntil > now) return null;
	if (state.active) {
		const lost = await ctx.db.get(state.active);
		if (lost?.status === 'running') await ctx.db.patch(lost._id, { status: lost.attempts >= 3 ? 'failed' : 'pending', error: 'Lookup timed out. Try again.', expiresAt: now + 15000 });
		await ctx.db.patch(state._id, { active: undefined, leaseUntil: 0 });
	}
	if (state.nextAt > now) { await ctx.scheduler.runAt(state.nextAt, internal.metadataBroker.pump, {}); return null; }
	const request = await ctx.db.query('metadataRequests').withIndex('by_status', q => q.eq('status', 'pending')).first();
	if (!request) return null;
	const token = state.token + 1;
	await ctx.db.patch(state._id, { active: request._id, token, leaseUntil: now + 30_000, nextAt: now + 1000 });
	await ctx.db.patch(request._id, { status: 'running', attempts: request.attempts + 1 });
	await ctx.scheduler.runAfter(31_000, internal.metadataBroker.pump, {});
	return { request, token };
} });
export const finish = internalMutation({ args: { id: v.id('metadataRequests'), token: v.number(), data: v.optional(v.any()), error: v.optional(v.string()), retryMs: v.optional(v.number()) }, handler: async (ctx, a) => {
	const state = await ctx.db.query('metadataBroker').unique(), request = await ctx.db.get(a.id);
	if (!state || state.active !== a.id || state.token !== a.token || !request) return;
	const now = Date.now(), retry = !!a.error && a.retryMs !== undefined && request.attempts < 3;
	const nextAt = Math.max(state.nextAt, now + (a.retryMs ?? 0));
	const hits = a.data?.query?.search ?? a.data?.search;
	const empty = Array.isArray(hits) && !hits.length;
	await dropPayload(ctx.db, request.payloadId);
	const payloadId = a.error ? undefined : await ctx.db.insert('metadataPayloads', { data: a.data ?? null });
	await ctx.db.patch(request._id, { status: a.error ? retry ? 'pending' : 'failed' : 'done', payloadId, error: a.error,
		expiresAt: now + (a.error ? 15000 : empty ? 900000 : request.ttl) });
	await ctx.db.patch(state._id, { active: undefined, leaseUntil: 0, nextAt });
	await ctx.scheduler.runAt(nextAt, internal.metadataBroker.pump, {});
	console.info('wikidata.request', { status: a.error ? retry ? 'retry' : 'failed' : 'done', attempts: request.attempts });
} });
export const pump = internalAction({ args: {}, handler: async (ctx) => {
	const claimed = await ctx.runMutation(internal.metadataBroker.claim, {});
	if (!claimed) return;
	const { request, token } = claimed;
	try {
		// These lookups serve a waiting user. Reserve maxlag for non-interactive batch work.
		const params = new URLSearchParams({ ...request.params, format: 'json' });
		const response = await fetch(`https://www.wikidata.org/w/api.php?${params}`, { headers: {
			'User-Agent': 'Learnsubs/1.0 (https://learnsubs.dreamshrine.org; media metadata lookup)', Accept: 'application/json'
		}, signal: AbortSignal.timeout(10_000) });
		if (!response.ok) {
			console.warn('wikidata.upstream', { status: response.status });
			const retryMs = response.status === 429 || response.status >= 500 ? retryDelay(response.headers.get('Retry-After'), request.attempts) : undefined;
			await ctx.runMutation(internal.metadataBroker.finish, { id: request._id, token, error: providerError(response.status), ...(retryMs !== undefined ? { retryMs } : {}) }); return;
		}
		const data = await response.json();
		if (data.error) {
			console.warn('wikidata.upstream', { code: String(data.error.code ?? 'API error') });
			await ctx.runMutation(internal.metadataBroker.finish, { id: request._id, token, error: providerError(data.error.code), ...(['maxlag', 'ratelimited'].includes(data.error.code) ? { retryMs: retryDelay(response.headers.get('Retry-After'), request.attempts) } : {}) }); return;
		}
		const valid = request.params.action === 'query' ? Array.isArray(data.query?.search) : request.params.action === 'wbsearchentities' ? Array.isArray(data.search) : data.entities && typeof data.entities === 'object';
		if (!valid) throw new Error('Malformed Wikidata response');
		if (data.entities) data.entities = compactEntities(data.entities, request.params.props);
		await ctx.runMutation(internal.metadataBroker.finish, { id: request._id, token, data });
	} catch {
		await ctx.runMutation(internal.metadataBroker.finish, { id: request._id, token, error: 'Wikidata could not be reached. Try again.', retryMs: retryDelay(null, request.attempts) });
	}
} });

// A lookup lasts a day at most (metadata.ts complete): an entity found this long ago no lookup offers any more.
const ENTITY_LIFETIME = 3 * 86400000;
/** Deletes rows a day past expiry (a request with its payload), and entities no lookup can offer, 100 per table per
 * transaction, rescheduling itself until none are left. */
export const sweep = internalMutation({ args: {}, handler: async (ctx) => {
	const entities = await ctx.db.query('metadataEntities').withIndex('by_fetched', q => q.lt('data.fetchedAt', Date.now() - ENTITY_LIFETIME)).take(100);
	for (const entity of entities) await ctx.db.delete(entity._id);
	let more = entities.length === 100;
	for (const table of ['metadataRequests', 'metadataLookups'] as const) {
		const rows = await ctx.db.query(table).withIndex('by_expiry', q => q.lt('expiresAt', Date.now() - 86400000)).take(100);
		for (const row of rows) {
			if ('payloadId' in row) await dropPayload(ctx.db, row.payloadId);
			await ctx.db.delete(row._id);
		}
		more ||= rows.length === 100;
	}
	if (more) await ctx.scheduler.runAfter(0, internal.metadataBroker.sweep, {});
} });
