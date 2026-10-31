import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { internal } from './_generated/api';
import { manualMetadata } from '../src/lib/library/metadata';

const { deleted } = vi.hoisted(() => ({ deleted: [] as string[] }));
vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn(async (_: unknown, key: string) => { deleted.push(key); }) } }));
const modules = { './_generated/server.js': () => import('./_generated/server'), './cleanup.ts': () => import('./cleanup'), './settings.ts': () => import('./settings'), './jobs.ts': () => import('./jobs') };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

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
		const entry = await ctx.db.insert('entries', { no: 1, title: 'Film', lang: 'ja', edition: 'e', minutes: 1, srcCues: 1, enCues: 1, words: 1, units: 1, timingsKey: 'k', search: 'Film e' });
		const stages = [{ id: 'extract', name: 'Extract', where: 'browser' as const, done: 0, total: 0, unit: 'MB', state: 'todo' as const }];
		await ctx.db.insert('jobs', { fp: 'gone', size: 1, fileName: 'f.mkv', lang: 'ja', title: 'Gone', minutes: 1, status: 'failed', stages, inputs: [], finishedAt: 1 });
		await ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [], freeAnon: 7, freeAccount: 9 });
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
		expect(Object.fromEntries((await ctx.db.query('counters').collect()).map((c) => [c.name, c.value]))).toEqual({ freeAnon: 7, freeAccount: 8 });
	});
});
