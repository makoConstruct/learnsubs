import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { DatabaseWriter } from './_generated/server';
import { manualMetadata } from '../src/lib/library/metadata';

const { deleted } = vi.hoisted(() => ({ deleted: [] as string[] }));
vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn(async (_: unknown, key: string) => { deleted.push(key); }) } }));
const modules = { './_generated/server.js': () => import('./_generated/server'), './cleanup.ts': () => import('./cleanup'), './settings.ts': () => import('./settings'), './jobs.ts': () => import('./jobs'), './entries.ts': () => import('./entries'), './library.ts': () => import('./library') };
beforeEach(() => { vi.useFakeTimers(); deleted.length = 0; vi.stubEnv('CONVEX_CLOUD_URL', 'https://usable-guineapig-437.convex.cloud'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

/** A source and a current translation, under `prefix`. */
async function layers(ctx: { db: DatabaseWriter }, entryId: Id<'entries'>, prefix: string, words = 5) {
	const sourceId = await ctx.db.insert('sources', { entryId, kind: 'transcript', object: `${prefix}/source.lse`, engine: { unknown: 'migrated' }, anchorOffsetSeconds: 0, cues: 2, words });
	await ctx.db.insert('translations', { sourceId, entryId, kind: 'gloss', language: 'en', object: `${prefix}/en.lse`, engine: { unknown: 'migrated' }, cues: 2, units: 2, current: true });
	return sourceId;
}
const OLD = { srcCues: 2, enCues: 2, words: 5, units: 2, formatVersion: 3, sealed: true, generated: ['src' as const], translations: [{ kind: 'gloss' as const, language: 'en', cues: 2 }] };
const fields = { title: 'Film', lang: 'ja' as const, edition: 'e', minutes: 1 };
const GONE = ['timingsKey', 'translations', 'srcCues', 'enCues', 'words', 'units', 'formatVersion', 'sealed', 'generated'];
const run = async (t: ReturnType<typeof test>) => {
	await t.mutation(internal.cleanup.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
};
const test = () => convexTest(schema, modules);

it('clears out what the database kept before 2026-10-25, and leaves clean rows alone', async () => {
	const t = convexTest(schema, modules);
	const china = { id: 'Q148', labels: [{ language: 'en', text: 'China' }, { language: 'ace', text: 'Rèpublik Rakyat Cina' }] };
	const metadata = { ...manualMetadata('Film'), qid: 'Q1', kind: 'movie' as const, countries: [china] };
	const ids = await t.run(async (ctx) => {
		const work = await ctx.db.insert('works', { kind: 'movie', title: 'Film', metadata, search: 'Film', updatedAt: 1 });
		await ctx.db.insert('metadataEntities', { qid: 'Q1', data: metadata });
		const old = await ctx.db.insert('metadataRequests', { key: 'old', params: {}, ttl: 1, status: 'done', attempts: 1, expiresAt: 1, data: { search: [] } });
		const fresh = await ctx.db.insert('metadataRequests', { key: 'new', params: {}, ttl: 1, status: 'done', attempts: 1, expiresAt: 1 });
		const job = await ctx.db.insert('jobs', { fp: 'f', size: 1, fileName: 'f.mkv', lang: 'ja', title: 'Film', minutes: 1, status: 'done', stages: [], inputs: [], run: 'abc', seq: 3, outputs: [{ role: 'timings', key: 'old.json' }] });
		const entry = await ctx.db.insert('entries', { no: 1, title: 'Film', lang: 'ja', edition: 'e', minutes: 1, search: 'Film e' });
		await layers(ctx, entry, 'layers/1');
		const stages = [{ id: 'extract', name: 'Extract', where: 'browser' as const, done: 0, total: 0, unit: 'MB', state: 'todo' as const }];
		await ctx.db.insert('jobs', { fp: 'gone', size: 1, fileName: 'f.mkv', lang: 'ja', title: 'Gone', minutes: 1, status: 'failed', stages, inputs: [], finishedAt: 1 });
		await ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [], freeAnon: 7, freeAccount: 9, minimumClientVersion: 4 });
		await ctx.db.insert('counters', { name: 'freeAccount', value: 8 }); // a start since the release
		return { work, old, fresh, job, entry };
	});
	await t.mutation(internal.cleanup.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(deleted).toEqual(['old.json']);
	await t.run(async (ctx) => {
		expect((await ctx.db.get(ids.work))!.metadata!.countries[0].labels).toEqual([{ language: 'en', text: 'China' }]);
		expect((await ctx.db.query('metadataEntities').first())!.data.countries[0].labels).toHaveLength(1);
		expect([await ctx.db.get(ids.old), await ctx.db.get(ids.fresh)]).toEqual([null, expect.objectContaining({ key: 'new' })]);
		expect(await ctx.db.get(ids.job)).not.toHaveProperty('seq');
		expect(await ctx.db.get(ids.job)).not.toHaveProperty('outputs');
		expect((await ctx.db.query('jobs').collect()).map((j) => j.title)).toEqual(['Film']); // the abandoned upload went
		expect(await ctx.db.get(ids.entry)).not.toHaveProperty('search');
		expect(await ctx.db.query('settings').first()).not.toHaveProperty('freeAnon');
		expect(await ctx.db.query('settings').first()).not.toHaveProperty('minimumClientVersion');
		expect(Object.fromEntries((await ctx.db.query('counters').collect()).map((c) => [c.name, c.value]))).toEqual({ freeAnon: 7, freeAccount: 8 });
	});
});

describe('the old layout', () => {
	it('goes from an entry whose layers are in place: its file, revisions, attempts and fields, and nothing else', async () => {
		const t = test();
		const { id, wanted } = await t.run(async (ctx) => {
			const id = await ctx.db.insert('entries', { ...fields, ...OLD, no: 1, workId: undefined, audioTrack: 2, timingsKey: 'learnsubs/old.lse' });
			await layers(ctx, id, 'layers/1');
			await ctx.db.insert('entryRevisions', { entryId: id, version: 1, timingsKey: 'learnsubs/v1.lse', sealed: true });
			await ctx.db.insert('upgradeAttempts', { entryId: id, version: 4, sourceKey: 'learnsubs/old.lse', sourceVersion: 3, outputKey: 'layers/x/', objects: ['layers/x/source.lse', 'layers/x/translation-0.lse'] });
			await ctx.db.insert('upgradeAttempts', { entryId: id, version: 3, sourceKey: 'learnsubs/old.lse', sourceVersion: 2, outputKey: 'learnsubs/attempt.lse' }); // from before `objects`
			await ctx.db.insert('entryKeys', { entryId: id, wrappedKey: 'w', context: 'c' });
			await ctx.db.insert('files', { fp: 'fp', size: 1, entryId: id });
			return { id, wanted: ['layers/x/source.lse', 'layers/x/translation-0.lse', 'learnsubs/attempt.lse', 'learnsubs/old.lse', 'learnsubs/v1.lse'] };
		});
		await run(t);
		expect([...deleted].sort()).toEqual(wanted);
		await t.run(async (ctx) => {
			const entry = await ctx.db.get(id);
			for (const field of GONE) expect(entry).not.toHaveProperty(field);
			expect(entry).toMatchObject({ ...fields, no: 1, audioTrack: 2 });
			expect(await ctx.db.query('entryRevisions').collect()).toEqual([]);
			expect(await ctx.db.query('upgradeAttempts').collect()).toEqual([]);
			expect(await ctx.db.query('entryKeys').collect()).toHaveLength(1);
			expect(await ctx.db.query('files').collect()).toHaveLength(1);
			expect(await ctx.db.query('sources').collect()).toHaveLength(1);
			expect(await ctx.db.query('translations').collect()).toHaveLength(1);
		});
	});
	it.each([
		['no source', false, false],
		['a source with no translation', true, false],
		['a source whose translations are all replaced', true, true]
	])('leaves an entry with %s completely alone, and logs its number', async (_, source, replaced) => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const t = test();
		const id = await t.run(async (ctx) => {
			const id = await ctx.db.insert('entries', { ...fields, ...OLD, no: 7, search: 'kept', timingsKey: 'learnsubs/old.lse' });
			if (source) {
				const sourceId = await ctx.db.insert('sources', { entryId: id, kind: 'subtitles', object: 'layers/7/source.lse', engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 1 });
				if (replaced) await ctx.db.insert('translations', { sourceId, entryId: id, kind: 'gloss', language: 'en', object: 'layers/7/en.lse', engine: {}, cues: 1, units: 1, current: false });
			}
			await ctx.db.insert('entryRevisions', { entryId: id, version: 1, timingsKey: 'learnsubs/v1.lse', sealed: true });
			await ctx.db.insert('upgradeAttempts', { entryId: id, version: 4, sourceKey: 'learnsubs/old.lse', sourceVersion: 3, outputKey: 'layers/x/', objects: ['layers/x/source.lse'] });
			return id;
		});
		const before = await t.run((ctx) => ctx.db.get(id));
		await run(t);
		expect(deleted).toEqual([]);
		await t.run(async (ctx) => {
			expect(await ctx.db.get(id)).toEqual(before);
			expect(await ctx.db.query('entryRevisions').collect()).toHaveLength(1);
			expect(await ctx.db.query('upgradeAttempts').collect()).toHaveLength(1);
		});
		expect(log.mock.calls.flat().join('\n')).toMatch(/\b7\b/);
		log.mockRestore();
	});
	it('clears a new-style entry, which has no old file, and deletes nothing', async () => {
		const t = test();
		const id = await t.run(async (ctx) => {
			const id = await ctx.db.insert('entries', { ...fields, ...OLD, no: 2, formatVersion: 4 });
			await layers(ctx, id, 'layers/2');
			return id;
		});
		await run(t);
		expect(deleted).toEqual([]);
		const entry = await t.run((ctx) => ctx.db.get(id));
		for (const field of GONE) expect(entry).not.toHaveProperty(field);
	});
	it('never deletes an object a layer row uses, this entry\'s or another\'s, and whether it\'s current or not', async () => {
		const t = test();
		await t.run(async (ctx) => {
			const id = await ctx.db.insert('entries', { ...fields, ...OLD, no: 3, timingsKey: 'layers/3/source.lse' }); // its old key is its own source
			const sourceId = await layers(ctx, id, 'layers/3');
			await ctx.db.insert('translations', { sourceId, entryId: id, kind: 'gloss', language: 'de', object: 'layers/3/replaced.lse', engine: {}, cues: 1, units: 1, current: false });
			await ctx.db.insert('entryRevisions', { entryId: id, version: 1, timingsKey: 'layers/3/en.lse', sealed: true }); // its own translation
			await ctx.db.insert('entryRevisions', { entryId: id, version: 2, timingsKey: 'layers/4/source.lse', sealed: true }); // another entry's source
			await ctx.db.insert('entryRevisions', { entryId: id, version: 3, timingsKey: 'learnsubs/gone.lse', sealed: true });
			await ctx.db.insert('upgradeAttempts', { entryId: id, version: 4, sourceKey: 'k', sourceVersion: 3, outputKey: 'layers/', objects: ['layers/3/replaced.lse', 'layers/4/en.lse', 'layers/x.lse'] });
			const other = await ctx.db.insert('entries', { ...fields, no: 4 });
			await layers(ctx, other, 'layers/4');
		});
		await run(t);
		expect([...deleted].sort()).toEqual(['layers/x.lse', 'learnsubs/gone.lse']);
	});
	it('does the same for a job\'s old results', async () => {
		const t = test();
		await t.run(async (ctx) => {
			const id = await ctx.db.insert('entries', { ...fields, no: 1 });
			await layers(ctx, id, 'layers/1');
			await ctx.db.insert('jobs', { fp: 'f', size: 1, fileName: 'f.mkv', lang: 'ja', title: 'Film', minutes: 1, status: 'done', stages: [], inputs: [],
				outputs: [{ role: 'timings', key: 'layers/1/source.lse' }, { role: 'old', key: 'old.json' }] });
		});
		await run(t);
		expect(deleted).toEqual(['old.json']);
	});
	it('does nothing to rows already clean, or the second time, and pages through more than one transaction holds', async () => {
		const t = test();
		const ids = await t.run(async (ctx) => {
			const ids = [];
			for (let no = 1; no <= 120; no++) {
				const id = await ctx.db.insert('entries', { ...fields, ...OLD, no, timingsKey: `learnsubs/${no}.lse` });
				await layers(ctx, id, `layers/${no}`);
				ids.push(id);
			}
			return ids;
		});
		await run(t);
		expect(new Set(deleted).size).toBe(120);
		deleted.length = 0;
		const snapshot = () => t.run(async (ctx) => Promise.all(ids.map((id) => ctx.db.get(id))));
		const before = await snapshot();
		expect(before.filter((e) => 'timingsKey' in e!)).toEqual([]);
		await run(t);
		expect(deleted).toEqual([]);
		expect(await snapshot()).toEqual(before);
	});
	it('keeps the totals as they are, before and after, and backfill gets the same', async () => {
		const t = test();
		const add = (no: number, words: number) => t.run(async (ctx) => {
			const id = await ctx.db.insert('entries', { ...fields, ...OLD, no, words, timingsKey: `learnsubs/${no}.lse` });
			await layers(ctx, id, `layers/${no}`, words);
		});
		await add(1, 100); await add(2, 20);
		const backfill = async () => { await t.mutation(internal.entries.backfill, {}); await t.finishAllScheduledFunctions(vi.runAllTimers); };
		await backfill();
		const before = await t.query(api.entries.totals, {});
		expect(before).toEqual({ count: 2, words: 120 });
		await run(t);
		expect(await t.query(api.entries.totals, {})).toEqual(before);
		await backfill();
		expect(await t.query(api.entries.totals, {})).toEqual(before);
	});
	it('leaves viewers the same word counts, read from the entry\'s first source', async () => {
		const t = test();
		const { id, workId } = await t.run(async (ctx) => {
			const workId = await ctx.db.insert('works', { kind: 'movie', title: 'Film', search: 'Film', updatedAt: 1 });
			const id = await ctx.db.insert('entries', { ...fields, ...OLD, no: 1, workId, words: 999, timingsKey: 'learnsubs/1.lse' });
			await layers(ctx, id, 'layers/1', 120);
			await layers(ctx, id, 'layers/1b', 7); // a later source isn't the count
			await ctx.db.insert('files', { fp: 'fp', size: 1, entryId: id });
			return { id, workId };
		});
		const read = async () => [(await t.query(api.entries.byNo, { no: 1 }))!.words, (await t.query(api.entries.byId, { id }))!.words,
			(await t.query(api.entries.byFile, { fp: 'fp' }))[0].entry.words, (await t.query(api.library.work, { id: workId }))!.entries[0].words];
		expect(await read()).toEqual([120, 120, 120, 120]);
		await run(t);
		expect(await read()).toEqual([120, 120, 120, 120]);
	});
	it.each(['http://127.0.0.1:3210', 'https://some-other-123.convex.cloud', ''])('deletes nothing and leaves the old layout on a deployment that isn\'t prod (%s)', async (url) => {
		vi.stubEnv('CONVEX_CLOUD_URL', url);
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const t = test();
		const { id, job } = await t.run(async (ctx) => {
			const id = await ctx.db.insert('entries', { ...fields, ...OLD, no: 9, timingsKey: 'learnsubs/shared.lse' });
			await layers(ctx, id, 'layers/9');
			await ctx.db.insert('entryRevisions', { entryId: id, version: 1, timingsKey: 'learnsubs/v1.lse', sealed: true });
			const job = await ctx.db.insert('jobs', { fp: 'f', size: 1, fileName: 'f.mkv', lang: 'ja', title: 'Film', minutes: 1, status: 'done', stages: [], inputs: [], outputs: [{ role: 'old', key: 'old.json' }], run: 'r' });
			return { id, job };
		});
		const before = await t.run((ctx) => ctx.db.get(id));
		await run(t);
		expect(deleted).toEqual([]);
		await t.run(async (ctx) => {
			expect(await ctx.db.get(id)).toEqual(before);
			expect(await ctx.db.query('entryRevisions').collect()).toHaveLength(1);
			expect(await ctx.db.get(job)).toMatchObject({ outputs: [{ role: 'old', key: 'old.json' }] });
			expect(await ctx.db.get(job)).not.toHaveProperty('run'); // what deletes no object still goes
		});
		expect(log.mock.calls.flat().join('\n')).toMatch(/isn't prod/);
		log.mockRestore();
	});
});
