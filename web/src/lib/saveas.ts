/** Saving outputs next to the visitor's video. Browsers never tell a page where a file lives, but Chromium's
 * File System Access API hands out a handle that a save dialog can be opened beside (`startIn`). Elsewhere the
 * save falls back to a download named after the video, which players like mpv and VLC pick up once it's moved
 * next to it. */
import type { SubCue } from './subs/parse';

type PickerType = { description?: string; accept: Record<string, string[]> };
declare global {
	interface Window {
		showOpenFilePicker?: (o?: { types?: PickerType[]; multiple?: boolean; id?: string }) => Promise<FileSystemFileHandle[]>;
		showSaveFilePicker?: (o?: { suggestedName?: string; startIn?: FileSystemHandle; id?: string }) => Promise<FileSystemFileHandle>;
	}
	interface DataTransferItem {
		getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
	}
	interface FileSystemHandle {
		queryPermission?: (o?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
		requestPermission?: (o?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
	}
}
export type { PickerType };

export const canPick = () => typeof window !== 'undefined' && !!window.showOpenFilePicker;

/** "Some Film (2023) - 1080p.mkv" → "Some Film (2023) - 1080p" */
export const baseName = (fileName: string) => fileName.replace(/\.[^.]+$/, '');

// The last video's handle, kept in IndexedDB so a job page reloaded later can still save beside it.
// Handles are structured-cloneable; anything failing here just means the save dialog opens somewhere else.
const idb = <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest) =>
	new Promise<T>((resolve, reject) => {
		const open = indexedDB.open('learnsubs', 1);
		open.onupgradeneeded = () => open.result.createObjectStore('kv');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const r = f(open.result.transaction('kv', mode).objectStore('kv'));
			r.onsuccess = () => resolve(r.result as T);
			r.onerror = () => reject(r.error);
		};
	});
export const rememberVideo = (h: FileSystemFileHandle | null) =>
	idb('readwrite', (s) => (h ? s.put(h, 'video') : s.delete('video'))).catch(() => {});
/** The last video's handle, if it was `fileName` (any name when that's left out). */
export const recallVideo = (fileName?: string) =>
	idb<FileSystemFileHandle | undefined>('readonly', (s) => s.get('video'))
		.then((h) => (h && (fileName === undefined || h.name === fileName) ? h : null))
		.catch(() => null);

/** The file behind a remembered handle, or null while the browser wants the visitor's say-so. With `ask` (only
 * from a click) it asks for it. */
export async function openVideo(h: FileSystemFileHandle, ask = false): Promise<File | null> {
	const mode = { mode: 'read' as const };
	let p = (await h.queryPermission?.(mode)) ?? 'granted';
	if (p !== 'granted' && ask) p = (await h.requestPermission?.(mode)) ?? 'denied';
	return p === 'granted' ? h.getFile() : null;
}

/** The subtitle text a learnsub was made from, kept by video fingerprint so the player can find it again after
 * the visitor has closed the tab. Pass plain objects: a $state proxy can't be stored. */
export type KeptSubs = { name: string; cues: SubCue[] }[];
export const rememberSubs = (fp: string, subs: KeptSubs) => idb('readwrite', (s) => s.put(subs, `subs:${fp}`)).catch(() => {});
export const recallSubs = (fp: string) => idb<KeptSubs | undefined>('readonly', (s) => s.get(`subs:${fp}`)).then((s) => s ?? null, () => null);

/** The key of a video a job was started from (fingerprint.ts `fileKey`), so its job page can open the sealed learnsub
 * without reading the video again. */
export const rememberKey = (fp: string, key: string) => idb('readwrite', (s) => s.put(key, `key:${fp}`)).catch(() => {});
export const recallKey = (fp: string) => idb<string | undefined>('readonly', (s) => s.get(`key:${fp}`)).then((k) => k ?? null, () => null);

/** What a cowatching film was put on with (its learnsub, as JSON), by film id, so whoever put it on can carry on
 * sending it after a reload. */
export const rememberFilm = (id: string, meta: string) => idb('readwrite', (s) => s.put(meta, `film:${id}`)).catch(() => {});
export const recallFilm = (id: string) => idb<string | undefined>('readonly', (s) => s.get(`film:${id}`)).then((m) => m ?? null, () => null);

/** Save `url` as `name`, with the dialog opened in the video's folder when there's a handle for it.
 * Must be called from a click: the dialog needs the user's gesture, so it opens before the fetch. */
export async function saveAs(url: string, name: string, video: FileSystemFileHandle | null) {
	if (window.showSaveFilePicker) {
		let out: FileSystemFileHandle;
		try {
			out = await window.showSaveFilePicker({ suggestedName: name, ...(video && { startIn: video }) });
		} catch (e) {
			if ((e as Error).name === 'AbortError') return; // cancelled
			throw e;
		}
		const w = await out.createWritable();
		await (await fetch(url)).body!.pipeTo(w);
		return;
	}
	// The download attribute is ignored on cross-origin links, so go through a blob URL to keep the name.
	const blob = await (await fetch(url)).blob();
	const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
	document.body.append(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Picker types for the video drop zones. */
export const VIDEO_TYPES: PickerType[] = [{ description: 'Video', accept: { 'video/*': ['.mkv', '.mp4', '.webm', '.m4v', '.mov', '.avi'] } }];
