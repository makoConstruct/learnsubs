/** Free, resumable maintenance. The same transformations run at browser load boundaries. */
import { seal, unseal } from '../sealed';
import { CURRENT_VERSION, upgradeTimings, validateTimings, type MigrationContext } from './versions';

export interface InventoryEntry {
	id: string; no: number; version: number; timingsKey: string; sealed: boolean; ready: boolean; blocked?: string;
}
export interface UpgradeSource extends MigrationContext {
	sourceKey: string; sourceVersion: number; sourceUrl: string; sealed: boolean; key?: string;
}
export interface PreparedSource extends UpgradeSource { uploadUrl: string; outputKey: string }
export interface UpgradeBackend {
	inventory(args: { version: number; entry?: number; cursor?: string }): Promise<{ entries: InventoryEntry[]; cursor: string | null }>;
	inspect(args: { entryId: string; version: number }): Promise<UpgradeSource>;
	prepare(args: { entryId: string; version: number }): Promise<PreparedSource>;
	commit(args: { entryId: string; version: number; sourceKey: string; outputKey: string; sha256: string }): Promise<unknown>;
}
export interface UpgradeOptions { apply?: boolean; requireCurrent?: boolean; entry?: number; concurrency?: number }
export interface UpgradeResult { no: number; status: 'current' | 'pending' | 'upgraded' | 'blocked'; reason?: string }
export interface Unopenable { no: number; reason: 'unsealed' | 'noKey' | 'noText' | 'unreadable' }

// Do not let signed URLs, keys, response bodies or transport errors reach CI logs.
export function safeError(error: unknown): string {
	return (error instanceof Error ? error.message : 'Upgrade failed.')
		.replace(/https?:\/\/[^\s)"']+/g, '[URL]')
		.replace(/[a-f0-9]{64}/gi, '[key or digest]')
		.slice(0, 500);
}
class MissingText extends Error {
	constructor() { super('Missing embedded subtitle text; recover it from the original subtitles before upgrading the archive.'); }
}
async function upgraded(source: UpgradeSource, transport: typeof fetch) {
	let response: Response;
	try { response = await transport(source.sourceUrl, { signal: AbortSignal.timeout(60_000) }); } catch { throw new Error('Could not read archived learnsub.'); }
	if (!response.ok) throw new Error(`Could not read archived learnsub (${response.status}).`);
	const bytes = await response.arrayBuffer();
	if (bytes.byteLength > 64 * 1024 * 1024) throw new Error('Archived learnsub exceeds the 64 MiB migration limit.');
	let raw: unknown;
	try {
		if (source.sealed && !source.key) throw new Error('missing key');
		raw = source.sealed ? await unseal(bytes, source.key!) : JSON.parse(new TextDecoder().decode(bytes));
	} catch { throw new Error('Could not decrypt or decode archived learnsub.'); }
	if (raw === null) throw new Error('The retained key does not open this learnsub.');
	if (((raw as { version?: number }).version ?? 1) !== source.sourceVersion) throw new Error('Stored version disagrees with file version.');
	// A v2 or v3 track's `texts: null` doesn't validate, so look before upgrading. Anything else fails in upgradeTimings.
	const { format, version = 1, source: track, translations } = raw as { format?: unknown; version?: number; source?: { texts?: unknown }; translations?: object };
	if (format === 'learnsub-timings' && version <= CURRENT_VERSION && [track, ...Object.values(translations ?? {})].some(t => t?.texts === null)) throw new MissingText();
	const t = upgradeTimings(raw, source);
	if (!t.source.texts || t.source.texts.some(s => s === null) || Object.values(t.translations).some(v => !v.texts || v.texts.some(s => s === null)))
		throw new MissingText();
	return t;
}
/** Every entry in the archive, or just `entry`, a page at a time and `concurrency` at once. */
async function eachEntry(backend: UpgradeBackend, concurrency: number, entry: number | undefined, visit: (entry: InventoryEntry) => Promise<void>) {
	let cursor: string | undefined;
	do {
		const page = await backend.inventory({ version: CURRENT_VERSION, ...(entry !== undefined && { entry }), ...(cursor && { cursor }) });
		let index = 0;
		await Promise.all(Array.from({ length: Math.min(concurrency, page.entries.length) }, async () => {
			for (;;) {
				const e = page.entries[index++]; if (!e) break;
				await visit(e);
			}
		}));
		cursor = page.cursor ?? undefined;
	} while (cursor);
}

/** The entries that can't be opened from their sealed file with the retained key. Opens every sealed one, whatever its
 * version; writes nothing. */
export async function findUnopenable(backend: UpgradeBackend, transport: typeof fetch = fetch) {
	const found: Unopenable[] = [];
	await eachEntry(backend, 2, undefined, async entry => {
		if (!entry.sealed) { found.push({ no: entry.no, reason: 'unsealed' }); return; }
		if (entry.blocked) { found.push({ no: entry.no, reason: 'noKey' }); return; }
		try { await upgraded(await backend.inspect({ entryId: entry.id, version: CURRENT_VERSION }), transport); }
		catch (error) { found.push({ no: entry.no, reason: error instanceof MissingText ? 'noText' : 'unreadable' }); }
	});
	return found.sort((a, b) => a.no - b.no);
}

/** The `library:retire` options: the numbers `--apply --entries 12,26` names, or undefined to only list. */
export function retireArgs(args: string[]): number[] | undefined {
	let apply = false, named: number[] | undefined;
	for (let i = 0; i < args.length; i++) {
		if (args[i] === '--apply' && !apply) apply = true;
		else if (args[i] === '--entries' && !named) {
			const value = args[++i];
			if (!value || !/^[1-9]\d*(,[1-9]\d*)*$/.test(value)) throw new Error('--entries takes entry numbers, like 12,26.');
			named = [...new Set(value.split(',').map(Number))];
		} else throw new Error(`Unknown or duplicate option: ${args[i]}`);
	}
	if (apply && !named) throw new Error('--apply needs --entries, with the numbers you read in the list.');
	if (named && !apply) throw new Error('--entries needs --apply.');
	return named;
}
/** What may be retired of `named`: all of it, or nothing. A failed read must never lead to deletion, so `unreadable`
 * entries are only reported, and anything off the fresh list has changed since the operator read it. */
export function retirable(list: Unopenable[], named: number[]): { numbers: number[] } | { refused: string } {
	for (const no of named) {
		const reason = list.find(e => e.no === no)?.reason;
		if (!reason) return { refused: `Entry ${no} is not on the list; nothing retired.` };
		if (reason === 'unreadable') return { refused: `Entry ${no} is unreadable and can't be retired here; nothing retired.` };
	}
	return { numbers: named };
}

export async function runLibraryUpgrade(backend: UpgradeBackend, options: UpgradeOptions = {}, transport: typeof fetch = fetch) {
	const results: UpgradeResult[] = [];
	const concurrency = options.concurrency ?? 2;
	if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('Concurrency must be between 1 and 16.');
	await eachEntry(backend, concurrency, options.entry, async entry => {
		if (entry.ready) { results.push({ no: entry.no, status: 'current' }); return; }
		try {
			if (entry.blocked) throw new Error(entry.blocked);
			const args = { entryId: entry.id, version: CURRENT_VERSION };
			if (!options.apply) {
				await upgraded(await backend.inspect(args), transport);
				results.push({ no: entry.no, status: 'pending' }); return;
			}
			const source = await backend.prepare(args);
			const t = await upgraded(source, transport);
			const json = JSON.stringify(t);
			const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json))), b => b.toString(16).padStart(2, '0')).join('');
			const body = source.sealed ? await seal(t, source.key!) : new Blob([json], { type: 'application/json' });
			validateTimings(source.sealed ? await unseal(await body.arrayBuffer(), source.key!) : JSON.parse(await body.text()));
			let uploaded: Response;
			try { uploaded = await transport(source.uploadUrl, { method: 'PUT', signal: AbortSignal.timeout(60_000), body, headers: { 'content-type': body.type } }); }
			catch { throw new Error('Could not upload upgraded learnsub.'); }
			if (!uploaded.ok) throw new Error(`Could not upload upgraded learnsub (${uploaded.status}).`);
			await backend.commit({ ...args, sourceKey: source.sourceKey, outputKey: source.outputKey, sha256 });
			results.push({ no: entry.no, status: 'upgraded' });
		} catch (error) { results.push({ no: entry.no, status: 'blocked', reason: safeError(error) }); }
	});
	if (options.entry !== undefined && !results.length) throw new Error(`Entry ${options.entry} does not exist.`);
	results.sort((a, b) => a.no - b.no);
	const count = (status: UpgradeResult['status']) => results.filter(r => r.status === status).length;
	const current = count('current'), pending = count('pending'), migrated = count('upgraded'), blocked = count('blocked');
	return { version: CURRENT_VERSION, current, pending, upgraded: migrated, blocked,
		ok: blocked === 0 && (!options.requireCurrent || pending === 0), entries: results };
}
