/** Free, resumable maintenance: splits each learnsub into layers, resealed with its key. Nothing here pays for generation. */
import { seal, unseal, unsealLayer } from '../sealed';
import { assembleTimings, splitTimings, type SourceLayer, type TranslationLayer } from './layers';
import { CURRENT_VERSION, LAYERS_VERSION, upgradeTimings, validateTimings, type MigrationContext } from './versions';

export interface InventoryEntry {
	id: string; no: number; version: number; timingsKey?: string; sealed: boolean; ready: boolean; blocked?: string;
}
export interface UpgradeSource extends MigrationContext {
	sourceKey: string; sourceVersion: number; sourceUrl: string; sealed: boolean; key?: string;
}
/** Upload URLs by role: `source`, `translation-0`, `translation-1`, ... in file order. */
export interface PreparedLayers { uploads: { role: string; key: string; url: string }[] }
/** The layers viewers read, signed, with the retained key that opens them. */
export interface StoredLayers { key: string; sources: { source: string; translations: string[] }[] }
export interface LayerCommit {
	entryId: string; sourceKey: string; source: { object: string; cues: number; words: number };
	translations: { object: string; kind: TranslationLayer['kind']; language: string; cues: number; units: number }[];
}
export interface UpgradeBackend {
	inventory(args: { version: number; entry?: number; cursor?: string }): Promise<{ entries: InventoryEntry[]; cursor: string | null }>;
	inspect(args: { entryId: string; version: number }): Promise<UpgradeSource>;
	layers(args: { entryId: string; version: number }): Promise<StoredLayers>;
	prepare(args: { entryId: string; version: number; sourceKey: string; translations: number }): Promise<PreparedLayers>;
	commit(args: LayerCommit): Promise<unknown>;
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
async function read(url: string, transport: typeof fetch) {
	let response: Response;
	try { response = await transport(url, { signal: AbortSignal.timeout(60_000) }); } catch { throw new Error('Could not read archived learnsub.'); }
	if (!response.ok) throw new Error(`Could not read archived learnsub (${response.status}).`);
	const bytes = await response.arrayBuffer();
	if (bytes.byteLength > 64 * 1024 * 1024) throw new Error('Archived learnsub exceeds the 64 MiB migration limit.');
	return bytes;
}
async function upgraded(source: UpgradeSource, transport: typeof fetch) {
	const bytes = await read(source.sourceUrl, transport);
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
/** A value's JSON form with sorted keys: `-0` is `0` once stored, and key order isn't a difference. */
const canonical = (x: unknown) => JSON.stringify(x, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
	? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);
/** A learnsub's layers and their sealed objects, or a throw unless those very bytes assemble back to it. Writes nothing. */
async function layered(source: UpgradeSource, transport: typeof fetch) {
	// The client can't open an unsealed object, so a migration writes only sealed ones.
	if (!source.sealed || !source.key) throw new Error('Only a sealed learnsub with its retained key can become layers.');
	const t = await upgraded(source, transport), key = source.key;
	// No layer holds the track: viewers read the entry's.
	if (t.audioTrack !== undefined && t.audioTrack !== source.audioTrack) throw new Error(`The entry and its learnsub disagree on the audio track (file ${t.audioTrack}, entry ${source.audioTrack ?? 'none'}).`);
	if (t.subtitleOffsetSeconds) throw new Error('No layer can keep this learnsub\'s subtitle offset.');
	const split = splitTimings(t);
	const bodies = await Promise.all([split.source, ...split.translations].map(layer => seal(layer, key)));
	const [stored, ...translations] = await Promise.all(bodies.map(async body => unsealLayer(await body.arrayBuffer(), key)));
	const assembled = assembleTimings({ lang: (stored as SourceLayer).lang, audioTrack: t.audioTrack, subtitleOffsetSeconds: t.subtitleOffsetSeconds,
		source: stored as SourceLayer, translations: translations as TranslationLayer[] });
	if (canonical(assembled) !== canonical(t)) throw new Error('Assembled layers differ from the original learnsub.');
	return { split, bodies };
}
/** Opens the layers viewers read, as openLayers does (open-entry.ts): every source, with its current translations. */
async function openStored({ key, sources }: StoredLayers, transport: typeof fetch) {
	const open = async (url: string, format: string) => {
		const layer = await unsealLayer(await read(url, transport), key) as { format?: string } | null;
		if (layer === null) throw new Error('The retained key does not open this layer.');
		if (layer.format !== format) throw new Error('Not a learnsub layer.');
		return layer;
	};
	for (const { source, translations } of sources) {
		const s = await open(source, 'learnsub-source') as SourceLayer, ts: TranslationLayer[] = [];
		for (const url of translations) ts.push(await open(url, 'learnsub-translation') as TranslationLayer);
		if ([s, ...ts].some(l => !l.texts || l.texts.some(text => text === null))) throw new MissingText();
		validateTimings(assembleTimings({ lang: s.lang, source: s, translations: ts }));
	}
}
/** Every entry in the archive, or just `entry`, a page at a time and `concurrency` at once. */
async function eachEntry(backend: UpgradeBackend, concurrency: number, entry: number | undefined, visit: (entry: InventoryEntry) => Promise<void>) {
	let cursor: string | undefined;
	do {
		const page = await backend.inventory({ version: LAYERS_VERSION, ...(entry !== undefined && { entry }), ...(cursor && { cursor }) });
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

/** The entries that can't be opened with the retained key: from their layers if they have a source, as viewers read
 * them, otherwise from their sealed file. Opens every sealed one, whatever its version; writes nothing. */
export async function findUnopenable(backend: UpgradeBackend, transport: typeof fetch = fetch) {
	const found: Unopenable[] = [];
	await eachEntry(backend, 2, undefined, async entry => {
		if (!entry.sealed) { found.push({ no: entry.no, reason: 'unsealed' }); return; }
		if (entry.blocked) { found.push({ no: entry.no, reason: 'noKey' }); return; }
		const args = { entryId: entry.id, version: LAYERS_VERSION };
		try {
			if (entry.ready) await openStored(await backend.layers(args), transport);
			else await upgraded(await backend.inspect(args), transport);
		}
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
			const args = { entryId: entry.id, version: LAYERS_VERSION };
			const source = await backend.inspect(args), { split, bodies } = await layered(source, transport);
			if (!options.apply) { results.push({ no: entry.no, status: 'pending' }); return; }
			const { uploads } = await backend.prepare({ ...args, sourceKey: source.sourceKey, translations: split.translations.length });
			const objects: string[] = [];
			for (const [i, role] of ['source', ...split.translations.map((_, n) => `translation-${n}`)].entries()) {
				const target = uploads.find(u => u.role === role);
				if (!target) throw new Error('No upload was prepared for a layer.');
				let uploaded: Response;
				try { uploaded = await transport(target.url, { method: 'PUT', signal: AbortSignal.timeout(60_000), body: bodies[i], headers: { 'content-type': bodies[i].type } }); }
				catch { throw new Error('Could not upload a learnsub layer.'); }
				if (!uploaded.ok) throw new Error(`Could not upload a learnsub layer (${uploaded.status}).`);
				objects.push(target.key);
			}
			await backend.commit({ entryId: entry.id, sourceKey: source.sourceKey,
				source: { object: objects[0], cues: split.source.cues.length, words: split.source.words.length },
				translations: split.translations.map((t, i) => ({ object: objects[i + 1], kind: t.kind, language: t.language, cues: t.cues.length, units: t.units.length })) });
			results.push({ no: entry.no, status: 'upgraded' });
		} catch (error) { results.push({ no: entry.no, status: 'blocked', reason: safeError(error) }); }
	});
	if (options.entry !== undefined && !results.length) throw new Error(`Entry ${options.entry} does not exist.`);
	results.sort((a, b) => a.no - b.no);
	const count = (status: UpgradeResult['status']) => results.filter(r => r.status === status).length;
	const current = count('current'), pending = count('pending'), migrated = count('upgraded'), blocked = count('blocked');
	return { version: LAYERS_VERSION, current, pending, upgraded: migrated, blocked,
		ok: blocked === 0 && (!options.requireCurrent || pending === 0), entries: results };
}

/** A release's pass over the archive: the preview, refusing what can't be opened, then the upgrade. A bad layer can't be
 * migrated again, so a pass that wrote any opens the archive again, before the site that reads them goes live. */
export async function migrateForRelease(backend: UpgradeBackend, apply: boolean, log: (line: string) => void = console.log, transport: typeof fetch = fetch) {
	if (!apply) {
		const unopenable = await findUnopenable(backend, transport);
		if (unopenable.length) throw new Error(`Entries that can't be opened: ${unopenable.length}; release blocked. See npm run library:retire.`);
	}
	const report = await runLibraryUpgrade(backend, { apply, requireCurrent: apply }, transport);
	log(JSON.stringify(report, null, 2));
	if (!report.ok) throw new Error('Library upgrade incomplete; release blocked. Recover the reported entries and rerun.');
	if (report.upgraded) {
		const unopenable = await findUnopenable(backend, transport);
		if (unopenable.length) throw new Error(`Entries that can't be opened after upgrading: ${unopenable.length}; release blocked.`);
	}
}
