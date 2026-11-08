import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { seal } from '../src/lib/sealed';
import { keyId } from '../src/lib/media/key-envelope';
import type { Id } from './_generated/dataModel';
import { layered, layersDone, asDispatched } from './jobs.fixture';

vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn(), getUrl: (key: string) => `https://fixtures.invalid/${key}` } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./jobs.ts': () => import('./jobs'), './entries.ts': () => import('./entries'),
	'./compatibility.ts': () => import('./compatibility')
};
const key = 'ab'.repeat(32);
const profile = { version: 1 as const, video: { start: 0, end: 600 }, audio: { start: 0, end: 600, track: 2, language: 'ja' } };
const reference = { version: 1 as const, windows: [0, 114, 228, 342, 456, 570].map(start => ({ start, duration: 30, hashes: Array.from({ length: 220 }, (_, i) => Math.imul(i + 1, 2654435761) >>> 0) })) };
const input = { fp: 'fp1-fixture', size: 100, lang: 'ja' as const, title: 'Test', minutes: 10, audioTrack: 2, key, ...layered };
beforeEach(() => { vi.useFakeTimers(); vi.stubEnv('LIBRARY_KEY_SECRET', 'cd'.repeat(32)); vi.stubEnv('PIPELINE_FORMAT_VERSION', '4'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('private compatibility registration', () => {
	it('retains protected material on success without exposing keys or reference hashes publicly', async () => {
		const t = convexTest(schema, modules);
		const jobId = await t.mutation(api.jobs.create, input);
		await t.action(api.compatibility.registerJob, { jobId, key, profile, reference });
		await asDispatched(t, jobId);
		await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
		const job = await t.query(api.jobs.get, { jobId });
		const kept = await t.run(ctx => ctx.db.query('entryMedia').collect());
		expect(kept).toHaveLength(1);
		expect(kept[0].wrappedKey).not.toContain(key);
		expect(await t.run(ctx => ctx.db.query('jobKeys').collect())).toEqual([]);
		expect(await t.run(ctx => ctx.db.query('jobMedia').collect())).toEqual([]);
		const entryId = job!.entryId!;
		const publicData = JSON.stringify([job, await t.query(api.entries.byId, { id: entryId }), await t.query(api.compatibility.candidates, { entryId, lang: 'ja' }),
			await t.query(api.entries.byFile, { fp: input.fp }), await t.query(api.compatibility.fileAccess, { entryId, fp: input.fp }),
			await t.query(api.compatibility.fileAccess, { entryId, fp: input.fp, keyId: await keyId(key) })]);
		expect(publicData).not.toContain(key);
		expect(publicData).not.toContain('hashes');
		expect(publicData).not.toContain('wrappedKey');
		// A compatible copy gets the original key wrapped for its own key only, never the server-protected wrapper.
		const other = 'ef'.repeat(32);
		expect((await t.action(api.compatibility.assess, { entryId, fp: 'other-copy', size: 90, key: other, profile, reference })).status).toBe('compatible');
		const access = JSON.stringify([await t.query(api.compatibility.fileAccess, { entryId, fp: 'other-copy' }),
			await t.query(api.compatibility.fileAccess, { entryId, fp: 'other-copy', keyId: await keyId(other) })]);
		const protectedKeys = await t.run(async ctx => [...await ctx.db.query('entryMedia').collect(), ...await ctx.db.query('entryKeys').collect()].map(r => r.wrappedKey));
		for (const secret of [key, other, ...protectedKeys]) expect(access).not.toContain(secret);
		expect(access).not.toContain('hashes');
		expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'other-copy', keyId: await keyId('12'.repeat(32)) })).toBeNull();
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('rejects wrong registration keys and discards evidence when a job fails', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await expect(t.action(api.compatibility.registerJob, { jobId, key: 'ef'.repeat(32), profile, reference })).rejects.toThrow();
		await t.action(api.compatibility.registerJob, { jobId, key, profile, reference });
		await asDispatched(t, jobId);
		await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error: 'Fixture failure' }] });
		expect(await t.run(ctx => ctx.db.query('jobMedia').collect())).toEqual([]);
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('keeps normal creation usable without retention configuration', async () => {
		vi.stubEnv('LIBRARY_KEY_SECRET', '');
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		expect(await t.query(api.compatibility.status, {})).toEqual({ retention: false, automaticReuse: false });
		await asDispatched(t, jobId);
		await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
		expect((await t.query(api.jobs.get, { jobId }))?.status).toBe('done');
		const entryId = (await t.query(api.jobs.get, { jobId }))!.entryId!;
		// Says why nothing was checked, as a code the page words.
		expect(await t.action(api.compatibility.assess, { entryId, fp: 'other-copy', size: 90, key: 'ef'.repeat(32), profile, reference })).toEqual({ status: 'unverified', reason: 'unavailable' });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('requires the original decryption key to register an entry before allowing reuse', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await asDispatched(t, jobId);
		await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
		const entryId = (await t.query(api.jobs.get, { jobId }))!.entryId!;
		const encrypted = await seal({ format: 'learnsub-timings', texts: { src: ['test'] } }, key);
		vi.stubGlobal('fetch', async () => new Response(encrypted));
		expect(await t.action(api.compatibility.assess, { entryId, fp: 'different-copy', size: 90, key: 'ef'.repeat(32), profile, reference })).toEqual({ status: 'unverified', reason: 'noReference' });
		await expect(t.action(api.compatibility.registerEntry, { entryId, fp: input.fp, key: 'ef'.repeat(32), profile, reference })).rejects.toThrow();
		await t.action(api.compatibility.registerEntry, { entryId, fp: input.fp, key, profile, reference });
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toHaveLength(1);
		const result = await t.action(api.compatibility.assess, { entryId, fp: 'different-copy', size: 90, key: 'ef'.repeat(32), profile, reference });
		expect(result.status).toBe('compatible');
		expect((await t.query(api.entries.byFile, { fp: 'different-copy', keyId: await keyId('ef'.repeat(32)) }))[0].entry._id).toBe(entryId);
		// Without its key, a compatible copy's match isn't anyone's to see.
		expect(await t.query(api.entries.byFile, { fp: 'different-copy' })).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('won\'t register an entry with no source: there\'s nothing to check the key against', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await asDispatched(t, jobId);
		await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
		const entryId = (await t.query(api.jobs.get, { jobId }))!.entryId!;
		await t.run(async ctx => { for (const row of await ctx.db.query('sources').collect()) await ctx.db.delete(row._id); });
		vi.stubGlobal('fetch', async () => { throw new Error('nothing to fetch'); });
		await expect(t.action(api.compatibility.registerEntry, { entryId, fp: input.fp, key, profile, reference })).rejects.toThrow(/compatUnreadable/);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('checks the key against the source layer', async () => {
		const asked: string[] = [];
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await asDispatched(t, jobId);
		await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
		const entryId = (await t.query(api.jobs.get, { jobId }))!.entryId!;
		const encrypted = await seal({ format: 'learnsub-source' }, key);
		vi.stubGlobal('fetch', async (url: string) => { asked.push(url); return new Response(encrypted); });
		await expect(t.action(api.compatibility.registerEntry, { entryId, fp: input.fp, key: 'ef'.repeat(32), profile, reference })).rejects.toThrow();
		await t.action(api.compatibility.registerEntry, { entryId, fp: input.fp, key, profile, reference });
		expect(new Set(asked)).toEqual(new Set([`https://fixtures.invalid/learnsubs/jobs/${jobId}/source.lse`]));
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toHaveLength(1);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('lists every language\'s entries when no language is given', async () => {
		const t = convexTest(schema, modules), jobId = await t.mutation(api.jobs.create, input);
		await t.action(api.compatibility.registerJob, { jobId, key, profile, reference });
		await asDispatched(t, jobId);
		await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
		const entryId = (await t.query(api.jobs.get, { jobId }))!.entryId!;
		const any = await t.query(api.compatibility.candidates, { entryId });
		expect(any).toHaveLength(1);
		expect(any[0]).toMatchObject({ entryId, lang: 'ja' });
		expect(any[0]).not.toHaveProperty('edition');
		expect(await t.query(api.compatibility.candidates, { entryId, lang: 'ja' })).toHaveLength(1);
		expect(await t.query(api.compatibility.candidates, { entryId, lang: 'fr' })).toEqual([]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});

describe('files with several entries', () => {
	it('a compatible-copy record on an entry with its own exact row doesn’t move that entry up', async () => {
		const t = convexTest(schema, modules), entries: Id<'entries'>[] = [];
		for (let i = 0; i < 2; i++) {
			const jobId = await t.mutation(api.jobs.create, input);
			await asDispatched(t, jobId);
			await t.mutation(internal.jobs.report, { jobId, events: [layersDone(jobId)] });
			entries.push((await t.query(api.jobs.get, { jobId }))!.entryId!);
		}
		const mine = await keyId(key);
		const fileAccess = (entryId: Id<'entries'>) => t.query(api.compatibility.fileAccess, { entryId, fp: input.fp, keyId: mine });
		expect((await t.query(api.entries.byFile, { fp: input.fp }))[0].entry._id).toBe(entries[1]);
		// On the older entry, newer than either exact row: that entry keeps its exact row's place.
		await t.run(ctx => ctx.db.insert('files', { fp: input.fp, size: 90, entryId: entries[0], wrappedKey: 'wrapper', keyId: mine }));
		expect((await t.query(api.entries.byFile, { fp: input.fp, keyId: mine }))[0].entry._id).toBe(entries[1]);
		expect(await fileAccess(entries[0])).toMatchObject({ status: 'exact' });
		expect(await fileAccess(entries[1])).toMatchObject({ status: 'exact' });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});
