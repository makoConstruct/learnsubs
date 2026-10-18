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

// Do not let signed URLs, keys, response bodies or transport errors reach CI logs.
export function safeError(error: unknown): string {
	return (error instanceof Error ? error.message : 'Upgrade failed.')
		.replace(/https?:\/\/[^\s)"']+/g, '[URL]')
		.replace(/[a-f0-9]{64}/gi, '[key or digest]')
		.slice(0, 500);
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
	const t = upgradeTimings(raw, source);
	if (!t.source.texts || t.source.texts.some(s => s === null) || Object.values(t.translations).some(v => !v.texts || v.texts.some(s => s === null)))
		throw new Error('Missing embedded subtitle text; recover it from the original subtitles before upgrading the archive.');
	return t;
}

export async function runLibraryUpgrade(backend: UpgradeBackend, options: UpgradeOptions = {}, transport: typeof fetch = fetch) {
	const results: UpgradeResult[] = [];
	let cursor: string | undefined;
	const concurrency = options.concurrency ?? 2;
	if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('Concurrency must be between 1 and 16.');
	do {
		const page = await backend.inventory({ version: CURRENT_VERSION, ...(options.entry !== undefined && { entry: options.entry }), ...(cursor && { cursor }) });
		let index = 0;
		await Promise.all(Array.from({ length: Math.min(concurrency, page.entries.length) }, async () => {
			for (;;) {
				const entry = page.entries[index++]; if (!entry) break;
				if (entry.ready) { results.push({ no: entry.no, status: 'current' }); continue; }
				try {
					if (entry.blocked) throw new Error(entry.blocked);
					const args = { entryId: entry.id, version: CURRENT_VERSION };
					if (!options.apply) {
						await upgraded(await backend.inspect(args), transport);
						results.push({ no: entry.no, status: 'pending' }); continue;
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
			}
		}));
		cursor = page.cursor ?? undefined;
	} while (cursor);
	if (options.entry !== undefined && !results.length) throw new Error(`Entry ${options.entry} does not exist.`);
	results.sort((a, b) => a.no - b.no);
	const count = (status: UpgradeResult['status']) => results.filter(r => r.status === status).length;
	const current = count('current'), pending = count('pending'), migrated = count('upgraded'), blocked = count('blocked');
	return { version: CURRENT_VERSION, current, pending, upgraded: migrated, blocked,
		ok: blocked === 0 && (!options.requireCurrent || pending === 0), entries: results };
}
