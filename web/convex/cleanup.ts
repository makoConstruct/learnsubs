import { internalMutation, type DatabaseWriter } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import type { Doc } from './_generated/dataModel';
import { trimMetadata, type WorkMetadata } from '../src/lib/library/metadata';

// One-off clean-ups of what the database kept before 2026-10-25. Each release runs `run` after the backfill
// (scripts/deploy-release.ts); it pages through each table in turn, and does nothing to rows already clean. Once it has
// run on prod, the legacy fields schema.ts names can go, and this file with them.
const TABLES = ['works', 'metadataEntities', 'metadataRequests', 'jobs', 'entries'] as const;
type Table = (typeof TABLES)[number];
const trimmed = (m: WorkMetadata) => { const t = trimMetadata(m); return JSON.stringify(t) === JSON.stringify(m) ? null : t; };

async function clean(db: DatabaseWriter, table: Table, row: Doc<Table>) {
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
		if (job.run !== undefined || job.seq !== undefined) await db.patch(job._id, { run: undefined, seq: undefined }); // now in jobRuns
	} else {
		const entry = row as Doc<'entries'>;
		if (entry.search !== undefined) await db.patch(entry._id, { search: undefined }); // its search index is gone
	}
}

export const run = internalMutation({
	args: { table: v.optional(v.number()), cursor: v.optional(v.string()) },
	handler: async (ctx, { table = 0, cursor }) => {
		if (table >= TABLES.length) return;
		const page = await ctx.db.query(TABLES[table]).paginate({ numItems: 50, cursor: cursor ?? null });
		for (const row of page.page) await clean(ctx.db, TABLES[table], row);
		await ctx.scheduler.runAfter(0, internal.cleanup.run, page.isDone ? { table: table + 1 } : { table, cursor: page.continueCursor });
	}
});
