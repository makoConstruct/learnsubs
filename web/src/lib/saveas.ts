import { REFERENCE_RULES } from './media/compatibility';

/** Saving outputs next to the visitor's video. Browsers never tell a page where a file lives, but Chromium's
 * File System Access API hands out a handle that a save dialog can be opened beside (`startIn`). Elsewhere the
 * save falls back to a download named after the video, which players like mpv and VLC pick up once it's moved
 * next to it. */

type PickerType = { description?: string; accept: Record<string, string[]> };
declare global {
	interface Window {
		showOpenFilePicker?: (o?: { types?: PickerType[]; multiple?: boolean; id?: string }) => Promise<FileSystemFileHandle[]>;
		showSaveFilePicker?: (o?: { suggestedName?: string; startIn?: FileSystemHandle; id?: string }) => Promise<FileSystemFileHandle>;
		showDirectoryPicker?: (o?: { mode?: 'read' | 'readwrite'; startIn?: FileSystemHandle; id?: string }) => Promise<FileSystemDirectoryHandle>;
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

// The last video's handle, kept in IndexedDB so /watch, or a cowatch film's source after a reload, can open it again.
// Handles are structured-cloneable; anything failing here just means the save dialog opens somewhere else.
let db: Promise<IDBDatabase> | null = null; // one connection for the page, opened again if the browser closes it
const connect = () => (db ??= new Promise<IDBDatabase>((resolve, reject) => {
	const open = indexedDB.open('learnsubs', 1);
	open.onupgradeneeded = () => open.result.createObjectStore('kv');
	open.onerror = () => { db = null; reject(open.error); };
	open.onsuccess = () => {
		const d = open.result;
		d.onversionchange = () => { d.close(); db = null; };
		d.onclose = () => { db = null; };
		resolve(d);
	};
}));
/** `f`'s request in one transaction, resolved once that's committed. */
const idb = <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest | void) =>
	connect().then((d) => new Promise<T>((resolve, reject) => {
		const t = d.transaction('kv', mode), r = f(t.objectStore('kv'));
		t.oncomplete = () => resolve(r?.result as T);
		t.onerror = t.onabort = () => reject(t.error);
	}));

// Keys, films and jobs' videos are kept for the last few (by when each was last kept) and not past an age; `used` has when each was
// kept. Ones kept before there was `used` stay until forgetData, as do the `subs:` keys of subtitles once kept here.
const KEEP: Record<string, { n: number; days: number }> = { 'key:': { n: 200, days: 365 }, 'film:': { n: 20, days: 30 }, 'video:': { n: 50, days: 365 } };
const remember = (key: string, value: unknown) => idb('readwrite', (s) => {
	s.put(value, key);
	const prefix = Object.keys(KEEP).find((p) => key.startsWith(p))!, { n, days } = KEEP[prefix];
	const got = s.get('used');
	got.onsuccess = () => {
		const used: Record<string, number> = got.result ?? {}, now = Date.now();
		used[key] = now;
		Object.entries(used).filter(([k]) => k.startsWith(prefix)).sort((a, b) => b[1] - a[1]).forEach(([k, at], i) => {
			if (i >= n || now - at > days * 86_400_000) { s.delete(k); delete used[k]; }
		});
		s.put(used, 'used');
	};
}).catch(() => {});

/** The server has refused this file's audio as an entry's reference, as nothing could match it: under the same rules, no
 * need to read it again. */
const refusedKey = (entryId: string, fp: string) => `no-reference:${REFERENCE_RULES}:${entryId}:${fp}`;
export function referenceRefused(entryId: string, fp: string): boolean {
	try { return localStorage.getItem(refusedKey(entryId, fp)) !== null; } catch { return false; /* private window */ }
}
export function rememberReferenceRefused(entryId: string, fp: string) {
	try { localStorage.setItem(refusedKey(entryId, fp), '1'); } catch { /* private window */ }
}

/** Forget what this browser kept for learnsubs and cowatching: videos' handles, keys and subtitles, films put on,
 * sessions joined and their cached pieces, and subtitle choices. Settings (languages, readings, name) stay. */
export async function forgetData() {
	await idb('readwrite', (s) => s.clear()).catch(() => {});
	try {
		for (const k of Object.keys(localStorage)) if (k === 'cowatch-peers' || k.startsWith('plain-subs:') || k.startsWith('no-reference:')) localStorage.removeItem(k);
	} catch { /* private window */ }
	try {
		const root = await navigator.storage.getDirectory();
		for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys())
			if (name.startsWith('cowatch-')) // a film open in a tab holds its lock (cowatch/pieces.ts): kept
				await navigator.locks.request(name, { ifAvailable: true }, (lock) => lock && root.removeEntry(name, { recursive: true })).catch(() => {});
	} catch { /* no origin private file system */ }
}
export const rememberVideo = (h: FileSystemFileHandle | null) =>
	idb('readwrite', (s) => (h ? s.put(h, 'video') : s.delete('video'))).catch(() => {});
/** The last video's handle. */
export const recallVideo = () =>
	idb<FileSystemFileHandle | undefined>('readonly', (s) => s.get('video')).then((h) => h ?? null, () => null);

/** The file behind a remembered handle, or null while the browser wants the visitor's say-so. With `ask` (only
 * from a click) it asks for it. */
export async function openVideo(h: FileSystemFileHandle, ask = false): Promise<File | null> {
	const mode = { mode: 'read' as const };
	let p = (await h.queryPermission?.(mode)) ?? 'granted';
	if (p !== 'granted' && ask) p = (await h.requestPermission?.(mode)) ?? 'denied';
	return p === 'granted' ? h.getFile() : null;
}

/** The key of a video a job was started from (fingerprint.ts `fileKey`), so its job page can open the sealed learnsub
 * without reading the video again. */
export const rememberKey = (fp: string, key: string) => remember(`key:${fp}`, key);
export const recallKey = (fp: string) => idb<string | undefined>('readonly', (s) => s.get(`key:${fp}`)).then((k) => k ?? null, () => null);

/** The handle of the video a job was started from, where the browser gave one: its job page saves beside it, names the
 * learnsub after it and reads the key from it again. */
export const rememberJobVideo = async (jobId: string, h: FileSystemFileHandle | null) => { if (h) await remember(`video:job:${jobId}`, h); };
export const recallJobVideo = (jobId: string) =>
	idb<FileSystemFileHandle | undefined>('readonly', (s) => s.get(`video:job:${jobId}`)).then((h) => h ?? null, () => null);

/** What a cowatching film was put on with (its learnsub and its file's name, as JSON), by film id, so whoever put it on
 * can carry on sending it after a reload. The name stays here: peers never get it. */
export const rememberFilm = (id: string, meta: string) => remember(`film:${id}`, meta);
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

/** Save several subtitle files at once: in Chromium into a folder chosen once (opened at the video's, when there's a handle
 * for it), elsewhere as one download each. `files` is made once the folder is chosen.
 * Must be called from a click, like saveAs. */
export async function saveAll(files: () => { name: string; text: string }[], video: FileSystemFileHandle | null) {
	const blob = (text: string) => new Blob([text], { type: 'text/x-ssa' });
	if (window.showDirectoryPicker) {
		let dir: FileSystemDirectoryHandle;
		try {
			dir = await window.showDirectoryPicker({ mode: 'readwrite', ...(video && { startIn: video }) });
		} catch (e) {
			if ((e as Error).name === 'AbortError') return; // cancelled
			throw e;
		}
		for (const f of files()) {
			const w = await (await dir.getFileHandle(f.name, { create: true })).createWritable();
			await w.write(blob(f.text));
			await w.close();
		}
		return;
	}
	for (const f of files()) {
		const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob(f.text)), download: f.name });
		document.body.append(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
		await new Promise((r) => setTimeout(r, 250)); // some browsers drop downloads started together
	}
}

/** Picker types for the video drop zones. */
export const VIDEO_TYPES: PickerType[] = [{ description: 'Video', accept: { 'video/*': ['.mkv', '.mp4', '.webm', '.m4v', '.mov'] } }];
