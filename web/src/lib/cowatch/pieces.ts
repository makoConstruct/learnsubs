type Bytes = Uint8Array<ArrayBuffer>;

const MEMORY = 192; // pieces kept in memory: the latest, or all of them without disk
export const KEEP_MS = 86_400_000; // a film's pieces stay on disk this long after it was last open
const TOUCH_MS = 600_000;

/** The pieces a peer has got of one film, by key: all of them on disk (the origin private file system), so a peer
 * can hold the whole film, and the latest in memory. Without disk (a private window, or out of space) only what
 * memory holds: `persistent` turns false and the swarm only fetches a little way ahead.
 *
 * A film's pieces are kept in a directory named after it, so a peer that reloads or comes back to the session has
 * them already. Each tab with the film open holds a shared Web Lock on it and keeps a `used` file stamped with the
 * time; a directory nobody holds that wasn't used in KEEP_MS is deleted. */
export class Pieces {
	persistent: boolean;
	onchange: () => void = () => {};
	/** Settles once the pieces already on disk are known. */
	readonly ready: Promise<unknown>;
	private mem = new Map<string, Bytes>();
	private saved = new Set<string>();
	private dir: Promise<FileSystemDirectoryHandle | null>;
	private release = () => {};
	private touching: ReturnType<typeof setInterval> | undefined;
	private closed = false;

	/** `film`: null for a peer that has the film's file and keeps nothing. */
	constructor(film: string | null) {
		this.persistent = !!film;
		this.dir = film ? this.open(`cowatch-${film}`).catch(() => {
			this.persistent = false;
			this.release();
			clearInterval(this.touching);
			return null;
		}) : Promise.resolve(null);
		this.ready = this.dir;
	}

	private async open(name: string) {
		const root = await navigator.storage.getDirectory();
		await new Promise<void>((held) =>
			navigator.locks.request(name, { mode: 'shared' }, () => (held(), new Promise<void>((res) => (this.release = res))))
		);
		if (this.closed) { this.release(); return null; }
		const dir = await root.getDirectoryHandle(name, { create: true });
		for await (const key of keys(dir)) if (/^[01]:\d+$/.test(key)) this.saved.add(key);
		await touch(dir);
		if (this.closed) { this.release(); return null; }
		this.touching = setInterval(() => touch(dir).catch(() => {}), TOUCH_MS);
		sweep(root, name);
		return dir;
	}

	has(key: string) {
		return this.mem.has(key) || this.saved.has(key);
	}

	/** Only committed disk pieces count towards an independently recoverable seed. */
	retained(key: string): boolean { return this.saved.has(key); }

	/** Check restored pieces against their descriptor before advertising a complete seed. */
	async validate(sizes: readonly number[], pieceSize: number): Promise<void> {
		const dir = await this.dir;
		if (!dir) return;
		for (const key of this.saved) {
			const [r, i] = key.split(':').map(Number);
			const expected = Math.min(pieceSize, sizes[r] - i * pieceSize);
			try {
				if (expected > 0 && (await (await dir.getFileHandle(key)).getFile()).size === expected) continue;
			} catch { /* A missing/evicted piece must be fetched again. */ }
			this.saved.delete(key);
		}
	}

	async info(): Promise<unknown> {
		try { return JSON.parse(await (await (await this.dir)!.getFileHandle('info')).getFile().then((f) => f.text())); }
		catch { return null; } // Older caches and interrupted writes have no usable descriptor.
	}

	async describe(info: unknown): Promise<void> {
		const dir = await this.dir;
		if (!dir || !this.persistent) return;
		try {
			const w = await (await dir.getFileHandle('info', { create: true })).createWritable();
			await w.write(JSON.stringify(info));
			await w.close();
		} catch { this.persistent = false; }
		this.onchange();
	}

	async get(key: string): Promise<Bytes> {
		const hit = this.mem.get(key);
		if (hit) { this.mem.delete(key); this.mem.set(key, hit); return hit; }
		try {
			const file = await (await (await this.dir)!.getFileHandle(key)).getFile();
			const data = new Uint8Array(await file.arrayBuffer());
			this.remember(key, data); // a child is likely to ask for its other blocks next
			return data;
		} catch (e) {
			this.saved.delete(key);
			this.onchange();
			throw e;
		}
	}

	/** Bytes [start, end) of a piece this peer has, or null: for a reader that isn't the video (Swarm.held). Unlike
	 * `get` it leaves what memory holds as it is, and reads no more of a piece on disk than it was asked for. */
	async peek(key: string, start: number, end: number): Promise<Bytes | null> {
		const hit = this.mem.get(key);
		if (hit) return hit.slice(start, end);
		if (!this.saved.has(key)) return null;
		try {
			const file = await (await (await this.dir)!.getFileHandle(key)).getFile();
			return new Uint8Array(await file.slice(start, end).arrayBuffer());
		} catch {
			this.saved.delete(key); // gone from disk, as `get` finds it
			this.onchange();
			return null;
		}
	}

	/** Keep a piece: in memory at once, on disk soon after. */
	put(key: string, data: Bytes) {
		this.remember(key, data);
		this.save(key, data);
	}

	private remember(key: string, data: Bytes) {
		this.mem.delete(key);
		this.mem.set(key, data);
		while (this.mem.size > MEMORY) this.mem.delete(this.mem.keys().next().value!);
	}

	private async save(key: string, data: Bytes) {
		const dir = await this.dir;
		if (!dir || !this.persistent) return;
		try {
			// The file appears whole or not at all: a writable stream writes to a copy, swapped in on close.
			const w = await (await dir.getFileHandle(key, { create: true })).createWritable();
			await w.write(data);
			await w.close();
			this.saved.add(key);
		} catch {
			this.persistent = false;
		}
		this.onchange();
	}

	/** Done with the film here: its pieces stay on disk for KEEP_MS. */
	close() {
		this.closed = true;
		this.persistent = false;
		this.mem.clear();
		clearInterval(this.touching);
		this.dir.then(async (dir) => {
			if (dir) await touch(dir).catch(() => {});
			this.release();
		});
	}
}

const keys = (dir: FileSystemDirectoryHandle) => (dir as unknown as { keys(): AsyncIterable<string> }).keys();

async function touch(dir: FileSystemDirectoryHandle) {
	const w = await (await dir.getFileHandle('used', { create: true })).createWritable();
	await w.write(String(Date.now()));
	await w.close();
}

/** Delete the pieces of films no tab has open that weren't used in KEEP_MS. */
async function sweep(root: FileSystemDirectoryHandle, mine: string) {
	try {
		for await (const name of keys(root)) {
			if (!name.startsWith('cowatch-') || name === mine) continue;
			navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
				if (!lock) return;
				const dir = await root.getDirectoryHandle(name);
				const used = await dir.getFileHandle('used').then((h) => h.getFile()).then((f) => f.text()).then(Number, () => 0);
				if (!(Date.now() - used < KEEP_MS)) await root.removeEntry(name, { recursive: true });
			}).catch(() => {});
		}
	} catch { /* tidied next time */ }
}
