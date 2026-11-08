import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
const modules = { './_generated/server.js': () => import('./_generated/server'), './metadata.ts': () => import('./metadata'), './metadataBroker.ts': () => import('./metadataBroker') };
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
type Test = ReturnType<typeof convexTest>;
/** Advances fake time in resolve's poll steps until the lookup leaves pending. resolve sleeps on these timers while it
 * waits, so awaiting in-progress functions without advancing them would never return. */
async function settle(t: Test, id: Id<'metadataLookups'>, steps = 200) {
	for (let i = 0; i < steps; i++) {
		await vi.advanceTimersByTimeAsync(500);
		// In Japanese: the fixtures name things in English (the first label, always kept) and Japanese.
		const result = await t.query(api.metadata.result, { id, display: 'ja' });
		if (result && result.status !== 'pending') { await t.finishInProgressScheduledFunctions(); return result; }
	}
	throw new Error('The lookup did not settle');
}
/** Counts the documents functions read, per table, by wrapping convex-test's syscalls (its ids end in the table name). */
function countReads() {
	const real = (globalThis as unknown as { Convex: Record<string, (op: string, args: string) => Promise<string>> }).Convex;
	// gets: reads by id. A request row is read by id only by poll (once per status check) and finish (once per response).
	const reads: Record<string, number> = {}, bytes: Record<string, number> = {}, gets: Record<string, number> = {};
	const note = (doc: { _id?: string } | null, size: number, byId = false) => {
		const table = /[A-Za-z_]+$/.exec(doc?._id ?? '')?.[0];
		if (table) { reads[table] = (reads[table] ?? 0) + 1; bytes[table] = (bytes[table] ?? 0) + size; if (byId) gets[table] = (gets[table] ?? 0) + 1; }
	};
	vi.stubGlobal('Convex', {
		get syscall() { return real.syscall; }, get jsSyscall() { return real.jsSyscall; },
		get asyncSyscall() {
			const call = real.asyncSyscall;
			return async (op: string, args: string) => {
				const result = await call(op, args);
				if (op === '1.0/get') note(JSON.parse(result), result.length, true);
				if (op === '1.0/queryStreamNext') { const { value } = JSON.parse(result); note(value, JSON.stringify(value ?? null).length); }
				return result;
			};
		}
	});
	return { reads, bytes, gets };
}

it('coalesces requests, serializes upstream work and reuses successful caches', async () => {
	const t = convexTest(schema, modules);
	const args = { key: 'search:ja:film', params: { action: 'wbsearchentities', search: 'film', language: 'ja', limit: '10', type: 'item' }, ttl: 86400000 };
	const one = await t.mutation(internal.metadataBroker.enqueue, args);
	expect(await t.mutation(internal.metadataBroker.enqueue, args)).toBe(one);
	const two = await t.mutation(internal.metadataBroker.enqueue, { ...args, key: 'search:fr:film' });
	const first = await t.mutation(internal.metadataBroker.claim, {});
	expect(first?.request._id).toBe(one);
	expect(await t.mutation(internal.metadataBroker.claim, {})).toBeNull();
	await t.mutation(internal.metadataBroker.finish, { id: one!, token: first!.token, data: { search: [{ id: 'Q1' }] } });
	expect(await t.mutation(internal.metadataBroker.claim, {})).toBeNull();
	vi.setSystemTime(Date.now() + 1001);
	expect((await t.mutation(internal.metadataBroker.claim, {}))?.request._id).toBe(two);
	expect(await t.mutation(internal.metadataBroker.enqueue, args)).toBe(one);
	expect((await t.query(internal.metadataBroker.poll, { id: one! }))?.data).toEqual({ search: [{ id: 'Q1' }] });
});
it('shares Retry-After cooldown and never caches errors as empty searches', async () => {
	const t = convexTest(schema, modules);
	const id = await t.mutation(internal.metadataBroker.enqueue, { key: 'test', params: { action: 'wbsearchentities' }, ttl: 10000 });
	const first = await t.mutation(internal.metadataBroker.claim, {});
	await t.mutation(internal.metadataBroker.finish, { id: id!, token: first!.token, error: 'Rate limited', retryMs: 60000 });
	expect((await t.query(internal.metadataBroker.poll, { id: id! }))?.status).toBe('pending');
	vi.setSystemTime(Date.now() + 59000);
	expect(await t.mutation(internal.metadataBroker.claim, {})).toBeNull();
	vi.setSystemTime(Date.now() + 1001);
	const next = await t.mutation(internal.metadataBroker.claim, {});
	expect(next?.request._id).toBe(id);
	await t.mutation(internal.metadataBroker.finish, { id: id!, token: next!.token, error: 'Forbidden' });
	expect(await t.query(internal.metadataBroker.poll, { id: id! })).toMatchObject({ status: 'failed', error: 'Forbidden' });
});
it('bounds pending work and recovers a lost worker without accepting its late result', async () => {
	const t = convexTest(schema, modules);
	for (let i = 0; i < 25; i++) await t.mutation(internal.metadataBroker.enqueue, { key: `q${i}`, params: { action: 'wbgetentities' }, ttl: 10000 });
	expect(await t.mutation(internal.metadataBroker.enqueue, { key: 'overflow', params: { action: 'wbgetentities' }, ttl: 10000 })).toBeNull();
	const first = await t.mutation(internal.metadataBroker.claim, {});
	vi.setSystemTime(Date.now() + 31000);
	const next = await t.mutation(internal.metadataBroker.claim, {});
	expect(next).not.toBeNull();
	await t.mutation(internal.metadataBroker.finish, { id: first!.request._id, token: first!.token, data: { stale: true } });
	expect((await t.query(internal.metadataBroker.poll, { id: first!.request._id }))?.data).toBeUndefined();
});
it('a request whose worker was lost is marked timed out with a code the picker translates, and tried again', async () => {
	const t = convexTest(schema, modules);
	const id = await t.mutation(internal.metadataBroker.enqueue, { key: 'lost', params: { action: 'wbgetentities' }, ttl: 10000 });
	await t.mutation(internal.metadataBroker.claim, {});
	vi.setSystemTime(Date.now() + 31000);
	await t.mutation(internal.metadataBroker.claim, {});
	expect(await t.run(ctx => ctx.db.get(id!))).toMatchObject({ status: 'running', attempts: 2, error: 'metadata.timeoutRetry' });
});
it('rejects invalid lookup languages and exposes queued state without creating works', async () => {
	const t = convexTest(schema, modules);
	await expect(t.mutation(api.metadata.request, { title: 'Film', language: 'bad|language', locale: 'en' })).rejects.toThrow();
	const id = await t.mutation(api.metadata.request, { title: 'Film', language: 'ja', locale: 'en' });
	expect(await t.query(api.metadata.result, { id })).toMatchObject({ status: 'pending', candidates: [] });
	expect(await t.run(ctx => ctx.db.query('works').collect())).toHaveLength(0);
});
it('merges several lookups: pending until all finish, deduplicated, failed only when all fail', async () => {
	const t = convexTest(schema, modules);
	const entity = (qid: string) => ({ qid, kind: 'movie' as const, titles: [{ language: 'en', text: qid }], aliases: [], descriptions: [], years: [], genres: [], countries: [], creators: [], runtimes: [], fetchedAt: 1 });
	const [a, b] = await Promise.all(['First', 'Second'].map(title => t.mutation(api.metadata.request, { title, locale: 'en' })));
	await t.run(async ctx => { for (const qid of ['Q1', 'Q2']) await ctx.db.insert('metadataEntities', { qid, data: entity(qid) }); });
	await t.run(ctx => ctx.db.patch(a, { status: 'done', candidates: ['Q1', 'Q2'] }));
	expect(await t.query(api.metadata.results, { ids: [a, b] })).toMatchObject({ status: 'pending' });
	await t.run(ctx => ctx.db.patch(b, { status: 'failed', error: 'Provider unavailable' }));
	const merged = await t.query(api.metadata.results, { ids: [a, b] });
	expect(merged).toMatchObject({ status: 'done' }); expect(merged?.candidates.map(c => c.qid)).toEqual(['Q1', 'Q2']); expect(merged).not.toHaveProperty('error');
	await t.run(ctx => ctx.db.patch(b, { status: 'done', candidates: ['Q2'] }));
	expect((await t.query(api.metadata.results, { ids: [a, b] }))?.candidates).toHaveLength(2);
	await t.run(ctx => ctx.db.patch(a, { status: 'failed', error: 'Provider unavailable' }));
	await t.run(ctx => ctx.db.patch(b, { status: 'failed', error: 'Provider unavailable' }));
	expect(await t.query(api.metadata.results, { ids: [a, b] })).toMatchObject({ status: 'failed', error: 'Provider unavailable' });
});
it('runs search and entity hydration through the broker and publishes only screen candidates', async () => {
	const t = convexTest(schema, modules);
	const claim = (value: unknown) => ({ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value } } });
	const requested: string[] = [], upstream: URLSearchParams[] = [];
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		expect(init.headers).toMatchObject({ 'User-Agent': expect.stringContaining('Learnsubs') });
		const params = new URL(url).searchParams; requested.push(params.get('action')!); upstream.push(params);
		if (params.get('action') === 'query') return new Response(JSON.stringify({ query: { search: [{ title: 'Q1' }, { title: 'Q2' }] } }));
		const entities: Record<string, unknown> = {};
		for (const id of params.get('ids')!.split('|')) entities[id] = id === 'Q1' ? { id, labels: { en: { language: 'en', value: 'Film' } }, claims: { P31: [claim({ id: 'Q11424' })] } } : id === 'Q2' ? { id, claims: { P31: [claim({ id: 'Q5' })] } } : { id, claims: {} };
		return new Response(JSON.stringify({ entities }));
	});
	const id = await t.mutation(api.metadata.request, { title: 'Film', language: 'en', locale: 'en' });
	await settle(t, id);
	expect(await t.query(api.metadata.result, { id })).toMatchObject({ status: 'done', candidates: [{ qid: 'Q1', kind: 'movie' }] });
	expect((await t.query(api.metadata.result, { id }))?.candidates).toHaveLength(1);
	expect(requested).toEqual(['query', 'wbgetentities', 'wbgetentities']);
	expect(upstream.map(params => params.has('maxlag'))).toEqual([false, false, false]);
	expect(await t.run(ctx => ctx.db.query('works').collect())).toHaveLength(0);
});
it('stops after two retries and expires empty successes sooner than positive searches', async () => {
	const t = convexTest(schema, modules);
	const id = await t.mutation(internal.metadataBroker.enqueue, { key: 'bad', params: {}, ttl: 86400000 });
	for (let i = 0; i < 3; i++) {
		const claimed = await t.mutation(internal.metadataBroker.claim, {});
		await t.mutation(internal.metadataBroker.finish, { id: id!, token: claimed!.token, error: 'Temporary error', retryMs: 1000 });
		vi.setSystemTime(Date.now() + 1001);
	}
	expect(await t.query(internal.metadataBroker.poll, { id: id! })).toMatchObject({ status: 'failed', attempts: 3 });
	expect(await t.mutation(internal.metadataBroker.claim, {})).toBeNull();
	const empty = await t.mutation(internal.metadataBroker.enqueue, { key: 'empty', params: {}, ttl: 86400000 });
	const claimed = await t.mutation(internal.metadataBroker.claim, {});
	await t.mutation(internal.metadataBroker.finish, { id: empty!, token: claimed!.token, data: { search: [] } });
	vi.setSystemTime(Date.now() + 900001);
	await t.mutation(internal.metadataBroker.enqueue, { key: 'empty', params: {}, ttl: 86400000 });
	expect((await t.query(internal.metadataBroker.poll, { id: empty! }))?.status).toBe('pending');
});
it('refreshes pre-romanization lookup snapshots instead of reusing the old normalization', async () => {
 const t = convexTest(schema, modules);
 const oldId = await t.run(ctx => ctx.db.insert('metadataLookups', { key: JSON.stringify(['Film', ['ja', 'en']]), title: 'Film', languages: ['ja', 'en'], status: 'done', candidates: [], expiresAt: Date.now() + 86400000 }));
 const id = await t.mutation(api.metadata.request, { title: 'Film', language: 'ja', locale: 'en' });
 expect(id).not.toBe(oldId);
 expect(await t.query(api.metadata.result, { id })).toMatchObject({ status: 'pending' });
});

it('searches title labels across languages by default and applies only an explicitly requested language filter', async () => {
 const t = convexTest(schema, modules);
 const queries: URLSearchParams[] = [];
 vi.stubGlobal('fetch', async (url: string) => {
  const p = new URL(url).searchParams; queries.push(p);
  return new Response(JSON.stringify({ query: { search: [] } }));
 });
 for (const language of [undefined, 'ja']) {
  const id = await t.mutation(api.metadata.request, { title: 'apothecary diaries', ...(language ? { language } : {}), locale: 'en' });
  await settle(t, id);
  expect(await t.query(api.metadata.result, { id })).toMatchObject({ status: 'done', candidates: [] });
 }
 expect(queries.map(p => p.get('srsearch'))).toEqual(['inlabel:"apothecary diaries"', 'inlabel:"apothecary diaries@ja"']);
});

it.each([
 { status: 200, code: 'maxlag', attempts: 3, message: 'Wikidata is temporarily busy catching up on updates. Please try again shortly.' },
 { status: 200, code: 'ratelimited', attempts: 3, message: 'Wikidata is limiting requests. Please wait a little and try again.' },
 { status: 429, code: '', attempts: 3, message: 'Wikidata is limiting requests. Please wait a little and try again.' },
 { status: 503, code: '', attempts: 3, message: 'Wikidata is temporarily unavailable. Please try again shortly.' },
 { status: 403, code: '', attempts: 1, message: 'Wikidata refused this lookup. Please try again later.' },
 { status: 200, code: 'unknown_provider_error', attempts: 1, message: 'Wikidata could not complete this lookup. Please try again later.' }
])('explains provider error $status/$code and respects retry cooldowns', async ({status, code, attempts, message}) => {
 const t = convexTest(schema, modules), calls: number[] = [];
 vi.stubGlobal('fetch', async () => {
  calls.push(Date.now());
  return new Response(JSON.stringify({error:{code}}), {status, headers:{'Retry-After':'10'}});
 });
 const id = await t.mutation(api.metadata.request, {title:'Apothecary',locale:'en'});
 await settle(t, id);
 expect(await t.query(api.metadata.result, {id})).toMatchObject({status:'failed',error:message,candidates:[]});
 expect(calls).toHaveLength(attempts);
 for(let i=1;i<calls.length;i++) expect(calls[i]-calls[i-1]).toBeGreaterThanOrEqual(10000);
});

it('sweeps every expired row, a bounded batch per transaction', async () => {
	const t = convexTest(schema, modules), expiresAt = Date.now() - 2 * 86400000;
	await t.run(async ctx => {
		for (let i = 0; i < 250; i++) {
			await ctx.db.insert('metadataRequests', { key: `old:${i}`, params: {}, ttl: 1, status: 'done', attempts: 1, expiresAt });
			await ctx.db.insert('metadataLookups', { key: `old:${i}`, title: 'Old', languages: [], status: 'done', candidates: [], expiresAt });
		}
		await ctx.db.insert('metadataLookups', { key: 'fresh', title: 'Fresh', languages: [], status: 'done', candidates: [], expiresAt: Date.now() });
	});
	await t.mutation(internal.metadataBroker.sweep, {});
	expect(await t.run(ctx => ctx.db.query('metadataRequests').collect())).toHaveLength(150);
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(await t.run(ctx => ctx.db.query('metadataRequests').collect())).toEqual([]);
	expect((await t.run(ctx => ctx.db.query('metadataLookups').collect())).map(l => l.key)).toEqual(['fresh']);
});

it('sweeps entities found longer ago than any lookup lasts, and keeps the rest', async () => {
	const t = convexTest(schema, modules), entity = (qid: string, fetchedAt: number) =>
		({ qid, data: { qid, kind: 'movie' as const, titles: [{ language: 'en', text: qid }], aliases: [], descriptions: [], years: [], genres: [], countries: [], creators: [], runtimes: [], fetchedAt } });
	await t.run(async ctx => {
		await ctx.db.insert('metadataEntities', entity('Q1', Date.now() - 4 * 86400000));
		await ctx.db.insert('metadataEntities', entity('Q2', Date.now() - 86400000));
	});
	await t.mutation(internal.metadataBroker.sweep, {});
	expect((await t.run(ctx => ctx.db.query('metadataEntities').collect())).map(e => e.qid)).toEqual(['Q2']);
});

const item = (id: string) => ({ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { id } } }, references: [{ big: 'x'.repeat(100) }] });
const text = (value: string) => ({ en: { language: 'en', value }, ja: { language: 'ja', value: `${value}（日本語）` } });
/** A small Wikidata whose searches find `films` and whose entities have `claims`, labels in two languages, a French
 * alias and descriptions. It honours props, like the real API. Returns the requests it received. */
function fakeWikidata(films: string[], claims: Record<string, Record<string, unknown[]>>) {
	const upstream: URLSearchParams[] = [];
	vi.stubGlobal('fetch', async (url: string) => {
		const params = new URL(url).searchParams; upstream.push(params);
		if (params.get('action') === 'query') return new Response(JSON.stringify({ query: { search: films.map(title => ({ title })) } }));
		const props = params.get('props')!.split('|');
		return new Response(JSON.stringify({ entities: Object.fromEntries(params.get('ids')!.split('|').map(id => [id, { id, type: 'item',
			...(props.includes('labels') ? { labels: text(id) } : {}), ...(props.includes('aliases') ? { aliases: { fr: [{ language: 'fr', value: `${id} alias` }] } } : {}),
			...(props.includes('descriptions') ? { descriptions: text('description') } : {}), ...(props.includes('claims') ? { claims: claims[id] ?? {} } : {}) }])) }));
	});
	return upstream;
}

it('resolves a many-request lookup in one run, reading each response once and asking each pass only for what it uses', async () => {
	const t = convexTest(schema, modules), { reads, gets } = countReads();
	const films = Array.from({ length: 12 }, (_, i) => `Q${i + 1}`);
	// Films of genres Q101-Q112, typed film (Q11424) < Q900 < Q901.
	const upstream = fakeWikidata(films, {
		...Object.fromEntries(films.map((q, i) => [q, { P31: [item('Q11424')], P136: [item(`Q${101 + i}`)], P18: [item('Q0')] }])),
		...Object.fromEntries(films.map((_, i) => [`Q${101 + i}`, { P31: [item('Q483394')], P910: [item('Q0')] }])),
		Q11424: { P31: [item('Q0')], P279: [item('Q900')], P910: [item('Q0')] }, Q900: { P31: [item('Q0')], P279: [item('Q901')] }, Q901: { P31: [item('Q0')] }
	});
	const id = await t.mutation(api.metadata.request, { title: 'Film', locale: 'en' });
	const result = await settle(t, id);
	const payloadReads = reads.metadataPayloads, polls = gets.metadataRequests - upstream.length;
	// About 2-3 status checks per request: the poll backs off rather than spinning while the broker spaces requests 1 s apart.
	expect(polls).toBeLessThanOrEqual(3 * upstream.length);
	expect(result).toMatchObject({ status: 'done' });
	expect(result.candidates).toHaveLength(12);
	expect(result.candidates.find(c => c.qid === 'Q1')).toMatchObject({ kind: 'movie', aliases: [{ language: 'fr', text: 'Q1 alias' }],
		titles: [{ language: 'en', text: 'Q1' }, { language: 'ja', text: 'Q1（日本語）' }], genres: [{ id: 'Q101', labels: [{ language: 'en', text: 'Q101' }, { language: 'ja', text: 'Q101（日本語）' }] }] });
	// 1 search, 2 batches of films, 2 of related entities (Q11424 and 12 genres), then Q900 and Q901 up the ancestry.
	expect(upstream.map(p => p.get('props') ?? p.get('action'))).toEqual(['query', 'labels|aliases|descriptions|claims', 'labels|aliases|descriptions|claims', 'labels|claims', 'labels|claims', 'claims', 'claims']);
	expect(upstream.slice(5).map(p => p.get('ids'))).toEqual(['Q900', 'Q901']);
	const requests = await t.run(ctx => ctx.db.query('metadataRequests').collect());
	expect(requests).toHaveLength(7);
	expect(payloadReads).toBe(7);
	// No restart loop: resolve was scheduled once and ran to the end.
	const scheduled = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
	expect(scheduled.filter(f => f.name.includes('resolve'))).toHaveLength(1);
	// Each payload keeps only what its pass reads.
	const payloads = await t.run(async ctx => Promise.all(requests.map(async r => ({ props: r.params.props, data: (await ctx.db.get(r.payloadId!))!.data }))));
	const entities = (props: string) => payloads.filter(p => p.props === props).flatMap(p => Object.values(p.data.entities as Record<string, { labels?: unknown; aliases?: unknown; descriptions?: unknown; claims: Record<string, { qualifiers?: unknown; references?: unknown }[]> }>));
	expect(entities('claims').map(e => [e.labels, Object.keys(e.claims)])).toEqual([[undefined, ['P279']], [undefined, []]]);
	for (const e of entities('labels|claims')) { expect(e.labels).toBeDefined(); expect(e.aliases ?? e.descriptions).toBeUndefined(); expect(Object.keys(e.claims).every(p => ['P279', 'P218', 'P220'].includes(p))).toBe(true); }
	for (const e of entities('labels|aliases|descriptions|claims')) { expect(e).toMatchObject({ aliases: expect.any(Object), descriptions: { ja: expect.any(Object) } }); expect(Object.keys(e.claims).sort()).toEqual(['P136', 'P31']); }
	expect(requests.every(r => r.data === undefined)).toBe(true);
});
it('never reads a payload to check, claim, coalesce or sweep requests', async () => {
	const t = convexTest(schema, modules), { reads } = countReads();
	const args = { key: 'search:en:film', params: { action: 'wbsearchentities' }, ttl: 86400000 };
	const id = (await t.mutation(internal.metadataBroker.enqueue, args))!;
	const claimed = await t.mutation(internal.metadataBroker.claim, {});
	expect(await t.query(internal.metadataBroker.poll, { id })).toEqual({ status: 'running', attempts: 1 });
	await t.mutation(internal.metadataBroker.finish, { id, token: claimed!.token, data: { search: [{ id: 'Q1' }] } });
	await t.mutation(internal.metadataBroker.enqueue, { ...args, key: 'other' });
	expect(await t.mutation(internal.metadataBroker.enqueue, args)).toBe(id);
	vi.setSystemTime(Date.now() + 1001);
	await t.mutation(internal.metadataBroker.claim, {});
	await t.mutation(internal.metadataBroker.sweep, {});
	expect(reads.metadataPayloads).toBeUndefined();
	expect(await t.query(internal.metadataBroker.poll, { id })).toEqual({ status: 'done', attempts: 1, data: { search: [{ id: 'Q1' }] } });
	expect(reads.metadataPayloads).toBe(1);
});
it('deletes a payload with its request, when swept or refreshed, and refreshes rows that kept their response inline', async () => {
	const t = convexTest(schema, modules), now = Date.now();
	const [swept, kept, stale, legacy] = await t.run(async ctx => {
		const row = async (key: string, expiresAt: number) => ctx.db.insert('metadataRequests', { key, params: {}, ttl: 1000, status: 'done', attempts: 1, expiresAt, payloadId: await ctx.db.insert('metadataPayloads', { data: { key } }) });
		return [await row('swept', now - 2 * 86400000), await row('kept', now + 1000), await row('stale', now - 1),
			await ctx.db.insert('metadataRequests', { key: 'legacy', params: {}, ttl: 1000, status: 'done', attempts: 1, expiresAt: now + 86400000, data: { search: [] } })];
	});
	await t.mutation(internal.metadataBroker.sweep, {});
	const payloads = async () => (await t.run(ctx => ctx.db.query('metadataPayloads').collect())).map(p => p.data.key).sort();
	expect(await t.run(ctx => ctx.db.get(swept))).toBeNull();
	expect(await payloads()).toEqual(['kept', 'stale']);
	expect(await t.mutation(internal.metadataBroker.enqueue, { key: 'stale', params: {}, ttl: 1000 })).toBe(stale);
	expect(await payloads()).toEqual(['kept']);
	expect(await t.run(ctx => ctx.db.get(stale))).toMatchObject({ status: 'pending' });
	expect(await t.run(ctx => ctx.db.get(stale))).not.toHaveProperty('payloadId');
	expect(await t.mutation(internal.metadataBroker.enqueue, { key: 'legacy', params: {}, ttl: 1000 })).toBe(legacy);
	expect(await t.run(ctx => ctx.db.get(legacy))).toMatchObject({ status: 'pending' });
	expect(await t.run(ctx => ctx.db.get(legacy))).not.toHaveProperty('data');
	expect(await t.mutation(internal.metadataBroker.enqueue, { key: 'kept', params: {}, ttl: 1000 })).toBe(kept);
	expect(await payloads()).toEqual(['kept']);
});
it('fails a lookup as busy when the queue is full, without calling Wikidata', async () => {
	const t = convexTest(schema, modules), fetch = vi.fn();
	vi.stubGlobal('fetch', fetch);
	await t.run(async ctx => { for (let i = 0; i < 25; i++) await ctx.db.insert('metadataRequests', { key: `q${i}`, params: {}, ttl: 1000, status: 'pending', attempts: 0, expiresAt: Date.now() + 300000 }); });
	const id = await t.mutation(api.metadata.request, { title: 'Film', locale: 'en' });
	expect(await settle(t, id)).toMatchObject({ status: 'failed', error: 'Metadata lookup is busy. Retry shortly or create unverified.' });
	expect(fetch).not.toHaveBeenCalled();
});
it('times a lookup out at its expiry while its request waits, and expire still covers a lookup whose action never ran', async () => {
	const t = convexTest(schema, modules), start = Date.now(), fetch = vi.fn(), { gets } = countReads();
	vi.stubGlobal('fetch', fetch);
	// The broker is cooling down past the lookup's expiry, so its request stays queued.
	await t.run(ctx => ctx.db.insert('metadataBroker', { nextAt: start + 3600000, leaseUntil: 0, token: 0 }));
	const id = await t.mutation(api.metadata.request, { title: 'Film', locale: 'en' });
	expect(await settle(t, id, 700)).toMatchObject({ status: 'failed', error: 'metadata.timeout' });
	expect(Date.now() - start).toBeLessThan(301000);
	// Waiting 300 s costs at most one status check every 2 s.
	expect(gets.metadataRequests).toBeLessThanOrEqual(155);
	expect(fetch).not.toHaveBeenCalled();
	const orphan = await t.run(async ctx => {
		const orphan = await ctx.db.insert('metadataLookups', { key: 'orphan', title: 'Orphan', languages: [], searchMode: 'labels', status: 'pending', candidates: [], expiresAt: Date.now() + 300000 });
		await ctx.scheduler.runAfter(301000, internal.metadata.expire, { id: orphan });
		return orphan;
	});
	expect(await settle(t, orphan, 700)).toMatchObject({ status: 'failed', error: 'metadata.timeout' });
});
it('labels a work type that is also its genre when the related cap leaves it out', async () => {
	const t = convexTest(schema, modules), films = Array.from({ length: 12 }, (_, i) => `Q${i + 1}`);
	// 11 films with 10 directors each fill the 100 related ids before the last film's type, anime (Q1107), also its genre.
	const upstream = fakeWikidata(films, {
		...Object.fromEntries(films.slice(0, 11).map((q, i) => [q, { P31: [item('Q11424')], P57: Array.from({ length: 10 }, (_, j) => item(`Q${1000 + 10 * i + j}`)) }])),
		Q12: { P31: [item('Q1107')], P136: [item('Q1107')] }, Q11424: {}, Q1107: { P279: [item('Q900')] }
	});
	const id = await t.mutation(api.metadata.request, { title: 'Film', locale: 'en' });
	const result = await settle(t, id);
	const anime = { id: 'Q1107', labels: [{ language: 'en', text: 'Q1107' }, { language: 'ja', text: 'Q1107（日本語）' }] };
	expect(result.candidates.find(c => c.qid === 'Q12')).toMatchObject({ kind: 'other', genres: [anime] });
	expect((await t.run(ctx => ctx.db.query('metadataEntities').withIndex('by_qid', q => q.eq('qid', 'Q12')).unique()))?.data.genres).toEqual([anime]);
	expect(upstream.find(p => p.get('ids')?.split('|').includes('Q1107'))?.get('props')).toBe('labels|claims');
	expect(upstream.find(p => p.get('ids') === 'Q900')?.get('props')).toBe('claims');
});
it('copes with a payload deleted by hand: refreshes the request, and enqueue, finish and sweep do not throw', async () => {
	const t = convexTest(schema, modules), now = Date.now();
	const upstream = fakeWikidata(['Q1'], { Q1: { P31: [item('Q11424')] }, Q11424: {} });
	const id = await t.mutation(api.metadata.request, { title: 'Q1', locale: 'en' });
	await settle(t, id);
	expect(upstream).toHaveLength(2);
	// Clear the payload table, as from the dashboard; add an expired request and an old one whose payloads are gone too.
	const [expired, old] = await t.run(async ctx => {
		const gone = await ctx.db.insert('metadataPayloads', { data: {} });
		await ctx.db.delete(gone);
		for (const payload of await ctx.db.query('metadataPayloads').collect()) await ctx.db.delete(payload._id);
		const row = (key: string, expiresAt: number) => ctx.db.insert('metadataRequests', { key, params: { action: 'wbgetentities' }, ttl: 1000, status: 'done', attempts: 1, expiresAt, payloadId: gone });
		return [await row('expired', now - 1), await row('old', now - 2 * 86400000)];
	});
	// A new lookup of the same title finds its cached rows done but empty, refreshes them and completes.
	await t.run(ctx => ctx.db.patch(id, { status: 'failed' }));
	const again = await t.mutation(api.metadata.request, { title: 'Q1', locale: 'en' });
	expect(await settle(t, again)).toMatchObject({ status: 'done', candidates: [{ qid: 'Q1', kind: 'movie' }] });
	expect(upstream).toHaveLength(4);
	expect(await t.mutation(internal.metadataBroker.enqueue, { key: 'expired', params: { action: 'wbgetentities' }, ttl: 1000 })).toBe(expired);
	vi.setSystemTime(Date.now() + 1001);
	const claimed = await t.mutation(internal.metadataBroker.claim, {});
	expect(claimed?.request._id).toBe(expired);
	// finish on a row still pointing at a deleted payload.
	await t.run(async ctx => ctx.db.patch(claimed!.request._id, { payloadId: (await ctx.db.get(old))!.payloadId }));
	await t.mutation(internal.metadataBroker.finish, { id: claimed!.request._id, token: claimed!.token, data: { entities: {} } });
	expect(await t.query(internal.metadataBroker.poll, { id: expired })).toMatchObject({ status: 'done', data: { entities: {} } });
	await t.mutation(internal.metadataBroker.sweep, {});
	expect(await t.run(ctx => ctx.db.get(old))).toBeNull();
});
it('lets two lookups wait on the same request at once: one upstream call, each reads the response once', async () => {
	const t = convexTest(schema, modules), { reads } = countReads();
	const upstream = fakeWikidata([], { Q1: { P31: [item('Q11424')] }, Q11424: {} });
	const ids = await Promise.all(['Q1', 'https://www.wikidata.org/wiki/Q1'].map(title => t.mutation(api.metadata.request, { title, locale: 'en' })));
	const results = await Promise.all(ids.map(id => settle(t, id)));
	expect(results.map(r => r.candidates.map(c => c.qid))).toEqual([['Q1'], ['Q1']]);
	expect(upstream.map(p => p.get('ids'))).toEqual(['Q1', 'Q11424']);
	expect(reads.metadataPayloads).toBe(2 * upstream.length);
});
