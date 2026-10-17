import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { ConvexError } from 'convex/values';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';

// These tests exercise real Convex validators, transactions and indexes, never storage or the pipeline.
vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn() } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./jobs.ts': () => import('./jobs'),
	'./entries.ts': () => import('./entries')
};
const jobInput = {
	fp: 'test-fingerprint', size: 100, fileName: 'film.mkv', lang: 'ja' as const,
	title: 'Test film', minutes: 90
};
const createInput = { ...jobInput, key: 'a'.repeat(64) }; // synthetic file-key fixture
const entryMeta = { edition: 'Test edition', srcCues: 2, enCues: 2, words: 4, units: 2 };
const entryInput = {
	...entryMeta, no: 1, title: jobInput.title, lang: jobInput.lang, minutes: jobInput.minutes,
	timingsKey: 'learnsubs/test.lse', search: 'Test film Test edition'
};
const reloadMessage = 'Reload this page and select an audio track before making a learnsub.';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function playbackLookups(t: TestConvex<typeof schema>, entry: Doc<'entries'>) {
	return Promise.all([
		t.query(api.entries.byNo, { no: entry.no }),
		t.query(api.entries.byId, { id: entry._id }),
		t.query(api.entries.byFile, { fp: jobInput.fp })
	]);
}

async function oldEntry(t: TestConvex<typeof schema>, audioTrack?: number): Promise<Doc<'entries'>> {
	return t.run(async (ctx) => {
		const entryId = await ctx.db.insert('entries', { ...entryInput, ...(audioTrack === undefined ? {} : { audioTrack }) });
		await ctx.db.insert('files', { fp: jobInput.fp, size: jobInput.size, entryId });
		return (await ctx.db.get(entryId))!;
	});
}

async function oldJob(t: TestConvex<typeof schema>, entryId: Id<'entries'>, audioTrack?: number): Promise<void> {
	await t.run(async (ctx) => {
		await ctx.db.insert('jobs', {
			...jobInput, entryId, status: 'done', stages: [],
			inputs: [{ role: 'audio', key: 'private-input-fixture' }],
			...(audioTrack === undefined ? {} : { audioTrack })
		});
	});
}

describe('job audio-selection metadata', () => {
	it.each([0, 7])('accepts original container track %i when creating a job', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack });
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ audioTrack, status: 'uploading' });
	});

	it.each([undefined, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, -Infinity])(
		'rejects absent or invalid selection %s with stale-client guidance and no job',
		async (audioTrack) => {
			const t = convexTest(schema, modules);
			const creation = t.mutation(api.jobs.create, { ...createInput, ...(audioTrack === undefined ? {} : { audioTrack }) });
			await expect(creation).rejects.toThrow(ConvexError);
			await expect(creation).rejects.toThrow(reloadMessage);
			expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toEqual([]);
			expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toEqual([]);
		}
	);

	it.each([0, 7])('persists job track %i in the entry made by a done report', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack });
		await t.mutation(internal.jobs.report, {
			jobId, events: [{ type: 'done', timingsKey: entryInput.timingsKey, entry: entryMeta }]
		});
		const job = await t.query(api.jobs.get, { jobId });
		expect(job?.status).toBe('done');
		const entry = await t.run((ctx) => ctx.db.get(job!.entryId!));
		expect(entry).toMatchObject({ ...entryInput, audioTrack, sealed: true });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('still completes a legacy job without audio-selection metadata', async () => {
		const t = convexTest(schema, modules);
		const jobId = await t.run((ctx) => ctx.db.insert('jobs', { ...jobInput, status: 'running', stages: [], inputs: [] }));
		await t.mutation(internal.jobs.report, {
			jobId, events: [{ type: 'done', timingsKey: entryInput.timingsKey, entry: entryMeta }]
		});
		const job = await t.query(api.jobs.get, { jobId });
		expect(job?.status).toBe('done');
		const entry = await t.run((ctx) => ctx.db.get(job!.entryId!));
		expect(entry?.audioTrack).toBeUndefined();
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});

describe('entry playback audio-selection lookup', () => {
	it.each([0, 7])('recovers track %i from an associated job through all playback queries', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t);
		// An unrelated job must not supply the metadata.
		await t.run((ctx) => ctx.db.insert('jobs', { ...jobInput, audioTrack: 3, status: 'done', stages: [], inputs: [] }));
		await oldJob(t, entry._id, audioTrack);
		for (const result of await playbackLookups(t, entry)) {
			expect(result).toEqual({ ...entry, audioTrack }); // no private job fields
		}
		expect(await t.run((ctx) => ctx.db.get(entry._id))).toEqual(entry); // read-only fallback, no migration
	});

	it.each([0, 7])('keeps an entry\'s explicit track %i instead of replacing it from its job', async (audioTrack) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t, audioTrack);
		await oldJob(t, entry._id, audioTrack === 0 ? 7 : 0);
		for (const result of await playbackLookups(t, entry)) expect(result).toEqual(entry);
	});

	it.each([false, true])('leaves legacy metadata unchanged (associated legacy job: %s)', async (hasJob) => {
		const t = convexTest(schema, modules);
		const entry = await oldEntry(t);
		if (hasJob) await oldJob(t, entry._id);
		for (const result of await playbackLookups(t, entry)) expect(result).toEqual(entry);
	});
});
