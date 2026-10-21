import { internalMutation, query, type DatabaseReader, type DatabaseWriter } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import { r2 } from './r2';
import { identitySnapshot } from './identity';
import { groupKey, syncGroup } from './library';
import { canRead } from './economy';

export const search = query({
	args: { q: v.string() },
	handler: async (ctx, { q }) => {
		if (!q.trim()) return [];
		return ctx.db
			.query('entries')
			.withSearchIndex('search', (s) => s.search('search', q))
			.take(50);
	}
});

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

/** The entry a video file belongs to, if any copy with this fingerprint was seen before: the newest entry made from
 * this very file, else the newest a compatible copy was matched to. A compatible copy's match counts only for the file
 * key it was made with (`keyId`, key-envelope.ts), or when it is from before those were recorded. */
export const byFile = query({
	args: { fp: v.string(), keyId: v.optional(v.string()) },
	handler: async (ctx, { fp, keyId }) => {
		const files = await ctx.db.query('files').withIndex('by_fp', (q) => q.eq('fp', fp)).order('desc').take(20);
		// The exact file's row, which clients from before keyId can still find; a compatible copy's only with its key.
		const mine = (f: Doc<'files'>) => f.keyId === undefined || f.keyId === keyId;
		const f = files.find((f) => !f.wrappedKey && (keyId === undefined || mine(f))) ?? files.find(mine);
		return withAudioTrack(ctx.db, f ? await ctx.db.get(f.entryId) : null);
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
 * client upgrades as it loads (versions.ts). Null for a priced entry the caller hasn't unlocked (economy.access). */
export const timingsUrl = query({
	args: { id: v.id('entries'), version: v.optional(v.number()) },
	handler: async (ctx, { id, version = 1 }) => {
		const e = await ctx.db.get(id);
		if (!e || !(await canRead(ctx, e))) return null;
		const revision = await ctx.db.query('entryRevisions').withIndex('by_entry_version', q => q.eq('entryId', id).lte('version', version)).order('desc').first();
		const own = e.formatVersion ?? 1;
		const key = own <= version && own >= (revision?.version ?? 0) ? e.timingsKey : revision?.timingsKey ?? null;
		return key ? r2.getUrl(key) : null;
	}
});
