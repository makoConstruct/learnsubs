import { action, internalAction, internalMutation, internalQuery, mutation, query } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v, type Infer } from 'convex/values';
import { lang, stage, translationSummary } from './schema';
import { draftValue } from './metadataModel';
import { resolveIdentity, identitySnapshot, identityTitle } from './identity';
import { r2 } from './r2';
import { wrapKey } from '../src/lib/media/key-envelope';
import { isTranslationLanguage } from '../src/lib/languages';
import { verifyOriginalKey } from './compatibility';
import { checkSpend, getSettings, notify, pipelineFormatVersion } from './settings';
import type { Doc, Id } from './_generated/dataModel';
import type { DatabaseReader, DatabaseWriter, MutationCtx } from './_generated/server';

type Stage = Infer<typeof stage>;
const STAGES: Stage[] = [
	{ id: 'extract', name: 'Extract', where: 'browser', done: 0, total: 0, unit: 'MB', state: 'todo' },
	{ id: 'transcribe', name: 'Transcribe', where: 'archive', done: 0, total: 0, unit: 'minutes', state: 'todo' },
	{ id: 'gloss', name: 'Gloss', where: 'archive', done: 0, total: 0, unit: 'lines', state: 'todo' },
	{ id: 'align', name: 'Word timing', where: 'archive', done: 0, total: 0, unit: 'words', state: 'todo' },
	{ id: 'pair', name: 'Pair', where: 'archive', done: 0, total: 0, unit: 'cues', state: 'todo' },
	{ id: 'influence', name: 'Influence', where: 'archive', done: 0, total: 0, unit: 'word pairs', state: 'todo' }
];
const ROLES = ['audio', 'src_subs', 'tr_subs', 'en_subs'] as const; // en_subs: clients from before v3
const version = v.union(v.literal(1), v.literal(2), v.literal(3));
const UPLOAD_LIFETIME = 24 * 3600_000;
const LATE_UPLOAD_CLEANUP = 3600_000;

export const create = mutation({
	args: {
		fp: v.string(),
		size: v.number(),
		fileName: v.string(),
		lang,
		title: v.string(),
		year: v.optional(v.number()),
		minutes: v.number(),
		workId: v.optional(v.id('works')),
		identity: v.optional(draftValue),
		generateGloss: v.optional(v.boolean()),
		formatVersion: v.optional(version),
		target: v.optional(v.string()),
		trLanguage: v.optional(v.string()),
		audioTrack: v.optional(v.number()), // original container track, before audio extraction
		key: v.string() // fileKey of the video, to seal the learnsub with
	},
	handler: async (ctx, { key, identity, ...a }) => {
		const formatVersion = a.formatVersion ?? 1;
		if (formatVersion < ((await getSettings(ctx.db)).minimumClientVersion ?? 1))
			throw new ConvexError('Reload this page to use the current learnsub format.');
		if (formatVersion > pipelineFormatVersion())
			throw new ConvexError('The processing pipeline does not support this format yet. Reload this page and try again.');
		if (a.audioTrack === undefined || !Number.isSafeInteger(a.audioTrack) || a.audioTrack < 0)
			throw new ConvexError('Reload this page and select an audio track before making a learnsub.');
		if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('bad key');
		// Before v3, glosses and translations were English.
		if (formatVersion >= 3 ? !a.target || !isTranslationLanguage(a.target) : a.target !== undefined)
			throw new ConvexError('Reload this page and choose your language before making a learnsub.');
		if (a.trLanguage !== undefined && (formatVersion < 3 || !isTranslationLanguage(a.trLanguage))) throw new ConvexError('Unsupported subtitle language.');
		if (identity) {
			if (a.workId) throw new ConvexError('Supply one identity selection.');
			const selected = await resolveIdentity(ctx, identity);
			a.workId = selected.workId; a.title = selected.title;
		}
		if (a.workId) {
			const work = await ctx.db.get(a.workId);
			if (!work || work.kind === 'series') throw new ConvexError('Choose an existing film or episode.');
			const parent = work.seriesId ? await ctx.db.get(work.seriesId) : null;
			a.title = identityTitle(work, parent); a.year = work.year;
		}
		const media = a.workId ? await identitySnapshot(ctx.db, a.workId) : undefined;
		if (formatVersion >= 2) a.generateGloss = true;
		const jobId = await ctx.db.insert('jobs', { ...a, ...(media ? { media } : {}), formatVersion, status: 'uploading', stages: STAGES, inputs: [] });
		await ctx.db.insert('jobKeys', { jobId, key });
		await ctx.scheduler.runAfter(UPLOAD_LIFETIME, internal.jobs.expireUpload, { jobId });
		return jobId;
	}
});

async function abandonUpload(ctx: MutationCtx, job: Doc<'jobs'>, error: string) {
	await ctx.db.patch(job._id, { status: 'failed', error, finishedAt: Date.now(), inputs: [] });
	for (const row of await ctx.db.query('jobKeys').withIndex('by_job', (q) => q.eq('jobId', job._id)).collect()) await ctx.db.delete(row._id);
	for (const row of await ctx.db.query('jobMedia').withIndex('by_job', (q) => q.eq('jobId', job._id)).collect()) await ctx.db.delete(row._id);
	const keys = job.inputs.map((input) => input.key);
	if (keys.length) {
		await ctx.scheduler.runAfter(0, internal.jobs.deleteInputs, { keys });
		// Issued PUT URLs remain valid for 15 minutes. Repeat after a transfer grace
		// period to remove uploads that finish after the first deletion.
		await ctx.scheduler.runAfter(LATE_UPLOAD_CLEANUP, internal.jobs.deleteInputs, { keys });
	}
}

/** A browser may cancel only its own upload, before the pipeline starts. */
export const cancelUpload = mutation({
	args: { jobId: v.id('jobs'), key: v.string() },
	handler: async (ctx, { jobId, key }) => {
		const job = await ctx.db.get(jobId);
		if (!job || job.status !== 'uploading') return false;
		const original = await ctx.db.query('jobKeys').withIndex('by_job', (q) => q.eq('jobId', jobId)).unique();
		if (!original || original.key !== key) throw new ConvexError('The original file key is required.');
		await abandonUpload(ctx, job, 'Upload cancelled.');
		return true;
	}
});

/** Covers closed tabs and lost browser connections without requiring a callback. */
export const expireUpload = internalMutation({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		const job = await ctx.db.get(jobId);
		if (job?.status === 'uploading') await abandonUpload(ctx, job, 'Upload expired. Select your file again to try again.');
	}
});

/** A signed URL the browser PUTs one extracted input to. */
export const uploadUrl = mutation({
	args: { jobId: v.id('jobs'), role: v.union(...ROLES.map((r) => v.literal(r))) },
	handler: async (ctx, { jobId, role }) => {
		const job = await ctx.db.get(jobId);
		if (!job || job.status !== 'uploading') throw new Error('job is not accepting uploads');
		const key = `jobs/${jobId}/${role}`;
		await ctx.db.patch(jobId, { inputs: [...job.inputs.filter((i) => i.role !== role), { role, key }] });
		return r2.generateUploadUrl(key);
	}
});

export const start = mutation({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		const job = await ctx.db.get(jobId);
		if (!job || job.status !== 'uploading') throw new Error('job already started');
		if (!job.inputs.some((i) => i.role === 'audio')) throw new Error('no audio uploaded');
		// Without spoken-language subtitles the pipeline transcribes the audio, the expensive case.
		const transcribe = !job.inputs.some((i) => i.role === 'src_subs');
		// Learnsubs since v2 always include a gloss alongside supplied translations.
		const gloss = glosses(job);
		if (await ctx.db.query('releaseLocks').first()) throw new ConvexError('Learnsubs is being upgraded. Please try again shortly.');
		const settings = await getSettings(ctx.db);
		if ((job.formatVersion ?? 1) < (settings.minimumClientVersion ?? 1))
			throw new ConvexError('Reload this page and select your file again to use the current learnsub format.');
		if (settings.lockAll) throw new ConvexError('Making learnsubs is switched off for now.');
		if (transcribe && settings.lockTranscribe)
			throw new ConvexError('Transcribing audio is switched off for now. Add subtitles in the spoken language to make this one.');
		if (settings.notifyOnUse)
			await notify(ctx, {
				title: `Someone is making a learnsub`,
				body: `${job.title}${job.year ? ` (${job.year})` : ''} · ${job.minutes} min${transcribe ? ' · transcribing' : ''}${gloss ? ' · glossing' : ''}`,
				url: `/job/${jobId}`,
				tag: `job-${jobId}`
			});
		const n = job.inputs.length;
		const stages = job.stages.map((s) => (s.id === 'extract' ? { ...s, done: n, total: n, unit: 'files extracted', state: 'done' as const } : s));
		await ctx.db.patch(jobId, { status: 'queued', stages, startedAt: Date.now(), ...((job.formatVersion ?? 1) >= 2 ? { generateGloss: true } : {}) });
		await ctx.scheduler.runAfter(0, internal.jobs.dispatch, { jobId });
	}
});

export const get = query({
	args: { jobId: v.id('jobs') },
	handler: (ctx, { jobId }) => ctx.db.get(jobId)
});

export const log = query({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) =>
		(
			await ctx.db
				.query('jobLog')
				.withIndex('by_job', (q) => q.eq('jobId', jobId))
				.order('desc')
				.take(24)
		).reverse()
});

export const _inputs = internalMutation({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		const job = await ctx.db.get(jobId);
		if (!job) throw new Error('no such job');
		const k = await ctx.db.query('jobKeys').withIndex('by_job', (q) => q.eq('jobId', jobId)).unique();
		return { lang: job.lang, inputs: job.inputs, edition: job.fileName, key: k?.key, audioTrack: job.audioTrack,
			formatVersion: job.formatVersion ?? 1, generateGloss: glosses(job), target: job.target, trLanguage: job.trLanguage };
	}
});

export const protectKey = internalMutation({
	args: { jobId: v.id('jobs'), wrappedKey: v.string(), context: v.string() },
	handler: async (ctx, a) => {
		const job = await ctx.db.get(a.jobId);
		if (!job || (job.status !== 'queued' && job.status !== 'running')) throw new Error('Job is not active.');
		const old = await ctx.db.query('jobProtectedKeys').withIndex('by_job', q => q.eq('jobId', a.jobId)).unique();
		if (!old) await ctx.db.insert('jobProtectedKeys', a);
	}
});

/** Hand the job to the pipeline on Modal. It reports back to POST /pipeline (http.ts). */
export const dispatch = internalAction({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		const { lang, inputs, edition, key, audioTrack, generateGloss, formatVersion, target, trLanguage } = await ctx.runMutation(internal.jobs._inputs, { jobId });
		const url = process.env.PIPELINE_URL, secret = process.env.PIPELINE_SECRET;
		const fail = (error: string) => ctx.runMutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error }] });
		if (!url || !secret) return void (await fail('PIPELINE_URL / PIPELINE_SECRET are not set on this deployment'));
		if (!key) return void (await fail('the job has no key to seal its learnsub with'));
		try {
			const context = `job:${jobId}`, wrappingKey = process.env.LIBRARY_KEY_SECRET;
			if (!wrappingKey || !/^[a-f0-9]{64}$/.test(wrappingKey)) throw new Error('Library key protection is not configured.');
			await ctx.runMutation(internal.jobs.protectKey, { jobId, context, wrappedKey: await wrapKey(key, wrappingKey, context) });
		} catch { return void (await fail('Unable to retain the protected library key. Check LIBRARY_KEY_SECRET before retrying.')); }
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` },
			body: JSON.stringify({
				job_id: jobId,
				lang,
				edition,
				key,
				audioTrack,
				generateGloss,
				formatVersion,
				...(target !== undefined && { target }),
				...(trLanguage !== undefined && { trLanguage }),
				inputs: Object.fromEntries(await Promise.all(inputs.map(async (i) => [i.role, await r2.getUrl(i.key, { expiresIn: 6 * 3600 })]))),
				callback: `${process.env.CONVEX_SITE_URL}/pipeline`
			})
		});
		if (!res.ok) await fail(`pipeline refused the job: ${res.status} ${await res.text()}`);
	}
});

const entryMeta = v.object({
	titleSrc: v.optional(v.string()),
	edition: v.string(),
	srcCues: v.number(),
	enCues: v.number(),
	translations: v.optional(v.array(translationSummary)),
	words: v.number(),
	units: v.number()
});
const glosses = (job: Doc<'jobs'>) => (job.formatVersion ?? 1) >= 2 || job.generateGloss === true || !job.inputs.some(i => i.role === 'en_subs' || i.role === 'tr_subs');

export const event = v.union(
	v.object({ type: v.literal('stage'), id: v.string(), done: v.optional(v.number()), total: v.optional(v.number()), state: v.optional(stage.fields.state) }),
	v.object({ type: v.literal('log'), stage: v.string(), text: v.string(), kind: v.optional(v.union(v.literal(''), v.literal('ok'), v.literal('warn'))) }),
	v.object({ type: v.literal('done'), timingsKey: v.string(), formatVersion: v.optional(version), entry: entryMeta }),
	v.object({ type: v.literal('spend'), kind: v.string(), usd: v.number(), generated: v.optional(v.boolean()) }),
	v.object({ type: v.literal('generated'), sides: v.array(v.union(v.literal('src'), v.literal('en'), v.literal('gloss'))) }),
	v.object({ type: v.literal('failed'), error: v.string() })
);

/** Apply a batch of progress events from the pipeline. */
export const report = internalMutation({
	args: { jobId: v.id('jobs'), events: v.array(event) },
	handler: async (ctx, { jobId, events }) => {
		const job = await ctx.db.get(jobId);
		if (!job || job.status === 'done' || job.status === 'failed') return;
		const t = (Date.now() - (job.startedAt ?? Date.now())) / 1000;
		let { stages } = job;
		let status: Doc<'jobs'>['status'] = job.status;
		let spent = false;
		const patch: Partial<typeof job> = {};
		for (const e of events) {
			if (e.type === 'stage') {
				stages = stages.map((s) => (s.id !== e.id ? s : {
					...s,
					total: e.total ?? s.total,
					done: e.done ?? s.done,
					state: e.state ?? (e.done !== undefined && e.done >= (e.total ?? s.total) ? 'done' : 'active')
				}));
				status = 'running';
			} else if (e.type === 'log') {
				await ctx.db.insert('jobLog', { jobId, t, stage: e.stage, text: e.text, kind: e.kind ?? '' });
			} else if (e.type === 'spend') {
				await ctx.db.insert('spend', { jobId, kind: e.kind, usd: e.usd, generated: e.generated ?? false });
				spent = true;
			} else if (e.type === 'generated') {
				patch.generated = e.sides;
			} else if (e.type === 'failed') {
				Object.assign(patch, { error: e.error, finishedAt: Date.now() });
				status = 'failed';
			} else {
				if ((e.formatVersion ?? 1) !== (job.formatVersion ?? 1)) throw new Error('Pipeline returned the wrong learnsub format version.');
				if ((e.formatVersion ?? 1) >= 2 && !await ctx.db.query('jobProtectedKeys').withIndex('by_job', q => q.eq('jobId', jobId)).unique())
					throw new Error('Cannot publish a learnsub without its protected original file key.');
				const entryId = await addEntry(ctx, { ...job, ...patch }, e.entry, e.timingsKey, e.formatVersion ?? 1);
				Object.assign(patch, { entryId, finishedAt: Date.now() });
				stages = stages.map((s) => ({ ...s, done: s.total, state: 'done' as const }));
				status = 'done';
			}
		}
		await ctx.db.patch(jobId, { ...patch, stages, status });
		if (spent) await checkSpend(ctx);
		// Delete uploaded inputs and the plaintext key; retain only its server-protected wrapper.
		if (status === 'done' || status === 'failed') {
			const protectedKey = await ctx.db.query('jobProtectedKeys').withIndex('by_job', q => q.eq('jobId', jobId)).unique();
			if (protectedKey) {
				if (status === 'done' && patch.entryId) await ctx.db.insert('entryKeys', { entryId: patch.entryId, wrappedKey: protectedKey.wrappedKey, context: protectedKey.context });
				await ctx.db.delete(protectedKey._id);
			}
			const registration = await ctx.db.query('jobMedia').withIndex('by_job', q => q.eq('jobId', jobId)).unique();
			if (registration) {
				if (status === 'done' && patch.entryId) {
					const { _id, _creationTime, jobId: _, ...media } = registration;
					await ctx.db.insert('entryMedia', { entryId: patch.entryId, ...media });
				}
				await ctx.db.delete(registration._id);
			}
			await ctx.scheduler.runAfter(0, internal.jobs.deleteInputs, { keys: job.inputs.map((i) => i.key) });
			for (const k of await ctx.db.query('jobKeys').withIndex('by_job', (q) => q.eq('jobId', jobId)).collect()) await ctx.db.delete(k._id);
		}
	}
});

export const deleteInputs = internalAction({
	args: { keys: v.array(v.string()) },
	handler: async (ctx, { keys }) => {
		for (const key of keys) await r2.deleteObject(ctx, key);
	}
});

const OUTPUT_KEYS: Record<string, (id: string) => string> = {
	learnsub: (id) => `learnsubs/${id}.lse`
};

/** Signed upload URLs for the pipeline's results, asked for when it has them (they expire in 15 minutes). */
export const outputUploadUrls = internalMutation({
	args: { jobId: v.id('jobs'), roles: v.array(v.string()) },
	handler: async (ctx, { jobId, roles }) => {
		const job = await ctx.db.get(jobId);
		if (!job || job.status === 'done' || job.status === 'failed') throw new Error('job is not running');
		return Object.fromEntries(
			await Promise.all(roles.filter((r) => r in OUTPUT_KEYS).map(async (r) => [r, await r2.generateUploadUrl(OUTPUT_KEYS[r](jobId))]))
		);
	}
});

/** Download URLs for the unsealed results of a job from before sealing (see `outputs` in the schema). */
export const outputUrls = query({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		const job = await ctx.db.get(jobId);
		if (!job?.outputs) return null;
		return Object.fromEntries(await Promise.all(job.outputs.map(async (o) => [o.role, await r2.getUrl(o.key, { expiresIn: 3600 })])));
	}
});

/** Jobs from before sealing whose text was generated ended with unsealed files, not an entry. The job page seals
 * them in the viewer's browser, which has the video and so the key, and makes the entry here. */
const unarchived = async (db: DatabaseReader, jobId: Id<'jobs'>) => {
	if (await db.query('releaseLocks').first()) throw new ConvexError('Learnsubs is being upgraded. Please try again shortly.');
	const job = await db.get(jobId);
	if (!job || job.status !== 'done' || job.entryId || !job.outputs?.length) throw new Error('this job has nothing to archive');
	return job;
};

export const archiveUploadUrl = mutation({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		await unarchived(ctx.db, jobId);
		return r2.generateUploadUrl(OUTPUT_KEYS.learnsub(jobId));
	}
});

export const archive = mutation({
	args: { jobId: v.id('jobs'), entry: entryMeta, formatVersion: v.optional(version) },
	handler: async (ctx, { jobId, entry, formatVersion }) => {
		if ((formatVersion ?? 1) >= 2 || ((await getSettings(ctx.db)).minimumClientVersion ?? 1) > 1)
			throw new ConvexError('Reload this page to archive with a protected original file key.');
		const job = await unarchived(ctx.db, jobId);
		const entryId = await addEntry(ctx, job, entry, OUTPUT_KEYS.learnsub(jobId), formatVersion ?? 1);
		await ctx.db.patch(jobId, { entryId, outputs: undefined });
		await ctx.scheduler.runAfter(0, internal.jobs.deleteInputs, { keys: job.outputs!.map((o) => o.key) });
		return entryId;
	}
});

export const archiveSource = internalQuery({ args: { jobId: v.id('jobs') }, handler: async (ctx, {jobId}) => {
	await unarchived(ctx.db, jobId);
	return r2.getUrl(OUTPUT_KEYS.learnsub(jobId));
} });
export const archiveProtected = action({
	// formatVersion: what the browser sealed; clients from before v3 sealed v2 and don't say.
	args: { jobId: v.id('jobs'), entry: entryMeta, key: v.string(), formatVersion: v.optional(v.union(v.literal(2), v.literal(3))) },
	handler: async (ctx, {key, ...a}): Promise<Id<'entries'>> => {
		const secret = process.env.LIBRARY_KEY_SECRET;
		if (!secret || !/^[a-f0-9]{64}$/.test(secret)) throw new ConvexError('Library key protection is not configured.');
		const url = await ctx.runQuery(internal.jobs.archiveSource, {jobId:a.jobId});
		await verifyOriginalKey(url, key);
		const context = `job:${a.jobId}`;
		return ctx.runMutation(internal.jobs.publishArchive, {...a,context,wrappedKey:await wrapKey(key,secret,context)});
	}
});
export const publishArchive = internalMutation({
	args: { jobId: v.id('jobs'), entry: entryMeta, wrappedKey: v.string(), context: v.string(), formatVersion: v.optional(v.union(v.literal(2), v.literal(3))) },
	handler: async (ctx, { formatVersion = 2, ...a }) => {
		const job = await unarchived(ctx.db, a.jobId);
		const entryId = await addEntry(ctx, job, a.entry, OUTPUT_KEYS.learnsub(a.jobId), formatVersion);
		await ctx.db.insert('entryKeys', {entryId,wrappedKey:a.wrappedKey,context:a.context});
		await ctx.db.patch(a.jobId, {entryId,outputs:undefined});
		await ctx.scheduler.runAfter(0, internal.jobs.deleteInputs, {keys:job.outputs!.map(o=>o.key)});
		return entryId;
	}
});

async function addEntry(ctx: { db: DatabaseWriter }, job: Doc<'jobs'>, e: Infer<typeof entryMeta>, timingsKey: string, formatVersion = 1) {
	const counter = await ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', 'entry_no')).unique();
	const no = (counter?.value ?? 0) + 1;
	if (counter) await ctx.db.patch(counter._id, { value: no });
	else await ctx.db.insert('counters', { name: 'entry_no', value: no });
	const work = job.workId ? await ctx.db.get(job.workId) : null;
	const parent = work?.seriesId ? await ctx.db.get(work.seriesId) : null;
	const title = work ? identityTitle(work, parent) : job.title, titleSrc = work?.titleSrc ?? e.titleSrc, year = work?.year ?? job.year;
	const search = [work?.search, title, titleSrc, year, e.edition].filter(Boolean).join(' ');
	const entryId = await ctx.db.insert('entries', {
		...e, no, title, titleSrc, year, workId: job.workId, media: job.media, lang: job.lang, minutes: job.minutes, timingsKey, formatVersion, sealed: true, audioTrack: job.audioTrack, generated: job.generated, search
	});
	await ctx.db.insert('files', { fp: job.fp, size: job.size, entryId });
	return entryId;
}
