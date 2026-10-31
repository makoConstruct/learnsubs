import { internalMutation, query, type DatabaseReader, type DatabaseWriter } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import { r2 } from './r2';
import { identitySnapshot } from './identity';
import { groupKey, syncGroup } from './library';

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

/** Counts a just-inserted entry into the totals and lists it in the library. Every insert into `entries` calls it. */
export async function entryAdded(db: DatabaseWriter, entryId: Id<'entries'>) {
	const entry = await db.get(entryId);
	if (!entry) return;
	// Before backfill has run, only the archive's very first entry may start the totals; backfill counts the rest.
	if (await counter(db, 'entries') || (await db.query('entries').take(2)).length === 1) {
		await setCounter(db, 'entries', (n) => n + 1);
		await setCounter(db, 'entry_words', (n) => n + entry.words);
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
		const count = (a.count ?? 0) + page.page.length, words = (a.words ?? 0) + page.page.reduce((n, e) => n + e.words, 0);
		if (!page.isDone) await ctx.scheduler.runAfter(0, internal.entries.backfill, { cursor: page.continueCursor, count, words });
		else {
			// Entries added meanwhile come after the cursor, so this last page has counted them too.
			await setCounter(ctx.db, 'entries', () => count);
			await setCounter(ctx.db, 'entry_words', () => words);
		}
	}
});

/** Takes an entry out of the archive: the entry, the rows that point at it, its jobs' links to it, its part of the
 * totals and of its library row. Its number isn't given out again. Returns the learnsub objects it named. */
async function takeOut(db: DatabaseWriter, no: number) {
	const entry = await db.query('entries').withIndex('by_no', (q) => q.eq('no', no)).unique();
	if (!entry) throw new Error(`No entry ${no}.`);
	const key = await groupKey(db, entry), id = entry._id;
	const revisions = await db.query('entryRevisions').withIndex('by_entry_version', (q) => q.eq('entryId', id)).collect();
	const attempts = await db.query('upgradeAttempts').withIndex('by_entry_version', (q) => q.eq('entryId', id)).collect();
	const sources = await db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', id)).collect();
	const translations = await db.query('translations').withIndex('by_entry', (q) => q.eq('entryId', id)).collect();
	const rows = [
		...await db.query('files').withIndex('by_entry', (q) => q.eq('entryId', id)).collect(),
		...await db.query('entryMedia').withIndex('by_entry', (q) => q.eq('entryId', id)).collect(),
		...await db.query('entryKeys').withIndex('by_entry', (q) => q.eq('entryId', id)).collect(),
		...revisions,
		...attempts,
		...sources,
		...translations
	];
	for (const row of rows) await db.delete(row._id);
	for (const job of await db.query('jobs').withIndex('by_entry', (q) => q.eq('entryId', id)).collect())
		await db.patch(job._id, { entryId: undefined });
	await db.delete(id);
	if (await counter(db, 'entries')) {
		await setCounter(db, 'entries', (n) => n - 1);
		await setCounter(db, 'entry_words', (n) => n - entry.words);
	}
	await syncGroup(db, key);
	return [...new Set([...(entry.timingsKey ? [entry.timingsKey] : []), ...revisions.map((r) => r.timingsKey), ...attempts.flatMap((a) => a.objects ?? [a.outputKey]),
		...sources.map((s) => s.object), ...translations.map((x) => x.object)])];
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

export const byNo = query({
	args: { no: v.number() },
	handler: async (ctx, { no }) =>
		withAudioTrack(ctx.db, await ctx.db
			.query('entries')
			.withIndex('by_no', (q) => q.eq('no', no))
			.unique())
});

export const byId = query({
	args: { id: v.id('entries') },
	handler: async (ctx, { id }) => withAudioTrack(ctx.db, await ctx.db.get(id))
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
			const entry = await withAudioTrack(ctx.db, await ctx.db.get(f.entryId));
			return entry && { entry, audioTrack: f.audioTrack ?? entry.audioTrack ?? null };
		}));
		return rows.filter((row) => row !== null);
	}
});

// Entries made before audioTrack was stored can recover it from their original job.
async function withAudioTrack(db: DatabaseReader, entry: Doc<'entries'> | null): Promise<Doc<'entries'> | null> {
	if (entry?.workId) entry = { ...entry, media: await identitySnapshot(db, entry.workId) ?? entry.media };
	if (!entry || entry.audioTrack !== undefined) return entry;
	const job = await db.query('jobs').withIndex('by_entry', (q) => q.eq('entryId', entry._id)).first();
	return job?.audioTrack === undefined ? entry : { ...entry, audioTrack: job.audioTrack };
}

/** A short-lived signed URL for the entry's learnsub JSON: the `version` file, or the newest older one, which the
 * client upgrades as it loads (versions.ts). */
export const timingsUrl = query({
	args: { id: v.id('entries'), version: v.optional(v.number()) },
	handler: async (ctx, { id, version = 1 }) => {
		const e = await ctx.db.get(id);
		if (!e) return null;
		const revision = await ctx.db.query('entryRevisions').withIndex('by_entry_version', q => q.eq('entryId', id).lte('version', version)).order('desc').first();
		const own = e.formatVersion ?? 1;
		const key = (own <= version && own >= (revision?.version ?? 0) ? e.timingsKey : revision?.timingsKey) ?? null;
		return key ? r2.getUrl(key) : null;
	}
});

export const currentTranslations = async (db: DatabaseReader, sourceId: Id<'sources'>) =>
	(await db.query('translations').withIndex('by_source', (q) => q.eq('sourceId', sourceId)).collect()).filter((x) => x.current);

/** An entry's layers, oldest source first: public kinds, dates and counts, with no object keys, engines or jobs. */
export const layers = query({
	args: { entryId: v.id('entries') },
	handler: async (ctx, { entryId }) => {
		const sources = await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect();
		return { sources: await Promise.all(sources.map(async (s) => ({
			_id: s._id, kind: s.kind, createdAt: s._creationTime, cues: s.cues, words: s.words,
			translations: (await currentTranslations(ctx.db, s._id)).map((x) => ({ _id: x._id, kind: x.kind, language: x.language, cues: x.cues, createdAt: x._creationTime }))
		}))) };
	}
});

/** Short-lived signed URLs for a source's object and its current translations', `translations` in the order `layers`
 * lists them. Ask once rather than subscribing, as for timingsUrl. */
export const layerUrls = query({
	args: { sourceId: v.id('sources') },
	handler: async (ctx, { sourceId }) => {
		const source = await ctx.db.get(sourceId);
		if (!source) return null;
		const [url, translations] = await Promise.all([r2.getUrl(source.object), currentTranslations(ctx.db, sourceId)]);
		return { source: url, translations: await Promise.all(translations.map((x) => r2.getUrl(x.object))) };
	}
});
