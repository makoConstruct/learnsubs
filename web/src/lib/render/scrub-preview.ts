import { ALL_FORMATS, BlobSource, CustomSource, EncodedPacketSink, Input, type EncodedPacket } from 'mediabunny';
import { filmIndex } from '../cowatch/film-index';

// A picture of the film where the pointer is on the timeline, before the viewer seeks there (Player.svelte): the
// keyframe at or before that time, decoded alone by a VideoDecoder of its own and drawn small. The video element, its
// MediaSource and its reads have no part in it, so it seeks nothing and a watch-together session hears nothing of it.
//
// It reads the film through an Input of its own: the player's keeps a small cache for what plays next, which these
// reads would empty. Only a film with an index is read (film-index.ts: MP4 sample tables, Matroska Cues), where a
// keyframe is a few reads away; without one, finding a keyframe means reading the film through to it. From a peer
// still getting the film (HeldFilm) it draws only what is here already: its reads ask nobody for a piece.
//
// Measured on 2026-11-14 (Chrome 157 and Safari 27.2 on an M4): finding a keyframe takes 1 to 45 ms, a Matroska one
// reading its whole cluster (1 to 5 MB); decoding one, 1 to 8 ms at 1080p and 5 to 60 ms at 4K on the browser's own
// choice of decoder. One decoder, flushed after each keyframe, drew the same pixels as one reset for each (HEVC too),
// and in Safari resetting, or asking for the hardware decoder, made some decodes take 200 ms. A film playing beside
// previews made back to back dropped no frames in Chrome; in Safari, on a phone and in Firefox that wasn't measured.

const KEPT_BYTES = 32 << 20; // pictures kept, drawn: 22 at 704 x 528, 48 at most
const KEPT = 48;
const REST_MS = 3000; // after the pointer leaves, the decoder is closed: a platform has only so many
const FLUSH_MS = 5000; // a decoder that hasn't given a keyframe's picture by then is taken as broken
const FAILURES = 3; // in a row, after which the film gets no more pictures
const REOPEN_MS = 1000; // between tries at opening a film of which a read found bytes that aren't here

/** What a peer that is still getting the film has of it (cowatch/session.svelte.ts). */
export type HeldFilm = {
	readonly size: number;
	/** Whether the bytes around the keyframe at or before `seconds` are here: false always for a film without an index. */
	covers(seconds: number): boolean;
	/** Bytes [start, end), or null unless all of them are here. */
	read(start: number, end: number): Promise<Uint8Array<ArrayBuffer> | null>;
};

/** For problem reports and tests: `off` says why a film gets no pictures. */
export type PreviewState = { off: string | null; codec: string | null; pictures: number; kept: number; absent: number; failures: number; error: string | null; ms: number };

class NotHere extends Error { override name = 'NotHere'; }

/** Runs `work` on the latest value it is given: one at a time, and of those given while one runs, only the last. */
export function latest<T>(work: (value: T) => Promise<void>): (value: T) => void {
	let waiting: { value: T } | null = null, running = false;
	return (value) => {
		waiting = { value };
		if (running) return;
		running = true;
		void (async () => {
			while (waiting) {
				const next: { value: T } = waiting;
				waiting = null;
				try { await work(next.value); } catch { /* work keeps its own failures */ }
			}
			running = false;
		})();
	};
}

/** The `max` values last used, by key; `drop` is given each one that leaves. */
export class Kept<V> {
	private map = new Map<number, V>();
	constructor(private max: number, private drop: (value: V) => void) {}
	get size() { return this.map.size; }
	get(key: number): V | undefined {
		const hit = this.map.get(key);
		if (hit !== undefined) { this.map.delete(key); this.map.set(key, hit); }
		return hit;
	}
	set(key: number, value: V) {
		const old = this.map.get(key);
		if (old !== undefined && old !== value) this.drop(old);
		this.map.delete(key);
		this.map.set(key, value);
		while (this.map.size > this.max) {
			const [first, gone] = this.map.entries().next().value!;
			this.map.delete(first);
			this.drop(gone);
		}
	}
	clear() { for (const v of this.map.values()) this.drop(v); this.map.clear(); }
}

/** The size a picture `width` by `height` is drawn at, to fit `box` wide and three quarters of that high. */
export function fit(width: number, height: number, box: number): { width: number; height: number } {
	const scale = Math.min(box / width, (box * 0.75) / height);
	return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

type Film = { input: Input; sink: EncodedPacketSink; config: VideoDecoderConfig; rotation: number };

export class ScrubPreview {
	readonly state: PreviewState = { off: null, codec: null, pictures: 0, kept: 0, absent: 0, failures: 0, error: null, ms: 0 };
	private film: Promise<Film | null> | null = null;
	private decoder: VideoDecoder | null = null;
	private frame: VideoFrame | null = null;
	private failed: unknown = null;
	private kept: Kept<ImageBitmap>;
	private resting: ReturnType<typeof setTimeout> | undefined;
	private reopen = 0;
	private row = 0; // failures in a row
	private closed = false;
	private busy = false; // a picture is being made
	/** The picture of the film at `seconds`, as soon as there is one: of those asked for meanwhile, only the last. */
	readonly want: (seconds: number) => void;

	/** `box`: the pictures' width, in device pixels. `show` is given each time asked for with its picture, or null where
	 * there is none (the film isn't one it reads, or that part of it isn't here): the picture is the preview's, to be
	 * drawn then and not kept. */
	constructor(private source: Blob | HeldFilm, private box: number, private show: (seconds: number, picture: ImageBitmap | null) => void) {
		const run = latest((seconds: number) => this.picture(seconds));
		this.kept = new Kept<ImageBitmap>(Math.max(8, Math.min(KEPT, Math.floor(KEPT_BYTES / (box * box * 0.75 * 4)))), (bitmap) => bitmap.close());
		this.want = (seconds) => { clearTimeout(this.resting); this.resting = undefined; if (!this.closed) run(seconds); };
		if (typeof VideoDecoder === 'undefined' || typeof OffscreenCanvas === 'undefined') this.state.off = 'no decoder';
	}

	/** The pointer has left: the decoder goes after a while, the pictures drawn stay. */
	rest() {
		clearTimeout(this.resting);
		this.resting = setTimeout(() => { if (this.busy) this.rest(); else this.closeDecoder(); }, REST_MS);
	}

	close() {
		this.closed = true;
		clearTimeout(this.resting);
		this.closeDecoder();
		this.drop();
		this.kept.clear();
	}

	private async picture(seconds: number) {
		if (this.closed) return;
		const began = performance.now();
		let picture: ImageBitmap | null = null;
		this.busy = true;
		try {
			const held = this.source instanceof Blob ? null : this.source;
			if (this.state.off || (held && !held.covers(seconds))) return;
			const film = await this.open();
			if (!film || this.closed) return;
			const packet = await film.sink.getKeyPacket(seconds, { verifyKeyPackets: true }) ?? await film.sink.getFirstKeyPacket({ verifyKeyPackets: true });
			if (!packet || this.closed) return;
			picture = this.kept.get(packet.timestamp) ?? null;
			if (!picture) {
				picture = await this.decode(film, packet);
				if (this.closed) { picture.close(); picture = null; return; }
				this.kept.set(packet.timestamp, picture);
				this.state.pictures++;
			}
			this.row = 0;
		} catch (error) {
			// What was read of it may be half an answer: the film is opened again when asked, not at every move of the pointer.
			if (error instanceof NotHere) { this.drop(); this.reopen = performance.now() + REOPEN_MS; }
			else if (!this.closed) this.fail(error);
		} finally {
			this.busy = false;
			this.state.kept = this.kept.size;
			if (!picture) this.state.absent++;
			this.state.ms = Math.round(performance.now() - began);
			if (!this.closed) this.show(seconds, picture);
		}
	}

	private open(): Promise<Film | null> {
		if (this.film) return this.film;
		if (performance.now() < this.reopen) return Promise.resolve(null);
		const opening = this.film = (async () => {
			const source = this.source;
			if (source instanceof Blob && !await filmIndex(source)) { this.state.off = 'no index'; return null; }
			const input = new Input({
				formats: ALL_FORMATS,
				source: source instanceof Blob ? new BlobSource(source) : new CustomSource({
					getSize: () => source.size,
					read: async (start, end) => {
						const bytes = await source.read(start, end);
						if (!bytes) throw new NotHere();
						return bytes;
					},
					handleUnhandledError: () => {}
				})
			});
			try {
				const track = await input.getPrimaryVideoTrack();
				const config = await track?.getDecoderConfig();
				if (!track || !config) { this.state.off = 'no video'; input.dispose(); return null; }
				this.state.codec = config.codec;
				if (!await track.canDecode()) { this.state.off = 'undecodable'; input.dispose(); return null; }
				return { input, sink: new EncodedPacketSink(track), config, rotation: await track.getRotation() };
			} catch (error) {
				input.dispose();
				throw error;
			}
		})();
		// A film whose first bytes aren't here yet is tried again, in a while.
		opening.catch(() => { if (this.film === opening) { this.film = null; this.reopen = performance.now() + REOPEN_MS; } });
		return opening;
	}

	private drop() {
		const film = this.film;
		this.film = null;
		film?.then((f) => f?.input.dispose(), () => {});
	}

	private async decode(film: Film, packet: EncodedPacket): Promise<ImageBitmap> {
		if (!this.decoder || this.decoder.state === 'closed') {
			this.decoder = new VideoDecoder({
				output: (frame) => { if (this.frame) frame.close(); else this.frame = frame; },
				error: (error) => { this.failed = error; }
			});
			this.decoder.configure(film.config);
		}
		const decoder = this.decoder;
		this.frame?.close();
		this.frame = null; this.failed = null;
		let late: ReturnType<typeof setTimeout> | undefined;
		try {
			decoder.decode(packet.toEncodedVideoChunk());
			await Promise.race([decoder.flush(), new Promise((_, reject) => { late = setTimeout(reject, FLUSH_MS, new Error('The decoder gave no picture in time.')); })]);
		} finally { clearTimeout(late); }
		const frame = this.frame as VideoFrame | null;
		this.frame = null;
		if (this.failed || !frame) { frame?.close(); throw this.failed ?? new Error('The decoder gave no picture.'); }
		try {
			const turned = film.rotation % 180 !== 0;
			const size = turned ? fit(frame.displayHeight, frame.displayWidth, this.box) : fit(frame.displayWidth, frame.displayHeight, this.box);
			const canvas = new OffscreenCanvas(size.width, size.height), context = canvas.getContext('2d')!;
			if (film.rotation) {
				context.translate(size.width / 2, size.height / 2);
				context.rotate((film.rotation * Math.PI) / 180);
				const [w, h] = turned ? [size.height, size.width] : [size.width, size.height];
				context.drawImage(frame, -w / 2, -h / 2, w, h);
			} else context.drawImage(frame, 0, 0, size.width, size.height);
			return canvas.transferToImageBitmap();
		} finally { frame.close(); }
	}

	private fail(error: unknown) {
		this.closeDecoder();
		this.state.failures++;
		this.state.error = error instanceof Error ? error.message : String(error);
		if (++this.row >= FAILURES) { this.state.off = 'failed'; this.drop(); }
	}

	private closeDecoder() {
		this.frame?.close();
		this.frame = null;
		try { if (this.decoder && this.decoder.state !== 'closed') this.decoder.close(); } catch { /* closed by its own error */ }
		this.decoder = null;
	}
}
