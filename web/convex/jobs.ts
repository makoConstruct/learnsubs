import { internalAction, internalMutation, internalQuery, mutation, query } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v, type Infer } from 'convex/values';
import { lang, stage, streamsValue } from './schema';
import { draftValue } from './metadataModel';
import { resolveIdentity, identitySnapshot, identityTitle } from './identity';
import { r2 } from './r2';
import { keyId, wrapKey } from '../src/lib/media/key-envelope';
import { currentTranslations, entryAdded } from './entries';
import { groupKey, syncGroup } from './library';
import { userError } from './errors';
import { isTranslationLanguage, languageName, normalizeLanguage } from '../src/lib/languages';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';
import { checkSpend, economyKnobs, getSettings, notify, pipelineFormatVersion, sameSecret } from './settings';
import { addsSubtitles, admit, costsOf, isAddition, jobQ, settle } from './economy';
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
// A gloss added to an archive entry (addTranslation) runs only these: the source is already timed.
const ADD_STAGES = STAGES.filter((s) => s.id === 'gloss' || s.id === 'pair' || s.id === 'influence');
// Subtitles added from the video: read out of it in the browser, then only paired and scored.
const ADD_SUBTITLE_STAGES = STAGES.filter((s) => s.id === 'extract' || s.id === 'pair' || s.id === 'influence');
const ROLES = ['audio', 'src_subs', 'tr_subs'] as const;
const MAX_ANCHOR_OFFSET = 6;
const UPLOAD_LIFETIME = 24 * 3600_000;
const LATE_UPLOAD_CLEANUP = 3600_000;
// Modal stops run_job after 6 hours (serve.py): a job still active this long after it started has died silently.
const STUCK_AFTER = 6.5 * 3600_000;
const LOG_LIFETIME = 30 * 86_400_000;
// An upload abandoned before its job started is kept this long (its page says why it ended), then deleted.
export const ABANDONED_LIFETIME = 7 * 86_400_000;
// A job that fails after starting keeps its subtitle uploads this long, for a problem report to copy (reports.ts).
export const RETAIN_FAILED = 14 * 86_400_000;

// What can be processed at all, paid or not (serve.py checks the same). Six hours of the browser's 24 kb/s Opus is 65 MB;
// a heavily typeset .ass runs to several MB. How much dialogue is free is economy.ts FREE_MAX_CHARS.
const UPLOAD_BYTES = { audio: 256 * 2 ** 20, src_subs: 64 * 2 ** 20, tr_subs: 64 * 2 ** 20 };
const MAX_CHARS = 5_000_000;
const MAX_FP = 200, MAX_TITLE = 300;
/** Refuses a job with more dialogue than can be processed, or with text no file or page has. */
function checkSizes(a: { fp: string; size: number; srcChars?: number; trChars?: number; title?: string }) {
	if (a.fp.length > MAX_FP || !Number.isSafeInteger(a.size) || a.size < 0 || (a.title?.length ?? 0) > MAX_TITLE)
		throw new Error('bad file');
	if ([a.srcChars, a.trChars].some((n) => (n ?? 0) > MAX_CHARS)) throw userError('make.subsTooLong');
}

/** Whether a stream summary is small enough to keep on a job. */
const fits = (s: Infer<typeof streamsValue>) => s.audio.length <= 32 && s.subtitles.length <= 32 &&
	[s.type, ...s.audio.flatMap((a) => [a.codec, a.language]), ...s.subtitles.flatMap((t) => [t.codec, t.language, t.name]),
		...[s.spoken, s.translation].flatMap((x) => (x && 'file' in x ? [x.file] : []))].every((x) => x.length <= 120);

export const create = mutation({
	args: {
		fp: v.string(),
		size: v.number(),
		lang,
		title: v.string(),
		year: v.optional(v.number()),
		minutes: v.number(),
		workId: v.optional(v.id('works')),
		identity: v.optional(draftValue),
		generateGloss: v.optional(v.boolean()),
		formatVersion: v.optional(v.number()),
		target: v.optional(v.string()),
		trLanguage: v.optional(v.string()),
		audioTrack: v.optional(v.number()), // original container track, before audio extraction
		// Code points of the raw subtitle files about to be uploaded (0 or missing: none), for the estimate. The pipeline
		// fails the job if its own count is longer (dispatch).
		srcChars: v.optional(v.number()),
		trChars: v.optional(v.number()),
		streams: v.optional(streamsValue),
		// A new source in this family, by a member (not a new family). `key` is then the family key the member unwraps, and
		// anchorOffsetSeconds the member's offset (compatibility.fileAccess).
		entryId: v.optional(v.id('entries')),
		anchorOffsetSeconds: v.optional(v.number()),
		key: v.string() // fileKey of the video, to seal the learnsub with
	},
	handler: async (ctx, { key, identity, ...a }) => {
		const formatVersion = a.formatVersion ?? 1;
		if (formatVersion < LAYERS_VERSION)
			throw userError('make.reloadFormat');
		if (formatVersion > pipelineFormatVersion())
			throw userError('make.pipelineBehind');
		if (a.audioTrack === undefined || !Number.isSafeInteger(a.audioTrack) || a.audioTrack < 0)
			throw userError('make.reloadAudio');
		if ([a.srcChars, a.trChars].some((n) => n !== undefined && !(Number.isSafeInteger(n) && n >= 0))) throw userError('make.reloadFile');
		if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('bad key');
		if (a.streams && !fits(a.streams)) throw new Error('bad streams');
		checkSizes(a);
		// The use notification goes by this claim, and the pipeline refuses audio much longer than it (dispatch).
		if (!Number.isFinite(a.minutes) || a.minutes <= 0 || a.minutes > 360)
			throw userError('make.badLength');
		if (!a.target || !isTranslationLanguage(a.target)) throw userError('make.reloadLanguage');
		// Translation subtitles in the spoken language aren't a translation (as addTranslation).
		if (a.trLanguage !== undefined && (!isTranslationLanguage(a.trLanguage) || normalizeLanguage(a.trLanguage) === normalizeLanguage(a.lang)))
			throw userError('make.badSubtitleLanguage');
		if (a.anchorOffsetSeconds !== undefined && !a.entryId) throw new Error('bad offset');
		// Compatible copies match within a lag of 5 s. Beyond this, the source's subtitles would show for nobody.
		if (a.anchorOffsetSeconds !== undefined && !(Math.abs(a.anchorOffsetSeconds) <= MAX_ANCHOR_OFFSET)) throw userError('make.reloadFile');
		let media;
		if (a.entryId) {
			if (identity || a.workId) throw userError('make.oneIdentity');
			const entry = await ctx.db.get(a.entryId);
			if (!entry) throw userError('make.gone');
			if (a.lang !== entry.lang) throw userError('make.reloadLanguage'); // a family is one recording
			const rows = await ctx.db.query('files').withIndex('by_fp_entry', (q) => q.eq('fp', a.fp).eq('entryId', entry._id)).take(20);
			if (!rows.some((f) => f.audioTrack === undefined || f.audioTrack === a.audioTrack)) throw userError('make.reloadAudio');
			a.workId = entry.workId; a.title = entry.title; a.year = entry.year;
			media = entry.media;
			a.anchorOffsetSeconds ??= 0; // always there on such a job: entries.ts shown tells it from the job that made an entry
		} else {
			if (identity) {
				if (a.workId) throw userError('make.oneIdentity');
				const selected = await resolveIdentity(ctx, identity);
				a.workId = selected.workId; a.title = selected.title;
			}
			if (a.workId) {
				const work = await ctx.db.get(a.workId);
				if (!work || work.kind === 'series') throw userError('make.chooseExisting');
				const parent = work.seriesId ? await ctx.db.get(work.seriesId) : null;
				a.title = identityTitle(work, parent); a.year = work.year;
			}
			media = a.workId ? await identitySnapshot(ctx.db, a.workId) : undefined;
		}
		const jobId = await ctx.db.insert('jobs', { ...a, ...(media ? { media } : {}), formatVersion, generateGloss: true, status: 'uploading', stages: STAGES, inputs: [] });
		await ctx.db.insert('jobKeys', { jobId, key });
		await ctx.scheduler.runAfter(UPLOAD_LIFETIME, internal.jobs.expireUpload, { jobId });
		return jobId;
	}
});

/** Why a source can't have this translation now: one of the kind in the language, or a job on the language. */
async function refuseAddition(db: DatabaseReader, sourceId: Id<'sources'>, kind: 'gloss' | 'subtitles', target: string) {
	if ((await currentTranslations(db, sourceId)).some((t) => t.kind === kind && t.language === target))
		throw kind === 'gloss' ? userError('make.alreadyHasGloss') : userError('make.alreadyHasSubtitles', { language: target });
	// One at a time per source and language: a later gloss would only replace the earlier's paid work.
	const others = await db.query('jobs').withIndex('by_source', (q) => q.eq('sourceId', sourceId)).collect();
	if (others.some((j) => j.target === target && (j.status === 'queued' || j.status === 'running'))) throw userError('make.glossInProgress');
}

/** A translation in `target` added to a source, by someone with its video (`key`, which the pipeline opens the source's
 * layer with: a wrong one fails there, before anything is paid for). It publishes as one more translation of the source.
 * `srcChars`: the source's dialogue, counted from its opened text, which a free job may not be over (the pipeline checks).
 * A gloss is admitted and queued now. Subtitles from the video (`kind`, with `trChars` of dialogue) are uploaded first
 * (uploadUrl, role tr_subs), and start admits them. */
export const addTranslation = mutation({
	// upTo: the high (µUSD) the user accepted, 0 when shown a free offer (economy.ts admit). For a gloss: start takes it for subtitles.
	args: { sourceId: v.id('sources'), fp: v.string(), size: v.number(), key: v.string(), target: v.string(), upTo: v.optional(v.number()),
		kind: v.optional(v.union(v.literal('gloss'), v.literal('subtitles'))), trChars: v.optional(v.number()), srcChars: v.optional(v.number()) },
	handler: async (ctx, { sourceId, fp, size, key, target, upTo, kind = 'gloss', trChars, srcChars }) => {
		const source = await ctx.db.get(sourceId), entry = source && await ctx.db.get(source.entryId);
		if (!entry) throw userError('make.gone');
		const subtitles = kind === 'subtitles';
		if (!isTranslationLanguage(target)) throw userError(subtitles ? 'make.badSubtitleLanguage' : 'make.glossLanguage');
		// A viewer's own translation in the film's language isn't a translation.
		if (subtitles && normalizeLanguage(target) === normalizeLanguage(entry.lang)) throw userError('make.badSubtitleLanguage');
		if (subtitles && !(Number.isSafeInteger(trChars) && trChars! > 0)) throw userError('make.reloadFile');
		if (srcChars !== undefined && !(Number.isSafeInteger(srcChars) && srcChars >= 0)) throw userError('make.reloadFile');
		checkSizes({ fp, size, srcChars, trChars });
		if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('bad key');
		await refuseAddition(ctx.db, sourceId, kind, target);
		if (await ctx.db.query('releaseLocks').first()) throw userError('make.upgrading');
		const settings = await getSettings(ctx.db);
		if (settings.lockAll) throw userError('make.off');
		const job = {
			fp, size, lang: entry.lang, title: entry.title, year: entry.year, minutes: entry.minutes,
			workId: entry.workId, ...(entry.media ? { media: entry.media } : {}), audioTrack: entry.audioTrack,
			formatVersion: LAYERS_VERSION, target, entryId: entry._id, sourceId, ...(srcChars !== undefined && { srcChars }), inputs: []
		};
		if (subtitles) {
			const jobId = await ctx.db.insert('jobs', { ...job, trLanguage: target, trChars, status: 'uploading', stages: ADD_SUBTITLE_STAGES });
			await ctx.db.insert('jobKeys', { jobId, key });
			await ctx.scheduler.runAfter(UPLOAD_LIFETIME, internal.jobs.expireUpload, { jobId });
			return jobId;
		}
		const admitted = await admit(ctx, jobQ({ lang: entry.lang, minutes: entry.minutes, srcChars, hasSrcSubs: false, hasTrSubs: false, addition: true },
			economyKnobs(settings).estimator.cpm), upTo);
		const jobId = await ctx.db.insert('jobs', { ...job, generateGloss: true, status: 'queued', stages: ADD_STAGES, startedAt: Date.now(), ...admitted });
		await ctx.db.insert('jobKeys', { jobId, key });
		if (settings.notifyOnUse)
			await notify(ctx, { title: 'Someone is adding a gloss', body: `${entry.title} · ${languageName(target)} gloss`, url: `/job/${jobId}`, tag: `job-${jobId}` });
		await ctx.scheduler.runAfter(0, internal.jobs.dispatch, { jobId });
		return jobId;
	}
});

/** Errors and log lines are shown to whoever has the job's ID: no URLs (signed R2 URLs turn up in HTTP client errors). */
const shown = (text: string) => text.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]').slice(0, 2000);

/** A job's end, however it comes: its plaintext key goes, its protected key and media registration pass to the entry
 * it made (when it made one; a family keeps its own) or go too, and its uploads are deleted, again after late PUTs, and
 * its log after a month. A job
 * that failed after starting keeps its subtitle uploads for RETAIN_FAILED, for problem reports; whatever it put under
 * its output keys goes, as it publishes nothing. */
async function finish(ctx: MutationCtx, job: Doc<'jobs'>, end: Partial<Doc<'jobs'>> & { status: 'done' | 'failed' }) {
	const jobId = job._id, entryId = end.status === 'done' && !job.entryId ? end.entryId : undefined;
	const started = end.status === 'failed' && (job.status === 'queued' || job.status === 'running');
	const retained = started ? job.inputs.filter((i) => i.role !== 'audio').map((i) => i.key) : [];
	await ctx.db.patch(jobId, { ...await settle(ctx, job, end.status), ...end, ...(end.error !== undefined && { error: shown(end.error) }), inputs: [],
		...(retained.length && { retained }), finishedAt: Date.now() });
	for (const row of await ctx.db.query('jobKeys').withIndex('by_job', (q) => q.eq('jobId', jobId)).collect()) await ctx.db.delete(row._id);
	const protectedKey = await ctx.db.query('jobProtectedKeys').withIndex('by_job', (q) => q.eq('jobId', jobId)).first();
	if (protectedKey) {
		if (entryId) await ctx.db.insert('entryKeys', { entryId, wrappedKey: protectedKey.wrappedKey, context: protectedKey.context });
		await ctx.db.delete(protectedKey._id);
	}
	const registration = await ctx.db.query('jobMedia').withIndex('by_job', (q) => q.eq('jobId', jobId)).first();
	if (registration) {
		if (entryId) {
			const { _id, _creationTime, jobId: _, ...media } = registration;
			await ctx.db.insert('entryMedia', { entryId, ...media });
		}
		await ctx.db.delete(registration._id);
	}
	const keys = [...job.inputs.map((input) => input.key).filter((k) => !retained.includes(k)),
		...(started ? Object.values(OUTPUT_KEYS).map((output) => output(jobId)) : [])];
	if (retained.length) await ctx.scheduler.runAfter(RETAIN_FAILED, internal.jobs.dropRetained, { jobId });
	if (keys.length) {
		await ctx.scheduler.runAfter(0, internal.jobs.deleteInputs, { keys });
		// Issued PUT URLs remain valid for 15 minutes. Repeat after a transfer grace
		// period to remove uploads that finish after the first deletion.
		await ctx.scheduler.runAfter(LATE_UPLOAD_CLEANUP, internal.jobs.deleteInputs, { keys });
	}
	await ctx.scheduler.runAfter(LOG_LIFETIME, internal.jobs.deleteLog, { jobId });
}

async function abandonUpload(ctx: MutationCtx, job: Doc<'jobs'>, error: string, errorCode: string) {
	await finish(ctx, job, { status: 'failed', error, errorCode });
	await ctx.scheduler.runAfter(ABANDONED_LIFETIME, internal.jobs.deleteAbandoned, { jobId: job._id });
}
/** A job that ended before it started: nothing was paid for it or made from it. */
export const abandoned = (job: Doc<'jobs'>) => job.status === 'failed' && job.startedAt === undefined
	&& job.stages.find((s) => s.id === 'extract')?.state !== 'done';

/** A week after an upload was abandoned, its job goes (abandonUpload). */
export const deleteAbandoned = internalMutation({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		const job = await ctx.db.get(jobId);
		if (job && abandoned(job)) await ctx.db.delete(jobId);
	}
});

/** Only the browser that made a job holds its original file key, kept until the job ends. */
async function requireKey(ctx: MutationCtx, jobId: Id<'jobs'>, key: string) {
	const original = await ctx.db.query('jobKeys').withIndex('by_job', (q) => q.eq('jobId', jobId)).first();
	if (!original || !sameSecret(key, original.key)) throw new ConvexError('The original file key is required.');
}

/** A browser may cancel only its own upload, before the pipeline starts. */
export const cancelUpload = mutation({
	args: { jobId: v.id('jobs'), key: v.string() },
	handler: async (ctx, { jobId, key }) => {
		const job = await ctx.db.get(jobId);
		if (!job || job.status !== 'uploading') return false;
		await requireKey(ctx, jobId, key);
		await abandonUpload(ctx, job, 'Upload cancelled.', 'cancelled');
		return true;
	}
});

/** Covers closed tabs and lost browser connections without requiring a callback. */
export const expireUpload = internalMutation({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		const job = await ctx.db.get(jobId);
		if (job?.status === 'uploading') await abandonUpload(ctx, job, 'Upload expired. Select your file again to try again.', 'expired');
	}
});

/** A signed URL the browser PUTs one extracted input to, of exactly `bytes` (r2.ts). */
export const uploadUrl = mutation({
	args: { jobId: v.id('jobs'), key: v.string(), role: v.union(...ROLES.map((r) => v.literal(r))), bytes: v.optional(v.number()) },
	handler: async (ctx, { jobId, key: fileKey, role, bytes }) => {
		const job = await ctx.db.get(jobId);
		if (!job || job.status !== 'uploading') throw new Error('job is not accepting uploads');
		await requireKey(ctx, jobId, fileKey);
		// Audio would have the pipeline make a source and pay for it, which an addition would then refuse to publish.
		if (job.sourceId && role !== 'tr_subs') throw new Error('an addition uploads only its subtitles');
		if (bytes === undefined) throw userError('make.reloadFile'); // a tab from before uploads were sized
		if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('bad size');
		if (bytes > UPLOAD_BYTES[role]) throw userError('make.fileTooLarge');
		const key = `jobs/${jobId}/${role}`;
		await ctx.db.patch(jobId, { inputs: [...job.inputs.filter((i) => i.role !== role), { role, key }] });
		return r2.generateUploadUrl(key, bytes);
	}
});

export const start = mutation({
	// upTo: the high (µUSD) the user accepted, 0 when shown a free offer (economy.ts admit).
	args: { jobId: v.id('jobs'), key: v.string(), upTo: v.optional(v.number()) },
	handler: async (ctx, { jobId, key, upTo }) => {
		const job = await ctx.db.get(jobId);
		if (!job || job.status !== 'uploading') throw new Error('job already started');
		await requireKey(ctx, jobId, key);
		const addition = job.sourceId;
		if (addition) {
			if (!job.inputs.some((i) => i.role === 'tr_subs')) throw new Error('no subtitles uploaded');
			if (!await ctx.db.get(addition)) throw userError('make.gone');
			await refuseAddition(ctx.db, addition, 'subtitles', job.target!); // the upload took a while
		} else if (!job.inputs.some((i) => i.role === 'audio')) throw new Error('no audio uploaded');
		if (job.entryId && !await ctx.db.get(job.entryId)) throw userError('make.gone');
		// Without spoken-language subtitles the pipeline transcribes the audio, the expensive case.
		const hasSrcSubs = job.inputs.some((i) => i.role === 'src_subs'), transcribe = !addition && !hasSrcSubs;
		if (await ctx.db.query('releaseLocks').first()) throw userError('make.upgrading');
		const settings = await getSettings(ctx.db);
		if ((job.formatVersion ?? 1) < LAYERS_VERSION)
			throw userError('make.reloadFile');
		// Uploaded subtitles are estimated on the characters claimed for them: a client that didn't count them is too old.
		const hasTrSubs = job.inputs.some((i) => i.role === 'tr_subs');
		if ((hasSrcSubs && job.srcChars === undefined) || (hasTrSubs && job.trChars === undefined))
			throw userError('make.reloadFile');
		if (settings.lockAll) throw userError('make.off');
		if (transcribe && settings.lockTranscribe)
			throw userError('make.transcribeOff');
		const admitted = await admit(ctx, jobQ({ lang: job.lang, minutes: job.minutes, srcChars: job.srcChars, trChars: job.trChars, hasSrcSubs,
			hasTrSubs, addition: !!addition }, economyKnobs(settings).estimator.cpm), upTo);
		if (settings.notifyOnUse)
			await notify(ctx, addition ? { title: 'Someone is adding subtitles', body: `${job.title} · ${languageName(job.target!)} subtitles`, url: `/job/${jobId}`, tag: `job-${jobId}` } : {
				title: `Someone is making a learnsub`,
				body: `${job.title}${job.year ? ` (${job.year})` : ''} · ${job.minutes} min${transcribe ? ' · transcribing' : ''} · glossing`,
				url: `/job/${jobId}`,
				tag: `job-${jobId}`
			});
		const n = job.inputs.length;
		const stages = job.stages.map((s) => (s.id === 'extract' ? { ...s, done: n, total: n, unit: 'files extracted', state: 'done' as const } : s));
		await ctx.db.patch(jobId, { status: 'queued', stages, startedAt: Date.now(), ...admitted });
		await ctx.scheduler.runAfter(0, internal.jobs.dispatch, { jobId });
	}
});

/** The source a finished job made, which is what its page opens. */
const madeSource = async (db: DatabaseReader, job: Doc<'jobs'>) => {
	const entryId = job.entryId;
	return entryId && (await db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect()).find((s) => s.jobId === job._id)?._id;
};
/** The offset of the member a finished job came from, for its page's download: its fingerprint stays here. A new source
 * kept it. An addition didn't, and a fingerprint can have several copies' rows: best effort, the exact file's or the oldest. */
const memberOffset = async (db: DatabaseReader, job: Doc<'jobs'>) => {
	const entryId = job.entryId;
	if (job.anchorOffsetSeconds !== undefined) return job.anchorOffsetSeconds;
	if (!entryId) return undefined;
	const rows = await db.query('files').withIndex('by_fp_entry', (q) => q.eq('fp', job.fp).eq('entryId', entryId)).take(20);
	const row = rows.find((f) => !f.wrappedKey) ?? rows[0];
	return row && (row.subtitleOffsetSeconds ?? 0);
};

/** A job, as its page shows it to anyone with the ID: not its fingerprint, storage keys or pipeline bookkeeping. */
export const get = query({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		const job = await ctx.db.get(jobId);
		if (!job) return null;
		const { _id, _creationTime, status, stages, title, year, lang, audioTrack, media, generated, entryId, error, errorCode, startedAt, finishedAt, target } = job;
		return { _id, _creationTime, status, stages, title, year, lang, audioTrack, media, generated, entryId, error, errorCode, startedAt, finishedAt, target,
			sourceId: job.sourceId ?? (status === 'done' ? await madeSource(ctx.db, job) : undefined), memberOffsetSeconds: status === 'done' ? await memberOffset(ctx.db, job) : undefined,
			addition: isAddition(job), addsSubtitles: addsSubtitles(job), inFamily: job.anchorOffsetSeconds !== undefined };
	}
});

/** Whether `fp` is the fingerprint of the video the job was made from (which jobs.get doesn't give out). */
export const isFile = query({
	args: { jobId: v.id('jobs'), fp: v.string() },
	handler: async (ctx, { jobId, fp }) => {
		const job = await ctx.db.get(jobId);
		return !!job && sameSecret(fp, job.fp);
	}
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
		// An addition's source, or the first of the family a new source joins: `key` must open it, before anything is spent.
		const entryId = job.entryId, source = job.sourceId ? await ctx.db.get(job.sourceId)
			: entryId && await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId)).first();
		return { lang: job.lang, minutes: job.minutes, inputs: job.inputs, key: k?.key, audioTrack: job.audioTrack,
			formatVersion: job.formatVersion ?? 1, target: job.target, trLanguage: job.trLanguage,
			addition: job.sourceId !== undefined, inFamily: job.entryId !== undefined, sourceObject: source?.object, srcChars: job.srcChars, trChars: job.trChars, free: !!job.free };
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
		const { lang, minutes, inputs, key, audioTrack, formatVersion, target, trLanguage, addition, inFamily, sourceObject, srcChars, trChars, free } = await ctx.runMutation(internal.jobs._inputs, { jobId });
		const url = process.env.PIPELINE_URL, secret = process.env.PIPELINE_SECRET;
		const fail = (error: string) => ctx.runMutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error }] });
		if (!url || !secret) return void (await fail('PIPELINE_URL / PIPELINE_SECRET are not set on this deployment'));
		if (!key) return void (await fail('the job has no key to seal its learnsub with'));
		if (addition && !sourceObject) return void (await fail('The source was taken out of the archive before this translation started.'));
		if (inFamily && !sourceObject) return void (await fail('The entry was taken out of the archive before this started.'));
		// A job in a family keeps its entry's protected key (entryKeys); it has nothing new to protect.
		if (!inFamily) try {
			const context = `job:${jobId}`, wrappingKey = process.env.LIBRARY_KEY_SECRET;
			if (!wrappingKey || !/^[a-f0-9]{64}$/.test(wrappingKey)) throw new Error('Library key protection is not configured.');
			await ctx.runMutation(internal.jobs.protectKey, { jobId, context, wrappedKey: await wrapKey(key, wrappingKey, context) });
		} catch { return void (await fail('Unable to retain the protected library key. Check LIBRARY_KEY_SECRET before retrying.')); }
		let signed: Record<string, string>;
		try {
			signed = Object.fromEntries(await Promise.all(inputs.map(async (i) => [i.role, await r2.getUrl(i.key, { expiresIn: 6 * 3600 })])));
			if (sourceObject) signed.base = await r2.getUrl(sourceObject, { expiresIn: 6 * 3600 });
		} catch { return void (await fail('Unable to sign the uploaded files for the pipeline. Nothing was sent to it.')); }
		// An error or no answer doesn't mean Modal didn't start the job, so it isn't failed here: the job reports, or the
		// stuck-job sweep (failStuck) ends it. A 4xx does: serve.py's submit checks auth and the body before spawning.
		let sent = false;
		try {
			const res = await fetch(url, {
				method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
				headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` },
				body: JSON.stringify({
					job_id: jobId, lang, minutes, key, audioTrack, formatVersion,
					...(target !== undefined && { target }),
					...(trLanguage !== undefined && { trLanguage }),
					...(srcChars !== undefined && { srcChars }),
					...(trChars !== undefined && { trChars }),
					...(free && { free }),
					...(sourceObject && { base: signed.base }),
					inputs: Object.fromEntries(Object.entries(signed).filter(([role]) => role !== 'base')),
					callback: `${process.env.CONVEX_SITE_URL}/pipeline`
				})
			});
			sent = res.ok;
			if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)
				return void (await fail(`The pipeline refused the job (${res.status}).`));
			if (!res.ok) console.warn(`the pipeline answered job ${jobId} with ${res.status}`);
		} catch (err) { console.warn(`no answer from the pipeline for job ${jobId}: ${(err as Error).message}`); }
		await ctx.runMutation(internal.jobs.dispatched, { jobId, dispatch: sent ? 'sent' : 'uncertain' });
	}
});

export const dispatched = internalMutation({
	args: { jobId: v.id('jobs'), dispatch: v.union(v.literal('sent'), v.literal('uncertain')) },
	handler: async (ctx, { jobId, dispatch }) => { if (await ctx.db.get(jobId)) await ctx.db.patch(jobId, { dispatch }); }
});

export const event = v.union(
	v.object({ type: v.literal('stage'), id: v.string(), done: v.optional(v.number()), total: v.optional(v.number()), state: v.optional(stage.fields.state) }),
	v.object({ type: v.literal('log'), stage: v.string(), text: v.string(), kind: v.optional(v.union(v.literal(''), v.literal('ok'), v.literal('warn'))) }),
	// The layers a job uploaded: an addition's `source` is the one it was added to, so isn't here.
	v.object({ type: v.literal('done'), formatVersion: v.number(), titleSrc: v.optional(v.string()),
		source: v.optional(v.object({ key: v.string(), kind: v.union(v.literal('transcript'), v.literal('subtitles')), engine: v.record(v.string(), v.string()), cues: v.number(), words: v.number() })),
		translations: v.array(v.object({ key: v.string(), kind: v.union(v.literal('gloss'), v.literal('subtitles')), language: v.string(),
			provenance: v.union(v.literal('generated'), v.literal('provided')), engine: v.record(v.string(), v.string()), cues: v.number(), units: v.number() })) }),
	v.object({ type: v.literal('spend'), kind: v.string(), usd: v.number(), generated: v.optional(v.boolean()) }),
	v.object({ type: v.literal('generated'), sides: v.array(v.union(v.literal('src'), v.literal('en'), v.literal('gloss'))) }),
	// `code`: when the job's page can say why (serve.py Refused).
	v.object({ type: v.literal('failed'), error: v.string(), code: v.optional(v.string()) })
);
type Done = Extract<Infer<typeof event>, { type: 'done' }>;

const OUTPUT_KEYS: Record<string, (id: string) => string> = Object.fromEntries(['source', 'translation-0', 'translation-1']
	.map((role) => [role, (id: string) => `learnsubs/jobs/${id}/${role}.lse`]));

/** Why a `done` can't publish. The job fails instead: throwing would undo the batch's spend and have the pipeline retry
 * it forever. */
async function refusal(ctx: MutationCtx, job: Doc<'jobs'>, e: Done): Promise<string | null> {
	const asked = job.formatVersion ?? 1;
	if (e.formatVersion !== asked) return `The pipeline made a version ${e.formatVersion} learnsub instead of version ${asked}.`;
	if (!e.translations.length) return 'The pipeline made no translation.';
	const stored: [string, string][] = [...(e.source ? [['source', e.source.key] as [string, string]] : []), ...e.translations.map((t, i): [string, string] => [`translation-${i}`, t.key])];
	if (stored.some(([role, key]) => key !== OUTPUT_KEYS[role]?.(job._id))) return 'The pipeline stored a layer under another name.';
	if (job.sourceId) {
		const kind = addsSubtitles(job) ? 'subtitles' : 'gloss';
		if (e.source || e.translations.length !== 1 || e.translations[0].kind !== kind || e.translations[0].language !== job.target) return 'The pipeline made something other than this translation.';
		if (!await ctx.db.get(job.sourceId)) return 'The source was taken out of the archive while this translation was being made.';
		return null;
	}
	if (!e.source) return 'The pipeline made no source.';
	if (job.entryId) return await ctx.db.get(job.entryId) ? null : 'The entry was taken out of the archive while this was being made.';
	if (!await ctx.db.query('jobProtectedKeys').withIndex('by_job', (q) => q.eq('jobId', job._id)).first())
		return 'Cannot publish a learnsub without its protected original file key.';
	return null;
}

/** A job's layers, in one mutation: a new job's entry and source, or a new source in its family, then its translations
 * in order, `_creationTime` being the order they list in. A gloss replaces what's current for its source and language,
 * which stays stored. Returns the entry. */
async function publish(ctx: MutationCtx, job: Doc<'jobs'>, e: Done): Promise<Id<'entries'>> {
	let sourceId = job.sourceId, entryId: Id<'entries'>;
	if (sourceId) entryId = (await ctx.db.get(sourceId))!.entryId;
	else if (job.entryId) {
		entryId = job.entryId;
		sourceId = await addSource(ctx, job, entryId, e.source!, job.anchorOffsetSeconds ?? 0);
	} else {
		({ entryId, sourceId } = await addEntry(ctx, job, e, e.source!));
	}
	for (const t of e.translations) {
		for (const old of await currentTranslations(ctx.db, sourceId))
			if (old.kind === t.kind && old.language === t.language) await ctx.db.patch(old._id, { current: false });
		await ctx.db.insert('translations', { sourceId, entryId, kind: t.kind, language: t.language, object: t.key, engine: t.engine, cues: t.cues, units: t.units, current: true, jobId: job._id });
	}
	const entry = await ctx.db.get(entryId);
	if (entry) await syncGroup(ctx.db, await groupKey(ctx.db, entry));
	return entryId;
}

/** Apply a batch of progress events from the pipeline (http.ts). Only argument validation throws: anything else wrong
 * fails the job, so the batch's spend is kept. */
export const report = internalMutation({
	args: { jobId: v.id('jobs'), run: v.optional(v.string()), seq: v.optional(v.number()), events: v.array(event) },
	handler: async (ctx, { jobId, run, seq, events }) => {
		if ((run === undefined) !== (seq === undefined)) throw new Error('run and seq come together');
		const job = await ctx.db.get(jobId);
		// Nothing reports for a job that hasn't been started.
		if (!job || job.status === 'uploading') return;
		// Batches of one run arrive in order, so one at or below the last applied is a retry of it.
		const last = run === undefined ? null : await ctx.db.query('jobRuns').withIndex('by_job', (q) => q.eq('jobId', jobId)).unique();
		if (run !== undefined && run === last?.run && seq! <= last.seq) return;
		if (run !== undefined) {
			if (last) await ctx.db.patch(last._id, { run, seq: seq! });
			else await ctx.db.insert('jobRuns', { jobId, run, seq: seq! });
		}
		const t = (Date.now() - (job.startedAt ?? Date.now())) / 1000;
		const ended = job.status === 'done' || job.status === 'failed';
		let { stages } = job;
		let status: Doc<'jobs'>['status'] = job.status;
		let spent = 0;
		const patch: Partial<Doc<'jobs'>> = {};
		for (const e of events) {
			// Spend is real whenever it comes, even after the job ended. Nothing else is: the first ending wins.
			if (e.type === 'spend') {
				await ctx.db.insert('spend', { jobId, kind: e.kind, usd: e.usd, generated: e.generated ?? false });
				spent += e.usd;
			} else if (status === 'done' || status === 'failed') {
				continue;
			} else if (e.type === 'stage') {
				stages = stages.map((s) => (s.id !== e.id ? s : {
					...s,
					total: e.total ?? s.total,
					done: e.done ?? s.done,
					state: e.state ?? (e.done !== undefined && e.done >= (e.total ?? s.total) ? 'done' : 'active')
				}));
				status = 'running';
			} else if (e.type === 'log') {
				await ctx.db.insert('jobLog', { jobId, t, stage: e.stage, text: shown(e.text), kind: e.kind ?? '' });
			} else if (e.type === 'generated') {
				patch.generated = e.sides;
			} else if (e.type === 'failed') {
				patch.error = e.error;
				if (e.code !== undefined) patch.errorCode = e.code;
				status = 'failed';
			} else {
				const problem = await refusal(ctx, job, e);
				if (problem) {
					patch.error = problem;
					status = 'failed';
				} else {
					patch.entryId = await publish(ctx, { ...job, ...patch }, e);
					stages = stages.map((s) => ({ ...s, done: s.total, state: 'done' as const }));
					status = 'done';
				}
			}
		}
		// Spend after the end still counts towards the job's costs, but its charge was settled at the end (finish).
		if (ended) { if (spent > 0) await ctx.db.patch(jobId, await costsOf(ctx, jobId)); }
		else if (status === 'done' || status === 'failed') await finish(ctx, job, { ...patch, stages, status });
		// Only what changed: a batch of log lines alone leaves the job as it was.
		else if (Object.keys(patch).length || status !== job.status || JSON.stringify(stages) !== JSON.stringify(job.stages))
			await ctx.db.patch(jobId, { ...patch, stages, status });
		if (spent > 0) await checkSpend(ctx, spent);
	}
});

/** Hourly (crons.ts): fail jobs Modal must have stopped without them saying so, as any other ending. */
export const failStuck = internalMutation({
	args: {},
	handler: async (ctx) => {
		const cutoff = Date.now() - STUCK_AFTER, page = 100;
		let more = false;
		for (const status of ['queued', 'running'] as const) {
			// A job starts after it's made, so only one made before the cutoff can have started before it.
			const jobs = await ctx.db.query('jobs').withIndex('by_status', (q) => q.eq('status', status).lt('_creationTime', cutoff)).take(page);
			const stuck = jobs.filter((job) => (job.startedAt ?? job._creationTime) < cutoff);
			for (const job of stuck) await finish(ctx, job, { status: 'failed', error: 'The pipeline stopped without reporting.', errorCode: 'noReport' });
			more ||= jobs.length === page && stuck.length > 0;
		}
		if (more) await ctx.scheduler.runAfter(0, internal.jobs.failStuck, {});
	}
});

export const deleteInputs = internalAction({
	args: { keys: v.array(v.string()) },
	handler: async (ctx, { keys }) => {
		for (const key of keys) await r2.deleteObject(ctx, key);
	}
});

/** RETAIN_FAILED after a job failed, its subtitle uploads go (finish). */
export const dropRetained = internalMutation({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		const job = await ctx.db.get(jobId);
		if (!job?.retained) return;
		await ctx.scheduler.runAfter(0, internal.jobs.deleteInputs, { keys: job.retained });
		await ctx.db.patch(jobId, { retained: undefined });
	}
});

/** A month after a job ends, its log goes (finish), and its last batch: it has long stopped reporting. */
export const deleteLog = internalMutation({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }) => {
		const rows = await ctx.db.query('jobLog').withIndex('by_job', (q) => q.eq('jobId', jobId)).take(500);
		for (const row of rows) await ctx.db.delete(row._id);
		if (rows.length === 500) return void await ctx.scheduler.runAfter(0, internal.jobs.deleteLog, { jobId });
		for (const row of await ctx.db.query('jobRuns').withIndex('by_job', (q) => q.eq('jobId', jobId)).collect()) await ctx.db.delete(row._id);
	}
});

/** Signed upload URLs for the pipeline's results, asked for when it has them (they expire in 15 minutes). */
/** What a job has written so far, for scripts/watch-job.ts; the newest job's if none is named. Key material and
 * reference hashes only as being there or not. */
export const watch = internalQuery({
	args: { jobId: v.optional(v.id('jobs')) },
	handler: async (ctx, { jobId }) => {
		const job = jobId ? await ctx.db.get(jobId) : await ctx.db.query('jobs').order('desc').first();
		if (!job) return null;
		const id = job._id, entryId = job.entryId, entry = entryId ? await ctx.db.get(entryId) : null;
		const files = entryId ? await ctx.db.query('files').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect() : [];
		return {
			job, entry,
			log: await ctx.db.query('jobLog').withIndex('by_job', (q) => q.eq('jobId', id)).collect(),
			spend: (await ctx.db.query('spend').withIndex('by_job', (q) => q.eq('jobId', id)).collect()).map(({ kind, usd }) => ({ kind, usd })),
			runs: (await ctx.db.query('jobRuns').withIndex('by_job', (q) => q.eq('jobId', id)).collect()).map(({ run, seq }) => ({ run, seq })),
			keys: (await ctx.db.query('jobKeys').withIndex('by_job', (q) => q.eq('jobId', id)).collect()).length,
			media: !!await ctx.db.query('jobMedia').withIndex('by_job', (q) => q.eq('jobId', id)).first(),
			files: files.map(({ fp, size, audioTrack, subtitleOffsetSeconds, wrappedKey, keyId }) => ({ fp, size, audioTrack, subtitleOffsetSeconds, keyId, wrapped: !!wrappedKey })),
			entryMedia: !!entryId && !!await ctx.db.query('entryMedia').withIndex('by_entry', (q) => q.eq('entryId', entryId)).first()
		};
	}
});

export const outputUploadUrls = internalMutation({
	args: { jobId: v.id('jobs'), roles: v.array(v.string()) },
	handler: async (ctx, { jobId, roles }) => {
		const job = await ctx.db.get(jobId);
		if (!job || (job.status !== 'queued' && job.status !== 'running')) throw new Error('job is not running');
		return Object.fromEntries(
			await Promise.all(roles.filter((r) => r in OUTPUT_KEYS).map(async (r) => [r, await r2.generateUploadUrl(OUTPUT_KEYS[r](jobId))]))
		);
	}
});

const addSource = (ctx: { db: DatabaseWriter }, job: Doc<'jobs'>, entryId: Id<'entries'>, source: NonNullable<Done['source']>, anchorOffsetSeconds: number) =>
	ctx.db.insert('sources', { entryId, kind: source.kind, object: source.key, engine: source.engine, anchorOffsetSeconds, cues: source.cues, words: source.words, jobId: job._id });

/** The entry a new job makes, with its source. */
async function addEntry(ctx: { db: DatabaseWriter }, job: Doc<'jobs'>, e: Done, source: NonNullable<Done['source']>) {
	const counter = await ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', 'entry_no')).unique();
	const no = (counter?.value ?? 0) + 1;
	if (counter) await ctx.db.patch(counter._id, { value: no });
	else await ctx.db.insert('counters', { name: 'entry_no', value: no });
	const work = job.workId ? await ctx.db.get(job.workId) : null;
	const parent = work?.seriesId ? await ctx.db.get(work.seriesId) : null;
	const title = work ? identityTitle(work, parent) : job.title, titleSrc = work?.titleSrc ?? e.titleSrc, year = work?.year ?? job.year;
	const entryId = await ctx.db.insert('entries', {
		no, title, titleSrc, year, workId: job.workId, media: job.media, lang: job.lang, minutes: job.minutes, audioTrack: job.audioTrack
	});
	const sourceId = await addSource(ctx, job, entryId, source, 0);
	const original = await ctx.db.query('jobKeys').withIndex('by_job', (q) => q.eq('jobId', job._id)).unique();
	await ctx.db.insert('files', { fp: job.fp, size: job.size, entryId, audioTrack: job.audioTrack, ...(original && { keyId: await keyId(original.key) }) });
	await entryAdded(ctx.db, entryId);
	return { entryId, sourceId };
}
