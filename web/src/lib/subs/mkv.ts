/** Text subtitle tracks of Matroska (MKV/WebM) files, read in chunks so multi-GB files never sit in memory. */

import { assText, canon, vttPayload, type SubCue } from './parse';

export interface MkvSubTrack {
	number: number;
	codec: string;
	language: string;
	name: string;
	isDefault: boolean;
	isForced: boolean;
}

interface Track extends MkvSubTrack {
	type: number;
	priv: string; // CodecPrivate as text
}

const EBML = 0x1a45dfa3, SEGMENT = 0x18538067, SEEKHEAD = 0x114d9b74, INFO = 0x1549a966, TRACKS = 0x1654ae6b;
const CLUSTER = 0x1f43b675, TIMESTAMP = 0xe7, SIMPLEBLOCK = 0xa3, BLOCKGROUP = 0xa0, BLOCK = 0xa1, DURATION = 0x9b;
// legal children of an unknown-size Cluster (anything else ends it)
const IN_CLUSTER = new Set([TIMESTAMP, SIMPLEBLOCK, BLOCKGROUP, 0xa7, 0xab, 0xaf, 0x5854, 0xec, 0xbf]);
/** The text codecs read: SRT, ASS, SSA and WebVTT (Matroska's S_TEXT/WEBVTT, its block the cue's payload; WebM's
 * D_WEBVTT/SUBTITLES or CAPTIONS, its block the cue's identifier and settings lines, then the payload). */
export const TEXT = /^(S_TEXT\/(UTF8|ASS|SSA|WEBVTT)|D_WEBVTT\/(SUBTITLES|CAPTIONS))$/;
const VTT = /WEBVTT/;
const CHUNK = 16 << 20;

/** EBML variable-length int at p: [value, length], or null if invalid or past the end. IDs keep their marker
 * bit; a size of all ones (unknown) is -1. */
function vint(b: Uint8Array, p: number, id = false): [number, number] | null {
	if (p >= b.length || !b[p]) return null;
	const len = Math.clz32(b[p]) - 23;
	if (len > (id ? 4 : 8) || p + len > b.length) return null;
	let v = id ? b[p] : b[p] & (0xff >> len), ones = v === 0xff >> len;
	for (let i = 1; i < len; i++) (v = v * 256 + b[p + i]), (ones &&= b[p + i] === 0xff);
	return [!id && ones ? -1 : v, len];
}

const uint = (b: Uint8Array) => b.reduce((v, x) => v * 256 + x, 0);
const utf8 = new TextDecoder();
const str = (b: Uint8Array) => utf8.decode(b).replace(/\0+$/, '');

/** Child elements of an in-memory element body. */
function* elements(b: Uint8Array): Generator<[number, Uint8Array]> {
	for (let p = 0; p < b.length; ) {
		const id = vint(b, p, true), sz = id && vint(b, p + id[1]);
		if (!id || !sz) return;
		const data = p + id[1] + sz[1];
		p = sz[0] < 0 ? b.length : Math.min(b.length, data + sz[0]);
		yield [id[0], b.subarray(data, p)];
	}
}

function parseTracks(body: Uint8Array): Track[] {
	const out: Track[] = [];
	for (const [id, entry] of elements(body)) {
		if (id !== 0xae) continue;
		const t: Track = { number: 0, type: 0, codec: '', language: 'eng', name: '', isDefault: true, isForced: false, priv: '' };
		let bcp = '';
		for (const [f, v] of elements(entry)) {
			if (f === 0xd7) t.number = uint(v);
			else if (f === 0x83) t.type = uint(v);
			else if (f === 0x86) t.codec = str(v);
			else if (f === 0x22b59c) t.language = str(v);
			else if (f === 0x22b59d) bcp = str(v);
			else if (f === 0x536e) t.name = str(v);
			else if (f === 0x88) t.isDefault = !!uint(v);
			else if (f === 0x55aa) t.isForced = !!uint(v);
			else if (f === 0x63a2) t.priv = utf8.decode(v);
		}
		if (bcp) t.language = bcp;
		out.push(t);
	}
	return out;
}

const parseScale = (body: Uint8Array) => {
	for (const [id, v] of elements(body)) if (id === 0x2ad7b1) return uint(v);
	return 1e6;
};

/** SeekHead: element ID → position relative to the Segment's data. */
function parseSeeks(body: Uint8Array, into: Map<number, number>) {
	for (const [id, seek] of elements(body)) {
		if (id !== 0x4dbb) continue;
		let sid = 0, pos = -1;
		for (const [f, v] of elements(seek)) if (f === 0x53ab) sid = uint(v); else if (f === 0x53ac) pos = uint(v);
		if (sid && pos >= 0 && !into.has(sid)) into.set(sid, pos);
	}
}

/** A window of the file around `pos`, refilled a chunk at a time. Moving pos past the window skips bytes unread. */
class Reader {
	buf = new Uint8Array(0);
	at = 0; // file offset of buf[0]
	pos = 0;
	constructor(readonly file: Blob, readonly chunk: number, readonly progress?: (f: number) => void, readonly signal?: AbortSignal) {}

	get i() {
		return this.pos - this.at;
	}

	/** Makes min(n, bytes left) bytes at pos available and returns that count. */
	async need(n: number): Promise<number> {
		n = Math.max(0, Math.min(n, this.file.size - this.pos));
		if (this.i < 0 || this.i > this.buf.length) (this.buf = new Uint8Array(0)), (this.at = this.pos);
		if (this.i + n > this.buf.length) {
			this.signal?.throwIfAborted();
			const from = this.at + this.buf.length, to = Math.min(this.file.size, Math.max(from + this.chunk, this.pos + n));
			const more = new Uint8Array(await this.file.slice(from, to).arrayBuffer());
			const keep = this.buf.subarray(this.i), next = new Uint8Array(keep.length + more.length);
			next.set(keep);
			next.set(more, keep.length);
			(this.buf = next), (this.at = this.pos);
			this.progress?.(to / this.file.size);
		}
		return n;
	}

	/** The next element's header; pos moves to its data. Size is -1 when unknown. */
	async header(): Promise<{ id: number; size: number; data: number; end: number } | null> {
		await this.need(12);
		const id = vint(this.buf, this.i, true), sz = id && vint(this.buf, this.i + id[1]);
		if (!id || !sz) return null;
		this.pos += id[1] + sz[1];
		return { id: id[0], size: sz[0], data: this.pos, end: sz[0] < 0 ? Infinity : this.pos + sz[0] };
	}

	/** The next n bytes (a view valid until the next read); pos moves past them. */
	async bytes(n: number): Promise<Uint8Array> {
		const got = await this.need(n);
		const b = this.buf.subarray(this.i, this.i + got);
		this.pos += n;
		return b;
	}
}

/** TimestampScale and tracks from the file's start, following the SeekHead if Tracks comes after the Clusters. */
async function readHead(file: Blob, chunk = 1 << 20): Promise<{ scale: number; tracks: Track[] }> {
	const r = new Reader(file, chunk);
	const seeks = new Map<number, number>();
	let scale = 1e6, tracks: Track[] | undefined, info = false, seg = -1;
	const take = async (id: number, size: number) => {
		if (id === INFO) (scale = parseScale(await r.bytes(size))), (info = true);
		else if (id === TRACKS) tracks = parseTracks(await r.bytes(size));
		else if (id === SEEKHEAD) parseSeeks(await r.bytes(size), seeks);
		else return false;
		return true;
	};
	while (!(tracks && info)) {
		const h = await r.header();
		if (!h) break;
		if (h.id === SEGMENT) seg = h.data;
		else if (h.id === CLUSTER || h.size < 0) break;
		else if (seg < 0 || !(await take(h.id, h.size))) r.pos = h.end;
	}
	for (const id of [TRACKS, INFO]) {
		if ((id === TRACKS ? tracks : info) || seg < 0 || !seeks.has(id)) continue;
		r.pos = seg + seeks.get(id)!;
		const h = await r.header();
		if (h?.id === id && h.size >= 0) await take(id, h.size);
	}
	return { scale, tracks: tracks ?? [] };
}

export async function mkvSubtitleTracks(file: Blob): Promise<MkvSubTrack[]> {
	return (await readHead(file)).tracks
		.filter((t) => t.type === 0x11)
		.map(({ number, codec, language, name, isDefault, isForced }) => ({ number, codec, language, name, isDefault, isForced }));
}

interface Raw {
	track: number;
	time: number; // in TimestampScale ticks
	dur?: number;
	data: Uint8Array;
}

/** Every unlaced block of the wanted tracks, in file order. */
async function scanBlocks(r: Reader, want: Set<number>): Promise<Raw[]> {
	const out: Raw[] = [];
	const stack: { id: number; end: number }[] = [];
	let cluster = 0, group: { block?: Raw; dur?: number } | undefined;
	const close = () => {
		if (stack.pop()!.id !== BLOCKGROUP || !group) return;
		if (group.block) out.push({ ...group.block, dur: group.dur });
		group = undefined;
	};
	for (;;) {
		while (stack.length && r.pos >= stack.at(-1)!.end) close();
		const h = await r.header();
		if (!h) break;
		// an unknown-size element ends where something that can't be its child begins
		for (let top = stack.at(-1); top?.end === Infinity; top = stack.at(-1)) {
			if (top.id === CLUSTER ? IN_CLUSTER.has(h.id) : h.id !== EBML && h.id !== SEGMENT) break;
			close();
		}
		if (h.id === SEGMENT || h.id === CLUSTER || h.id === BLOCKGROUP || h.size < 0) {
			stack.push({ id: h.id, end: h.end });
			if (h.id === CLUSTER) cluster = 0;
			if (h.id === BLOCKGROUP) group = {};
		} else if (h.id === TIMESTAMP) cluster = uint(await r.bytes(h.size));
		else if (h.id === DURATION && group) group.dur = uint(await r.bytes(h.size));
		else if (h.id === SIMPLEBLOCK || h.id === BLOCK) {
			const b = await r.bytes(Math.min(h.size, 11));
			const tn = vint(b, 0);
			if (tn && want.has(tn[0]) && b.length >= tn[1] + 3 && !(b[tn[1] + 2] & 0x06)) {
				const rel = (b[tn[1]] << 24) >> 16 | b[tn[1] + 1];
				r.pos = h.data;
				const data = (await r.bytes(h.size)).slice(tn[1] + 3);
				const raw = { track: tn[0], time: cluster + rel, data };
				if (h.id === BLOCK && group) group.block = raw;
				else out.push(raw);
			}
			r.pos = h.end;
		} else r.pos = h.end;
	}
	while (stack.length) close();
	return out;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const hms = (t: number, w = 1) => `${pad(Math.floor(t / 3600000), w)}:${pad(Math.floor(t / 60000) % 60)}:${pad(Math.floor(t / 1000) % 60)}`;
const srtTime = (t: number) => `${hms(t, 2)},${pad(t % 1000, 3)}`;
const assTime = (t: number) => {
	const cs = Math.round(t / 10);
	return `${hms(cs * 10)}.${pad(cs % 100)}`;
};

/** Fills in missing ends: the next later cue's start, or 2 s. */
function closeEnds(cues: (SubCue & { end: number })[]) {
	cues.forEach((c, i) => {
		if (c.end >= 0) return;
		const next = cues.slice(i + 1).find((n) => n.start > c.start);
		c.end = next ? next.start : c.start + 2000;
	});
}

/** SRT cues from SRT blocks, or from WebVTT ones (codec), each payload as SRT text (vttPayload). */
function toSrt(blocks: Raw[], ms: (t: number) => number, codec = 'S_TEXT/UTF8') {
	const cues = blocks.map((b) => {
		let raw = utf8.decode(b.data).replace(/\r/g, '').replace(/\n+$/, '');
		if (codec.startsWith('D_WEBVTT/')) raw = raw.split('\n').slice(2).join('\n');
		if (VTT.test(codec)) raw = vttPayload(raw);
		return { start: ms(b.time), end: b.dur === undefined ? -1 : ms(b.time + b.dur), raw, text: canon(raw) };
	});
	cues.sort((a, b) => a.start - b.start);
	closeEnds(cues);
	const kept = cues.filter((c) => c.text);
	const file = kept.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.raw}\n`).join('\n');
	return { cues: kept.map(({ start, end, text }) => ({ start, end, text })), file, ext: 'srt' as const };
}

/** Matroska's ASS/SSA block: ReadOrder,Layer|Marked,Style,Name,MarginL,MarginR,MarginV,Effect,Text. */
function toAss(blocks: Raw[], ms: (t: number) => number, priv: string, ssa: boolean) {
	const cues = blocks.map((b) => {
		const f = utf8.decode(b.data).replace(/\r?\n/g, '\\N').split(',');
		const rest = Array.from({ length: 7 }, (_, i) => f[i + 1] ?? '');
		const raw = f.slice(8).join(',');
		return { start: ms(b.time), end: b.dur === undefined ? -1 : ms(b.time + b.dur), order: +f[0] || 0, rest, raw, text: assText(raw) };
	});
	cues.sort((a, b) => a.start - b.start || a.order - b.order);
	closeEnds(cues);
	const lines = cues.map((c) => `Dialogue: ${c.rest[0]},${assTime(c.start)},${assTime(c.end)},${c.rest.slice(1).join(',')},${c.raw}`);
	return { cues: cues.map(({ start, end, text }) => ({ start, end, text })), file: assFile(priv, ssa, lines), ext: 'ass' as const };
}

/** CodecPrivate's script header with the Dialogue lines put at the end of its [Events] section. */
function assFile(priv: string, ssa: boolean, dialogue: string[]) {
	let head = priv.replace(/\r/g, '').replace(/\s+$/, '') || `[Script Info]\nScriptType: ${ssa ? 'v4.00' : 'v4.00+'}`;
	if (!/^\[Events\]/im.test(head))
		head += `\n\n[Events]\nFormat: ${ssa ? 'Marked' : 'Layer'}, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;
	const lines = head.split('\n');
	let i = lines.findIndex((l) => l.trim().toLowerCase() === '[events]') + 1;
	while (i < lines.length && !lines[i].trim().startsWith('[')) i++;
	while (!lines[i - 1].trim()) i--;
	lines.splice(i, 0, ...dialogue);
	return lines.join('\n') + '\n';
}

export async function mkvSubtitles(
	file: Blob,
	tracks: number[],
	onProgress?: (f: number) => void,
	chunk = CHUNK,
	signal?: AbortSignal
): Promise<Map<number, { cues: SubCue[]; file: string; ext: 'srt' | 'ass' }>> {
	const head = await readHead(file, Math.min(chunk, 1 << 20));
	const text = head.tracks.filter((t) => tracks.includes(t.number) && t.type === 0x11 && TEXT.test(t.codec));
	const out = new Map<number, { cues: SubCue[]; file: string; ext: 'srt' | 'ass' }>();
	if (!text.length) return out;
	const blocks = await scanBlocks(new Reader(file, chunk, onProgress, signal), new Set(text.map((t) => t.number)));
	const ms = (t: number) => Math.round((t * head.scale) / 1e6);
	for (const t of text) {
		const mine = blocks.filter((b) => b.track === t.number);
		out.set(t.number, t.codec === 'S_TEXT/UTF8' || VTT.test(t.codec) ? toSrt(mine, ms, t.codec) : toAss(mine, ms, t.priv, t.codec === 'S_TEXT/SSA'));
	}
	onProgress?.(1);
	return out;
}
