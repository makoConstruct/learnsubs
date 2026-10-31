import { internalMutation, type MutationCtx } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import type { Doc } from './_generated/dataModel';
import { trimMetadata, type WorkMetadata } from '../src/lib/library/metadata';
import { setPool } from './settings';
import { ABANDONED_LIFETIME, abandoned } from './jobs';
import { currentTranslations } from './entries';

// One-off clean-ups of what the database kept before now. Each release runs `run` after the backfill
// (scripts/deploy-release.ts); it pages through each table in turn, and does nothing to rows already clean. Once it has
// run on prod, the legacy fields schema.ts names can go, and this file with them.
// The settings first: until their free pools have moved, freePools reads the defaults.
const TABLES = ['settings', 'works', 'metadataEntities', 'metadataRequests', 'jobs', 'entries'] as const;
type Table = (typeof TABLES)[number];
const trimmed = (m: WorkMetadata) => { const t = trimMetadata(m); return JSON.stringify(t) === JSON.stringify(m) ? null : t; };
// Old objects are deleted only on prod: a deployment's R2 settings are its own, and may name prod's bucket, so another
// deployment's keys can't be trusted to be its own to delete. It keeps its old layout, rows and all, to be wiped by hand.
const PROD = 'https://usable-guineapig-437.convex.cloud';
const onProd = () => process.env.CONVEX_CLOUD_URL === PROD;
// An entry's old layout, which its layers replace.
const OLD_LAYOUT = ['timingsKey', 'translations', 'srcCues', 'enCues', 'words', 'units', 'formatVersion', 'sealed', 'generated', 'search'] as const;

/** Deletes old objects for good, but never one a layer uses. Nothing issues upload URLs for these any more, so there's no
 * late upload to delete again for. */
async function deleteOld(ctx: MutationCtx, keys: string[]) {
	const free: string[] = [];
	for (const key of new Set(keys)) {
		const used = await ctx.db.query('sources').withIndex('by_object', (q) => q.eq('object', key)).first()
			?? await ctx.db.query('translations').withIndex('by_object', (q) => q.eq('object', key)).first();
		if (!used) free.push(key);
	}
	if (free.length) await ctx.scheduler.runAfter(0, internal.jobs.deleteInputs, { keys: free });
}

/** An entry's old file, revisions, attempts and fields go once it has a current translation to show instead. Without one,
 * they're all it has: left as they are, for a person to look at. */
async function cleanEntry(ctx: MutationCtx, entry: Doc<'entries'>) {
	if (!onProd()) return void console.log(`This isn't prod: entry ${entry.no}'s old layout is left as it is.`);
	const db = ctx.db, sources = await db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entry._id)).collect();
	const current = await Promise.all(sources.map((s) => currentTranslations(db, s._id)));
	if (!current.some((translations) => translations.length)) return void console.log(`Entry ${entry.no} has no current layers: left as it is.`);
	const revisions = await db.query('entryRevisions').withIndex('by_entry_version', (q) => q.eq('entryId', entry._id)).collect();
	const attempts = await db.query('upgradeAttempts').withIndex('by_entry_version', (q) => q.eq('entryId', entry._id)).collect();
	await deleteOld(ctx, [...(entry.timingsKey ? [entry.timingsKey] : []), ...revisions.map((r) => r.timingsKey), ...attempts.flatMap((a) => a.objects ?? [a.outputKey])]);
	for (const row of [...revisions, ...attempts]) await db.delete(row._id);
	if (OLD_LAYOUT.some((field) => entry[field] !== undefined)) await db.patch(entry._id, Object.fromEntries(OLD_LAYOUT.map((field) => [field, undefined])));
}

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
		// Unsealed results from before sealing: nothing reads them now.
		if (job.outputs && onProd()) {
			await deleteOld(ctx, job.outputs.map((o) => o.key));
			await db.patch(job._id, { outputs: undefined });
		}
	} else if (table === 'entries') {
		await cleanEntry(ctx, row as Doc<'entries'>);
	} else {
		// The free pools' counts move to `counters`, unless a start has made those rows since.
		const s = row as Doc<'settings'>;
		for (const name of ['freeAnon', 'freeAccount'] as const) {
			const left = s[name], made = await db.query('counters').withIndex('by_name', (q) => q.eq('name', name)).unique();
			if (left !== undefined && !made) await setPool(ctx, name, () => left);
		}
		if (s.freeAnon !== undefined || s.freeAccount !== undefined || s.minimumClientVersion !== undefined)
			await db.patch(s._id, { freeAnon: undefined, freeAccount: undefined, minimumClientVersion: undefined });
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
