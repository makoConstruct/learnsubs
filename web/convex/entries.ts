import { query, type DatabaseReader } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import { v } from 'convex/values';
import { r2 } from './r2';
import { identitySnapshot } from './identity';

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

export const recent = query({
	args: {},
	handler: (ctx) => ctx.db.query('entries').order('desc').take(20)
});

export const totals = query({
	args: {},
	handler: async (ctx) => {
		// Fine while the archive is small; switch to a counter row when it isn't.
		const all = await ctx.db.query('entries').collect();
		return { count: all.length, words: all.reduce((a, e) => a + e.words, 0) };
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
		const mine = (f: Doc<'files'>) => f.keyId === undefined || f.keyId === keyId;
		const f = files.find((f) => !f.wrappedKey && mine(f)) ?? files.find(mine);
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
 * client upgrades as it loads (versions.ts). */
export const timingsUrl = query({
	args: { id: v.id('entries'), version: v.optional(v.number()) },
	handler: async (ctx, { id, version = 1 }) => {
		const e = await ctx.db.get(id);
		if (!e) return null;
		const revision = await ctx.db.query('entryRevisions').withIndex('by_entry_version', q => q.eq('entryId', id).lte('version', version)).order('desc').first();
		const own = e.formatVersion ?? 1;
		const key = own <= version && own >= (revision?.version ?? 0) ? e.timingsKey : revision?.timingsKey ?? null;
		return key ? r2.getUrl(key) : null;
	}
});
