/** Opening the archive as viewers do, to find what can't be: a release's check, and what `library:retire` lists. */
import { BudgetRefusal } from '../../../scripts/admin-budget';
import { unsealLayer } from '../sealed';
import { assembleTimings, type SourceLayer, type TranslationLayer } from './layers';
import { LAYERS_VERSION, validateTimings } from './versions';

export interface InventoryEntry { id: string; no: number; layers: boolean; retainedKey: boolean }
/** The layers viewers read, signed, with the retained key that opens them. */
export interface StoredLayers { key: string; sources: { source: string; translations: string[] }[] }
export interface ArchiveBackend {
	inventory(args: { cursor?: string }): Promise<{ entries: InventoryEntry[]; cursor: string | null }>;
	layers(args: { entryId: string }): Promise<StoredLayers>;
}
/** `oldFormat`: a layer the key opens, of any format but the current one. The entry is whole, and is never retired. */
export interface Unopenable { no: number; reason: 'noLayers' | 'noKey' | 'noText' | 'unreadable' | 'oldFormat' }

// Do not let signed URLs, keys, response bodies or transport errors reach CI logs.
export function safeError(error: unknown): string {
	return (error instanceof Error ? error.message : 'Failed.')
		.replace(/https?:\/\/[^\s)"']+/g, '[URL]')
		.replace(/[a-f0-9]{64}/gi, '[key or digest]')
		.slice(0, 500);
}
class MissingText extends Error {}
class OldFormat extends Error {}
async function read(url: string, transport: typeof fetch) {
	let response: Response;
	try { response = await transport(url, { signal: AbortSignal.timeout(60_000) }); } catch { throw new Error('Could not read archived learnsub.'); }
	if (!response.ok) throw new Error(`Could not read archived learnsub (${response.status}).`);
	const bytes = await response.arrayBuffer();
	if (bytes.byteLength > 64 * 1024 * 1024) throw new Error('Archived learnsub exceeds the 64 MiB limit.');
	return bytes;
}
/** Opens the layers viewers read, as openLayers does (open-entry.ts): every source, with its current translations, each
 * in the current format and no other. That is what tells a release no layer viewers read is left in an older one. */
async function openStored({ key, sources }: StoredLayers, transport: typeof fetch) {
	const open = async (url: string, format: string) => {
		const layer = await unsealLayer(await read(url, transport), key) as { format?: string; version?: unknown } | null;
		if (layer === null) throw new Error('The retained key does not open this layer.');
		if (layer.format !== format) throw new Error('Not a learnsub layer.');
		if (layer.version !== LAYERS_VERSION) throw new OldFormat();
		return layer;
	};
	for (const { source, translations } of sources) {
		const s = await open(source, 'learnsub-source') as SourceLayer, ts: TranslationLayer[] = [];
		for (const url of translations) ts.push(await open(url, 'learnsub-translation') as TranslationLayer);
		if ([s, ...ts].some(l => !l.texts || l.texts.some(text => text === null))) throw new MissingText();
		validateTimings(assembleTimings({ lang: s.lang, source: s, translations: ts }));
	}
}

/** The entries that can't be opened with the retained key, as viewers read them. Every page of the archive, two at once;
 * writes nothing. A call the admin budget refused (BudgetRefusal) says nothing about its entry, so it ends the check. */
export async function findUnopenable(backend: ArchiveBackend, transport: typeof fetch = fetch) {
	const found: Unopenable[] = [];
	let cursor: string | undefined;
	do {
		const page = await backend.inventory(cursor ? { cursor } : {});
		let index = 0;
		await Promise.all(Array.from({ length: Math.min(2, page.entries.length) }, async () => {
			for (;;) {
				const entry = page.entries[index++]; if (!entry) break;
				if (!entry.layers) { found.push({ no: entry.no, reason: 'noLayers' }); continue; }
				if (!entry.retainedKey) { found.push({ no: entry.no, reason: 'noKey' }); continue; }
				try { await openStored(await backend.layers({ entryId: entry.id }), transport); }
				catch (error) {
					// The other reader stops at its next entry.
					if (error instanceof BudgetRefusal) { index = page.entries.length; throw error; }
					found.push({ no: entry.no, reason: error instanceof MissingText ? 'noText' : error instanceof OldFormat ? 'oldFormat' : 'unreadable' });
				}
			}
		}));
		cursor = page.cursor ?? undefined;
	} while (cursor);
	return found.sort((a, b) => a.no - b.no);
}

/** A release's check, before a site goes live on an archive it can't open. */
export async function requireOpenable(backend: ArchiveBackend, transport: typeof fetch = fetch) {
	const unopenable = await findUnopenable(backend, transport);
	if (unopenable.length) throw new Error(`Entries that can't be opened: ${unopenable.length}; release blocked. See npm run library:retire.`);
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
 * entries are only reported, as are `oldFormat` ones, which have lost nothing; and anything off the fresh list has
 * changed since the operator read it. */
export function retirable(list: Unopenable[], named: number[]): { numbers: number[] } | { refused: string } {
	for (const no of named) {
		const reason = list.find(e => e.no === no)?.reason;
		if (!reason) return { refused: `Entry ${no} is not on the list; nothing retired.` };
		if (reason === 'unreadable') return { refused: `Entry ${no} is unreadable and can't be retired here; nothing retired.` };
		if (reason === 'oldFormat') return { refused: `Entry ${no} is whole, in another format; nothing retired.` };
	}
	return { numbers: named };
}
