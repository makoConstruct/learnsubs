import { internalMutation, type MutationCtx } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import type { Doc } from './_generated/dataModel';
import { trimMetadata, type WorkMetadata } from '../src/lib/library/metadata';
import { setPool } from './settings';
import { ABANDONED_LIFETIME, abandoned } from './jobs';
import { extension, isExtension, type Streams } from '../src/lib/report/streams';

// One-off clean-ups of what the database kept before now. Each release runs `run` after the backfill
// (scripts/deploy-release.ts); it pages through each table in turn, and does nothing to rows already clean. Once it has
// run on prod, the legacy fields schema.ts names can go, and this file with them.
// The settings first: until their free pools have moved, freePools reads the defaults.
const TABLES = ['settings', 'works', 'metadataEntities', 'metadataRequests', 'jobs', 'entries'] as const;
type Table = (typeof TABLES)[number];
const trimmed = (m: WorkMetadata) => { const t = trimMetadata(m); return JSON.stringify(t) === JSON.stringify(m) ? null : t; };

async function clean(ctx: MutationCtx, table: Table, row: Doc<Table>) {
	const db = ctx.db;
	if (table === 'works') {
		const work = row as Doc<'works'>, metadata = work.metadata && trimmed(work.metadata);
		if (metadata) await db.patch(work._id, { metadata }); // names only in viewers' languages
	} else if (table === 'metadataEntities') {
		const entity = row as Doc<'metadataEntities'>, data = trimmed(entity.data);
		if (data) await db.patch(entity._id, { data });
	} else if (table === 'metadataRequests') {
		// A cached response kept on the request (before metadataPayloads): asked for again when needed.
		if ((row as Doc<'metadataRequests'>).data !== undefined) await db.delete(row._id);
	} else if (table === 'jobs') {
		const job = row as Doc<'jobs'>;
		// Uploads abandoned before deleteAbandoned was scheduled for them.
		if (abandoned(job) && (job.finishedAt ?? job._creationTime) < Date.now() - ABANDONED_LIFETIME) return void await db.delete(job._id);
		if (job.run !== undefined || job.seq !== undefined) await db.patch(job._id, { run: undefined, seq: undefined }); // now in jobRuns
		if (job.fileName !== undefined) await db.patch(job._id, { fileName: undefined }); // no uploader's file name is kept
		// Nor a subtitle file's: only its extension (report/streams.ts).
		const s = job.streams, named = (x: Streams['spoken']) => !!x && 'file' in x && !isExtension(x.file);
		if (s && (named(s.spoken) || named(s.translation))) {
			const ext = (x: Streams['spoken']) => (x && 'file' in x ? { file: extension(x.file) } : x);
			await db.patch(job._id, { streams: { ...s, spoken: ext(s.spoken), translation: ext(s.translation) } });
		}
	} else if (table === 'entries') {
		if ((row as Doc<'entries'>).edition !== undefined) await db.patch(row._id, { edition: undefined }); // the uploader's file name
	} else {
		// The free pools' counts move to `counters`, unless a start has made those rows since.
		const s = row as Doc<'settings'>;
		for (const name of ['freeAnon', 'freeAccount'] as const) {
			const left = s[name], made = await db.query('counters').withIndex('by_name', (q) => q.eq('name', name)).unique();
			if (left !== undefined && !made) await setPool(ctx, name, () => left);
		}
		if (s.freeAnon !== undefined || s.freeAccount !== undefined) await db.patch(s._id, { freeAnon: undefined, freeAccount: undefined });
	}
}

export const run = internalMutation({
	args: { table: v.optional(v.number()), cursor: v.optional(v.string()) },
	handler: async (ctx, { table = 0, cursor }) => {
		if (table >= TABLES.length) return;
		const page = await ctx.db.query(TABLES[table]).paginate({ numItems: 50, cursor: cursor ?? null });
		for (const row of page.page) await clean(ctx, TABLES[table], row);
		await ctx.scheduler.runAfter(0, internal.cleanup.run, page.isDone ? { table: table + 1 } : { table, cursor: page.continueCursor });
	}
});
