import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { seal } from '../src/lib/sealed';

vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn(), getUrl: () => 'https://fixtures.invalid/entry.lse' } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./jobs.ts': () => import('./jobs'), './entries.ts': () => import('./entries'),
	'./compatibility.ts': () => import('./compatibility')
};
const key = 'ab'.repeat(32);
const profile = { version: 1 as const, video: { start: 0, end: 600 }, audio: { start: 0, end: 600, track: 2, language: 'ja' } };
const reference = { version: 1 as const, windows: [0, 114, 228, 342, 456, 570].map(start => ({ start, duration: 30, hashes: Array.from({ length: 220 }, (_, i) => Math.imul(i + 1, 2654435761) >>> 0) })) };
const input = { fp: 'fp1-fixture', size: 100, fileName: 'test.mkv', lang: 'ja' as const, title: 'Test', minutes: 10, audioTrack: 2, key };
const meta = { edition: 'Test', srcCues: 1, enCues: 1, words: 1, units: 1 };
beforeEach(() => { vi.useFakeTimers(); vi.stubEnv('LIBRARY_KEY_SECRET', 'cd'.repeat(32)); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('private compatibility registration', () => {
	it('retains protected material on success without exposing keys or reference hashes publicly', async () => {
		const t = convexTest(schema, modules);
		const jobId = await t.mutation(api.jobs.create, input);
		await t.action(api.compatibility.registerJob, { jobId, key, profile, reference });
		await t.run(ctx => ctx.db.patch(jobId, { status: 'running' })); // as the pipeline found it
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'done', timingsKey: `learnsubs/${jobId}.lse`, entry: meta }] });
		const job = await t.query(api.jobs.get, { jobId });
		const kept = await t.run(ctx => ctx.db.query('entryMedia').collect());
		expect(kept).toHaveLength(1);
		expect(kept[0].wrappedKey).not.toContain(key);
		expect(await t.run(ctx => ctx.db.query('jobKeys').collect())).toEqual([]);
		expect(await t.run(ctx => ctx.db.query('jobMedia').collect())).toEqual([]);
		const publicData = JSON.stringify([job, await t.query(api.entries.byId, { id: job!.entryId! }), await t.query(api.compatibility.candidates, { entryId: job!.entryId!, lang: 'ja' })]);
		expect(publicData).not.toContain(key);
		expect(publicData).not.toContain('hashes');
		expect(publicData).not.toContain('wrappedKey');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('rejects wrong registration keys and discards evidence when a job fails', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await expect(t.action(api.compatibility.registerJob, { jobId, key: 'ef'.repeat(32), profile, reference })).rejects.toThrow();
		await t.action(api.compatibility.registerJob, { jobId, key, profile, reference });
		await t.run(ctx => ctx.db.patch(jobId, { status: 'running' })); // as the pipeline found it
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error: 'Fixture failure' }] });
		expect(await t.run(ctx => ctx.db.query('jobMedia').collect())).toEqual([]);
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('keeps normal creation usable without retention configuration', async () => {
		vi.stubEnv('LIBRARY_KEY_SECRET', '');
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		expect(await t.query(api.compatibility.status, {})).toEqual({ retention: false, automaticReuse: false });
		await t.run(ctx => ctx.db.patch(jobId, { status: 'running' })); // as the pipeline found it
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'done', timingsKey: `learnsubs/${jobId}.lse`, entry: meta }] });
		expect((await t.query(api.jobs.get, { jobId }))?.status).toBe('done');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('requires the original decryption key to register a legacy entry before allowing reuse', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await t.run(ctx => ctx.db.patch(jobId, { status: 'running' })); // as the pipeline found it
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'done', timingsKey: `learnsubs/${jobId}.lse`, entry: meta }] });
		const entryId = (await t.query(api.jobs.get, { jobId }))!.entryId!;
		const encrypted = await seal({ format: 'learnsub-timings', texts: { src: ['test'] } }, key);
		vi.stubGlobal('fetch', async () => new Response(encrypted));
		await expect(t.action(api.compatibility.registerEntry, { entryId, fp: input.fp, key: 'ef'.repeat(32), profile, reference })).rejects.toThrow();
		await t.action(api.compatibility.registerEntry, { entryId, fp: input.fp, key, profile, reference });
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toHaveLength(1);
		const result = await t.action(api.compatibility.assess, { entryId, fp: 'different-copy', size: 90, key: 'ef'.repeat(32), profile, reference });
		expect(result.status).toBe('compatible');
		expect((await t.query(api.entries.byFile, { fp: 'different-copy' }))?._id).toBe(entryId);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});
