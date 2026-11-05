import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { internal } from './_generated/api';
import { manualMetadata } from '../src/lib/library/metadata';

const modules = { './_generated/server.js': () => import('./_generated/server'), './cleanup.ts': () => import('./cleanup'), './settings.ts': () => import('./settings'), './jobs.ts': () => import('./jobs'), './entries.ts': () => import('./entries'), './library.ts': () => import('./library') };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const job = { fp: 'f', size: 1, lang: 'ja' as const, title: 'Film', minutes: 1, status: 'done' as const, stages: [], inputs: [] };
const test = () => convexTest(schema, modules);
const run = async (t: ReturnType<typeof test>) => {
	await t.mutation(internal.cleanup.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
};

it('clears out what the database kept before 2026-10-25, and leaves clean rows alone', async () => {
	const t = test();
	const china = { id: 'Q148', labels: [{ language: 'en', text: 'China' }, { language: 'ace', text: 'Rèpublik Rakyat Cina' }] };
	const metadata = { ...manualMetadata('Film'), qid: 'Q1', kind: 'movie' as const, countries: [china] };
	const ids = await t.run(async (ctx) => {
		const work = await ctx.db.insert('works', { kind: 'movie', title: 'Film', metadata, search: 'Film', updatedAt: 1 });
		await ctx.db.insert('metadataEntities', { qid: 'Q1', data: metadata });
		const old = await ctx.db.insert('metadataRequests', { key: 'old', params: {}, ttl: 1, status: 'done', attempts: 1, expiresAt: 1, data: { search: [] } });
		const fresh = await ctx.db.insert('metadataRequests', { key: 'new', params: {}, ttl: 1, status: 'done', attempts: 1, expiresAt: 1 });
		const kept = await ctx.db.insert('jobs', { ...job, run: 'abc', seq: 3 });
		const stages = [{ id: 'extract', name: 'Extract', where: 'browser' as const, done: 0, total: 0, unit: 'MB', state: 'todo' as const }];
		await ctx.db.insert('jobs', { ...job, fp: 'gone', title: 'Gone', status: 'failed', stages, finishedAt: 1 });
		await ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [], freeAnon: 7, freeAccount: 9 });
		await ctx.db.insert('counters', { name: 'freeAccount', value: 8 }); // a start since the release
		return { work, old, fresh, kept };
	});
	await run(t);
	await t.run(async (ctx) => {
		expect((await ctx.db.get(ids.work))!.metadata!.countries[0].labels).toEqual([{ language: 'en', text: 'China' }]);
		expect((await ctx.db.query('metadataEntities').first())!.data.countries[0].labels).toHaveLength(1);
		expect([await ctx.db.get(ids.old), await ctx.db.get(ids.fresh)]).toEqual([null, expect.objectContaining({ key: 'new' })]);
		expect(await ctx.db.get(ids.kept)).not.toHaveProperty('seq');
		expect((await ctx.db.query('jobs').collect()).map((j) => j.title)).toEqual(['Film']); // the abandoned upload went
		expect(await ctx.db.query('settings').first()).not.toHaveProperty('freeAnon');
		expect(Object.fromEntries((await ctx.db.query('counters').collect()).map((c) => [c.name, c.value]))).toEqual({ freeAnon: 7, freeAccount: 8 });
	});
});

it('clears uploaders\' file names from jobs and entries', async () => {
	const t = test();
	const ids = await t.run(async (ctx) => ({
		jobId: await ctx.db.insert('jobs', { ...job, fileName: 'x.mkv' }),
		entryId: await ctx.db.insert('entries', { no: 1, title: 'Film', lang: 'ja', edition: 'x.mkv', minutes: 1 })
	}));
	await run(t);
	await t.run(async (ctx) => {
		const [j, e] = [(await ctx.db.get(ids.jobId))!, (await ctx.db.get(ids.entryId))!];
		expect([j.fileName, e.edition]).toEqual([undefined, undefined]);
		expect([j.title, e.title]).toEqual(['Film', 'Film']);
	});
});

it('keeps only the extension of a subtitle file a job was made with', async () => {
	const t = test();
	const streams = { type: 'video/mp4', audio: [], subtitles: [], subtitlesProbed: true };
	const ids = await t.run(async (ctx) => ({
		named: await ctx.db.insert('jobs', { ...job, streams: { ...streams, spoken: { file: 'Film.2001.JA.SRT' }, translation: { track: 3 } } }),
		clean: await ctx.db.insert('jobs', { ...job, streams: { ...streams, spoken: null, translation: { file: 'ass' } } }),
		bare: await ctx.db.insert('jobs', { ...job, streams: { ...streams, spoken: { file: 'subtitles' }, translation: null } })
	}));
	await run(t);
	await t.run(async (ctx) => {
		const streamsOf = async (id: typeof ids.named) => (await ctx.db.get(id))!.streams!;
		expect(await streamsOf(ids.named)).toMatchObject({ spoken: { file: 'srt' }, translation: { track: 3 } });
		expect(await streamsOf(ids.clean)).toMatchObject({ spoken: null, translation: { file: 'ass' } });
		expect(await streamsOf(ids.bare)).toMatchObject({ spoken: { file: '' }, translation: null });
	});
});

it('does nothing the second time, and pages through more than one transaction holds', async () => {
	const t = test();
	await t.run(async (ctx) => { for (let i = 0; i < 120; i++) await ctx.db.insert('jobs', { ...job, run: 'abc', seq: i }); });
	await run(t);
	const snapshot = () => t.run((ctx) => ctx.db.query('jobs').collect());
	const before = await snapshot();
	expect(before).toHaveLength(120);
	expect(before.filter((j) => 'seq' in j)).toEqual([]);
	await run(t);
	expect(await snapshot()).toEqual(before);
});
