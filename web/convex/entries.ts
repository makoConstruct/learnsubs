import { query } from './_generated/server';
import { v } from 'convex/values';
import { r2 } from './r2';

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
	handler: (ctx, { no }) =>
		ctx.db
			.query('entries')
			.withIndex('by_no', (q) => q.eq('no', no))
			.unique()
});

export const byId = query({
	args: { id: v.id('entries') },
	handler: (ctx, { id }) => ctx.db.get(id)
});

/** The entry a video file belongs to, if any copy with this fingerprint was seen before. */
export const byFile = query({
	args: { fp: v.string() },
	handler: async (ctx, { fp }) => {
		const f = await ctx.db
			.query('files')
			.withIndex('by_fp', (q) => q.eq('fp', fp))
			.first();
		return f && ctx.db.get(f.entryId);
	}
});

/** A short-lived signed URL for the entry's learnsub JSON. */
export const timingsUrl = query({
	args: { id: v.id('entries') },
	handler: async (ctx, { id }) => {
		const e = await ctx.db.get(id);
		return e && r2.getUrl(e.timingsKey);
	}
});
