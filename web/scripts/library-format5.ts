/** The archive's move to format 5: a release's `migrate` step (src/lib/learnsub/release.ts), and its `prune` step, which
 * deletes the format 4 objects at the very end. The Convex side is convex/upgrades.ts.
 *
 * Layers are immutable and there is no way back once the old objects are gone, so the order is fixed:
 *  1. Jobs from before they said their kind are labelled (until then pages about them throw).
 *  2. Every layer of every entry is read, opened with the entry's retained key and converted, and nothing is written. An
 *     entry that can't be rewritten stops the release here, with the archive as it was.
 *  3. If anything is still format 4, the pause on starting jobs must be held and no job queued or running: a job reads
 *     and publishes layers. With nothing to rewrite, as in every release after the cutover, this step ends here.
 *  4. Entry by entry: each format 5 layer is sealed with the same key and stored beside the old one, as `<name>.5.lse`;
 *     the stored bytes are read back, opened and compared; then all the entry's rows are pointed at the new objects in
 *     one transaction. The old objects stay.
 *  5. The release opens every entry as viewers do (unopenable.ts), which refuses any layer that isn't format 5.
 *  6. The release goes on to deploy the pipeline and the site, and checks the new site is live.
 *  7. Only then, as the release's last step, are the format 4 objects of the rows that were repointed deleted
 *     (deleteFormat4). Until then they are all still stored, whatever fails in between.
 * Stopped anywhere, it is finished by running it again: a row at a `.5.lse` object is done, and an upload left by an
 * interrupted run is checked and kept. Keys stay in this process and are never printed. */
import { pathToFileURL } from 'node:url';
import type { FunctionArgs } from 'convex/server';
import { ConvexError } from 'convex/values';
import { internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { Format5Error, toFormat5Source, toFormat5Translation } from '../src/lib/learnsub/format5';
import { requireOpenable, safeError } from '../src/lib/learnsub/unopenable';
import { seal, unsealLayer } from '../src/lib/sealed';
import { admin, type AdminClient } from './admin';

/** A layer row still to rewrite: its object, where the format 5 one goes (`next`), and signed URLs to read the object
 * (`get`), store the new one (`put`) and read that back (`check`). */
export interface Format5Row { table: 'sources' | 'translations'; id: string; kind: string; object: string; next: string; get: string; put: string; check: string }
type Page<T> = T & { cursor: string | null };
export interface Format5Backend {
	labelJobs(args: { cursor?: string }): Promise<Page<{ labelled: number }>>;
	entries(args: { cursor?: string }): Promise<Page<{ entries: { id: string; no: number }[] }>>;
	layers(args: { entryId: string }): Promise<{ key: string | null; rows: Format5Row[] }>;
	status(): Promise<{ lock: unknown; active: number }>;
	repoint(args: { rows: { table: 'sources' | 'translations'; id: string; object: string }[] }): Promise<unknown>;
	cleanup(args: { cursor?: string }): Promise<Page<{ deleted: string[] }>>;
}
export const format5Backend = (client: AdminClient): Format5Backend => ({
	labelJobs: (args) => client.mutation(internal.upgrades.labelJobs, args),
	entries: (args) => client.query(internal.upgrades.format5Entries, args),
	layers: ({ entryId }) => client.action(internal.upgrades.format5Layers, { entryId: entryId as Id<'entries'> }),
	status: () => client.query(internal.upgrades.releaseStatus, {}),
	repoint: ({ rows }) => client.mutation(internal.upgrades.format5Repoint, { rows: rows as FunctionArgs<typeof internal.upgrades.format5Repoint>['rows'] }),
	cleanup: (args) => client.action(internal.upgrades.format5Cleanup, args)
});
export interface Format5Options { transport?: typeof fetch; signal?: AbortSignal; log?: (line: string) => void }
type Io = { transport: typeof fetch; signal?: AbortSignal };

const LIMIT = 64 * 1024 * 1024;
/** Why an entry stops the release: its number, which is public, and a reason written here. Never a key, a signed URL or
 * anything a layer holds. */
const blocked = (no: number, why: string) => new Error(`Entry ${no}: ${why}; release blocked.`);
/** What the deployment said, as a clause: the reason it gave on purpose (a ConvexError), else the error with URLs and
 * keys taken out. */
function said(error: unknown) {
	const reason = error instanceof ConvexError && typeof error.data === 'string' ? error.data : safeError(error);
	return (reason.charAt(0).toLowerCase() + reason.slice(1)).replace(/\.$/, '').slice(0, 240);
}
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A value's JSON form with sorted keys: what is stored is JSON, and key order isn't a difference. */
const canonical = (x: unknown) => JSON.stringify(x, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
	? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);

/** An object's bytes, or the HTTP status it couldn't be read with (0 when there was no answer). */
async function read(url: string, { transport, signal }: Io): Promise<ArrayBuffer | number> {
	let response: Response;
	try { response = await transport(url, { signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]) }); }
	catch { signal?.throwIfAborted(); return 0; }
	if (!response.ok) return response.status;
	const bytes = await response.arrayBuffer();
	return bytes.byteLength > LIMIT ? 413 : bytes;
}
/** A stored object as the layer it seals: `undefined` when it isn't a sealed learnsub, `null` when `key` isn't its key. */
async function opened(bytes: ArrayBuffer, key: string): Promise<Record<string, unknown> | null | undefined> {
	try {
		const layer = await unsealLayer(bytes, key);
		return layer === null ? null : layer && typeof layer === 'object' && !Array.isArray(layer) ? layer as Record<string, unknown> : undefined;
	} catch { return undefined; }
}

type Work = { row: Format5Row; old: Record<string, unknown>; want: object };
/** An entry's layers still to rewrite, each opened and converted, with its key; null when it has none at format 4.
 * Writes nothing. An entry with any format 4 layer has every layer it still holds under an old name rewritten, so that
 * all its rows move together (a format 5 one among them goes under its new name as it is). */
async function planned(entry: { id: string; no: number }, backend: Format5Backend, io: Io): Promise<{ key: string; work: Work[] } | null> {
	let layers: Awaited<ReturnType<Format5Backend['layers']>>;
	try { layers = await backend.layers({ entryId: entry.id }); }
	catch (error) { io.signal?.throwIfAborted(); throw blocked(entry.no, `its layers can't be rewritten: ${said(error)}`); }
	const { key, rows } = layers;
	if (!rows.length) return null;
	if (!key) throw blocked(entry.no, 'it has no retained key');
	const work: Work[] = [];
	for (const row of rows) {
		const bytes = await read(row.get, io);
		if (typeof bytes === 'number') throw blocked(entry.no, `one of its layers could not be read (${bytes || 'no answer'})`);
		const old = await opened(bytes, key);
		if (old === null) throw blocked(entry.no, 'its retained key does not open one of its layers');
		if (old === undefined) throw blocked(entry.no, 'one of its stored objects is not a sealed learnsub');
		let want: object;
		try { want = row.table === 'sources' ? toFormat5Source(old, row.kind as 'transcript' | 'subtitles') : toFormat5Translation(old); }
		catch (error) { throw blocked(entry.no, `one of its layers can't be rewritten (${error instanceof Format5Error ? error.message : 'it could not be converted'})`); }
		work.push({ row, old, want });
	}
	return work.some(({ old }) => old.version !== 5) ? { key, work } : null;
}

/** Whether `stored`, opened from the new object, is the layer meant to be there: exactly `want`, and, whatever the
 * conversion did, the format 4 layer but for its version, a source's shifts (a finite one for each line) and a
 * translation's provenance. */
function faithful({ row, old, want }: Work, stored: Record<string, unknown>) {
	if (canonical(stored) !== canonical(want)) return false;
	if (old.version === 5) return true;
	const { version, shifts, ...kept } = stored, { version: _, provenance: __, ...had } = old;
	if (version !== 5 || canonical(kept) !== canonical(had)) return false;
	return row.table === 'sources' ? Array.isArray(shifts) && shifts.length === (kept.cues as unknown[]).length && shifts.every((s) => Number.isFinite(s)) : shifts === undefined;
}
/** What is stored under a row's new name: the layer meant to be there, something else, or the status it couldn't be
 * read with (404 for nothing there, though a store may answer otherwise for that). */
async function storedAt(work: Work, key: string, io: Io): Promise<'written' | 'other' | number> {
	const bytes = await read(work.row.check, io);
	if (typeof bytes === 'number') return bytes;
	const stored = await opened(bytes, key);
	return stored && faithful(work, stored) ? 'written' : 'other';
}

/** Stores an entry's format 5 layers and points its rows at them; how many layers that was. A new object is uploaded
 * unless it is already there whole from a run that was interrupted, and no row is repointed until every new object has
 * been read back from the store as the layer meant to be there. */
async function rewrite(entry: { id: string; no: number }, backend: Format5Backend, io: Io) {
	const plan = await planned(entry, backend, io);
	if (!plan) return 0;
	const unread = (status: number) => blocked(entry.no, `a rewritten layer could not be read back (${status || 'no answer'})`);
	for (const work of plan.work) {
		// Whatever else is or isn't there, it is uploaded: nothing names this object yet (upgrades.format5Rows), so storing
		// over a leftover harms nothing, and what counts is what is read back afterwards.
		if (await storedAt(work, plan.key, io) === 'written') continue;
		const body = await seal(work.want, plan.key);
		let uploaded: Response;
		try {
			uploaded = await io.transport(work.row.put, { method: 'PUT', body, headers: { 'content-type': body.type },
				signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(io.signal ? [io.signal] : [])]) });
		} catch { io.signal?.throwIfAborted(); throw blocked(entry.no, 'a rewritten layer could not be uploaded (no answer)'); }
		if (!uploaded.ok) throw blocked(entry.no, `a rewritten layer could not be uploaded (${uploaded.status})`);
		const after = await storedAt(work, plan.key, io);
		if (typeof after === 'number') throw unread(after);
		if (after !== 'written') throw blocked(entry.no, 'what is stored for a rewritten layer is not the layer that was written');
	}
	io.signal?.throwIfAborted();
	try { await backend.repoint({ rows: plan.work.map(({ row }) => ({ table: row.table, id: row.id, object: row.next })) }); }
	catch (error) { throw blocked(entry.no, `its rows could not be pointed at its rewritten layers, so none was: ${said(error)}`); }
	return plan.work.length;
}

async function pages<T>(page: (args: { cursor?: string }) => Promise<Page<T>>, each: (page: T) => void, signal?: AbortSignal) {
	for (let cursor: string | undefined; ;) {
		signal?.throwIfAborted();
		const got = await page(cursor ? { cursor } : {});
		each(got);
		if (!got.cursor) return;
		cursor = got.cursor;
	}
}

/** A release's `migrate` step. Labels old jobs, then rewrites whatever is still format 4; with nothing to rewrite it
 * writes nothing and needs no pause. Says how many jobs it labelled and how many layers of how many entries it rewrote. */
export async function migrateToFormat5(backend: Format5Backend, { transport = fetch, signal, log = console.log }: Format5Options = {}) {
	const io = { transport, signal };
	let labelled = 0;
	await pages(backend.labelJobs, (page) => { labelled += page.labelled; }, signal);
	if (labelled) log(`Labelled ${count(labelled, 'job')} from before jobs said their kind.`);

	const entries: { id: string; no: number }[] = [];
	await pages(backend.entries, (page) => { entries.push(...page.entries); }, signal);
	const pending: typeof entries = [];
	let layers = 0;
	for (const entry of entries) {
		signal?.throwIfAborted();
		const plan = await planned(entry, backend, io);
		if (plan) { pending.push(entry); layers += plan.work.length; }
	}
	if (!pending.length) { log('No layer is left to rewrite as format 5.'); return { labelled, entries: 0, layers: 0 }; }
	const what = `${count(layers, 'layer')} of ${count(pending.length, 'entry', 'entries')}`;

	const { lock, active } = await backend.status();
	if (!lock || active) {
		const missing = [...(lock ? [] : ['the pause isn\'t held']), ...(active ? [`${count(active, 'job is', 'jobs are')} queued or running`] : [])].join(' and ');
		throw new Error(`${what} still to rewrite as format 5, which needs the pause on starting jobs held and no job queued or running: ${missing}. `
			+ `Run \`npm run library:release -- --begin-release NAME\`${lock ? ' (held already)' : ''}, then \`npm run library:release -- --wait-idle\`, then this release again, `
			+ 'and `npm run library:release -- --end-release NAME` when it has finished; release blocked.');
	}
	log(`Rewriting ${what} as format 5.`);
	let done = 0;
	for (const entry of pending) {
		signal?.throwIfAborted();
		done += await rewrite(entry, backend, io);
	}
	log(`Rewrote ${what} as format 5. Their format 4 objects stay until every entry has been opened and the new site is live.`);
	return { labelled, entries: pending.length, layers: done };
}

/** A release's `prune` step: deletes the format 4 object of every row now at its format 5 one; how many it asked the
 * store to delete (one already gone counts: it is asked for again). Only ever after the release's check has opened
 * every entry, and in a release only once its new site is live. */
export async function deleteFormat4(backend: Format5Backend, log: (line: string) => void = console.log, signal?: AbortSignal) {
	let deleted = 0;
	await pages(backend.cleanup, (page) => { deleted += page.deleted.length; }, signal);
	if (deleted) log(`Deleted the format 4 objects of ${count(deleted, 'rewritten layer')}, where they were still stored.`);
	return deleted;
}

const help = `Usage: npm run library:format5 -- [--cleanup]
The archive's move to format 5, as a release does it (scripts/deploy-release.ts), for running by hand.
With no option: labels the jobs from before jobs said their kind, then rewrites every format 4 layer as format 5 beside
it and points its row at that, entry by entry. It reads and converts everything first, and writes nothing if any entry
can't be rewritten. A run that was interrupted is finished by the next. With anything to rewrite it needs the pause on
starting jobs (npm run library:release); with nothing, it does nothing.
--cleanup: opens every entry from its layers, as a release's check does, and only if all open deletes the format 4
objects of the rewritten layers, for good.
Requires CONVEX_DEPLOY_KEY and PUBLIC_CONVEX_URL.`;
async function main() {
	const args = process.argv.slice(2);
	if (args.includes('--help')) { console.log(help); return; }
	if (args.length > 1 || (args.length && args[0] !== '--cleanup')) throw new Error(`Unknown option: ${args.find((arg) => arg !== '--cleanup') ?? args[1]}`);
	const { client, backend } = admin();
	if (!args.length) { await migrateToFormat5(format5Backend(client)); return; }
	await requireOpenable(backend);
	console.log('Every entry opens from its layers.');
	await deleteFormat4(format5Backend(client));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((error) => { console.error(safeError(error)); process.exitCode = 1; });
