import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { manualMetadata } from '../src/lib/library/metadata';
import { entryAdded } from './entries';
import type { DatabaseWriter } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { layered, deliver, entryEvents, asDispatched } from './jobs.fixture';
vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn() } }));
/** Inserts an entry and lists it, as jobs do. */
async function add(db: DatabaseWriter, fields: Omit<Doc<'entries'>, '_id' | '_creationTime'>) {
	const id = await db.insert('entries', fields);
	await entryAdded(db, id);
	return id;
}
const modules = { './_generated/server.js': () => import('./_generated/server'), './identity.ts': () => import('./identity'), './jobs.ts': () => import('./jobs'), './settings.ts': () => import('./settings'), './library.ts': () => import('./library') };
const draft = { kind: 'movie' as const, title: 'Same title', qid: 'Q1' };
const job = { fp: 'fp', size: 1, lang: 'ja' as const, title: 'Untrusted browser title', minutes: 90, audioTrack: 1, key: 'a'.repeat(64), ...layered };
beforeEach(() => { vi.stubEnv('PIPELINE_FORMAT_VERSION', '5'); });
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
// As Wikidata gives Q136691804: labels only, no title (P1476) and no original language (P364), so none is native.
const world = { ...manualMetadata('Another World'), kind: 'movie' as const, qid: 'Q2', titles: [{ language: 'en', text: 'Another World' }, { language: 'mul', text: 'Another World' }, { language: 'zh', text: '世外' }] };
const worldDraft = { kind: 'movie' as const, title: 'Another World', qid: 'Q2' };
it('takes the label in the recording\'s language as the native title when the provider marks none', async () => {
	const t = convexTest(schema, modules);
	await t.run(ctx => ctx.db.insert('metadataEntities', { qid: 'Q2', data: world }));
	const jobId = await t.mutation(api.jobs.create, { ...job, lang: 'yue', identity: worldDraft });
	const { record, work, cached } = await t.run(async ctx => {
		const record = (await ctx.db.get(jobId))!;
		return { record, work: (await ctx.db.get(record.workId!))!, cached: (await ctx.db.query('metadataEntities').unique())!.data };
	});
	expect(record.title).toBe('世外');
	expect(work.title).toBe('世外');
	expect(work.metadata?.titles.filter(t => t.native).map(t => t.text)).toEqual(['世外']);
	expect(cached).toEqual(world);
});
/** An unverified work with entries in `langs`, numbered from 1. */
async function unverified(t: TestConvex<typeof schema>, langs: string[]) {
	const { workId } = await t.mutation(internal.identity.confirm, { title: 'Another World', kind: 'movie' });
	const entries = await t.run(async ctx => {
		await ctx.db.insert('metadataEntities', { qid: 'Q2', data: world });
		const ids = [];
		for (const [i, lang] of langs.entries()) ids.push(await add(ctx.db, { no: i + 1, workId, title: 'Another World', lang, minutes: 90 }));
		return ids;
	});
	return { workId, entries };
}
const originalOf = async (t: TestConvex<typeof schema>, workId: Id<'works'>) => {
	const work = (await t.run(ctx => ctx.db.get(workId)))!;
	return { title: work.title, native: work.metadata?.titles.filter(t => t.native).map(t => t.language) };
};
it('takes the earliest recording\'s language when an admin enriches through a later one (a dub)', async () => {
	const t = convexTest(schema, modules);
	const { workId, entries } = await unverified(t, ['yue', 'en']);
	await t.mutation(internal.library.applyIdentity, { entryId: entries[1], draft: worldDraft, enrich: true });
	expect(await originalOf(t, workId)).toEqual({ title: '世外', native: ['zh'] });
	await t.mutation(internal.library.applyIdentity, { entryId: entries[1], draft: worldDraft, enrich: true });
	expect(await originalOf(t, workId)).toEqual({ title: '世外', native: ['zh'] });
});
it('corrects an original taken from a dub once the dub is moved away and the work enriched again', async () => {
	const t = convexTest(schema, modules);
	const { workId, entries } = await unverified(t, ['en', 'yue']);
	await t.mutation(internal.library.applyIdentity, { entryId: entries[0], draft: worldDraft, enrich: true });
	expect(await originalOf(t, workId)).toEqual({ title: 'Another World', native: ['en'] });
	const other = await t.mutation(internal.identity.confirm, { title: 'Dub', kind: 'movie' });
	await t.mutation(internal.library.linkEntry, { entryId: entries[0], workId: other.workId });
	await t.mutation(internal.library.applyIdentity, { entryId: entries[1], draft: worldDraft, enrich: true });
	expect(await originalOf(t, workId)).toEqual({ title: '世外', native: ['zh'] });
});
it('keeps same-title unverified works distinct unless explicitly selected', async () => {
	const t = convexTest(schema, modules);
	const first = await t.mutation(internal.identity.confirm, { title: 'Same', kind: 'movie' });
	const second = await t.mutation(internal.identity.confirm, { title: 'Same', kind: 'movie' });
	expect(first.workId).not.toBe(second.workId);
	expect(await t.mutation(internal.identity.confirm, { title: 'Same', kind: 'movie', existingId: first.workId })).toEqual(first);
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
	const t = convexTest(schema, modules);
	const { workId } = await t.mutation(internal.identity.confirm, { title: 'Old title', kind: 'movie' });
	const entryId = await t.run(async ctx => {
		await ctx.db.insert('metadataEntities', { qid: 'Q1', data: { ...manualMetadata('Native title'), kind: 'movie', qid: 'Q1', aliases: [{ language: 'fr', text: 'Autre titre' }], genres: [{ id: 'Q130232', labels: [{ language: 'en', text: 'Drama' }] }] } });
		return add(ctx.db, { no: 1, workId, title: 'Old title', lang: 'ja', minutes: 90 });
	});
	await t.mutation(internal.library.applyIdentity, { entryId, draft, enrich: true });
	expect((await t.run(ctx => ctx.db.get(entryId)))?.workId).toBe(workId);
	expect((await t.query(api.library.browse, { q: 'autre', genre: 'Q130232' })).items).toMatchObject([{ id: workId, title: 'Native title' }]);
	expect((await t.query(api.library.facets, {})).genres).toEqual([{ id: 'Q130232', labels: [{ language: 'en', text: 'Drama' }] }]);
	const other = await t.mutation(internal.identity.confirm, { title: 'Another', kind: 'movie' });
	await t.run(ctx => ctx.db.patch(entryId, { workId: other.workId }));
	await expect(t.mutation(internal.library.applyIdentity, { entryId, draft, enrich: true })).rejects.toThrow(/site\.providerExists/);
	await t.mutation(internal.library.applyIdentity, { entryId, draft, enrich: false });
	expect((await t.run(ctx => ctx.db.get(entryId)))?.workId).toBe(workId);
});
it('an entry linked to another work loses the spoken-language title it had, and one enriched in place keeps it', async () => {
	const t = convexTest(schema, modules);
	const { workId } = await t.mutation(internal.identity.confirm, { title: 'Old title', kind: 'movie' });
	const entryId = await t.run(async ctx => {
		await ctx.db.insert('metadataEntities', { qid: 'Q1', data: { ...manualMetadata('Native title'), kind: 'movie', qid: 'Q1' } });
		return add(ctx.db, { no: 1, workId, title: 'Old title', titleSrc: 'Titre ancien', lang: 'fr', minutes: 90 });
	});
	await t.mutation(internal.library.applyIdentity, { entryId, draft, enrich: true });
	expect(await t.run(ctx => ctx.db.get(entryId))).toMatchObject({ workId, titleSrc: 'Titre ancien' });
	const other = await t.mutation(internal.identity.confirm, { title: 'Another', kind: 'movie' });
	await t.mutation(internal.library.applyIdentity, { entryId, draft: { title: 'Another', kind: 'movie', existingId: other.workId }, enrich: false });
	const moved = await t.run(ctx => ctx.db.get(entryId));
	expect(moved?.workId).toBe(other.workId);
	expect(moved).not.toHaveProperty('titleSrc');
	expect((await t.query(api.library.browse, { q: 'ancien' })).items).toEqual([]);
});
it('uses the enriched series title for every existing episode and newly created job', async () => {
	const t = convexTest(schema, modules);
	const first = await t.mutation(internal.identity.confirm, { title: 'Legacy title', kind: 'series', seasonNumber: 1, episodeNumber: 1 });
	const rootId = (await t.run(ctx => ctx.db.get(first.workId)))!.seriesId!;
	const second = await t.mutation(internal.identity.confirm, { title: 'Legacy title', kind: 'series', seasonNumber: 1, episodeNumber: 2, existingId: rootId });
	const entryId = await t.run(async ctx => {
		await ctx.db.insert('metadataEntities', { qid: 'Q1', data: { ...manualMetadata('原題'), kind: 'series', qid: 'Q1' } });
		const fields = { title: 'Legacy title', lang: 'ja' as const, minutes: 24 };
		await add(ctx.db, { ...fields, no: 2, workId: second.workId });
		return add(ctx.db, { ...fields, no: 1, workId: first.workId });
	});
	await t.mutation(internal.library.applyIdentity, { entryId, draft: { title: 'Native', kind: 'series', qid: 'Q1', seasonNumber: 1, episodeNumber: 1 }, enrich: true });
	expect((await t.run(ctx => ctx.db.get(entryId)))?.workId).toBe(first.workId);
	// Every entry of the series keeps its copy of the new identity, the other episode's too.
	const copies = await t.run(ctx => ctx.db.query('entries').collect());
	expect(copies.map(e => [e.no, e.title, e.media?.titles[0].text])).toEqual([[2, '原題 · S01E02', '原題'], [1, '原題 · S01E01', '原題']]);
	expect((await t.query(api.library.browse, { q: '原題' })).items).toMatchObject([{ id: rootId, title: '原題', entryCount: 2 }]);
	expect((await t.query(api.library.work, { id: second.workId }))?.title).toBe('原題 · S01E02');
	expect((await t.query(api.library.work, { id: rootId }))?.seasons[0].episodes.map(e => e.title)).toEqual(['原題 · S01E01', '原題 · S01E02']);
	for (const selection of [{ workId: second.workId }, { identity: { title: 'Native', kind: 'series' as const, qid: 'Q1', seasonNumber: 1, episodeNumber: 2 } }]) {
		const jobId = await t.mutation(api.jobs.create, { ...job, ...selection });
		expect((await t.run(ctx => ctx.db.get(jobId)))?.title).toBe('原題 · S01E02');
		await asDispatched(t, jobId);
		await deliver(t, jobId, entryEvents(jobId));
		const archived = (await t.run(ctx => ctx.db.get(jobId)))!.entryId!;
		expect(await t.run(ctx => ctx.db.get(archived))).toMatchObject({ title: '原題 · S01E02', workId: second.workId, media: { seriesQid: 'Q1', seasonNumber: 1, episodeNumber: 2 } });
	}
});
it('finds provider romanizations without accents in browse and creation suggestions, and exports them to jobs', async () => {
 const t = convexTest(schema, modules);
 const reading = { text: 'Wòhǔ Cánglóng', language: 'cmn', source: 'wikidata' as const, property: 'P1721', scheme: 'Hanyu Pinyin' };
 await t.run(ctx => ctx.db.insert('metadataEntities', { qid: 'Q1', data: { ...manualMetadata('卧虎藏龙'), kind: 'movie', qid: 'Q1', titles: [{ language: 'zh', text: '卧虎藏龙', native: true, romanizations: [reading] }] } }));
 const id = await t.mutation(api.jobs.create, { ...job, identity: draft });
 const record = (await t.run(ctx => ctx.db.get(id)))!;
 await t.run(ctx => add(ctx.db, { no: 1, workId: record.workId, title: record.title, lang: 'ja', minutes: 90 }));
 expect((await t.query(api.identity.suggest, { title: 'wohu canglong', kind: 'movie' })).map(w => w.id)).toEqual([record.workId]);
 expect((await t.query(api.library.browse, { q: 'wohu canglong' })).items.map(w => w.id)).toEqual([record.workId]);
 expect(record.media?.titles[0].romanizations).toEqual([reading]);
});
it('allows only an authenticated selection of an existing provider alias and preserves it through refresh', async () => {
 const t = convexTest(schema, modules);
 const metadata = { ...manualMetadata('天幕のジャードゥーガル'), kind: 'movie' as const, qid: 'Q1', titles: [{ language: 'ja', text: '天幕のジャードゥーガル', native: true }], aliases: [{ language: 'en', text: 'Tenmaku no Jaadugar' }] };
 await t.run(ctx => ctx.db.insert('metadataEntities', { qid: 'Q1', data: metadata }));
 const jobId = await t.mutation(api.jobs.create, { ...job, identity: draft });
 const workId = (await t.run(ctx => ctx.db.get(jobId)))!.workId!;
 const entryId = await t.run(ctx => add(ctx.db, { no: 1, workId, title: metadata.titles[0].text, lang: 'ja', minutes: 90 }));
 const selection = { entryId, language: 'ja', title: metadata.titles[0].text, alias: { language: 'en', text: 'Tenmaku no Jaadugar' } };
 await expect(t.mutation(internal.library.setRomanization, { ...selection, alias: { language: 'en', text: 'Made up reading' } })).rejects.toThrow();
 const other = await t.run(ctx => add(ctx.db, { no: 2, workId, title: metadata.titles[0].text, lang: 'ja', minutes: 90 }));
 await t.mutation(internal.library.setRomanization, selection);
 const reading = { text: 'Tenmaku no Jaadugar', language: 'ja', source: 'wikidata', aliasLanguage: 'en' };
 expect((await t.query(api.library.work, { id: workId }))?.metadata?.titles[0].romanizations).toEqual([reading]);
 // Both entries of the work, not only the one selected, keep the reading.
 for (const id of [entryId, other]) expect((await t.run(ctx => ctx.db.get(id)))?.media?.titles[0].romanizations).toEqual([reading]);
 expect((await t.query(api.library.browse, { q: 'jaadugar' })).items.map(i => i.id)).toEqual([workId]);
 await t.mutation(internal.library.applyIdentity, { entryId, draft, enrich: true });
 expect((await t.query(api.library.work, { id: workId }))?.metadata?.titles[0].romanizations).toEqual([reading]);
 await t.mutation(internal.library.setRomanization, { ...selection, alias: undefined });
 expect((await t.query(api.library.work, { id: workId }))?.metadata?.titles[0].romanizations).toBeUndefined();
});

it('preserves other video through provider selection, job completion and library browsing', async () => {
 const t = convexTest(schema, modules);
 await t.run(ctx => ctx.db.insert('metadataEntities', { qid: 'Q1', data: { ...manualMetadata('Concert video'), kind: 'other', qid: 'Q1' } }));
 const id = await t.mutation(api.jobs.create, { ...job, identity: { ...draft, kind: 'other' } });
 const record = (await t.run(ctx => ctx.db.get(id)))!;
 expect(record.media).toMatchObject({ kind: 'other', qid: 'Q1' });
 await asDispatched(t, id);
 await deliver(t, id, entryEvents(id));
 expect((await t.query(api.library.browse, { kind: 'other' })).items).toMatchObject([{ id: record.workId, kind: 'other', title: 'Concert video' }]);
 expect((await t.query(api.library.work, { id: record.workId! }))?.seasons).toEqual([]);
});
