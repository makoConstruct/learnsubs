import type { ConvexClient } from 'convex/browser';
import { api } from '../../../convex/_generated/api';
import type { Doc } from '../../../convex/_generated/dataModel';
import { fileKey } from '../fingerprint';
import { t } from '../i18n/index.svelte';
import { keyId, unwrapKey } from '../media/key-envelope';
import { loadLearnsub } from '../sealed';
import { CURRENT_VERSION, type Timings } from './versions';

/** An archive entry's learnsub, opened with the viewer's file, and the key that opened it (a gloss added to it is
 * sealed with the same one). */
export type OpenedEntry = { timings: Timings; matchedAudioTrack?: number; fileMatch: 'exact' | 'compatible' | null; key: string | null };

/** Opens an entry's learnsub as /watch does: a sealed entry with the file's own key, or a compatible copy's key
 * unwrapped with it (compatibility.fileAccess), which also gives that copy's audio track and subtitle offset. */
export async function openEntry(client: ConvexClient, entry: Pick<Doc<'entries'>, '_id' | 'sealed' | 'generated' | 'audioTrack'>,
	file: File | null, fp: string | null): Promise<OpenedEntry> {
	let key = entry.sealed ? await fileKey(file!) : null;
	const access = fp ? await client.query(api.compatibility.fileAccess, { entryId: entry._id, fp, ...(key && { keyId: await keyId(key) }) }) : null;
	if (access?.wrappedKey && key) key = await unwrapKey(access.wrappedKey, key, `file:${entry._id}:${fp}`);
	// Asked for once, not subscribed to: the signed URL changes on every query run.
	const url = await client.query(api.entries.timingsUrl, { id: entry._id, version: CURRENT_VERSION })
		?? await client.query(api.entries.timingsUrl, { id: entry._id, version: 1 });
	if (!url) throw new Error(t('watch.error.noTimings'));
	const loaded = await loadLearnsub(url, key, { generated: entry.generated, audioTrack: entry.audioTrack });
	return {
		timings: { ...loaded, ...(access?.audioTrack !== undefined && { audioTrack: access.audioTrack }), subtitleOffsetSeconds: access?.subtitleOffsetSeconds ?? 0 },
		matchedAudioTrack: access?.audioTrack, fileMatch: access?.status ?? null, key
	};
}
