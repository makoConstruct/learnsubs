import { internalAction, internalMutation, internalQuery, mutation, query } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v, type Infer } from 'convex/values';
import { jobKind, lang, sourceCheck, stage, streamsValue } from './schema';
import { draftValue } from './metadataModel';
import { resolveIdentity, identitySnapshot, identityTitle } from './identity';
import { r2 } from './r2';
import { keyId, wrapKey } from '../src/lib/media/key-envelope';
import { currentTranslations, entryAdded } from './entries';
import { groupKey, syncGroup } from './library';
import { fault, userError } from './errors';
import { fitsAsTranslation, isRegion, isTranslationLanguage, languageName, normalizeLanguage, sameTranslation } from '../src/lib/languages';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';
import { checkSpend, economyKnobs, getSettings, notify, pipelineFormatVersion, sameSecret } from './settings';
import { admit, costsOf, isAddition, jobQ, kindOf, settle } from './economy';
import { recordSpend } from './spend';
import { creditNow } from './credits';
import type { Doc, Id } from './_generated/dataModel';
import type { DatabaseReader, DatabaseWriter, MutationCtx } from './_generated/server';

type Stage = Infer<typeof stage>;
const STAGES: Stage[] = [
	{ id: 'extract', name: 'Extract', where: 'browser', done: 0, total: 0, unit: 'MB', state: 'todo' },
	{ id: 'transcribe', name: 'Transcribe', where: 'archive', done: 0, total: 0, unit: 'minutes', state: 'todo' },
	{ id: 'align', name: 'Word timing', where: 'archive', done: 0, total: 0, unit: 'words', state: 'todo' },
	{ id: 'gloss', name: 'Gloss', where: 'archive', done: 0, total: 0, unit: 'lines', state: 'todo' },
	{ id: 'pair', name: 'Pair', where: 'archive', done: 0, total: 0, unit: 'cues', state: 'todo' },
	{ id: 'influence', name: 'Influence', where: 'archive', done: 0, total: 0, unit: 'word pairs', state: 'todo' }
];
// A new job without a gloss runs these, and pairs and scores the subtitles it was given, if any.
const SOURCE_STAGES = STAGES.filter((s) => s.id !== 'gloss' && s.id !== 'pair' && s.id !== 'influence');
// A gloss added to an archive entry (addTranslation) runs only these: the source is already timed.
const ADD_STAGES = STAGES.filter((s) => s.id === 'gloss' || s.id === 'pair' || s.id === 'influence');
// Subtitles added from the video: read out of it in the browser, then only paired and scored.
const ADD_SUBTITLE_STAGES = STAGES.filter((s) => s.id === 'extract' || s.id === 'pair' || s.id === 'influence');
// Subtitles and a gloss added together (addTranslation, a gloss with `trLanguage`): read in the browser, then as both.
const ADD_BOTH_STAGES = STAGES.filter((s) => s.id === 'extract' || s.id === 'gloss' || s.id === 'pair' || s.id === 'influence');
const ROLES = ['audio', 'src_subs', 'tr_subs', 'signs'] as const;
const MAX_ANCHOR_OFFSET = 6;
const UPLOAD_LIFETIME = 24 * 3600_000;
const LATE_UPLOAD_CLEANUP = 3600_000;
// Modal stops run_job after 6 hours (serve.py): a job still active this long after it started has died silently.
const STUCK_AFTER = 6.5 * 3600_000;
// A job the pipeline never took has nothing coming: its dispatch never ran, or got no answer, and it has reported
// nothing. One the pipeline did take (dispatch 'sent') may be waiting its turn there (serve.py MAX_JOBS) and waits as
// long as any job. If Modal starts one after all, its first request is refused (http.ts /pipeline/resume), before any
// paid work.
const NEVER_TAKEN_AFTER = 20 * 60_000;
const LOG_LIFETIME = 30 * 86_400_000;
// An upload abandoned before its job started is kept this long (its page says why it ended), then deleted.
const ABANDONED_LIFETIME = 7 * 86_400_000;
// A job that fails after starting keeps its subtitle uploads this long, for a problem report to copy (reports.ts).
export const RETAIN_FAILED = 14 * 86_400_000;

// What can be processed at all, paid or not (learnsubs/job.py and signs.py check the same). Six hours of the browser's 24 kb/s Opus is 65 MB;
// a heavily typeset .ass runs to several MB. What is free is economy.ts FREE_MAX_USD and FREE_MAX_CHARS.
const UPLOAD_BYTES = { audio: 256 * 2 ** 20, src_subs: 64 * 2 ** 20, tr_subs: 64 * 2 ** 20, signs: 2 * 2 ** 20 };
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
		formatVersion: v.optional(v.number()),
		target: v.optional(v.string()),
		// The region in whose words the gloss in `target` is made (Taiwan's, of Chinese), where the viewer reads the language
		// in one; none for the language's own. Kept on the job as addTranslation's: dispatch sends it, publishTranslation
		// holds the gloss to it.
		targetRegion: v.optional(v.string()),
		// No gloss: the job makes its source, and the subtitles supplied if any, and has no `target` or `targetRegion`.
		gloss: v.optional(v.literal(false)),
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
		if (a.gloss === false ? a.target !== undefined || a.targetRegion !== undefined : !a.target || !isTranslationLanguage(a.target))
			throw userError('make.reloadLanguage');
		// Only one of the gloss's language's regions. The form sends no other: it tops the card up before this, and a refusal
		// here would leave that credit unspent.
		if (a.targetRegion !== undefined && !isRegion(a.target!, a.targetRegion)) throw userError('make.reloadLanguage');
		// Translation subtitles in the spoken language aren't a translation (as addTranslation).
		if (a.trLanguage !== undefined && !fitsAsTranslation(a.trLanguage, a.lang))
			throw userError('make.badSubtitleLanguage');
		if (a.anchorOffsetSeconds !== undefined && !a.entryId) throw new Error('bad offset');
		// Compatible copies match within a lag of 5 s. Beyond this, the source's subtitles would show for nobody.
		if (a.anchorOffsetSeconds !== undefined && !(Math.abs(a.anchorOffsetSeconds) <= MAX_ANCHOR_OFFSET)) throw userError('make.reloadFile');
		let media;
		if (a.entryId) {
			if (identity || a.workId) throw fault('make.oneIdentity');
			const entry = await ctx.db.get(a.entryId);
			if (!entry) throw userError('make.gone');
			if (a.lang !== entry.lang) throw userError('make.reloadLanguage'); // a family is one recording
			const rows = await ctx.db.query('files').withIndex('by_fp_entry', (q) => q.eq('fp', a.fp).eq('entryId', entry._id)).take(20);
			if (!rows.some((f) => f.audioTrack === undefined || f.audioTrack === a.audioTrack)) throw userError('make.reloadAudio');
			a.workId = entry.workId; a.title = entry.title; a.year = entry.year;
			media = entry.media;
			a.anchorOffsetSeconds ??= 0; // always there on a source job: its source keeps it, and its page reads it (memberOffset)
		} else {
			if (identity) {
				if (a.workId) throw fault('make.oneIdentity');
				const selected = await resolveIdentity(ctx, identity, false, a.lang);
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
		const stages = a.gloss !== false ? STAGES : a.trLanguage !== undefined ? STAGES.filter((s) => s.id !== 'gloss') : SOURCE_STAGES;
		const jobId = await ctx.db.insert('jobs', { ...a, kind: a.entryId ? 'source' : 'entry', ...(media ? { media } : {}), ...await creditNow(ctx), formatVersion, status: 'uploading', stages, inputs: [] });
		await ctx.db.insert('jobKeys', { jobId, key });
		await ctx.scheduler.runAfter(UPLOAD_LIFETIME, internal.jobs.expireUpload, { jobId });
		return jobId;
	}
});

type JobKind = Infer<typeof jobKind>;
type Wanted = { kind: 'gloss' | 'subtitles'; language: string; region?: string };
/** What an addition job adds: its subtitles (in `trLanguage`; a job of kind subtitles from before had only `target`),
 * and its gloss, in `target`. */
const addedBy = (kind: JobKind, job: Pick<Doc<'jobs'>, 'target' | 'targetRegion' | 'trLanguage'>): Wanted[] => kind === 'subtitles'
	? [{ kind: 'subtitles', language: job.trLanguage ?? job.target! }]
	: [...(job.trLanguage !== undefined ? [{ kind: 'subtitles' as const, language: job.trLanguage }] : []),
		{ kind: 'gloss', language: job.target!, ...(job.targetRegion !== undefined && { region: job.targetRegion }) }];

/** Why a source can't have these translations now: one of a kind in its language and region, the job that made the
 * source still making its translations, or a job on one of their languages, in any region's words. */
async function refuseAddition(db: DatabaseReader, sourceId: Id<'sources'>, wanted: Wanted[]) {
	const current = await currentTranslations(db, sourceId);
	for (const w of wanted)
		if (current.some((t) => sameTranslation(t, w)))
			throw w.kind === 'gloss' ? userError('make.alreadyHasGloss') : userError('make.alreadyHasSubtitles', { language: w.language });
	// A source is published before its job's translations are: the one being offered may be on its way, and paid for.
	const source = await db.get(sourceId), maker = source?.jobId && await db.get(source.jobId);
	if (maker && (maker.status === 'queued' || maker.status === 'running')) throw userError('make.glossInProgress');
	// One at a time per source and language: a later gloss would only replace the earlier's paid work. A gloss in a
	// region's words waits too, as Taiwan's for mainland's: they are made by the same steps over the same source.
	const languages = new Set(wanted.map((w) => w.language));
	const others = await db.query('jobs').withIndex('by_source', (q) => q.eq('sourceId', sourceId)).collect();
	if (others.some((j) => (j.status === 'queued' || j.status === 'running') && isAddition(j) && addedBy(kindOf(j), j).some((w) => languages.has(w.language))))
		throw userError('make.glossInProgress');
}

/** A translation in `target` (a gloss: in `targetRegion`'s words, where given) added to a source, by someone with its
 * video (`key`, which the pipeline opens the source's layer with: a wrong one fails there, before anything is paid for),
 * or a gloss with `trLanguage` added with the viewer's subtitles in that language, in one job, as a new job makes both.
 * Each publishes as one more translation of the source.
 * `srcChars`: the source's dialogue, counted from its opened text, which a free job may not be over (the pipeline checks).
 * A gloss alone is admitted and queued now. Subtitles (`kind`, or a gloss's `trLanguage`, with `trChars` of dialogue)
 * are uploaded first (uploadUrl, role tr_subs, and their signs), and start admits them. */
export const addTranslation = mutation({
	// upTo: the high (µUSD) the user accepted, 0 when shown a free offer (economy.ts admit). With subtitles start takes it.
	args: { sourceId: v.id('sources'), fp: v.string(), size: v.number(), key: v.string(), target: v.string(), targetRegion: v.optional(v.string()), upTo: v.optional(v.number()),
		kind: v.optional(v.union(v.literal('gloss'), v.literal('subtitles'))), trLanguage: v.optional(v.string()), trChars: v.optional(v.number()), srcChars: v.optional(v.number()) },
	handler: async (ctx, { sourceId, fp, size, key, target, targetRegion, upTo, kind = 'gloss', trLanguage, trChars, srcChars }) => {
		const source = await ctx.db.get(sourceId), entry = source && await ctx.db.get(source.entryId);
		if (!entry) throw userError('make.gone');
		const subtitles = kind === 'subtitles';
		if (!isTranslationLanguage(target)) throw userError(subtitles ? 'make.badSubtitleLanguage' : 'make.glossLanguage');
		// Only a gloss has a region, and only one of its language's.
		if (targetRegion !== undefined && (subtitles || !isRegion(target, targetRegion))) throw userError('make.glossLanguage');
		// Subtitles of a kind-subtitles job are in `target`: only a gloss's are in another.
		if (subtitles && trLanguage !== undefined) throw new Error('bad subtitles');
		const uploaded = subtitles ? target : trLanguage;
		if (uploaded !== undefined) {
			// A viewer's own translation in the film's language isn't a translation.
			if (!isTranslationLanguage(uploaded) || normalizeLanguage(uploaded) === normalizeLanguage(entry.lang)) throw userError('make.badSubtitleLanguage');
			if (!(Number.isSafeInteger(trChars) && trChars! > 0)) throw userError('make.reloadFile');
		}
		if (srcChars !== undefined && !(Number.isSafeInteger(srcChars) && srcChars >= 0)) throw userError('make.reloadFile');
		checkSizes({ fp, size, srcChars, trChars });
		if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('bad key');
		await refuseAddition(ctx.db, sourceId, addedBy(kind, { target, targetRegion, trLanguage }));
		if (await ctx.db.query('releaseLocks').first()) throw userError('make.upgrading');
		const settings = await getSettings(ctx.db);
		if (settings.lockAll) throw userError('make.off');
		const job = {
			kind, fp, size, lang: entry.lang, title: entry.title, year: entry.year, minutes: entry.minutes,
			workId: entry.workId, ...(entry.media ? { media: entry.media } : {}), audioTrack: entry.audioTrack,
			formatVersion: LAYERS_VERSION, target, ...(targetRegion !== undefined && { targetRegion }), entryId: entry._id, sourceId, ...(srcChars !== undefined && { srcChars }), ...await creditNow(ctx), inputs: []
		};
		if (uploaded !== undefined) {
			const jobId = await ctx.db.insert('jobs', { ...job, trLanguage: uploaded, trChars, status: 'uploading', stages: subtitles ? ADD_SUBTITLE_STAGES : ADD_BOTH_STAGES });
			await ctx.db.insert('jobKeys', { jobId, key });
			await ctx.scheduler.runAfter(UPLOAD_LIFETIME, internal.jobs.expireUpload, { jobId });
			return jobId;
		}
		const admitted = await admit(ctx, jobQ({ lang: entry.lang, minutes: entry.minutes, srcChars, hasSrcSubs: false, hasTrSubs: false, addition: true },
			economyKnobs(settings).estimator.cpm), upTo);
		const jobId = await ctx.db.insert('jobs', { ...job, status: 'queued', stages: ADD_STAGES, startedAt: Date.now(), ...admitted });
		await ctx.db.insert('jobKeys', { jobId, key });
		if (settings.notifyOnUse)
			await notify(ctx, { title: 'Someone is adding a gloss', body: `${entry.title} · ${languageName(target, targetRegion)} gloss`, url: `/job/${jobId}`, tag: `job-${jobId}` });
		await ctx.scheduler.runAfter(0, internal.jobs.dispatch, { jobId });
		return jobId;
	}
});

/** Errors and log lines are shown to whoever has the job's ID: no URLs (signed R2 URLs turn up in HTTP client errors). */
const shown = (text: string) => text.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]').slice(0, 2000);

/** A job's end, however it comes: its plaintext key goes, with the protected key and media registration it still holds
 * (a new entry's are the entry's from its source on: keepWithEntry), and its uploads are deleted, again after late PUTs,
 * and its log after a month. A job that failed after starting keeps its subtitle uploads for RETAIN_FAILED, for problem
 * reports. What it published stays, done or failed: of the objects under its output keys, those no layer names go. */
async function finish(ctx: MutationCtx, job: Doc<'jobs'>, end: Partial<Doc<'jobs'>> & { status: 'done' | 'failed' }) {
	const jobId = job._id, active = job.status === 'queued' || job.status === 'running';
	const started = end.status === 'failed' && active;
	const retained = started ? job.inputs.filter((i) => i.role !== 'audio').map((i) => i.key) : [];
	await ctx.db.patch(jobId, { ...await settle(ctx, job, end.status), ...end, ...(end.error !== undefined && { error: shown(end.error) }), inputs: [],
		...(retained.length && { retained }), finishedAt: Date.now() });
	for (const table of ['jobKeys', 'jobProtectedKeys', 'jobMedia'] as const)
		for (const row of await ctx.db.query(table).withIndex('by_job', (q) => q.eq('jobId', jobId)).collect()) await ctx.db.delete(row._id);
	// Only a job the pipeline was given can have stored anything.
	const keys = [...job.inputs.map((input) => input.key).filter((k) => !retained.includes(k)),
		...(active ? await unpublishedOutputs(ctx.db, jobId, end.entryId ?? job.entryId) : [])];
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
const abandoned = (job: Doc<'jobs'>) => job.status === 'failed' && job.startedAt === undefined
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
		if (isAddition(job) && role !== 'tr_subs' && role !== 'signs') throw new Error('an addition uploads only its subtitles');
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
		const addition = isAddition(job); // with subtitles: a gloss added alone never waits for an upload
		if (addition) {
			if (!job.inputs.some((i) => i.role === 'tr_subs')) throw new Error('no subtitles uploaded');
			if (!await ctx.db.get(job.sourceId!)) throw userError('make.gone');
			await refuseAddition(ctx.db, job.sourceId!, addedBy(kindOf(job), job)); // the upload took a while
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
		// The pipeline would take them for English, and their layer would be refused after the job's paid work.
		if (hasTrSubs && job.trLanguage === undefined) throw userError('make.badSubtitleLanguage');
		if (settings.lockAll) throw userError('make.off');
		if (transcribe && settings.lockTranscribe)
			throw userError('make.transcribeOff');
		const admitted = await admit(ctx, jobQ({ lang: job.lang, minutes: job.minutes, srcChars: job.srcChars, trChars: job.trChars, hasSrcSubs,
			hasTrSubs, addition, gloss: addition ? kindOf(job) === 'gloss' : job.gloss !== false }, economyKnobs(settings).estimator.cpm), upTo);
		if (settings.notifyOnUse)
			await notify(ctx, addition ? { title: kindOf(job) === 'gloss' ? 'Someone is adding subtitles and a gloss' : 'Someone is adding subtitles',
				body: `${job.title} · ${addedBy(kindOf(job), job).map((w) => `${languageName(w.language, w.region)} ${w.kind}`).join(' · ')}`, url: `/job/${jobId}`, tag: `job-${jobId}` } : {
				title: `Someone is making a learnsub`,
				body: `${job.title}${job.year ? ` (${job.year})` : ''} · ${job.minutes} min${transcribe ? ' · transcribing' : ''}${job.gloss === false ? '' : ' · glossing'}`,
				url: `/job/${jobId}`,
				tag: `job-${jobId}`
			});
		const n = job.inputs.filter((i) => i.role !== 'signs').length; // signs come with the subtitles, not as a file extracted
		const stages = job.stages.map((s) => (s.id === 'extract' ? { ...s, done: n, total: n, unit: 'files extracted', state: 'done' as const } : s));
		await ctx.db.patch(jobId, { status: 'queued', stages, startedAt: Date.now(), ...admitted });
		await ctx.scheduler.runAfter(0, internal.jobs.dispatch, { jobId });
	}
});

/** The source a job of kind entry or source made, which is what its page opens once it is done. */
const madeSource = async (db: DatabaseReader, job: Doc<'jobs'>) => {
	const entryId = job.entryId;
	return entryId ? (await db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect()).find((s) => s.jobId === job._id) ?? null : null;
};
/** What a job has published so far: `source`, the one it made, or for an added translation the one it is added to, if
 * it is in the archive, and the translations of it this job made, replaced since or not. */
async function publishedBy(db: DatabaseReader, job: Doc<'jobs'>) {
	const source = isAddition(job) ? await db.get(job.sourceId!) : await madeSource(db, job);
	const translations = source ? (await db.query('translations').withIndex('by_source', (q) => q.eq('sourceId', source._id)).collect()).filter((x) => x.jobId === job._id) : [];
	return { source, translations };
}

/** What a job's rerun (Modal's, after preemption) builds on, asked at its start (POST /pipeline/resume): the signed
 * URL of the source it made, and the kinds of translation it published. An added translation has no source of its
 * own. null for a job that isn't queued or running, which has nothing to resume: one that has ended (a late rerun
 * would pay for work its upload is then refused) or hasn't been started. */
export const published = internalQuery({
	args: { jobId: v.id('jobs') },
	handler: async (ctx, { jobId }): Promise<{ source: string | null; translations: ('subtitles' | 'gloss')[] } | null> => {
		const job = await ctx.db.get(jobId);
		if (!job || (job.status !== 'queued' && job.status !== 'running')) return null;
		const { source, translations } = await publishedBy(ctx.db, job);
		return { source: source && !isAddition(job) ? await r2.getUrl(source.object) : null, translations: [...new Set(translations.map((x) => x.kind))] };
	}
});

/** The offset of the member a finished job came from, for its page's download: its fingerprint stays here. A new source
 * kept it. An addition didn't, and a fingerprint can have several copies' rows: best effort, the exact file's or the oldest. */
const memberOffset = async (db: DatabaseReader, job: Doc<'jobs'>) => {
	const entryId = job.entryId;
	if (kindOf(job) === 'source') return job.anchorOffsetSeconds;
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
		const { _id, _creationTime, status, stages, title, year, lang, audioTrack, media, generated, entryId, workId, error, errorCode, startedAt, finishedAt, target, targetRegion, skipped } = job;
		return { _id, _creationTime, status, stages, title, year, lang, audioTrack, media, generated, entryId, workId, error, errorCode, startedAt, finishedAt, target,
			...(targetRegion !== undefined && { targetRegion }),
			sourceId: job.sourceId ?? (status === 'done' ? (await madeSource(ctx.db, job))?._id : undefined), memberOffsetSeconds: status === 'done' ? await memberOffset(ctx.db, job) : undefined,
			kind: kindOf(job),
			// Why the subtitles it was given aren't in what it made. A skipped gloss has no words here: its entry's page offers it.
			...(skipped?.kind === 'subtitles' && skipped.code !== undefined && { skippedCode: skipped.code }) };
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
		const kind = kindOf(job), entryId = job.entryId;
		const source = isAddition(job) ? await ctx.db.get(job.sourceId!)
			: kind === 'source' ? await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId!)).first() : null;
		return { kind, lang: job.lang, minutes: job.minutes, inputs: job.inputs, key: k?.key, audioTrack: job.audioTrack,
			formatVersion: job.formatVersion ?? 1, target: job.target, targetRegion: job.targetRegion, gloss: job.gloss, trLanguage: job.trLanguage,
			sourceObject: source?.object, srcChars: job.srcChars, trChars: job.trChars, free: !!job.free };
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
		const { kind, lang, minutes, inputs, key, audioTrack, formatVersion, target, targetRegion, gloss, trLanguage, sourceObject, srcChars, trChars, free } = await ctx.runMutation(internal.jobs._inputs, { jobId });
		const url = process.env.PIPELINE_URL, secret = process.env.PIPELINE_SECRET;
		const fail = (error: string) => ctx.runMutation(internal.jobs.report, { jobId, events: [{ type: 'failed', error }] });
		if (!url || !secret) return void (await fail('PIPELINE_URL / PIPELINE_SECRET are not set on this deployment'));
		if (!key) return void (await fail('the job has no key to seal its learnsub with'));
		if ((kind === 'gloss' || kind === 'subtitles') && !sourceObject) return void (await fail('The source was taken out of the archive before this translation started.'));
		if (kind === 'source' && !sourceObject) return void (await fail('The entry was taken out of the archive before this started.'));
		// A job on an entry that exists keeps its protected key (entryKeys); only a new entry has one to protect.
		if (kind === 'entry') try {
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
					job_id: jobId, kind, lang, minutes, key, audioTrack, formatVersion,
					...(target !== undefined && { target }),
					...(targetRegion !== undefined && { targetRegion }),
					...(gloss === false && { gloss }),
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

const layerEngine = v.record(v.string(), v.string());
/** What the pipeline reports (learnsubs/job.py). It sends `source`, `translation`, `skipped` and `done` each in a batch of
 * its own. */
export const event = v.union(
	v.object({ type: v.literal('stage'), id: v.string(), done: v.optional(v.number()), total: v.optional(v.number()), state: v.optional(stage.fields.state) }),
	v.object({ type: v.literal('log'), stage: v.string(), text: v.string(), kind: v.optional(v.union(v.literal(''), v.literal('ok'), v.literal('warn'))) }),
	v.object({ type: v.literal('spend'), kind: v.string(), usd: v.number(), generated: v.optional(v.boolean()) }),
	v.object({ type: v.literal('generated'), sides: v.array(v.union(v.literal('src'), v.literal('gloss'))) }),
	// The source layer a job of kind entry or source stored, before it makes any translation of it. `check`: how well
	// supplied subtitles fit the audio, where there were enough lines to judge (job.alignment_check).
	v.object({ type: v.literal('source'), formatVersion: v.number(), key: v.string(), kind: v.union(v.literal('transcript'), v.literal('subtitles')),
		engine: layerEngine, commit: v.optional(v.string()), check: v.optional(sourceCheck), cues: v.number(), words: v.number() }),
	// One translation layer a job stored, of the source it made or was added to. `region`: a gloss's, in that region's
	// words, as the job asked (targetRegion).
	v.object({ type: v.literal('translation'), key: v.string(), kind: v.union(v.literal('gloss'), v.literal('subtitles')), language: v.string(), region: v.optional(v.string()),
		engine: layerEngine, commit: v.optional(v.string()), cues: v.number(), units: v.number() }),
	// A translation the job went on without. `code`: when its page can say why (report.py's Refused). Its `region`, like
	// its `language`, is accepted for the pipeline's sake and not recorded.
	v.object({ type: v.literal('skipped'), kind: v.union(v.literal('subtitles'), v.literal('gloss')), language: v.string(), region: v.optional(v.string()), error: v.string(), code: v.optional(v.string()) }),
	v.object({ type: v.literal('done') }),
	// `code`: when the job's page can say why (report.py's Refused).
	v.object({ type: v.literal('failed'), error: v.string(), code: v.optional(v.string()) })
);
type Event = Infer<typeof event>;
type SourceEvent = Extract<Event, { type: 'source' }>;
type TranslationEvent = Extract<Event, { type: 'translation' }>;

// Where a job stores each layer it makes, by the role the pipeline uploads it under: its own, so no other job's can
// replace a published one.
const OUTPUT_KEYS = Object.fromEntries((['source', 'subtitles', 'gloss'] as const).map((role) => [role, (id: Id<'jobs'>) => `learnsubs/jobs/${id}/${role}.lse`])) as
	Record<'source' | 'subtitles' | 'gloss', (id: Id<'jobs'>) => string>;

/** Where a job's debug artefact is stored (learnsubs/artefact.py: what its directory held as it ended, sealed with the
 * film's key like a layer), for `python -m learnsubs.debug FILM --job=ID`. No layer and never published: a rerun's
 * replaces it, it stays when the job ends, done or failed, and only debug.ts signs a URL to read it. */
export const DEBUG_KEY = (id: Id<'jobs'>) => `learnsubs/jobs/${id}/debug.lse`;

/** The objects under a job's output keys that no layer names: stored, and never published or no longer. Only its
 * entry's layers can name them. */
async function unpublishedOutputs(db: DatabaseReader, jobId: Id<'jobs'>, entryId?: Id<'entries'>) {
	const layers = entryId ? [
		...await db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect(),
		...await db.query('translations').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect()
	] : [];
	const named = new Set(layers.map((layer) => layer.object));
	return Object.values(OUTPUT_KEYS).map((output) => output(jobId)).filter((key) => !named.has(key));
}

/** A new entry's protected key and media registration become the entry's as its source is published: it then opens for
 * compatible copies and takes later jobs, whatever becomes of this one. */
async function keepWithEntry(ctx: MutationCtx, jobId: Id<'jobs'>, entryId: Id<'entries'>) {
	for (const { _id, wrappedKey, context } of await ctx.db.query('jobProtectedKeys').withIndex('by_job', (q) => q.eq('jobId', jobId)).collect()) {
		await ctx.db.insert('entryKeys', { entryId, wrappedKey, context });
		await ctx.db.delete(_id);
	}
	for (const { _id, _creationTime, jobId: _, ...media } of await ctx.db.query('jobMedia').withIndex('by_job', (q) => q.eq('jobId', jobId)).collect()) {
		await ctx.db.insert('entryMedia', { entryId, ...media });
		await ctx.db.delete(_id);
	}
}

// A report that can't be published doesn't throw: that would undo its batch's spend and have the pipeline retry it
// forever. The functions below return why instead, and the job fails with it, keeping what it had published.

/** Publishes the source a job of kind entry or source made, as it arrives: a new entry with it, which from then on has
 * the job's protected key and media registration, or one more source in the job's family. A job publishes one: its
 * translations refer to that source's words. Returns the entry, or why it can't be published. */
async function publishSource(ctx: MutationCtx, job: Doc<'jobs'>, e: SourceEvent): Promise<{ entryId: Id<'entries'> } | { problem: string }> {
	const kind = kindOf(job), asked = job.formatVersion ?? 1;
	if (kind === 'gloss' || kind === 'subtitles') return { problem: 'The pipeline made something other than this translation.' };
	if (e.formatVersion !== asked) return { problem: `The pipeline made a version ${e.formatVersion} learnsub instead of version ${asked}.` };
	if (e.key !== OUTPUT_KEYS.source(job._id)) return { problem: 'The pipeline stored a layer under another name.' };
	if (kind === 'source') {
		const entryId = job.entryId!;
		if (!await ctx.db.get(entryId)) return { problem: 'The entry was taken out of the archive while this was being made.' };
		if (await madeSource(ctx.db, job)) return { problem: 'The pipeline made a second source for this job.' };
		// The library's row doesn't change with it: that lists the family's translations.
		await addSource(ctx, job, entryId, e, job.anchorOffsetSeconds ?? 0);
		return { entryId };
	}
	if (job.entryId) return { problem: 'The pipeline made a second source for this job.' };
	if (!await ctx.db.query('jobProtectedKeys').withIndex('by_job', (q) => q.eq('jobId', job._id)).first())
		return { problem: 'Cannot publish a learnsub without its protected original file key.' };
	const entryId = await addEntry(ctx, job, e);
	await keepWithEntry(ctx, job._id, entryId);
	return { entryId };
}

/** Publishes a translation as it arrives, on the source its job made or was added to: of the kind, language and region
 * the job was started for. It replaces what's current for its source, kind, language and region (sameTranslation),
 * which stays stored. Returns why it can't be published, if it can't. */
async function publishTranslation(ctx: MutationCtx, job: Doc<'jobs'>, e: TranslationEvent): Promise<string | null> {
	const kind = kindOf(job), added = kind === 'gloss' || kind === 'subtitles';
	if (e.key !== OUTPUT_KEYS[e.kind](job._id)) return 'The pipeline stored a layer under another name.';
	if (e.kind === 'gloss' && job.gloss === false) return 'The pipeline made a translation this job did not ask for.';
	// A new job glosses in `target`, and was given subtitles, if any, in `trLanguage`; an addition makes what it adds (addedBy).
	// A gloss is in `targetRegion`'s words where the job has one (a new job's gloss as an added one), and subtitles in no region's.
	if (e.region !== (e.kind === 'gloss' ? job.targetRegion : undefined)
		|| (added ? !addedBy(kind, job).some((w) => w.kind === e.kind && w.language === e.language)
			: e.language !== (e.kind === 'subtitles' ? job.trLanguage : job.target)))
		return added ? 'The pipeline made something other than this translation.' : 'The pipeline made a translation this job did not ask for.';
	const { source } = await publishedBy(ctx.db, job), entry = source && await ctx.db.get(source.entryId);
	if (!source || !entry) {
		if (added) return 'The source was taken out of the archive while this translation was being made.';
		return job.entryId && !await ctx.db.get(job.entryId) ? 'The entry was taken out of the archive while this was being made.' : 'The pipeline made a translation before its source.';
	}
	for (const old of await currentTranslations(ctx.db, source._id))
		if (sameTranslation(old, e)) await ctx.db.patch(old._id, { current: false });
	await ctx.db.insert('translations', { sourceId: source._id, entryId: entry._id, kind: e.kind, language: e.language, ...(e.region !== undefined && { region: e.region }), object: e.key, engine: e.engine, commit: e.commit,
		cues: e.cues, units: e.units, current: true, jobId: job._id });
	await syncGroup(ctx.db, await groupKey(ctx.db, entry));
	return null;
}

/** What a job that says it is done hasn't published: a new entry or source needs its source and at least one
 * translation of it, of either kind, unless it is without a gloss, when its source is enough (the subtitles it was given
 * may be skipped, as beside a gloss); an added translation needs itself. */
async function stillMissing(db: DatabaseReader, job: Doc<'jobs'>): Promise<string | null> {
	const { source, translations } = await publishedBy(db, job);
	if (translations.length || source && job.gloss === false) return null;
	return isAddition(job) ? 'its translation' : source ? 'a translation' : 'a source';
}

/** A stage as it is now `state`, stamped when it first ran and when it was first done (`now`): neither changes after. */
function stamped(s: Stage, state: Stage['state'], now: number): Stage {
	return { ...s, state, ...(state !== 'todo' && s.startedAt === undefined && { startedAt: now }),
		...(state === 'done' && s.finishedAt === undefined && { finishedAt: now }) };
}
/** Every stage of a job that ended done, done: one that ran is finished now, and one that never ran gets no times. */
const allDone = (stages: Stage[]) => stages.map((s) => s.startedAt === undefined ? { ...s, done: s.total, state: 'done' as const }
	: stamped({ ...s, done: s.total }, 'done', Date.now()));

/** Whether a job that stopped with a failure (the pipeline's, or its silence) had already published what makes it a
 * success (stillMissing). It is then done, and charged: the failure's English detail goes to its log as a warning, its
 * page showing an error only for a failed job. (A job from before jobs said their kind published nothing this way.) */
async function publishedBeforeStopping(ctx: MutationCtx, job: Doc<'jobs'>, error: string) {
	if (job.kind === undefined || await stillMissing(ctx.db, job)) return false;
	const stage = job.stages.find((s) => s.state === 'active')?.id ?? job.stages.at(-1)?.id ?? '';
	await ctx.db.insert('jobLog', { jobId: job._id, t: (Date.now() - (job.startedAt ?? Date.now())) / 1000, stage, text: shown(error), kind: 'warn' });
	return true;
}

/** Apply a batch of progress events from the pipeline (http.ts): a source and each translation are published as they
 * come, and stay whatever the job does next. Only argument validation throws: anything else wrong fails the job, so
 * the batch's spend is kept. */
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
				await recordSpend(ctx, { jobId, kind: e.kind, usd: e.usd, generated: e.generated ?? false });
				spent += e.usd;
			} else if (status === 'done' || status === 'failed') {
				continue;
			} else if (e.type === 'stage') {
				stages = stages.map((s) => (s.id !== e.id ? s : stamped({ ...s, total: e.total ?? s.total, done: e.done ?? s.done },
					e.state ?? (e.done !== undefined && e.done >= (e.total ?? s.total) ? 'done' : 'active'), Date.now())));
				status = 'running';
			} else if (e.type === 'log') {
				await ctx.db.insert('jobLog', { jobId, t, stage: e.stage, text: shown(e.text), kind: e.kind ?? '' });
			} else if (e.type === 'generated') {
				patch.generated = e.sides;
			} else if (e.type === 'failed') {
				if (await publishedBeforeStopping(ctx, { ...job, ...patch, stages }, e.error)) {
					stages = allDone(stages);
					status = 'done';
				} else {
					patch.error = e.error;
					if (e.code !== undefined) patch.errorCode = e.code;
					status = 'failed';
				}
			} else if (e.type === 'skipped') {
				// The pipeline also says so when it couldn't tell that its report of the translation arrived: one that did stands.
				if (!(await publishedBy(ctx.db, { ...job, ...patch })).translations.some((x) => x.kind === e.kind))
					patch.skipped = { kind: e.kind, error: shown(e.error), ...(e.code !== undefined && { code: e.code }) };
			} else {
				let problem: string | null;
				if (e.type === 'source') {
					const published = await publishSource(ctx, { ...job, ...patch }, e);
					problem = 'problem' in published ? published.problem : null;
					if ('entryId' in published) patch.entryId = published.entryId;
				} else if (e.type === 'translation') {
					problem = await publishTranslation(ctx, { ...job, ...patch }, e);
					// A rerun made what an earlier run went on without.
					if (!problem && (patch.skipped ?? job.skipped)?.kind === e.kind) patch.skipped = undefined;
				} else {
					const missing = await stillMissing(ctx.db, { ...job, ...patch });
					problem = missing && `The pipeline ended without ${missing}.`;
					if (!missing) {
						stages = allDone(stages); // also one a skipped translation left running
						status = 'done';
					}
				}
				if (problem) {
					patch.error = problem;
					status = 'failed';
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

/** Every ten minutes (crons.ts): fail queued jobs the pipeline never took (NEVER_TAKEN_AFTER), and end jobs Modal must
 * have stopped without them saying so, as a failure the pipeline reports
 * ends them: failed, or done for one that had published what makes it a success. */
export const failStuck = internalMutation({
	args: {},
	handler: async (ctx) => {
		const cutoff = Date.now() - STUCK_AFTER, page = 100;
		let more = false;
		// Queued jobs the pipeline never took, oldest first: few, so each is looked at.
		const lost = Date.now() - NEVER_TAKEN_AFTER;
		for (const job of await ctx.db.query('jobs').withIndex('by_status', (q) => q.eq('status', 'queued').lt('_creationTime', lost)).take(page)) {
			if (job.dispatch === 'sent' || (job.startedAt ?? job._creationTime) >= lost) continue;
			if (await ctx.db.query('jobRuns').withIndex('by_job', (q) => q.eq('jobId', job._id)).unique()) continue;
			await finish(ctx, job, { status: 'failed', error: 'The pipeline never took the job.', errorCode: 'noReport' });
		}
		for (const status of ['queued', 'running'] as const) {
			// A job starts after it's made, so only one made before the cutoff can have started before it.
			const jobs = await ctx.db.query('jobs').withIndex('by_status', (q) => q.eq('status', status).lt('_creationTime', cutoff)).take(page);
			const stuck = jobs.filter((job) => (job.startedAt ?? job._creationTime) < cutoff);
			const error = 'The pipeline stopped without reporting.';
			for (const job of stuck)
				await finish(ctx, job, await publishedBeforeStopping(ctx, job, error) ? { status: 'done', stages: allDone(job.stages) } : { status: 'failed', error, errorCode: 'noReport' });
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

/** What a job has written so far, for scripts/watch-job.ts; the newest job's if none is named. Of its log and spend,
 * only the rows created after `logAfter` and `spendAfter`, with the newest of each's _creationTime (or the cursor given)
 * to ask past next time: the script keeps the rest, so following a long job doesn't re-read it on every change. Key
 * material and reference hashes only as being there or not. */
export const watch = internalQuery({
	args: { jobId: v.optional(v.id('jobs')), logAfter: v.optional(v.number()), spendAfter: v.optional(v.number()) },
	handler: async (ctx, { jobId, logAfter = 0, spendAfter = 0 }) => {
		const job = jobId ? await ctx.db.get(jobId) : await ctx.db.query('jobs').order('desc').first();
		if (!job) return null;
		const id = job._id, entryId = job.entryId, entry = entryId ? await ctx.db.get(entryId) : null;
		const files = entryId ? await ctx.db.query('files').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect() : [];
		const log = await ctx.db.query('jobLog').withIndex('by_job', (q) => q.eq('jobId', id).gt('_creationTime', logAfter)).collect();
		const spend = (await ctx.db.query('spend').withIndex('by_job', (q) => q.eq('jobId', id).gt('_creationTime', spendAfter)).collect())
			.map(({ _creationTime, kind, usd }) => ({ _creationTime, kind, usd }));
		return {
			job, entry, log, spend,
			logAfter: log.at(-1)?._creationTime ?? logAfter,
			spendAfter: spend.at(-1)?._creationTime ?? spendAfter,
			runs: (await ctx.db.query('jobRuns').withIndex('by_job', (q) => q.eq('jobId', id)).collect()).map(({ run, seq }) => ({ run, seq })),
			keys: (await ctx.db.query('jobKeys').withIndex('by_job', (q) => q.eq('jobId', id)).collect()).length,
			media: !!await ctx.db.query('jobMedia').withIndex('by_job', (q) => q.eq('jobId', id)).first(),
			files: files.map(({ fp, size, audioTrack, subtitleOffsetSeconds, wrappedKey, keyId }) => ({ fp, size, audioTrack, subtitleOffsetSeconds, keyId, wrapped: !!wrappedKey })),
			entryMedia: !!entryId && !!await ctx.db.query('entryMedia').withIndex('by_entry', (q) => q.eq('entryId', entryId)).first()
		};
	}
});

/** Signed upload URLs for the pipeline's results, asked for when it has them (they expire in 15 minutes): refused
 * for a job that isn't running, and for a layer the job has published. */
export const outputUploadUrls = internalMutation({
	args: { jobId: v.id('jobs'), roles: v.array(v.string()) },
	handler: async (ctx, { jobId, roles }) => {
		const job = await ctx.db.get(jobId);
		if (!job || (job.status !== 'queued' && job.status !== 'running')) throw new Error('job is not running');
		const asked = roles.filter((r): r is keyof typeof OUTPUT_KEYS => Object.hasOwn(OUTPUT_KEYS, r));
		// A layer is immutable once published: nothing is stored over an object one names.
		const free = new Set(await unpublishedOutputs(ctx.db, jobId, job.entryId));
		const published = asked.find((r) => !free.has(OUTPUT_KEYS[r](jobId)));
		if (published) throw new Error(`the job's ${published} is published`);
		return Object.fromEntries(await Promise.all([
			...asked.map(async (r) => [r, await r2.generateUploadUrl(OUTPUT_KEYS[r](jobId))]),
			...(roles.includes('debug') ? [(async () => ['debug', await r2.generateUploadUrl(DEBUG_KEY(jobId))])()] : [])
		]));
	}
});

const addSource = (ctx: { db: DatabaseWriter }, job: Doc<'jobs'>, entryId: Id<'entries'>, source: SourceEvent, anchorOffsetSeconds: number) =>
	ctx.db.insert('sources', { entryId, kind: source.kind, object: source.key, engine: source.engine, commit: source.commit, check: source.check, anchorOffsetSeconds, cues: source.cues,
		words: source.words, jobId: job._id });

/** The entry a new job makes, with its source, counted and listed, and its file's row. */
async function addEntry(ctx: { db: DatabaseWriter }, job: Doc<'jobs'>, source: SourceEvent) {
	const counter = await ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', 'entry_no')).unique();
	const no = (counter?.value ?? 0) + 1;
	if (counter) await ctx.db.patch(counter._id, { value: no });
	else await ctx.db.insert('counters', { name: 'entry_no', value: no });
	const work = job.workId ? await ctx.db.get(job.workId) : null;
	const parent = work?.seriesId ? await ctx.db.get(work.seriesId) : null;
	const title = work ? identityTitle(work, parent) : job.title, titleSrc = work?.titleSrc, year = work?.year ?? job.year;
	const entryId = await ctx.db.insert('entries', {
		no, title, titleSrc, year, workId: job.workId, media: job.media, lang: job.lang, minutes: job.minutes, audioTrack: job.audioTrack
	});
	await addSource(ctx, job, entryId, source, 0);
	const original = await ctx.db.query('jobKeys').withIndex('by_job', (q) => q.eq('jobId', job._id)).unique();
	await ctx.db.insert('files', { fp: job.fp, size: job.size, entryId, audioTrack: job.audioTrack, ...(original && { keyId: await keyId(original.key) }) });
	await entryAdded(ctx.db, entryId);
	return entryId;
}
