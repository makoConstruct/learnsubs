import { internalMutation, query, type DatabaseReader, type DatabaseWriter, type MutationCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import { r2 } from './r2';
import { identitySnapshot } from './identity';
import { getAuthUserId } from '@convex-dev/auth/server';
import { firstSource, groupKey, madeBy, subtitlesFirst, syncGroup } from './library';
import { sourceLevel } from '../src/lib/learnsub/level';

// The archive totals, kept in two `counters` rows by entryAdded and backfill.
const counter = (db: DatabaseReader, name: 'entries' | 'entry_words') => db.query('counters').withIndex('by_name', (q) => q.eq('name', name)).unique();
async function setCounter(db: DatabaseWriter, name: 'entries' | 'entry_words', value: (old: number) => number) {
	const row = await counter(db, name);
	if (row) await db.patch(row._id, { value: value(row.value) }); else await db.insert('counters', { name, value: value(0) });
}

/** Null until backfill has counted the entries from before the totals were kept. */
export const totals = query({
	args: {},
	handler: async (ctx) => {
		const [count, words] = await Promise.all([counter(ctx.db, 'entries'), counter(ctx.db, 'entry_words')]);
		return count && words ? { count: count.value, words: words.value } : null;
	}
});

/** Counts a just-inserted entry into the totals and lists it in the library. Every insert into `entries` calls it, once
 * its source is in. */
export async function entryAdded(db: DatabaseWriter, entryId: Id<'entries'>) {
	const entry = await db.get(entryId);
	if (!entry) return;
	// Before backfill has run, only the archive's very first entry may start the totals; backfill counts the rest.
	if (await counter(db, 'entries') || (await db.query('entries').take(2)).length === 1) {
		await setCounter(db, 'entries', (n) => n + 1);
		const words = (await firstSource(db, entryId))?.words ?? 0;
		await setCounter(db, 'entry_words', (n) => n + words);
	}
	await syncGroup(db, await groupKey(db, entry));
}

/** Rebuilds the totals and the library rows from every entry, a page per transaction:
 * Each release runs it (scripts/deploy-release.ts); `npx convex run entries:backfill` rebuilds them by hand. */
export const backfill = internalMutation({
	args: { cursor: v.optional(v.union(v.string(), v.null())), count: v.optional(v.number()), words: v.optional(v.number()) },
	handler: async (ctx, a) => {
		const page = await ctx.db.query('entries').paginate({ cursor: a.cursor ?? null, numItems: 100 });
		const keys = new Set<string>();
		for (const entry of page.page) keys.add(await groupKey(ctx.db, entry));
		for (const key of keys) await syncGroup(ctx.db, key);
		const sources = await Promise.all(page.page.map((e) => firstSource(ctx.db, e._id)));
		const count = (a.count ?? 0) + page.page.length, words = (a.words ?? 0) + sources.reduce((n, s) => n + (s?.words ?? 0), 0);
		if (!page.isDone) await ctx.scheduler.runAfter(0, internal.entries.backfill, { cursor: page.continueCursor, count, words });
		else {
			// Entries added meanwhile come after the cursor, so this last page has counted them too.
			await setCounter(ctx.db, 'entries', () => count);
			await setCounter(ctx.db, 'entry_words', () => words);
		}
	}
});

async function numbered(db: DatabaseReader, no: number) {
	const entry = await db.query('entries').withIndex('by_no', (q) => q.eq('no', no)).unique();
	if (!entry) throw new Error(`No entry ${no}.`);
	return entry;
}

/** Takes an entry out of the archive: the entry, the rows that point at it, its jobs' links to it, its part of the
 * totals and of its library row. Its number isn't given out again. Returns the learnsub objects it named. */
async function takeOut(db: DatabaseWriter, no: number) {
	const entry = await numbered(db, no);
	const key = await groupKey(db, entry), id = entry._id;
	const sources = await db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', id)).collect();
	const translations = await db.query('translations').withIndex('by_entry', (q) => q.eq('entryId', id)).collect();
	const rows = [
		...await db.query('files').withIndex('by_entry', (q) => q.eq('entryId', id)).collect(),
		...await db.query('entryMedia').withIndex('by_entry', (q) => q.eq('entryId', id)).collect(),
		...await db.query('entryKeys').withIndex('by_entry', (q) => q.eq('entryId', id)).collect(),
		...sources,
		...translations
	];
	for (const row of rows) await db.delete(row._id);
	// One still going keeps it, dangling: it would otherwise pass for a new family's job. Its next layer fails it (jobs.ts report).
	for (const job of await db.query('jobs').withIndex('by_entry', (q) => q.eq('entryId', id)).collect())
		if (job.status === 'done' || job.status === 'failed') await db.patch(job._id, { entryId: undefined });
	await db.delete(id);
	if (await counter(db, 'entries')) {
		await setCounter(db, 'entries', (n) => n - 1);
		await setCounter(db, 'entry_words', (n) => n - (sources[0]?.words ?? 0));
	}
	await syncGroup(db, key);
	return [...new Set([...sources.map((s) => s.object), ...translations.map((x) => x.object)])];
}

/** By hand (`npx convex run --prod entries:remove '{"no": 26}'`). Its learnsub objects stay in R2. */
export const remove = internalMutation({
	args: { no: v.number() },
	handler: async (ctx, { no }) => { await takeOut(ctx.db, no); }
});

/** An entry that can't be opened (`npm run library:retire`), objects and all. */
export const retire = internalMutation({
	args: { no: v.number() },
	handler: async (ctx, { no }) => {
		await ctx.scheduler.runAfter(0, internal.upgrades.deleteObjects, { keys: await takeOut(ctx.db, no) });
	}
});

/** The jobs still going on an entry, which publish into its layers and read them. */
const activeJobs = async (db: DatabaseReader, entryId: Id<'entries'>) =>
	(await db.query('jobs').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect()).filter((j) => j.status === 'queued' || j.status === 'running');

/** Deletes the objects of layer rows just removed, but for any a row of the entry still names (each job's are its own, so
 * no other entry's can: jobs.ts OUTPUT_KEYS). */
async function deleteLayerObjects(ctx: MutationCtx, entryId: Id<'entries'>, objects: string[]) {
	const rows = [
		...await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect(),
		...await ctx.db.query('translations').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect()
	];
	const named = new Set(rows.map((row) => row.object));
	await ctx.scheduler.runAfter(0, internal.upgrades.deleteObjects, { keys: [...new Set(objects)].filter((key) => !named.has(key)) });
}

/** A bad translation, by hand (web/README.md), object and all. If it was current, the latest it replaced is again. */
export const removeTranslation = internalMutation({
	args: { no: v.number(), translationId: v.id('translations') },
	handler: async (ctx, { no, translationId }) => {
		const entry = await numbered(ctx.db, no), translation = await ctx.db.get(translationId);
		if (translation?.entryId !== entry._id) throw new Error(`Translation ${translationId} is not in entry ${no}.`);
		const rows = await ctx.db.query('translations').withIndex('by_source', (q) => q.eq('sourceId', translation.sourceId)).collect();
		const replaced = translation.current ? rows.slice(0, rows.findIndex((x) => x._id === translationId))
			.filter((x) => !x.current && x.kind === translation.kind && x.language === translation.language).at(-1) : undefined;
		const job = (await activeJobs(ctx.db, entry._id)).find((j) => j.sourceId === translation.sourceId);
		if (job) throw new Error(`Job ${job._id} is ${job.status} on this translation's source: it would publish into it. Try again when it has ended.`);
		await ctx.db.delete(translationId);
		if (replaced) await ctx.db.patch(replaced._id, { current: true });
		await syncGroup(ctx.db, await groupKey(ctx.db, entry));
		await deleteLayerObjects(ctx, entry._id, [translation.object]);
	}
});

/** A bad source, by hand (web/README.md): it, its translations and their objects. Its jobs stay, as history. */
export const removeSource = internalMutation({
	args: { no: v.number(), sourceId: v.id('sources') },
	handler: async (ctx, { no, sourceId }) => {
		const entry = await numbered(ctx.db, no), source = await ctx.db.get(sourceId);
		if (source?.entryId !== entry._id) throw new Error(`Source ${sourceId} is not in entry ${no}.`);
		const sources = await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entry._id)).collect();
		// An entry with no source blocks releases.
		if (sources.length === 1) throw new Error(`Source ${sourceId} is entry ${no}'s last: remove the entry instead, with entries:remove or entries:retire.`);
		// One making a new source reads the family's oldest first (jobs.ts _inputs), and one that made this source is still
		// making its translations. (`kind` as the row has it: a job from before jobs said theirs is neither.)
		const oldest = sources[0]._id === sourceId;
		const job = (await activeJobs(ctx.db, entry._id)).find((j) => j.sourceId === sourceId || j._id === source.jobId || (oldest && j.kind === 'source'));
		if (job) throw new Error(`Job ${job._id} is ${job.status} and needs this source. Try again when it has ended.`);
		const translations = await ctx.db.query('translations').withIndex('by_source', (q) => q.eq('sourceId', sourceId)).collect();
		for (const row of [...translations, source]) await ctx.db.delete(row._id);
		// The totals count an entry's oldest source.
		if (oldest && await counter(ctx.db, 'entries')) await setCounter(ctx.db, 'entry_words', (n) => n - source.words + sources[1].words);
		await syncGroup(ctx.db, await groupKey(ctx.db, entry));
		await deleteLayerObjects(ctx, entry._id, [source.object, ...translations.map((x) => x.object)]);
	}
});

export const byNo = query({
	args: { no: v.number() },
	handler: async (ctx, { no }) =>
		shown(ctx.db, await ctx.db
			.query('entries')
			.withIndex('by_no', (q) => q.eq('no', no))
			.unique())
});

export const byId = query({
	args: { id: v.id('entries') },
	handler: async (ctx, { id }) => shown(ctx.db, await ctx.db.get(id))
});

/** Each entry a video file belongs to, if any copy with this fingerprint was seen before, newest first, with the audio
 * track it belongs by: a dual-audio file can have one per track. A file's own row outranks a compatible copy's for the
 * same entry. A compatible copy's match counts only for the file key it was made with (`keyId`, key-envelope.ts), or
 * when it is from before those were recorded. A row from before tracks were recorded has its entry's, if known. */
export const byFile = query({
	args: { fp: v.string(), keyId: v.optional(v.string()) },
	handler: async (ctx, { fp, keyId }) => {
		const files = await ctx.db.query('files').withIndex('by_fp', (q) => q.eq('fp', fp)).order('desc').take(20);
		// The exact file's row, which clients from before keyId can still find; a compatible copy's only with its key.
		const mine = (f: Doc<'files'>) => f.keyId === undefined || f.keyId === keyId;
		const seen = files.filter((f) => mine(f) || (!f.wrappedKey && keyId === undefined));
		const entryRow = (id: Id<'entries'>) => seen.find((f) => f.entryId === id && !f.wrappedKey) ?? seen.find((f) => f.entryId === id);
		const rows = await Promise.all(seen.filter((f) => f === entryRow(f.entryId)).map(async (f) => {
			const entry = await shown(ctx.db, await ctx.db.get(f.entryId));
			return entry && { entry, audioTrack: f.audioTrack ?? entry.audioTrack ?? null, compatible: !!f.wrappedKey };
		}));
		return rows.filter((row) => row !== null);
	}
});

/** An entry as viewers read it: its words counted from its source, and its series if it is an episode. Entries made
 * before audioTrack was stored can recover it from the job that made them: finished, and of kind entry. */
async function shown(db: DatabaseReader, entry: Doc<'entries'> | null) {
	if (!entry) return null;
	const words = (await firstSource(db, entry._id))?.words ?? 0;
	const seriesId = entry.workId ? (await db.get(entry.workId))?.seriesId : undefined;
	if (entry.workId) entry = { ...entry, media: await identitySnapshot(db, entry.workId) ?? entry.media };
	if (entry.audioTrack !== undefined) return { ...entry, words, seriesId };
	const job = (await db.query('jobs').withIndex('by_entry', (q) => q.eq('entryId', entry!._id)).collect())
		.find((j) => j.status === 'done' && j.kind === 'entry'); // not kindOf: this reads every job, and only the newer have one
	return { ...entry, words, seriesId, ...(job?.audioTrack === undefined ? {} : { audioTrack: job.audioTrack }) };
}

/** A source's current translations as they list: subtitles first, each kind in the order it was made. */
export const currentTranslations = async (db: DatabaseReader, sourceId: Id<'sources'>) =>
	subtitlesFirst((await db.query('translations').withIndex('by_source', (q) => q.eq('sourceId', sourceId)).collect()).filter((x) => x.current));

/** An entry's layers, oldest source first: public kinds, dates, counts, alignment offsets and levels, and whether the
 * caller made each (`mine`), with no object keys, engines, commits, checks or jobs. A source may have no translation
 * yet: it is published before they are (jobs.ts report). `making`: the job that made it is still queued or running, so
 * translations may be on their way, and none is offered to be added (the job page says as much to anyone with the job's
 * ID). */
export const layers = query({
	args: { entryId: v.id('entries') },
	handler: async (ctx, { entryId }) => {
		const sources = await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect(), userId = await getAuthUserId(ctx);
		const going = async (jobId?: Id<'jobs'>) => {
			const job = jobId && await ctx.db.get(jobId);
			return !!job && (job.status === 'queued' || job.status === 'running');
		};
		return { sources: await Promise.all(sources.map(async (s) => ({
			_id: s._id, kind: s.kind, createdAt: s._creationTime, anchorOffsetSeconds: s.anchorOffsetSeconds, cues: s.cues, words: s.words,
			making: await going(s.jobId), level: sourceLevel(s), mine: await madeBy(ctx.db, s.jobId, userId),
			translations: (await currentTranslations(ctx.db, s._id)).map((x) => ({ _id: x._id, kind: x.kind, language: x.language, cues: x.cues, createdAt: x._creationTime }))
		}))) };
	}
});

/** Short-lived signed URLs for a source's object and its current translations', `translations` in the order `layers`
 * lists them. Ask once rather than subscribing: they expire. */
export const layerUrls = query({
	args: { sourceId: v.id('sources') },
	handler: async (ctx, { sourceId }) => {
		const source = await ctx.db.get(sourceId);
		if (!source) return null;
		const [url, translations] = await Promise.all([r2.getUrl(source.object), currentTranslations(ctx.db, sourceId)]);
		return { source: url, translations: await Promise.all(translations.map((x) => r2.getUrl(x.object))) };
	}
});
