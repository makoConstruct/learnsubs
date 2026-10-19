import { afterEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { manualMetadata } from '../src/lib/library/metadata';
const modules = { './_generated/server.js': () => import('./_generated/server'), './identity.ts': () => import('./identity'), './jobs.ts': () => import('./jobs'), './settings.ts': () => import('./settings'), './library.ts': () => import('./library') };
const draft = { kind: 'movie' as const, title: 'Same title', qid: 'Q1' };
const job = { fp: 'fp', size: 1, fileName: 'file.mkv', lang: 'ja' as const, title: 'Untrusted browser title', minutes: 90, audioTrack: 1, key: 'a'.repeat(64) };
afterEach(() => vi.unstubAllEnvs());
it('commits provider identity with the job and concurrent requests converge by QID', async () => {
	const t = convexTest(schema, modules);
	await t.run(ctx => ctx.db.insert('metadataEntities', { qid: 'Q1', data: { ...manualMetadata('Native title'), kind: 'movie', qid: 'Q1' } }));
	const jobs = await Promise.all([t.mutation(api.jobs.create, { ...job, identity: draft }), t.mutation(api.jobs.create, { ...job, identity: draft, fp: 'another' })]);
	const records = await t.run(async ctx => Promise.all(jobs.map(id => ctx.db.get(id))));
	expect(records[0]?.workId).toBe(records[1]?.workId);
	expect(records[0]).toMatchObject({ title: 'Native title', media: { version: 1, qid: 'Q1', verification: 'provider-linked' } });
	expect(await t.run(ctx => ctx.db.query('works').collect())).toHaveLength(1);
});
it('keeps same-title unverified works distinct unless explicitly selected', async () => {
	const t = convexTest(schema, modules);
	const first = await t.mutation(api.identity.confirm, { title: 'Same', kind: 'movie' });
	const second = await t.mutation(api.identity.confirm, { title: 'Same', kind: 'movie' });
	expect(first.workId).not.toBe(second.workId);
	expect(await t.mutation(api.identity.confirm, { title: 'Same', kind: 'movie', existingId: first.workId })).toEqual(first);
});
it('rejects an unhydrated provider, missing manual choice and invalid episode without partial writes', async () => {
	const t = convexTest(schema, modules);
	await expect(t.mutation(api.jobs.create, { ...job, identity: draft })).rejects.toThrow();
	await expect(t.mutation(api.jobs.create, { ...job, identity: { title: 'Manual', kind: 'movie' } })).rejects.toThrow();
	await expect(t.mutation(api.jobs.create, { ...job, identity: { title: 'Show', kind: 'series', unverified: true, episodeNumber: 2 } })).rejects.toThrow();
	expect(await t.run(ctx => ctx.db.query('works').collect())).toHaveLength(0);
	expect(await t.run(ctx => ctx.db.query('jobs').collect())).toHaveLength(0);
});
it('enriches reviewed records without changing IDs, exposes aliases/genres and rejects implicit merges', async () => {
	vi.stubEnv('CONSOLE_KEY', 'admin');
	const t = convexTest(schema, modules);
	const { workId } = await t.mutation(api.identity.confirm, { title: 'Old title', kind: 'movie' });
	const entryId = await t.run(async ctx => {
		await ctx.db.insert('metadataEntities', { qid: 'Q1', data: { ...manualMetadata('Native title'), kind: 'movie', qid: 'Q1', aliases: [{ language: 'fr', text: 'Autre titre' }], genres: [{ id: 'Q130232', labels: [{ language: 'en', text: 'Drama' }] }] } });
		return ctx.db.insert('entries', { no: 1, workId, title: 'Old title', lang: 'ja', edition: 'edition', minutes: 90, srcCues: 1, enCues: 1, words: 1, units: 1, timingsKey: 'fixture', search: 'Old title' });
	});
	await expect(t.mutation(api.library.applyIdentity, { key: 'wrong', entryId, draft, enrich: true })).rejects.toThrow();
	await t.mutation(api.library.applyIdentity, { key: 'admin', entryId, draft, enrich: true });
	expect((await t.run(ctx => ctx.db.get(entryId)))?.workId).toBe(workId);
	expect((await t.query(api.library.browse, { q: 'autre', genre: 'Q130232' })).items).toMatchObject([{ id: workId, title: 'Native title' }]);
	expect((await t.query(api.library.facets, {})).genres).toEqual([{ id: 'Q130232', labels: [{ language: 'en', text: 'Drama' }] }]);
	const other = await t.mutation(api.identity.confirm, { title: 'Another', kind: 'movie' });
	await t.run(ctx => ctx.db.patch(entryId, { workId: other.workId }));
	await expect(t.mutation(api.library.applyIdentity, { key: 'admin', entryId, draft, enrich: true })).rejects.toThrow(/already exists/);
	await t.mutation(api.library.applyIdentity, { key: 'admin', entryId, draft, enrich: false });
	expect((await t.run(ctx => ctx.db.get(entryId)))?.workId).toBe(workId);
});
it('uses the enriched series title for every existing episode and newly created job', async () => {
	vi.stubEnv('CONSOLE_KEY', 'admin');
	const t = convexTest(schema, modules);
	const first = await t.mutation(api.identity.confirm, { title: 'Legacy title', kind: 'series', seasonNumber: 1, episodeNumber: 1 });
	const rootId = (await t.run(ctx => ctx.db.get(first.workId)))!.seriesId!;
	const second = await t.mutation(api.identity.confirm, { title: 'Legacy title', kind: 'series', seasonNumber: 1, episodeNumber: 2, existingId: rootId });
	const entryId = await t.run(async ctx => {
		await ctx.db.insert('metadataEntities', { qid: 'Q1', data: { ...manualMetadata('原題'), kind: 'series', qid: 'Q1' } });
		const fields = { title: 'Legacy title', lang: 'ja' as const, edition: 'edition', minutes: 24, srcCues: 1, enCues: 1, words: 1, units: 1, timingsKey: 'fixture', search: 'Legacy title' };
		await ctx.db.insert('entries', { ...fields, no: 2, workId: second.workId });
		return ctx.db.insert('entries', { ...fields, no: 1, workId: first.workId });
	});
	await t.mutation(api.library.applyIdentity, { key: 'admin', entryId, draft: { title: 'Native', kind: 'series', qid: 'Q1', seasonNumber: 1, episodeNumber: 1 }, enrich: true });
	expect((await t.run(ctx => ctx.db.get(entryId)))?.workId).toBe(first.workId);
	expect((await t.query(api.library.work, { id: second.workId }))?.title).toBe('原題 · S01E02');
	expect((await t.query(api.library.work, { id: rootId }))?.seasons[0].episodes.map(e => e.title)).toEqual(['原題 · S01E01', '原題 · S01E02']);
	for (const selection of [{ workId: second.workId }, { identity: { title: 'Native', kind: 'series' as const, qid: 'Q1', seasonNumber: 1, episodeNumber: 2 } }]) {
		const jobId = await t.mutation(api.jobs.create, { ...job, ...selection });
		expect((await t.run(ctx => ctx.db.get(jobId)))?.title).toBe('原題 · S01E02');
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'done', timingsKey: 'fixture.lse', entry: { edition: 'DVD', srcCues: 1, enCues: 1, words: 1, units: 1 } }] });
		const archived = (await t.run(ctx => ctx.db.get(jobId)))!.entryId!;
		expect(await t.run(ctx => ctx.db.get(archived))).toMatchObject({ title: '原題 · S01E02', workId: second.workId, media: { seriesQid: 'Q1', seasonNumber: 1, episodeNumber: 2 } });
	}
});
