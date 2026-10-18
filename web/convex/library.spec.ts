import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';

vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn() } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./metadata.ts': () => import('./metadata'),
	'./library.ts': () => import('./library'),
	'./entries.ts': () => import('./entries'),
	'./jobs.ts': () => import('./jobs')
};
const movie = { id: 10, title: 'Archive film', original_title: '原題', release_date: '1999-10-01', overview: 'A film.', poster_path: '/poster.jpg', genres: [{ id: 1, name: 'Drama' }], production_countries: [{ iso_3166_1: 'JP', name: 'Japan' }], alternative_titles: { titles: [{ title: 'Alias' }] } };
beforeEach(() => { vi.stubEnv('TMDB_API_TOKEN', 'test-token'); vi.stubEnv('CONSOLE_KEY', 'admin'); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });
function provider(data: unknown = movie) { vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))); }
async function entry(t: TestConvex<typeof schema>, no: number, workId?: Id<'works'>, lang: 'ja' | 'fr' = 'ja') {
	return t.run((ctx) => ctx.db.insert('entries', { no, title: `Legacy ${no}`, lang, edition: 'Blu-ray', minutes: 90, srcCues: 1, enCues: 1, words: 10, units: 1, timingsKey: 'fixture.lse', search: `Legacy ${no}`, ...(workId ? { workId } : {}) }));
}

describe('canonical archive library', () => {
	it('resolves from trusted provider data, caches identity, and groups versions without showing unavailable works', async () => {
		const t = convexTest(schema, modules); provider();
		const id = await t.action(api.metadata.resolve, { kind: 'movie', providerId: 10 });
		vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
		expect(await t.action(api.metadata.resolve, { kind: 'movie', providerId: 10 })).toBe(id);
		expect((await t.query(api.library.browse, {})).items).toEqual([]);
		await entry(t, 1, id); await entry(t, 2, id, 'fr');
		const page = await t.query(api.library.browse, {});
		expect(page.items).toHaveLength(1);
		expect(page.items[0]).toMatchObject({ id, title: 'Archive film', titleSrc: '原題', year: 1999, genres: ['Drama'], countries: ['JP'], entryCount: 2, languages: ['fr', 'ja'] });
		expect((await t.query(api.library.work, { id }))?.entries.map((e) => e.no)).toEqual([1, 2]);
	});
	it('includes unlinked legacy entries and filters then paginates archive content', async () => {
		const t = convexTest(schema, modules); provider();
		const id = await t.action(api.metadata.resolve, { kind: 'movie', providerId: 10 });
		await entry(t, 1, id); const oldId = await entry(t, 2);
		const first = await t.query(api.library.browse, { limit: 1 });
		const second = await t.query(api.library.browse, { limit: 1, cursor: first.nextCursor! });
		expect([...first.items, ...second.items].map((i) => i.id).sort()).toEqual([id, oldId].sort());
		expect(second.nextCursor).toBeNull();
		for (const filter of [{ q: 'Alias' }, { kind: 'movie' as const, lang: 'ja' as const, genre: 'Drama', country: 'JP', year: 1999, decade: 1990 }]) {
			expect((await t.query(api.library.browse, filter)).items.map((i) => i.id)).toEqual([id]);
		}
		expect((await t.query(api.library.browse, { lang: 'fr' })).items).toEqual([]);
		expect(await t.query(api.library.facets, {})).toMatchObject({ genres: ['Drama'], countries: ['JP'], years: [1999], languages: ['ja'] });
	});
	it('requires the console key to list and correct legacy entries, keeping versions separate', async () => {
		const t = convexTest(schema, modules); provider();
		const id = await t.action(api.metadata.resolve, { kind: 'movie', providerId: 10 });
		const a = await entry(t, 1), b = await entry(t, 2);
		await expect(t.mutation(api.library.linkEntry, { key: 'wrong', entryId: a, workId: id })).rejects.toThrow();
		await expect(t.query(api.library.unresolved, { key: 'wrong' })).rejects.toThrow();
		expect((await t.query(api.library.unresolved, { key: 'admin' })).items).toHaveLength(2);
		await t.mutation(api.library.linkEntry, { key: 'admin', entryId: a, workId: id });
		await t.mutation(api.library.linkEntry, { key: 'admin', entryId: b, workId: id });
		await t.mutation(api.library.linkEntry, { key: 'admin', entryId: a, workId: id });
		expect((await t.query(api.library.unresolved, { key: 'admin' })).items).toEqual([]);
		expect((await t.query(api.library.work, { id }))?.entries).toHaveLength(2);
		expect((await t.query(api.entries.byId, { id: a }))?.no).toBe(1);
	});
	it('builds series and season hierarchy from available episodes only', async () => {
		const t = convexTest(schema, modules);
		vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('/episode/')
			? { id: 99, name: 'Pilot', season_number: 1, episode_number: 1, air_date: '2001-01-01', overview: 'Episode.' }
			: { id: 20, name: 'Series', original_name: 'シリーズ', first_air_date: '2001-01-01', genres: [{ name: 'Animation' }], origin_country: ['JP'], seasons: [{ season_number: 1, name: 'Season 1', episode_count: 12 }] }))));
		const id = await t.action(api.metadata.resolve, { kind: 'episode', providerId: 99, seriesProviderId: 20, seasonNumber: 1, episodeNumber: 1 });
		await entry(t, 1, id);
		const page = await t.query(api.library.browse, { kind: 'series' });
		expect(page.items).toHaveLength(1);
		expect(page.items[0]).toMatchObject({ kind: 'series', title: 'Series', entryCount: 1 });
		const detail = await t.query(api.library.work, { id: page.items[0].id as Id<'works'> });
		expect(detail?.seasons[0]).toMatchObject({ seasonNumber: 1, episodes: [{ id, title: 'Pilot', episodeNumber: 1, entries: [{ no: 1 }] }] });
	});
	it('propagates a validated work through completion and rejects series as a playable work', async () => {
		vi.useFakeTimers(); const t = convexTest(schema, modules); provider();
		const workId = await t.action(api.metadata.resolve, { kind: 'movie', providerId: 10 });
		const jobId = await t.mutation(api.jobs.create, { fp: 'fp', size: 1, fileName: 'a.mkv', lang: 'ja', title: 'Untrusted name', minutes: 90, audioTrack: 0, key: 'a'.repeat(64), workId });
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'done', timingsKey: 'a.lse', entry: { edition: 'a.mkv', srcCues: 1, enCues: 1, words: 1, units: 1 } }] });
		const job = await t.query(api.jobs.get, { jobId });
		expect(await t.query(api.entries.byId, { id: job!.entryId! })).toMatchObject({ workId, title: 'Archive film', titleSrc: '原題', year: 1999 });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('deduplicates provider identity, never titles, and refuses to link a version to a series', async () => {
		const t = convexTest(schema, modules); provider();
		const one = await t.action(api.metadata.resolve, { kind: 'movie', providerId: 10 });
		provider({ ...movie, id: 11 });
		const two = await t.action(api.metadata.resolve, { kind: 'movie', providerId: 11 });
		expect(one).not.toBe(two);
		provider({ id: 20, name: 'Series' });
		const series = await t.action(api.metadata.resolve, { kind: 'series', providerId: 20 });
		const entryId = await entry(t, 1);
		await expect(t.mutation(api.library.linkEntry, { key: 'admin', entryId, workId: series })).rejects.toThrow(/film or episode/i);
		await expect(t.mutation(api.jobs.create, { fp: 'fp', size: 1, fileName: 'a.mkv', lang: 'ja', title: 'Title', minutes: 90, audioTrack: 0, key: 'a'.repeat(64), workId: series })).rejects.toThrow(/film or episode/i);
		expect((await t.query(api.library.unresolved, { key: 'admin' })).items).toHaveLength(1);
	});
});

describe('metadata provider boundary', () => {
	it.each([
		{ cached: false, body: { ...movie, id: 11 } },
		{ cached: false, body: { ...movie, title: '' } },
		{ cached: true, body: { ...movie, id: 11 } },
		{ cached: true, body: { ...movie, title: '' } }
	])('rejects malformed resolution data without poisoning retries (cached: $cached, body: $body)', async ({ cached, body }) => {
		const t = convexTest(schema, modules);
		if (cached) await t.run((ctx) => ctx.db.insert('metadataCache', {
			path: 'movie/10?append_to_response=alternative_titles', data: body, expiresAt: Date.now() + 86_400_000
		}));
		provider(body);
		await expect(t.action(api.metadata.resolve, { kind: 'movie', providerId: 10 })).rejects.toThrow(/mismatched metadata/i);
		expect(await t.run((ctx) => ctx.db.query('metadataCache').collect())).toEqual([]);
		expect(await t.run((ctx) => ctx.db.query('works').collect())).toEqual([]);
		provider();
		const id = await t.action(api.metadata.resolve, { kind: 'movie', providerId: 10 });
		expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ providerId: 10, title: 'Archive film' });
	});
	it.each([401, 429, 503])('returns actionable errors on provider HTTP %i without storing partial metadata', async (status) => {
		const t = convexTest(schema, modules); vi.stubGlobal('fetch', vi.fn(async () => new Response('private upstream detail', { status })));
		await expect(t.action(api.metadata.resolve, { kind: 'movie', providerId: 10 })).rejects.toThrow(/metadata|TMDB/i);
		expect(await t.run((ctx) => ctx.db.query('works').collect())).toEqual([]);
	});
	it('bounds search input, encodes provider queries, and returns provider candidates', async () => {
		const t = convexTest(schema, modules); provider({ results: [movie] });
		expect(await t.action(api.metadata.search, { q: 'film & title', kind: 'movie' })).toMatchObject([{ providerId: 10, kind: 'movie', title: 'Archive film' }]);
		await expect(t.action(api.metadata.search, { q: 'x'.repeat(201), kind: 'movie' })).rejects.toThrow();
		await expect(t.action(api.metadata.resolve, { kind: 'movie', providerId: -1 })).rejects.toThrow();
	});
	it('lists seasons and episodes with their provider IDs and rejects a mismatched episode', async () => {
		const t = convexTest(schema, modules);
		provider({ seasons: [{ id: 7, season_number: 0, name: 'Specials', episode_count: 2 }] });
		expect(await t.action(api.metadata.seasons, { seriesProviderId: 20 })).toMatchObject([{ seasonNumber: 0, title: 'Specials', episodeCount: 2 }]);
		provider({ episodes: [{ id: 99, name: 'Pilot', episode_number: 1, season_number: 1 }] });
		expect(await t.action(api.metadata.episodes, { seriesProviderId: 20, seasonNumber: 1 })).toMatchObject([{ providerId: 99, episodeNumber: 1, seasonNumber: 1, seriesProviderId: 20 }]);
		provider({ id: 98, name: 'Wrong episode', season_number: 1, episode_number: 1 });
		await expect(t.action(api.metadata.resolve, { kind: 'episode', providerId: 99, seriesProviderId: 20, seasonNumber: 1, episodeNumber: 1 })).rejects.toThrow(/mismatched/i);
		expect(await t.run((ctx) => ctx.db.query('works').collect())).toEqual([]);
	});
	it('times out stalled requests and exposes no upstream secrets', async () => {
		vi.useFakeTimers(); const t = convexTest(schema, modules);
		vi.stubGlobal('fetch', vi.fn((_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('secret provider response'))))));
		const result = t.action(api.metadata.search, { q: 'stalled', kind: 'movie' });
		const failure = expect(result).rejects.toThrow(/TMDB metadata could not be loaded/);
		await vi.advanceTimersByTimeAsync(8001);
		await failure;
	});
	it('omits missing and malformed country codes from archive facets', async () => {
		const t = convexTest(schema, modules);
		provider({ ...movie, production_countries: [{ name: 'Unknown' }, { iso_3166_1: 'Japan' }, { iso_3166_1: 'JP' }] });
		const id = await t.action(api.metadata.resolve, { kind: 'movie', providerId: 10 });
		await entry(t, 1, id);
		expect((await t.query(api.library.facets, {})).countries).toEqual(['JP']);
	});
});
