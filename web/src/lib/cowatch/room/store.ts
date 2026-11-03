// What this browser keeps of a session: its keys and saved room state. Failing to save costs only the history, and a key
// that lasts as long as the page: nothing thrown by IndexedDB or locks leaves here.
import { newKeys, Packer, type Key, type Rec } from './wire';

export const KEEP_SESSIONS = 50, KEEP_ROWS = 8, WAIT_MS = 2000;

/** One key per tab that was in the session at once, the latest used first. `at` orders sessions by last use. Stored as is:
 * IndexedDB keeps a non-extractable CryptoKey, and a record's signature and fields as they were signed. */
export type Row = { at: number; keys: { tab: string; pair: CryptoKeyPair; key: Key }[]; records: Rec[] };
/** `change` is one transaction. `tokens` is oldest first. */
export type Rows = {
	get(token: string): Promise<Row | undefined>;
	change(token: string, f: (row: Row | undefined) => Row): Promise<void>;
	tokens(): Promise<string[]>;
	drop(tokens: string[]): Promise<void>;
};

const ROWS = 'sessions';
let db: Promise<IDBDatabase> | null = null; // as saveas.ts
const connect = () => (db ??= new Promise<IDBDatabase>((resolve, reject) => {
	const open = indexedDB.open('learnsubs-cowatch', 1);
	open.onupgradeneeded = () => open.result.createObjectStore(ROWS).createIndex('at', 'at');
	open.onerror = () => { db = null; reject(open.error); };
	open.onblocked = () => { db = null; reject(new Error('blocked')); };
	open.onsuccess = () => {
		const d = open.result;
		d.onversionchange = () => { d.close(); db = null; };
		d.onclose = () => { db = null; };
		resolve(d);
	};
}));
/** `f`'s request in one transaction, resolved once that's committed. */
const idb = <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore, t: IDBTransaction) => IDBRequest | void) =>
	connect().then((d) => new Promise<T>((resolve, reject) => {
		const t = d.transaction(ROWS, mode), r = f(t.objectStore(ROWS), t);
		t.oncomplete = () => resolve(r?.result as T);
		t.onerror = t.onabort = () => reject(t.error);
	}));
let rows: Rows = {
	get: (token) => idb('readonly', (s) => s.get(token)),
	change: (token, f) => idb('readwrite', (s, t) => {
		const r = s.get(token);
		r.onsuccess = () => {
			try { s.put(f(r.result), token); }
			catch { t.abort(); } // can't be stored: a browser that won't clone a CryptoKey
		};
	}),
	tokens: () => idb('readonly', (s) => s.index('at').getAllKeys()),
	drop: (tokens) => idb('readwrite', (s) => { for (const token of tokens) s.delete(token); })
};
/** Instead of IndexedDB, which tests don't have. */
export const useRows = (r: Rows) => { rows = r; };

/** What `p` gives, or nothing if it fails or takes past WAIT_MS: storage that never answers mustn't hold up the join. */
const bounded = <T>(p: Promise<T>) => new Promise<T | undefined>((resolve) => {
	const timer = setTimeout(() => resolve(undefined), WAIT_MS);
	const done = (v?: T) => { clearTimeout(timer); resolve(v); };
	p.then(done, () => done());
});

let last = 0;
/** A sequence number: above the last and at least Date.now(), so a reload or lost storage can't reuse one. */
export function nextSeq() { return (last = Math.max(last + 1, Date.now())); }

/** Changes a session's row, using it as the latest, and forgets the sessions past the last KEEP_SESSIONS. */
const write = (token: string, f: (row: Row) => Partial<Row>) => bounded((async () => {
	const at = nextSeq();
	await rows.change(token, (row = { at, keys: [], records: [] }) => ({ ...row, ...f(row), at }));
	const old = (await rows.tokens()).slice(0, -KEEP_SESSIONS);
	if (old.length) await rows.drop(old);
})());

const lockName = (token: string, key: Key) => `cowatch-key:${token}:${key}`;
/** The locks held in this browser; null if that can't be known. */
async function heldLocks() {
	try { return new Set((await navigator.locks.query()).held?.map((l) => l.name)); }
	catch { return null; }
}

async function findKeys(token: string, tab: string) {
	const keys = (await bounded(rows.get(token)))?.keys ?? [], held = await heldLocks();
	// Only with locks to say so is a key known to be free: two tabs on one key would be one person twice.
	const found = keys.find((k) => k.tab === tab) ?? (held ? keys.find((k) => !held.has(lockName(token, k.key))) : undefined);
	const { pair, key } = found ?? await newKeys();
	await write(token, (row) => ({ keys: [{ tab, pair, key }, ...row.keys.filter((k) => k.key !== key)].slice(0, KEEP_ROWS) }));
	return { pair, key };
}

const inMemory = new Map<string, Promise<{ pair: CryptoKeyPair; key: Key }>>(); // without IndexedDB, all there is
/** The key this browser holds for a session, made if new. Memory-only without IndexedDB. `tab` names this tab's key, if
 * it has one; otherwise it takes the first no tab holds with `holdTab`. If `holdTab` then says no, another tab got there
 * first, or this one's name was copied with the tab: ask again under a new name. */
export function keysFor(token: string, tab: string) {
	const id = `${token}\0${tab}`;
	let keys = inMemory.get(id);
	if (!keys) inMemory.set(id, keys = findKeys(token, tab));
	return keys;
}

export async function saveState(token: string, records: Rec[]) { await write(token, () => ({ records })); }
/** What's saved, or null if that can't be told: a read that fails or takes past WAIT_MS. Saving then could overwrite it. */
export async function loadState(token: string): Promise<Rec[] | null> {
	const read = await bounded(rows.get(token).then((row) => ({ row })));
	return read ? read.row?.records ?? [] : null;
}

const stashName = (token: string) => `cowatch-state:${token}`;
/** On pagehide, where an IndexedDB transaction wouldn't finish: what has come since the last save would be lost to a
 * reload with no neighbour to bring it back. sessionStorage writes at once, and this tab keeps it. Lost if it can't. */
export function stashState(token: string, records: Rec[]) {
	const packed = records.flatMap((r) => {
		try { return [btoa(String.fromCharCode(...new Packer().pack(r)))]; } catch { return []; }
	});
	try { sessionStorage.setItem(stashName(token), JSON.stringify(packed)); } catch { /* full, or no storage */ }
}
/** What this tab's last page stashed, once. Its signatures aren't checked. */
export function takeStash(token: string): Rec[] {
	try {
		const packed: unknown = JSON.parse(sessionStorage.getItem(stashName(token)) ?? '[]');
		sessionStorage.removeItem(stashName(token));
		return (Array.isArray(packed) ? packed : []).flatMap((s) => {
			const r = typeof s === 'string' ? new Packer().unpack(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer) : null;
			return r && 'body' in r ? [r] : [];
		});
	}
	catch { return []; }
}

/** Whether no tab of this browser holds `key`'s lock, once one holding it has had up to `wait` ms to let go; true if that
 * can't be known. */
export async function keyFree(token: string, key: Key, wait = 0) {
	if (!wait) return !(await heldLocks())?.has(lockName(token, key));
	const held = await holdTab(token, key, wait);
	if (held) held();
	return !!held;
}

/** Holds a Web Lock on this session's key until released; false if another tab has it, after waiting up to `wait` ms for it
 * to let go (a page being reloaded may not have yet). */
export async function holdTab(token: string, key: Key, wait = 0): Promise<(() => void) | false> {
	try {
		return await new Promise((resolve, reject) => {
			navigator.locks.request(lockName(token, key), wait ? { signal: AbortSignal.timeout(wait) } : { ifAvailable: true }, (lock) => {
				if (!lock) return void resolve(false);
				return new Promise<void>((release) => resolve(() => release()));
			}).catch(reject);
		});
	}
	catch (e) { return e instanceof DOMException && e.name === 'TimeoutError' ? false : () => {}; }
}
