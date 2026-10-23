import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { entryAdded } from './entries';

vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn() } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./identity.ts': () => import('./identity'), './library.ts': () => import('./library'),
	'./entries.ts': () => import('./entries'), './jobs.ts': () => import('./jobs'),
	'./compatibility.ts': () => import('./compatibility')
};
beforeEach(() => { vi.stubEnv('CONSOLE_KEY', 'admin'); });
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
async function entry(t: TestConvex<typeof schema>, no: number, workId?: Id<'works'>, lang: 'ja' | 'fr' = 'ja') {
	return t.run(async ctx => {
		const id = await ctx.db.insert('entries', { no, title: `Legacy ${no}`, lang, edition: 'Blu-ray', minutes: 90, srcCues: 1, enCues: 1, words: 10, units: 1, timingsKey: 'fixture.lse', search: `Legacy ${no}`, ...(workId ? { workId } : {}) });
		await entryAdded(ctx.db, id);
		return id;
	});
}

describe('simple archive library', () => {
	it('groups versions of a confirmed film and hides identities without entries', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Archive film' });
		expect((await t.query(api.library.browse, {})).items).toEqual([]);
		await entry(t, 1, workId); await entry(t, 2, workId, 'fr');
		const page = await t.query(api.library.browse, {});
		expect(page.items).toEqual([{ id: workId, kind: 'movie', title: 'Archive film', entryCount: 2, languages: ['fr', 'ja'], href: `/library/${workId}` }]);
		expect((await t.query(api.library.work, { id: workId }))?.entries.map(e => e.no)).toEqual([1, 2]);
	});
	it('keeps unidentified entry links and filters and paginates by title, kind, and language', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Archive film' });
		await entry(t, 1, workId); const oldId = await entry(t, 2);
		const first = await t.query(api.library.browse, { limit: 1 });
		const second = await t.query(api.library.browse, { limit: 1, cursor: first.nextCursor! });
		expect([...first.items, ...second.items].map(i => i.id).sort()).toEqual([workId, oldId].sort());
		expect(second.items[0]).toMatchObject({ kind: 'unresolved', href: '/entry/2' });
		expect(second.nextCursor).toBeNull();
		expect((await t.query(api.library.browse, { q: 'archive', kind: 'movie', lang: 'ja' })).items.map(i => i.id)).toEqual([workId]);
		expect((await t.query(api.library.browse, { lang: 'fr' })).items).toEqual([]);
		expect(await t.query(api.library.facets, {})).toEqual({ kinds: ['movie', 'unresolved'], languages: ['ja'], genres: [] });
	});
	it('keeps admin correction authenticated and preserves entry numbers and editions', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Corrected title' });
		const a = await entry(t, 1), b = await entry(t, 2);
		await expect(t.mutation(api.library.linkEntry, { key: 'wrong', entryId: a, workId })).rejects.toThrow();
		await expect(t.query(api.library.unresolved, { key: 'wrong' })).rejects.toThrow();
		const first = await t.query(api.library.unresolved, { key: 'admin', limit: 1 });
		expect(first.items.map(e => e.no)).toEqual([1]);
		expect((await t.query(api.library.unresolved, { key: 'admin', limit: 1, cursor: first.nextCursor! })).items.map(e => e.no)).toEqual([2]);
		await t.mutation(api.library.linkEntry, { key: 'admin', entryId: a, workId });
		expect((await t.query(api.library.browse, {})).items.map(i => [i.kind, i.entryCount])).toEqual([['movie', 1], ['unresolved', 1]]);
		await t.mutation(api.library.linkEntry, { key: 'admin', entryId: b, workId });
		expect((await t.query(api.library.browse, {})).items).toMatchObject([{ id: workId, entryCount: 2 }]);
		expect(await t.query(api.library.facets, {})).toEqual({ kinds: ['movie'], languages: ['ja'], genres: [] });
		expect(await t.run(ctx => ctx.db.get(b))).toMatchObject({ title: 'Corrected title', search: 'Corrected title Corrected title Blu-ray' });
		expect((await t.query(api.library.unresolved, { key: 'admin' })).items.map(e => e.no)).toEqual([1, 2]);
		expect((await t.query(api.library.work, { id: workId }))?.entries).toHaveLength(2);
		expect(await t.query(api.entries.byNo, { no: 1 })).toMatchObject({ _id: a, title: 'Corrected title', edition: 'Blu-ray' });
	});
	it('groups series by confirmed season and episode, including specials, and separates reuse candidates', async () => {
		const t = convexTest(schema, modules);
		const args = { kind: 'series' as const, title: 'Show', seasonNumber: 1, episodeNumber: 2 };
		const main = await t.mutation(internal.identity.confirm, args);
		const rootId = (await t.run(ctx => ctx.db.get(main.workId)))!.seriesId;
		const special = await t.mutation(internal.identity.confirm, { ...args, existingId: rootId, seasonNumber: 0 });
		const otherSeason = await t.mutation(internal.identity.confirm, { ...args, existingId: rootId, seasonNumber: 2 });
		const one = await entry(t, 1, main.workId); await entry(t, 2, main.workId);
		await entry(t, 3, special.workId); await entry(t, 4, otherSeason.workId);
		const series = (await t.query(api.library.browse, { kind: 'series' })).items;
		expect(series).toHaveLength(1);
		expect(series[0]).toMatchObject({ title: 'Show', entryCount: 4 });
		const detail = await t.query(api.library.work, { id: series[0].id as Id<'works'> });
		expect(detail?.seasons.map(s => [s.seasonNumber, s.episodes[0].episodeNumber, s.episodes[0].entryCount])).toEqual([[0, 2, 1], [1, 2, 2], [2, 2, 1]]);
		expect((await t.query(api.compatibility.candidates, { workId: main.workId, lang: 'ja' })).map(c => c.no)).toEqual([1, 2]);
		await expect(t.mutation(api.library.linkEntry, { key: 'admin', entryId: one, workId: series[0].id as Id<'works'> })).rejects.toThrow(/film, episode or other video/i);
	});
	it('propagates the confirmed episode identity through job completion', async () => {
		vi.useFakeTimers(); const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'series', title: 'Confirmed show', seasonNumber: 1, episodeNumber: 2 });
		const jobId = await t.mutation(api.jobs.create, { fp: 'fp', size: 1, fileName: 'a.mkv', lang: 'ja', title: 'Untrusted title', minutes: 90, audioTrack: 0, key: 'a'.repeat(64), workId });
		await t.run(ctx => ctx.db.patch(jobId, { status: 'running' })); // as the pipeline found it
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'done', timingsKey: `learnsubs/${jobId}.lse`, entry: { edition: 'a.mkv', srcCues: 1, enCues: 1, words: 1, units: 1 } }] });
		const job = await t.query(api.jobs.get, { jobId });
		expect(await t.query(api.entries.byId, { id: job!.entryId! })).toMatchObject({ workId, title: 'Confirmed show · S01E02' });
		// jobs.addEntry counts and lists it (entryAdded).
		expect(await t.query(api.entries.totals, {})).toEqual({ count: 1, words: 1 });
		expect((await t.query(api.library.browse, { kind: 'series' })).items).toMatchObject([{ title: 'Confirmed show', entryCount: 1 }]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});

describe('library rows and totals', () => {
	it('keeps the totals as entries are added and rebuilds rows and totals from the entries', async () => {
		const t = convexTest(schema, modules);
		expect(await t.query(api.entries.totals, {})).toBeNull();
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
		await entry(t, 1, workId); await entry(t, 2); await entry(t, 3, workId, 'fr');
		expect(await t.query(api.entries.totals, {})).toEqual({ count: 3, words: 30 });
		const listed = await t.query(api.library.browse, {}), facets = await t.query(api.library.facets, {});
		// As after deploying them to an archive that has entries already.
		await t.run(async ctx => { for (const table of ['counters', 'libraryItems', 'libraryFacets'] as const) for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id); });
		await entry(t, 4);
		expect(await t.query(api.entries.totals, {})).toBeNull(); // not the first entry: backfill counts it
		await t.mutation(internal.entries.backfill, {});
		await t.finishAllScheduledFunctions(() => {});
		expect(await t.query(api.entries.totals, {})).toEqual({ count: 4, words: 40 });
		expect((await t.query(api.library.browse, {})).items).toEqual([...listed.items, expect.objectContaining({ href: '/entry/4' })]);
		expect(await t.query(api.library.facets, {})).toEqual(facets);
	});
	it('pages with filters, reading on from the last row', async () => {
		const t = convexTest(schema, modules);
		for (let no = 1; no <= 5; no++) await entry(t, no, undefined, no % 2 ? 'ja' : 'fr');
		const first = await t.query(api.library.browse, { lang: 'ja', limit: 2 });
		expect(first.items.map(i => i.href)).toEqual(['/entry/1', '/entry/3']);
		const second = await t.query(api.library.browse, { lang: 'ja', limit: 2, cursor: first.nextCursor! });
		expect(second).toMatchObject({ items: [{ href: '/entry/5' }], nextCursor: null });
		await expect(t.query(api.library.browse, { cursor: 'gone' })).rejects.toThrow(/site\.libraryChanged/);
	});
});
