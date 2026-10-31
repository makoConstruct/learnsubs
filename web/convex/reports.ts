import { getAuthUserId } from '@convex-dev/auth/server';
import { v } from 'convex/values';
import { action, internalAction, internalMutation, internalQuery } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import { reportCategory } from './schema';
import { userError } from './errors';
import { getSettings, notify } from './settings';
import { RETAIN_FAILED } from './jobs';
import { isAddition } from './economy';
import { r2 } from './r2';
import { MAX_CONTEXT, scrub } from '../src/lib/report/redact';

// Problem reports: the browser collects what the page knows (src/lib/report/), the server adds the job it's about, and
// the console reads them. Best effort: rate limits are a cooldown per browser and account and a daily cap.

const DAY = 86_400_000;
export const LIMITS = { message: 4000, contact: 200, page: 300, about: 40, fileName: 120, files: 3, fileBytes: 512 * 1024, filesBytes: 1024 * 1024 };
const COOLDOWN = 60_000;
const DAILY_CAP = 100;
const STORAGE_CAP = 256 * 1024 * 1024; // report files in R2, all told
const JOB_FILE_BYTES = 1024 * 1024;
const LOG_ROWS = 200, LOG_TEXT = 500;
const RESOLVED_KEEP = 30 * DAY; // a resolved report goes this long after
const FILES_KEEP = 90 * DAY; // an open report's files go this long after it was made
const BYTES = 'reportBytes';

const fileSource = v.union(v.literal('user'), v.literal('client'));
const utf8 = (s: string) => new TextEncoder().encode(s);
const safeName = (s: string) => s.replace(/[^\w.-]+/g, '_').slice(0, LIMITS.fileName) || 'file';

/** A report from anyone, with what their page collected. Files are subtitle texts: what they attached, and what the
 * page held when something failed. */
export const submit = action({
	args: {
		category: reportCategory, message: v.string(), contact: v.optional(v.string()), page: v.string(), client: v.string(),
		about: v.optional(v.string()), jobId: v.optional(v.string()), entryNo: v.optional(v.number()), context: v.string(),
		files: v.array(v.object({ name: v.string(), text: v.string(), source: fileSource, truncated: v.boolean() }))
	},
	handler: async (ctx, { files, ...a }) => {
		// The page keeps to these; anything else is not the site.
		if (a.message.length > LIMITS.message || (a.contact?.length ?? 0) > LIMITS.contact || a.page.length > LIMITS.page ||
			!a.page.startsWith('/') || (a.about?.length ?? 0) > LIMITS.about || !/^[\w-]{8,64}$/.test(a.client) ||
			utf8(a.context).length > MAX_CONTEXT || files.length > LIMITS.files) throw new Error('bad report');
		try { JSON.parse(a.context); } catch { throw new Error('bad report'); }
		const bytes = files.map((f) => utf8(f.text));
		if (bytes.some((b) => b.length > LIMITS.fileBytes) || bytes.reduce((n, b) => n + b.length, 0) > LIMITS.filesBytes)
			throw new Error('bad report');
		const userId = await getAuthUserId(ctx);
		const { reportId, storeFiles } = await ctx.runMutation(internal.reports._insert, {
			...a, message: scrub(a.message), context: scrub(a.context), page: scrub(a.page), userId: userId ?? undefined,
			incoming: bytes.reduce((n, b) => n + b.length, 0)
		});
		if (!storeFiles) return;
		for (const [i, f] of files.entries()) {
			const key = `reports/${reportId}/${i}-${safeName(f.name)}`;
			await r2.store(ctx, bytes[i], { key, type: 'text/plain; charset=utf-8' });
			await ctx.runMutation(internal.reports._attach, { reportId, file: { name: f.name.slice(0, LIMITS.fileName), key,
				size: bytes[i].length, source: f.source, truncated: f.truncated } });
		}
	}
});

const counter = (ctx: MutationCtx) => ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', BYTES)).unique();
async function addBytes(ctx: MutationCtx, n: number) {
	const row = await counter(ctx);
	if (row) await ctx.db.patch(row._id, { value: Math.max(0, row.value + n) });
	else if (n > 0) await ctx.db.insert('counters', { name: BYTES, value: n });
}

/** The job a report is about, as it is now: what the job page showed, its streams and the end of its log. */
async function jobSnapshot(ctx: MutationCtx, job: Doc<'jobs'>) {
	const log = (await ctx.db.query('jobLog').withIndex('by_job', (q) => q.eq('jobId', job._id)).order('desc').take(LOG_ROWS)).reverse();
	const { title, fileName, status, error, stages, lang, target, trLanguage, minutes, audioTrack, formatVersion, dispatch,
		generated, streams, startedAt, finishedAt, entryId, sourceId, workId, media, srcChars, trChars } = job;
	return { title, fileName, status, error, stages, lang, target, trLanguage, minutes, audioTrack, formatVersion, dispatch, generated,
		streams, startedAt, finishedAt, entryId, sourceId, addition: isAddition(job), workId, media, srcChars, trChars, createdAt: job._creationTime,
		log: log.map((l) => ({ t: l.t, stage: l.stage, kind: l.kind, text: l.text.slice(0, LOG_TEXT) })) };
}

export const _insert = internalMutation({
	args: {
		category: reportCategory, message: v.string(), contact: v.optional(v.string()), page: v.string(), client: v.string(),
		about: v.optional(v.string()), jobId: v.optional(v.string()), entryNo: v.optional(v.number()), context: v.string(),
		userId: v.optional(v.id('users')), incoming: v.number()
	},
	handler: async (ctx, { context, incoming, jobId: givenJob, ...a }) => {
		const now = Date.now();
		const latest = await ctx.db.query('reports').withIndex('by_client', (q) => q.eq('client', a.client)).order('desc').first();
		const latestOfUser = a.userId && await ctx.db.query('reports').withIndex('by_user', (q) => q.eq('userId', a.userId)).order('desc').first();
		if ([latest, latestOfUser].some((r) => r && now - r._creationTime < COOLDOWN)) throw userError('report.tooSoon');
		const today = await ctx.db.query('reports').withIndex('by_creation_time', (q) => q.gt('_creationTime', now - DAY)).take(DAILY_CAP);
		if (today.length >= DAILY_CAP) throw userError('report.busy');
		const stored = (await counter(ctx))?.value ?? 0;
		const storeFiles = incoming > 0 && stored + incoming <= STORAGE_CAP;
		const jobId = givenJob ? ctx.db.normalizeId('jobs', givenJob) ?? undefined : undefined;
		const job = jobId ? await ctx.db.get(jobId) : null;
		const reportId = await ctx.db.insert('reports', {
			...a, ...(job && { jobId: job._id }), contact: a.contact?.trim() || undefined, message: a.message.trim(), files: [],
			...(incoming > 0 && !storeFiles && { filesSkipped: true })
		});
		await ctx.db.insert('reportDetails', { reportId, context, ...(job && { job: await jobSnapshot(ctx, job) }) });
		// A failed job's subtitle uploads, while they're kept: copied once, into the first report about it.
		if (job?.retained?.length && now < (job.finishedAt ?? 0) + RETAIN_FAILED && stored + incoming + JOB_FILE_BYTES * job.retained.length <= STORAGE_CAP) {
			const earlier = await ctx.db.query('reports').withIndex('by_job', (q) => q.eq('jobId', job._id)).collect();
			if (!earlier.some((r) => r._id !== reportId && r.files.some((f) => f.source === 'job')))
				await ctx.scheduler.runAfter(0, internal.reports.copyJobFiles, { reportId, keys: job.retained });
		}
		if ((await getSettings(ctx.db)).notifyOnReport !== false)
			await notify(ctx, { title: `Problem report · ${a.category}`, body: a.message.slice(0, 140) || a.page, url: '/console', tag: 'report' });
		return { reportId, storeFiles };
	}
});

const fileValue = v.object({ name: v.string(), key: v.string(), size: v.number(), source: v.union(fileSource, v.literal('job')), truncated: v.boolean() });

export const _attach = internalMutation({
	args: { reportId: v.id('reports'), file: fileValue },
	handler: async (ctx, { reportId, file }) => {
		const report = await ctx.db.get(reportId);
		if (!report) return void (await ctx.scheduler.runAfter(0, internal.jobs.deleteInputs, { keys: [file.key] }));
		await ctx.db.patch(reportId, { files: [...report.files, file] });
		await addBytes(ctx, file.size);
	}
});

/** Copies a failed job's kept subtitle uploads into a report. */
export const copyJobFiles = internalAction({
	args: { reportId: v.id('reports'), keys: v.array(v.string()) },
	handler: async (ctx, { reportId, keys }) => {
		for (const key of keys) {
			const res = await fetch(await r2.getUrl(key, { expiresIn: 300 }));
			if (!res.ok) continue;
			const all = new Uint8Array(await res.arrayBuffer()), bytes = all.slice(0, JOB_FILE_BYTES);
			const role = key.split('/').pop() ?? 'subs', copy = `reports/${reportId}/job-${safeName(role)}.txt`;
			await r2.store(ctx, bytes, { key: copy, type: 'text/plain; charset=utf-8' });
			await ctx.runMutation(internal.reports._attach, { reportId, file: { name: `${role}.txt`, key: copy, size: bytes.length,
				source: 'job', truncated: all.length > bytes.length } });
		}
	}
});

// The console's (scripts/console-proxy.ts).

/** The newest open or resolved reports, without their details. */
export const list = internalQuery({
	args: { resolved: v.boolean() },
	handler: async (ctx, { resolved }) => {
		const rows = await ctx.db.query('reports')
			.withIndex('by_resolved', (q) => (resolved ? q.gt('resolvedAt', 0) : q.eq('resolvedAt', undefined)))
			.order('desc').take(100);
		return rows.map((r) => ({ _id: r._id, at: r._creationTime, category: r.category, message: r.message.slice(0, 200), page: r.page,
			about: r.about ?? null, jobId: r.jobId ?? null, entryNo: r.entryNo ?? null, contact: r.contact ?? null, signedIn: !!r.userId,
			files: r.files.length, filesSkipped: !!r.filesSkipped, resolvedAt: r.resolvedAt ?? null }));
	}
});

/** A report with its details, signed links to its files, and its job and account as they are now. */
export const get = internalQuery({
	args: { id: v.id('reports') },
	handler: async (ctx, { id }) => {
		const report = await ctx.db.get(id);
		if (!report) return null;
		const details = await ctx.db.query('reportDetails').withIndex('by_report', (q) => q.eq('reportId', id)).unique();
		const job = report.jobId ? await ctx.db.get(report.jobId) : null;
		const user = report.userId ? await ctx.db.get(report.userId) : null;
		return {
			...report,
			files: await Promise.all(report.files.map(async (f) => ({ ...f, url: await r2.getUrl(f.key, { expiresIn: 900 }) }))),
			context: details?.context ?? null, // JSON, as the page sent it (its field names needn't suit Convex values)
			jobThen: details?.job ?? null,
			jobNow: job && { status: job.status, title: job.title, error: job.error ?? null, retained: job.retained?.length ?? 0 },
			email: user?.email ?? null
		};
	}
});

export const resolve = internalMutation({
	args: { id: v.id('reports'), resolved: v.boolean() },
	handler: async (ctx, { id, resolved }) => {
		if (await ctx.db.get(id)) await ctx.db.patch(id, { resolvedAt: resolved ? Date.now() : undefined });
	}
});

async function dropFiles(ctx: MutationCtx, report: Doc<'reports'>) {
	if (!report.files.length) return;
	await ctx.scheduler.runAfter(0, internal.jobs.deleteInputs, { keys: report.files.map((f) => f.key) });
	await addBytes(ctx, -report.files.reduce((n, f) => n + f.size, 0));
	await ctx.db.patch(report._id, { files: [] });
}

async function drop(ctx: MutationCtx, id: Id<'reports'>) {
	const report = await ctx.db.get(id);
	if (!report) return;
	await dropFiles(ctx, report);
	for (const d of await ctx.db.query('reportDetails').withIndex('by_report', (q) => q.eq('reportId', id)).collect()) await ctx.db.delete(d._id);
	await ctx.db.delete(id);
}

export const remove = internalMutation({
	args: { id: v.id('reports') },
	handler: (ctx, { id }) => drop(ctx, id)
});

/** Daily: resolved reports go a month after, and open ones' files after three months (their text stays). */
export const tidy = internalMutation({
	args: {},
	handler: async (ctx) => {
		const now = Date.now();
		const resolved = await ctx.db.query('reports').withIndex('by_resolved', (q) => q.gt('resolvedAt', 0).lt('resolvedAt', now - RESOLVED_KEEP)).take(100);
		for (const r of resolved) await drop(ctx, r._id);
		// The last week's worth that have just turned old (at most DAILY_CAP a day), so a missed run or two is caught up.
		const old = await ctx.db.query('reports')
			.withIndex('by_creation_time', (q) => q.gt('_creationTime', now - FILES_KEEP - 7 * DAY).lt('_creationTime', now - FILES_KEEP)).take(7 * DAILY_CAP);
		for (const r of old) if (r.resolvedAt === undefined && r.files.length) await dropFiles(ctx, r);
		if (resolved.length === 100) await ctx.scheduler.runAfter(0, internal.reports.tidy, {});
	}
});
