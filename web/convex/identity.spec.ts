import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { entryAdded } from './entries';

vi.mock('./r2', () => ({ r2: {} }));
const modules = { './_generated/server.js': () => import('./_generated/server'), './identity.ts': () => import('./identity') };
let no = 0;
/** A learnsub of the work, which puts it in the library (and its suggestions). */
const learnsub = (t: TestConvex<typeof schema>, workId: Id<'works'>, edition = 'Edition') => t.run(async ctx => {
	const id = await ctx.db.insert('entries', { workId, no: ++no, title: 'Fixture', lang: 'ja', edition, minutes: 90, srcCues: 1, enCues: 1, words: 1, units: 1, timingsKey: 'fixture', search: 'Fixture' });
	await entryAdded(ctx.db, id);
	return id;
});
beforeEach(() => { vi.stubGlobal('fetch', () => { throw new Error('Network unavailable'); }); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const legacy = (kind: 'movie' | 'series' | 'episode', providerId: number, title: string) => ({ provider: 'tmdb' as const, kind, providerId, title, aliases: [], overview: '', genres: [], countries: [], updatedAt: 1, search: title });

describe('user-confirmed library identity', () => {
	it('creates and reuses a film without credentials or network access', async () => {
		const t = convexTest(schema, modules);
		const first = await t.mutation(internal.identity.confirm, { kind: 'movie', title: '  My   Film  ' });
		const second = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'my film', existingId: first.workId });
		expect(first).toEqual({ workId: second.workId, title: 'My Film' });
		expect(await t.run(ctx => ctx.db.query('works').collect())).toMatchObject([{ kind: 'movie', title: 'My Film' }]);
	});
	it('stores series, season and episode separately and does not conflate films, seasons or episodes', async () => {
		const t = convexTest(schema, modules);
		const args: { kind: 'series'; title: string; seasonNumber: number; episodeNumber: number; existingId?: import('./_generated/dataModel').Id<'works'> } = { kind: 'series', title: '天幕のジャードゥーガル', seasonNumber: 1, episodeNumber: 2 };
		const first = await t.mutation(internal.identity.confirm, args);
		args.existingId = (await t.run(ctx => ctx.db.get(first.workId)))!.seriesId;
		expect(await t.mutation(internal.identity.confirm, args)).toEqual(first);
		const otherSeason = await t.mutation(internal.identity.confirm, { ...args, seasonNumber: 2 });
		const otherEpisode = await t.mutation(internal.identity.confirm, { ...args, episodeNumber: 3 });
		const film = await t.mutation(internal.identity.confirm, { kind: 'movie', title: args.title });
		expect(new Set([first.workId, otherSeason.workId, otherEpisode.workId, film.workId]).size).toBe(4);
		const episode = await t.run(ctx => ctx.db.get(first.workId));
		expect(episode).toMatchObject({ kind: 'episode', seasonNumber: 1, episodeNumber: 2, title: '天幕のジャードゥーガル · S01E02' });
		expect(await t.run(ctx => ctx.db.get(episode!.seriesId!))).toMatchObject({ kind: 'series', title: args.title });
	});
	it('accepts season zero for specials', async () => {
		const t = convexTest(schema, modules);
		const result = await t.mutation(internal.identity.confirm, { kind: 'series', title: 'Show', seasonNumber: 0, episodeNumber: 1 });
		expect(await t.run(ctx => ctx.db.get(result.workId))).toMatchObject({ seasonNumber: 0, episodeNumber: 1 });
	});
	it.each([
		{ kind: 'movie' as const, title: ' ' },
		{ kind: 'movie' as const, title: 'x'.repeat(201) },
		{ kind: 'series' as const, title: 'Show', episodeNumber: 2 },
		{ kind: 'series' as const, title: 'Show', seasonNumber: 1 },
		{ kind: 'series' as const, title: 'Show', seasonNumber: -1, episodeNumber: 1 },
		{ kind: 'series' as const, title: 'Show', seasonNumber: 1, episodeNumber: 0 },
		{ kind: 'series' as const, title: 'Show', seasonNumber: 1.5, episodeNumber: 2 },
		{ kind: 'movie' as const, title: 'Film', seasonNumber: 1, episodeNumber: 2 }
	])('rejects incomplete or invalid identity without leaving partial records: %j', async args => {
		const t = convexTest(schema, modules);
		await expect(t.mutation(internal.identity.confirm, args)).rejects.toThrow();
		expect(await t.run(ctx => ctx.db.query('works').collect())).toEqual([]);
	});
	it('suggests existing titles without fuzzy-merging a different title', async () => {
		const t = convexTest(schema, modules);
		const one = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Moon' });
		const two = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Moonlight' });
		expect(one.workId).not.toBe(two.workId);
		await learnsub(t, one.workId); await learnsub(t, two.workId);
		expect(await t.query(api.identity.suggest, { title: 'moon', kind: 'movie' })).toEqual([
			{ id: one.workId, title: 'Moon', kind: 'movie' }, { id: two.workId, title: 'Moonlight', kind: 'movie' }
		]);
		expect(await t.query(api.identity.suggest, { title: 'moon', kind: 'series' })).toEqual([]);
	});
	it('reuses old provider work IDs and episode hierarchy without consulting the provider', async () => {
		const t = convexTest(schema, modules);
		const [seriesId, episodeId] = await t.run(async ctx => {
			const seriesId = await ctx.db.insert('works', legacy('series', 20, 'Show'));
			return [seriesId, await ctx.db.insert('works', { ...legacy('episode', 21, 'Old episode title'), seriesId, seasonNumber: 1, episodeNumber: 2 })];
		});
		expect(await t.mutation(internal.identity.confirm, { kind: 'series', title: 'Show', seasonNumber: 1, episodeNumber: 2, existingId: seriesId })).toMatchObject({ workId: episodeId });
		await learnsub(t, episodeId);
		expect(await t.query(api.identity.suggest, { title: 'show', kind: 'series' })).toEqual([{ id: seriesId, title: 'Show', kind: 'series' }]);
		expect(await t.run(ctx => ctx.db.query('works').collect())).toHaveLength(2);
	});
	it('requires explicit selection when legacy titles collide, and validates the selection', async () => {
		const t = convexTest(schema, modules);
		const [one, two] = await t.run(async ctx => [await ctx.db.insert('works', legacy('movie', 1, 'Same')), await ctx.db.insert('works', legacy('movie', 2, 'Same'))]);
		await t.run(async ctx => {
			for (const [i, workId] of [one, two].entries()) await entryAdded(ctx.db, await ctx.db.insert('entries', { workId, no: i + 1, title: 'Same', lang: 'ja', edition: `Edition ${i + 1}`, minutes: 90, srcCues: 1, enCues: 1, words: 1, units: 1, timingsKey: 'fixture', search: 'Same' }));
		});
		expect(await t.query(api.identity.suggest, { kind: 'movie', title: 'Same' })).toEqual([
			{ id: one, title: 'Same', kind: 'movie', examples: [{ no: 1, edition: 'Edition 1' }] },
			{ id: two, title: 'Same', kind: 'movie', examples: [{ no: 2, edition: 'Edition 2' }] }
		]);
		const separate = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Same' });
		expect([one, two]).not.toContain(separate.workId);
		expect(await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Same', existingId: two })).toMatchObject({ workId: two });
		await expect(t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Different', existingId: one })).rejects.toThrow();
		await expect(t.mutation(internal.identity.confirm, { kind: 'series', title: 'Same', seasonNumber: 1, episodeNumber: 1, existingId: one })).rejects.toThrow();
	});
});

it('creates and reuses other video as a standalone identity', async () => {
 const t = convexTest(schema, modules);
 const created = await t.mutation(internal.identity.confirm, { kind: 'other', title: 'Concert video' });
 expect(await t.run(ctx => ctx.db.get(created.workId))).toMatchObject({ kind: 'other', title: 'Concert video' });
 await learnsub(t, created.workId);
 expect(await t.query(api.identity.playable, { rootId: created.workId })).toBe(created.workId);
 expect(await t.query(api.identity.suggest, { title: 'Concert', kind: 'other' })).toMatchObject([{ id: created.workId, kind: 'other' }]);
 expect(await t.run(ctx => ctx.db.query('works').collect())).toHaveLength(1);
});

it('suggests only identities with learnsubs, so works from abandoned uploads stay out of the picker', async () => {
	const t = convexTest(schema, modules);
	const abandoned = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Junk title' });
	expect(await t.query(api.identity.suggest, { title: 'junk', kind: 'movie' })).toEqual([]);
	await learnsub(t, abandoned.workId);
	expect(await t.query(api.identity.suggest, { title: 'junk', kind: 'movie' })).toEqual([{ id: abandoned.workId, title: 'Junk title', kind: 'movie' }]);
});
