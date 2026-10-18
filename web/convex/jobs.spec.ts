import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { ConvexError } from 'convex/values';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';

// These tests exercise real Convex validators, transactions and indexes, never storage or the pipeline.
const uploadedObjects = vi.hoisted(() => new Map<string, string>());
vi.mock('./r2', () => ({ r2: { deleteObject: async (_ctx: unknown, key: string) => { uploadedObjects.delete(key); } } }));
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

beforeEach(() => { vi.useFakeTimers(); uploadedObjects.clear(); });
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

async function privateUpload(t: TestConvex<typeof schema>, jobId: Id<'jobs'>) {
	const key = `jobs/${jobId}/audio`;
	uploadedObjects.set(key, 'private audio');
	await t.run(async (ctx) => {
		await ctx.db.patch(jobId, { inputs: [{ role: 'audio', key }] });
		await ctx.db.insert('jobMedia', { jobId, wrappedKey: 'private encrypted key', context: `job:${jobId}`,
			profile: { version: 1, video: { start: 0, end: 90 }, audio: { start: 0, end: 90, track: 0, language: 'ja' } },
			reference: { version: 1, windows: [{ start: 0, duration: 30, hashes: [1, 2, 3] }] } });
	});
	return key;
}

describe('abandoned upload cleanup', () => {
	it('requires the original key to cancel and preserves private material on rejection', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		await privateUpload(t, jobId);
		await expect(t.mutation(api.jobs.cancelUpload, { jobId, key: 'b'.repeat(64) })).rejects.toThrow(/original file key/i);
		expect((await t.query(api.jobs.get, { jobId }))?.status).toBe('uploading');
		expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toHaveLength(1);
		expect(await t.run((ctx) => ctx.db.query('jobMedia').collect())).toHaveLength(1);
		expect([...uploadedObjects.values()]).toEqual(['private audio']);
	});
	it('cancels uploading work, deletes private references and cleans objects including late signed PUTs', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		const objectKey = await privateUpload(t, jobId);
		expect(await t.mutation(api.jobs.cancelUpload, { jobId, key: createInput.key })).toBe(true);
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: 'Upload cancelled.', finishedAt: Date.now(), inputs: [] });
		expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toEqual([]);
		expect(await t.run((ctx) => ctx.db.query('jobMedia').collect())).toEqual([]);
		await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions();
		expect(uploadedObjects.size).toBe(0);
		uploadedObjects.set(objectKey, 'late PUT from issued URL');
		await vi.advanceTimersByTimeAsync(3_600_000); await t.finishInProgressScheduledFunctions();
		expect(uploadedObjects.size).toBe(0);
		expect(await t.mutation(api.jobs.cancelUpload, { jobId, key: createInput.key })).toBe(false);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it.each(['queued', 'running', 'done'] as const)('does not cancel or expire a %s job', async (status) => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		await privateUpload(t, jobId);
		await t.run((ctx) => ctx.db.patch(jobId, { status }));
		expect(await t.mutation(api.jobs.cancelUpload, { jobId, key: createInput.key })).toBe(false);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect((await t.query(api.jobs.get, { jobId }))?.status).toBe(status);
		expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toHaveLength(1);
		expect(await t.run((ctx) => ctx.db.query('jobMedia').collect())).toHaveLength(1);
		expect([...uploadedObjects.values()]).toEqual(['private audio']);
	});
	it('expires an abandoned upload after 24 hours without a browser callback', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, { ...createInput, audioTrack: 0 });
		await privateUpload(t, jobId);
		await vi.advanceTimersByTimeAsync(86_400_000 - 1); await t.finishInProgressScheduledFunctions();
		expect((await t.query(api.jobs.get, { jobId }))?.status).toBe('uploading');
		await vi.advanceTimersByTimeAsync(1); await t.finishInProgressScheduledFunctions();
		expect(await t.query(api.jobs.get, { jobId })).toMatchObject({ status: 'failed', error: 'Upload expired. Select your file again to try again.', inputs: [] });
		expect(await t.run((ctx) => ctx.db.query('jobKeys').collect())).toEqual([]);
		expect(await t.run((ctx) => ctx.db.query('jobMedia').collect())).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(uploadedObjects.size).toBe(0);
	});
});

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
