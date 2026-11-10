import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import schema from './schema';
import { layered } from './jobs.fixture';

// Problem reports, against real validators, transactions and indexes; R2 is a map.
const objects = vi.hoisted(() => new Map<string, string>());
vi.mock('./r2', () => ({ r2: {
	getUrl: async (key: string) => `https://objects/${key}`,
	deleteObject: async (_ctx: unknown, key: string) => { objects.delete(key); },
	generateUploadUrl: async (key: string) => ({ key, url: `https://objects/${key}?put` }),
	store: async (_ctx: unknown, bytes: Uint8Array, opts: { key: string }) => { objects.set(opts.key, new TextDecoder().decode(bytes)); return opts.key; }
} }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./reports.ts': () => import('./reports'), './jobs.ts': () => import('./jobs'), './entries.ts': () => import('./entries'),
	'./settings.ts': () => import('./settings'), './push.ts': () => import('./push')
};
const DAY = 86_400_000;
const key = 'a'.repeat(64);
const report = { category: 'job' as const, message: 'It stopped', page: '/job/x', client: 'browser-one', context: '{"a":1}', files: [] };
const subs = (name: string, text: string) => ({ name, text, source: 'client' as const, truncated: false });

beforeEach(() => { vi.useFakeTimers(); objects.clear(); vi.stubEnv('PIPELINE_FORMAT_VERSION', '5'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

type T = TestConvex<typeof schema>;
const reports = (t: T) => t.run((ctx) => ctx.db.query('reports').collect());
const details = (t: T) => t.run((ctx) => ctx.db.query('reportDetails').collect());
const settle = async (t: T) => { await vi.advanceTimersByTimeAsync(0); await t.finishInProgressScheduledFunctions(); };

/** A job that failed after starting, with subtitle uploads kept and a log. */
async function failedJob(t: T) {
	const jobId = await t.mutation(api.jobs.create, { fp: 'fp', size: 1, lang: 'ja', title: 'Film', minutes: 90, audioTrack: 0, key, ...layered });
	await t.run((ctx) => ctx.db.patch(jobId, { status: 'running', startedAt: Date.now(),
		inputs: [{ role: 'audio', key: `jobs/${jobId}/audio` }, { role: 'src_subs', key: `jobs/${jobId}/src_subs` }] }));
	objects.set(`jobs/${jobId}/src_subs`, '1\n00:00:01,000 --> 00:00:02,000\nこんにちは\n');
	await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'log', stage: 'transcribe', text: 'starting' }, { type: 'failed', error: 'boom' }] });
	return jobId;
}
function stubFetch() {
	vi.stubGlobal('fetch', async (url: string) => {
		const text = objects.get(url.replace('https://objects/', ''));
		return text === undefined ? new Response(null, { status: 404 }) : new Response(text);
	});
}

describe('submit', () => {
	it('keeps a report with its context, and the account only when signed in', async () => {
		const t = convexTest(schema, modules);
		await t.action(api.reports.submit, report);
		const userId = await t.run((ctx) => ctx.db.insert('users', { email: 'ana@example.com' }));
		await t.withIdentity({ subject: `${userId}|session` }).action(api.reports.submit, { ...report, client: 'browser-two', contact: ' ana@example.com ' });
		const rows = await reports(t);
		expect(rows.map((r) => r.userId)).toEqual([undefined, userId]);
		expect(rows[1].contact).toBe('ana@example.com');
		expect((await details(t)).map((d) => d.context)).toEqual(['{"a":1}', '{"a":1}']);
	});
	it('waits a minute between reports from one browser or account, and takes 100 a day', async () => {
		const t = convexTest(schema, modules);
		await t.action(api.reports.submit, report);
		await expect(t.action(api.reports.submit, report)).rejects.toThrow(/report\.tooSoon/);
		vi.advanceTimersByTime(61_000);
		await t.action(api.reports.submit, report);
		await t.run(async (ctx) => {
			const { context: _, ...row } = report;
			for (let i = 0; i < 98; i++) await ctx.db.insert('reports', { ...row, client: `other-${i}-client`, files: [] });
		});
		await expect(t.action(api.reports.submit, { ...report, client: 'a-new-browser' })).rejects.toThrow(/report\.busy/);
	});
	it('refuses what the page never sends', async () => {
		const t = convexTest(schema, modules);
		for (const bad of [{ message: 'x'.repeat(4001) }, { page: 'https://elsewhere' }, { client: 'x' }, { context: 'not json' },
			{ context: JSON.stringify({ a: 'x'.repeat(70_000) }) }, { files: [1, 2, 3, 4].map((i) => subs(`${i}.srt`, 'x')) },
			{ files: [subs('big.srt', 'x'.repeat(600_000))] }])
			await expect(t.action(api.reports.submit, { ...report, ...bad })).rejects.toThrow(/bad report/);
		expect(await reports(t)).toEqual([]);
	});
	it('scrubs session tokens and keys from what it keeps', async () => {
		const t = convexTest(schema, modules);
		await t.action(api.reports.submit, { ...report, message: `see /watch?cowatch=abcDEF123 key ${key}`,
			context: JSON.stringify({ page: '/watch?cowatch=abcDEF123' }) });
		const [row] = await reports(t), [d] = await details(t);
		expect(row.message).toBe('see /watch?cowatch=[token] key [key]');
		expect(d.context).not.toContain('abcDEF123');
	});
	it('stores attached files under the report, within the storage budget', async () => {
		const t = convexTest(schema, modules);
		await t.action(api.reports.submit, { ...report, files: [subs('My film.srt', 'hello')] });
		const [row] = await reports(t);
		expect(row.files).toEqual([{ name: 'My film.srt', key: `reports/${row._id}/0-My_film.srt`, size: 5, source: 'client', truncated: false }]);
		expect(objects.get(row.files[0].key)).toBe('hello');
		await t.run(async (ctx) => {
			const row = (await ctx.db.query('counters').collect()).find((c) => c.name === 'reportBytes')!;
			await ctx.db.patch(row._id, { value: 256 * 1024 * 1024 });
		});
		await t.action(api.reports.submit, { ...report, client: 'browser-two', files: [subs('a.srt', 'hello')] });
		const later = (await reports(t))[1];
		expect(later).toMatchObject({ files: [], filesSkipped: true });
	});
	it('pushes to the console unless switched off', async () => {
		const t = convexTest(schema, modules);
		await t.action(api.reports.submit, report);
		const pushes = async () => (await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).filter((f) => f.name.includes('push'));
		expect(await pushes()).toHaveLength(1);
		await t.run((ctx) => ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, notifyOnReport: false, milestoneAt: [] }));
		await t.action(api.reports.submit, { ...report, client: 'browser-two' });
		expect(await pushes()).toHaveLength(1);
	});
});

describe('reports about a job', () => {
	it('snapshot the job and its log, and copy its kept subtitles once', async () => {
		const t = convexTest(schema, modules), jobId = await failedJob(t);
		stubFetch();
		await t.action(api.reports.submit, { ...report, jobId });
		await settle(t);
		await t.action(api.reports.submit, { ...report, jobId, client: 'browser-two' });
		await settle(t);
		const [first, second] = await reports(t);
		expect(first.jobId).toBe(jobId);
		expect(first.files).toEqual([expect.objectContaining({ name: 'src_subs.txt', source: 'job', truncated: false })]);
		expect(objects.get(first.files[0].key)).toContain('こんにちは');
		expect(second.files).toEqual([]);
		const [d] = await details(t);
		expect(d.job).toMatchObject({ status: 'failed', error: 'boom', kind: 'entry', log: [{ stage: 'transcribe', text: 'starting' }] });
	});
	it('snapshot a job from before jobs said their kind, without one', async () => {
		const t = convexTest(schema, modules), jobId = await failedJob(t);
		await t.run(async (ctx) => { const { _id, _creationTime, kind, ...old } = (await ctx.db.get(jobId))!; await ctx.db.replace(jobId, old); });
		stubFetch();
		await t.action(api.reports.submit, { ...report, jobId });
		await settle(t);
		const [d] = await details(t);
		expect(d.job).toMatchObject({ status: 'failed', error: 'boom' });
		expect(d.job).not.toHaveProperty('kind');
	});
	it('copy nothing once the subtitles are past keeping, and ignore a malformed job id', async () => {
		const t = convexTest(schema, modules), jobId = await failedJob(t);
		stubFetch();
		vi.advanceTimersByTime(15 * DAY);
		await t.action(api.reports.submit, { ...report, jobId });
		await t.action(api.reports.submit, { ...report, client: 'browser-two', jobId: 'not-an-id' });
		await settle(t);
		const rows = await reports(t);
		expect(rows.map((r) => [r.jobId, r.files.length])).toEqual([[jobId, 0], [undefined, 0]]);
	});
});

describe('the console', () => {
	it('lists open and resolved reports, and shows one with links to its files', async () => {
		const t = convexTest(schema, modules);
		await t.action(api.reports.submit, { ...report, files: [subs('a.srt', 'hello')] });
		const [{ _id }] = await reports(t);
		expect(await t.query(internal.reports.list, { resolved: false })).toEqual([expect.objectContaining({ _id, files: 1, message: 'It stopped' })]);
		const shown = await t.query(internal.reports.get, { id: _id });
		expect(shown).toMatchObject({ context: '{"a":1}', files: [{ name: 'a.srt', url: expect.stringContaining(`reports/${_id}/`) }] });
		await t.mutation(internal.reports.resolve, { id: _id, resolved: true });
		expect(await t.query(internal.reports.list, { resolved: false })).toEqual([]);
		expect(await t.query(internal.reports.list, { resolved: true })).toHaveLength(1);
		await t.mutation(internal.reports.remove, { id: _id });
		await settle(t);
		expect(await reports(t)).toEqual([]);
		expect(await details(t)).toEqual([]);
		expect(objects.size).toBe(0);
	});
	it('tidies resolved reports after a month, and open reports\' files after three', async () => {
		const t = convexTest(schema, modules);
		await t.action(api.reports.submit, { ...report, files: [subs('a.srt', 'hello')] });
		await t.action(api.reports.submit, { ...report, client: 'browser-two', files: [subs('b.srt', 'hello')] });
		const [resolved, open] = await reports(t);
		await t.mutation(internal.reports.resolve, { id: resolved._id, resolved: true });
		vi.advanceTimersByTime(31 * DAY);
		await t.mutation(internal.reports.tidy, {});
		await settle(t);
		expect((await reports(t)).map((r) => r._id)).toEqual([open._id]);
		vi.advanceTimersByTime(60 * DAY);
		await t.mutation(internal.reports.tidy, {});
		await settle(t);
		const [kept] = await reports(t);
		expect(kept).toMatchObject({ message: 'It stopped', files: [] });
		expect(objects.size).toBe(0);
		expect((await t.run((ctx) => ctx.db.query('counters').collect())).find((c) => c.name === 'reportBytes')?.value).toBe(0);
	});
});
