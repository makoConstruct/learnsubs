import type { ConvexClient } from 'convex/browser';
import { api } from '../../../convex/_generated/api';
import type { Doc, Id } from '../../../convex/_generated/dataModel';
import { fileKey } from '../fingerprint';
import { t } from '../i18n/index.svelte';
import { keyId, unwrapKey } from '../media/key-envelope';
import { note, record } from '../report/log';
import { unsealLayer } from '../sealed';
import { assembleTimings, type SourceLayer, type TranslationLayer } from './layers';
import { forgetSource, ranked, sourceOffset, type Version } from './source-choice';
import { LAYERS_VERSION, validateTimings, type Timings } from './versions';

const unavailable = () => new Error(t('watch.error.noTimings'));

/** The key opens no layer: this file is another copy, so it would fail on every source. */
export class AnotherCopyError extends Error {
	constructor() { super(t('compat.otherCopy')); }
}

/** A failure here is usually passing (an outage, an expired URL), not a missing learnsub. Reports get why, never the signed URL. */
async function fetchLayer(url: string): Promise<ArrayBuffer> {
	try {
		const response = await fetch(url);
		if (response.ok) return await response.arrayBuffer();
		record('note', `layer fetch: HTTP ${response.status}`);
	} catch (err) { note('layer fetch', err); }
	throw new Error(t('error.common.retry'));
}

/** A source's layers as one learnsub, with a key already in hand: the given source, or the entry's first. With the
 * offset of the member opening it, the timings say what to apply to that source; without one (a job's whose file has no
 * row now) they say nothing. Each translation says what it is from inside its object: one published since `layers` was asked
 * would shift a list's places. A learnsub that doesn't carry all its text isn't available, as nothing else can supply it,
 * and nor is one with a layer of any format but the current one. */
export async function openLayers(client: ConvexClient, entry: Pick<Doc<'entries'>, '_id' | 'audioTrack'>, key: string,
	sourceId?: Id<'sources'>, memberOffset?: number): Promise<{ timings: Timings; sourceId: Id<'sources'> }> {
	const { sources } = await client.query(api.entries.layers, { entryId: entry._id });
	const row = sourceId ? sources.find((s) => s._id === sourceId) : sources[0];
	if (!row) throw unavailable();
	const id = row._id;
	// Asked for once, not subscribed to: the signed URLs change on every query run.
	const urls = await client.query(api.entries.layerUrls, { sourceId: id });
	if (!urls) throw unavailable();
	const [source, ...translations] = await Promise.all([urls.source, ...urls.translations].map(async (url) => unsealLayer(await fetchLayer(url), key)));
	if (source === null || translations.includes(null)) throw new AnotherCopyError();
	// Only the current format is read: a layer of any other isn't a learnsub here (one current format, DESIGN.md).
	if ([source, ...translations].some((layer) => (layer as { version?: unknown } | undefined)?.version !== LAYERS_VERSION)) throw unavailable();
	const timings = assembleTimings({ lang: (source as SourceLayer).lang, audioTrack: entry.audioTrack,
		...(memberOffset !== undefined && { subtitleOffsetSeconds: sourceOffset(memberOffset, row.anchorOffsetSeconds) }),
		source: source as SourceLayer, translations: translations as TranslationLayer[] });
	if (![timings.source, ...timings.translations].every((track) => track.texts?.every((text) => text !== null))) throw unavailable();
	validateTimings(timings);
	return { timings, sourceId: id };
}

/** An archive entry's learnsub, opened with the viewer's file; the key that opened it (a gloss added to it is sealed with
 * the same one); and the source shown. */
export type OpenedEntry = { timings: Timings; matchedAudioTrack?: number; fileMatch: 'exact' | 'compatible' | null; key: string; sourceId: Id<'sources'> };

/** What a file holds for a family: the family key (its own, or a compatible copy's unwrapped with it) and its offset. */
export async function familyAccess(client: ConvexClient, entryId: Id<'entries'>, file: File, fp: string) {
	const own = await fileKey(file);
	const access = await client.query(api.compatibility.fileAccess, { entryId, fp, keyId: await keyId(own) });
	return { key: access?.wrappedKey ? await unwrapKey(access.wrappedKey, own, `file:${entryId}:${fp}`) : own, offset: access?.subtitleOffsetSeconds ?? 0, access };
}

/** Opens an entry's learnsub as /watch does: with the file's own key, or a compatible copy's key unwrapped with it
 * (compatibility.fileAccess), which also gives that copy's audio track and subtitle offset. */
export async function openEntry(client: ConvexClient, entry: Pick<Doc<'entries'>, '_id' | 'audioTrack'>,
	file: File, fp: string, sourceId?: Id<'sources'>): Promise<OpenedEntry> {
	const { key, offset, access } = await familyAccess(client, entry._id, file, fp);
	const opened = await openLayers(client, entry, key, sourceId, offset);
	return {
		timings: { ...opened.timings, ...(access?.audioTrack !== undefined && { audioTrack: access.audioTrack }) },
		matchedAudioTrack: access?.audioTrack, fileMatch: access?.status ?? null, key, sourceId: opened.sourceId
	};
}

/** Opens a sample's learnsub (samples.ts) with the family key it is published with: its film is ours, the file the
 * entry was made from, so on that file's timeline. No file is needed. */
export async function openSample(client: ConvexClient, entry: Pick<Doc<'entries'>, '_id' | 'audioTrack'>, key: string,
	sourceId?: Id<'sources'>): Promise<OpenedEntry> {
	const opened = await openLayers(client, entry, key, sourceId, 0);
	return { timings: opened.timings, fileMatch: null, key, sourceId: opened.sourceId };
}

/** Opens a version of the family for this viewer: `first`, or the first in the order of preference. A `first` that won't
 * open gives way, once, to the first in the order, and is forgotten if that opens. A key that fits nothing is said at
 * once: no source would open. */
export async function openForViewer(client: ConvexClient, entry: Pick<Doc<'entries'>, '_id' | 'audioTrack'>, file: File, fp: string, viewer: string,
	sources: readonly Version[], first?: Id<'sources'>): Promise<OpenedEntry> {
	if (!sources.length) return openEntry(client, entry, file, fp);
	const best = ranked(sources, viewer)[0]._id as Id<'sources'>;
	try {
		return await openEntry(client, entry, file, fp, first ?? best);
	} catch (err) {
		if (err instanceof AnotherCopyError || !first || first === best) throw err;
	}
	const opened = await openEntry(client, entry, file, fp, best);
	forgetSource(entry._id);
	return opened;
}
