import type { ConvexClient } from 'convex/browser';
import { api } from '../../../convex/_generated/api';
import type { Doc, Id } from '../../../convex/_generated/dataModel';
import { fileKey } from '../fingerprint';
import { t } from '../i18n/index.svelte';
import { keyId, unwrapKey } from '../media/key-envelope';
import { note, record } from '../report/log';
import { unsealLayer } from '../sealed';
import { assembleTimings, type SourceLayer, type TranslationLayer } from './layers';
import { defaultSource, rememberedSource, sourceOffset } from './source-choice';
import { validateTimings, type Timings } from './versions';

const unavailable = () => new Error(t('watch.error.noTimings'));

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
 * offset of the member opening it, the timings say what to apply to that source; without one (a job on its own file)
 * they say nothing. Each translation says what it is from inside its object: one published since `layers` was asked
 * would shift a list's places. A learnsub that doesn't carry all its text isn't available, as nothing else can supply it. */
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
	if (source === null || translations.includes(null)) throw new Error('it was made from another copy of this film');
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

/** Opens an entry's learnsub as /watch does: with the file's own key, or a compatible copy's key unwrapped with it
 * (compatibility.fileAccess), which also gives that copy's audio track and subtitle offset. */
export async function openEntry(client: ConvexClient, entry: Pick<Doc<'entries'>, '_id' | 'audioTrack'>,
	file: File, fp: string, sourceId?: Id<'sources'>): Promise<OpenedEntry> {
	let key = await fileKey(file);
	const access = await client.query(api.compatibility.fileAccess, { entryId: entry._id, fp, keyId: await keyId(key) });
	if (access?.wrappedKey) key = await unwrapKey(access.wrappedKey, key, `file:${entry._id}:${fp}`);
	const opened = await openLayers(client, entry, key, sourceId, access?.subtitleOffsetSeconds ?? 0);
	return {
		timings: { ...opened.timings, ...(access?.audioTrack !== undefined && { audioTrack: access.audioTrack }) },
		matchedAudioTrack: access?.audioTrack, fileMatch: access?.status ?? null, key, sourceId: opened.sourceId
	};
}

/** A family's sources, and the one this viewer opens on (none if it has none). */
export async function viewerSources(client: ConvexClient, entry: Pick<Doc<'entries'>, '_id'>, viewer: string) {
	const { sources } = await client.query(api.entries.layers, { entryId: entry._id });
	return { sources, sourceId: sources.length ? defaultSource(sources, viewer, rememberedSource(entry._id)) as Id<'sources'> : undefined };
}
