import type { Index } from './head';
import { MAX_INDEX, parseMeta, type Meta, type Range } from './meta';

/** A film's own index of its video, for the swarms to map time to bytes (head.ts): keyframe times and byte offsets from
 * MP4's sample tables (stts, stss, stsc, stsz, stco/co64 in `moov`), cluster times and offsets from Matroska's and
 * WebM's Cues. Mediabunny gives no packet's byte offset, and a Source watching its reads sees its cached, read-ahead
 * ranges, so this reads the tables itself: a few reads of the file however big it is. Null where it has none it can
 * read (a fragmented MP4, a WebM without Cues, any other container) or reading it takes over `ms`: past that, no read
 * starts and the sample tables' walk stops. */
export async function filmIndex(file: Blob, ms = 5000): Promise<Index | null> {
	return (await filmTables(file, ms)).index;
}

/** The film's index (filmIndex) and, of a Matroska or WebM film, where its Cues are: the bytes [start, end) a player
 * reads at its first seek (Swarm.holdsCues), wherever the SeekHead puts them; null where it has none (an MP4, or past
 * `ms`). */
export async function filmTables(file: Blob, ms = 5000): Promise<{ index: Index | null; cues: Range | null }> {
	const none = { index: null, cues: null };
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<typeof none>((r) => { timer = setTimeout(() => r(none), ms); }), deadline = performance.now() + ms;
	const read: Read = async (a, z) => {
		if (performance.now() > deadline) throw new Error('late');
		return new DataView(await file.slice(a, Math.min(z, file.size)).arrayBuffer());
	};
	try {
		return await Promise.race([late, (async () => {
			const head = await read(0, 12);
			if (head.byteLength < 12) return none;
			if (head.getUint32(0) === EBML) {
				const { entries, cues } = await matroska(read, file.size);
				return { index: decimate(entries), cues };
			}
			return { index: MP4_FIRST.has(fourcc(head, 4)) ? decimate(await mp4(read, file.size, deadline)) : null, cues: null };
		})()]);
	} catch {
		return none;
	} finally {
		clearTimeout(timer);
	}
}

/** The meta a source sends with `file`: `meta`, the film's index and where its Cues are, when it has them
 * (filmTables), checked as a peer checks it (parseMeta). */
export async function indexedMeta(file: Blob, meta: Meta, ms?: number): Promise<Meta> {
	const { index, cues } = await filmTables(file, ms);
	return parseMeta(JSON.parse(JSON.stringify({ ...meta, ...(index && { index }), ...(cues && { cues }) })));
}

/** Of [seconds, byte] in time order, at most one a second, both increasing, and at most MAX_INDEX (every k-th); null
 * if none. */
export function decimate(entries: readonly (readonly [number, number])[]): Index | null {
	const out: [number, number][] = [];
	for (const [t, b] of entries) {
		const last = out.at(-1);
		if (t >= 0 && (!last || (t >= last[0] + 1 && b > last[1]))) out.push([Math.round(t * 1000) / 1000, b]);
	}
	const k = Math.ceil(out.length / MAX_INDEX);
	return !out.length ? null : k > 1 ? out.filter((_, i) => i % k === 0) : out;
}

type Read = (start: number, end: number) => Promise<DataView>; // end exclusive
const MAX_TABLE = 64 << 20; // bytes of moov or Cues it reads at most
const MAX_SAMPLES = 1 << 24; // samples of a track it walks at most: 77 h at 60 a second
const fourcc = (v: DataView, at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));

// ---- MP4 (ISO BMFF, QuickTime) ----

const MP4_FIRST = new Set(['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide']);

/** The boxes in `v` from `start` to `end`: type, and content start and end. */
function* boxes(v: DataView, start: number, end: number) {
	for (let p = start; p + 8 <= end;) {
		let size = v.getUint32(p), head = 8;
		if (size === 1) { size = Number(v.getBigUint64(p + 8)); head = 16; } else if (size === 0) size = end - p;
		if (size < head || p + size > end) return;
		yield { type: fourcc(v, p + 4), start: p + head, end: p + size };
		p += size;
	}
}
const child = (v: DataView, box: { start: number; end: number }, type: string, skip = 0) => {
	for (const b of boxes(v, box.start + skip, box.end)) if (b.type === type) return b;
	return null;
};

async function mp4(read: Read, size: number, deadline: number): Promise<[number, number][]> {
	let moov: DataView | null = null;
	for (let p = 0, k = 0; p + 8 <= size && k < 1000; k++) { // the file's top-level boxes, to moov
		const h = await read(p, p + 16);
		let len = h.getUint32(0), head = 8;
		if (len === 1) { len = Number(h.getBigUint64(8)); head = 16; } else if (len === 0) len = size - p;
		if (len < head) break;
		if (fourcc(h, 4) === 'moov') { if (len <= MAX_TABLE) moov = await read(p, p + len); break; }
		p += len;
	}
	if (!moov) return [];
	for (const trak of boxes(moov, 8, moov.byteLength)) {
		if (trak.type !== 'trak') continue;
		const mdia = child(moov, trak, 'mdia'), hdlr = mdia && child(moov, mdia, 'hdlr'), mdhd = mdia && child(moov, mdia, 'mdhd');
		if (!hdlr || !mdhd || fourcc(moov, hdlr.start + 8) !== 'vide') continue;
		const scale = moov.getUint32(mdhd.start + (moov.getUint8(mdhd.start) === 1 ? 20 : 12));
		const minf = child(moov, mdia!, 'minf'), stbl = minf && child(moov, minf, 'stbl');
		const entries = stbl && scale ? samples(moov, stbl, scale, deadline) : [];
		if (entries.length) return entries;
	}
	return [];
}

/** A video track's sync samples (all, without stss), [seconds from its first sample, byte offset in the file], at most
 * one a second (fewer past 2 × MAX_INDEX of them). Every count is held to what its table holds; the walk stops at
 * `deadline`. */
function samples(v: DataView, stbl: { start: number; end: number }, scale: number, deadline: number): [number, number][] {
	const stts = child(v, stbl, 'stts'), stss = child(v, stbl, 'stss'), stsc = child(v, stbl, 'stsc'), stsz = child(v, stbl, 'stsz');
	const stco = child(v, stbl, 'stco'), co64 = child(v, stbl, 'co64');
	if (!stts || !stsc || !stsz || !(stco || co64)) return [];
	const u32 = (box: { start: number }, k: number) => v.getUint32(box.start + k);
	/** A table's entry count, held to the entries of `bytes` its box has room for after `head` bytes. */
	const entries = (box: { start: number; end: number }, head: number, bytes: number) => Math.min(u32(box, 4), Math.floor((box.end - box.start - head) / bytes));
	const chunks = stco ? entries(stco, 8, 4) : entries(co64!, 8, 8);
	const offset = (c: number) => (stco ? u32(stco, 8 + 4 * c) : Number(v.getBigUint64(co64!.start + 8 + 8 * c)));
	const runs = entries(stsc, 8, 12), run = (k: number) => ({ first: u32(stsc, 8 + 12 * k) - 1, per: u32(stsc, 12 + 12 * k) });
	const deltas = entries(stts, 8, 8), syncs = stss ? entries(stss, 8, 4) : 0;
	const fixed = u32(stsz, 4);
	let timed = 0;
	for (let d = 0; d < deltas; d++) timed += u32(stts, 8 + 8 * d);
	const count = Math.min(u32(stsz, 8), fixed ? Infinity : Math.floor((stsz.end - stsz.start - 12) / 4), timed, MAX_SAMPLES);
	if (!runs || !chunks) return [];
	let out: [number, number][] = [], every = 1; // seconds between entries kept
	let chunk = 0, inChunk = 0, r = 0, per = run(0).per, next = runs > 1 ? run(1).first : Infinity, at = offset(0);
	let dts = 0, d = 0, left = deltas ? u32(stts, 8) : 0, delta = deltas ? u32(stts, 12) : 0, sync = 0;
	for (let s = 0; s < count; s++) {
		if ((s & 0xffff) === 0xffff && performance.now() > deadline) return [];
		const isSync = !stss || (sync < syncs && u32(stss, 8 + 4 * sync) === s + 1), last = out[out.length - 1];
		if (isSync) {
			if (!last || (dts / scale >= last[0] + every && at > last[1])) out.push([dts / scale, at]);
			if (out.length >= 2 * MAX_INDEX) { out = out.filter((_, k) => k % 2 === 0); every *= 2; } // memory stays bounded
			if (stss) sync++;
		}
		at += fixed || u32(stsz, 12 + 4 * s);
		dts += delta;
		if (--left <= 0 && ++d < deltas) { left = u32(stts, 8 + 8 * d); delta = u32(stts, 12 + 8 * d); }
		if (++inChunk >= per) {
			inChunk = 0;
			if (++chunk >= chunks) break;
			at = offset(chunk);
			if (chunk >= next) { r++; per = run(r).per; next = r + 1 < runs ? run(r + 1).first : Infinity; }
		}
	}
	return out;
}

// ---- Matroska, WebM ----

const EBML = 0x1a45dfa3, SEGMENT = 0x18538067, SEEK_HEAD = 0x114d9b74, INFO = 0x1549a966, TRACKS = 0x1654ae6b, CUES = 0x1c53bb6b, CLUSTER = 0x1f43b675;

/** An element's ID (marker bits kept) or size (unknown: null) at `at`, and its length; null if malformed. */
function vint(v: DataView, at: number, id: boolean): { value: number | null; len: number } | null {
	if (at >= v.byteLength) return null;
	const first = v.getUint8(at), len = Math.clz32(first) - 23;
	if (len < 1 || len > (id ? 4 : 8) || at + len > v.byteLength) return null;
	let value = id ? first : first & (0xff >> len), ones = value === 0xff >> len;
	for (let k = 1; k < len; k++) { const b = v.getUint8(at + k); value = value * 256 + b; ones &&= b === 0xff; }
	return { value: !id && ones ? null : value, len };
}
/** The elements in `v` from `start` to `end`: ID, and content start and end. */
function* elements(v: DataView, start: number, end: number) {
	for (let p = start; p < end;) {
		const id = vint(v, p, true), size = id && vint(v, p + id.len, false);
		if (!id || !size || size.value === null) return;
		const from = p + id.len + size.len;
		yield { id: id.value!, start: from, end: Math.min(end, from + size.value) };
		p = from + size.value;
	}
}
const uint = (v: DataView, e: { start: number; end: number }) => { let x = 0; for (let k = e.start; k < e.end; k++) x = x * 256 + v.getUint8(k); return x; };

/** The Cues' cluster times and offsets, and the bytes [start, end) the Cues take (null if it found none). */
async function matroska(read: Read, size: number): Promise<{ entries: [number, number][]; cues: Range | null }> {
	const none = { entries: [], cues: null };
	const head = await read(0, 64), ebml = vint(head, 4, false);
	if (!ebml || ebml.value === null) return none;
	let p = 4 + ebml.len + ebml.value;
	const seg = await read(p, p + 16), id = vint(seg, 0, true), len = id && vint(seg, id.len, false);
	if (id?.value !== SEGMENT || !len) return none;
	const base = p + id.len + len.len; // positions in the SeekHead and Cues are from here
	/** An element's content at `at` in the file, read whole (at most MAX_TABLE), with its ID. */
	const element = async (at: number) => {
		const h = await read(at, at + 16), i = vint(h, 0, true), s = i && vint(h, i.len, false);
		if (!i || !s || s.value === null || s.value > MAX_TABLE) return null;
		const from = at + i.len + s.len;
		return { id: i.value!, at: from, end: from + s.value, v: await read(from, from + s.value) };
	};
	const found = new Map<number, number>(); // top-level element → its position in the file
	// The Segment's elements up to its first Cluster; then those the SeekHeads (one may point to another) say are later.
	p = base;
	for (let k = 0; p < size && found.size < 32 && k < 1000; k++) {
		const h = await read(p, p + 16), i = vint(h, 0, true), s = i && vint(h, i.len, false);
		if (!i || !s || s.value === null || i.value === CLUSTER) break;
		if (!found.has(i.value!)) found.set(i.value!, p);
		p += i.len + s.len + s.value;
	}
	const seen = new Set<number>();
	for (let k = 0, at = found.get(SEEK_HEAD); at !== undefined && !seen.has(at) && k < 4; k++) {
		seen.add(at);
		const sh = await element(at);
		if (sh?.id !== SEEK_HEAD) break;
		let further: number | undefined;
		for (const seek of elements(sh.v, 0, sh.v.byteLength)) {
			if (seek.id !== 0x4dbb) continue;
			let target = 0, pos = -1;
			for (const e of elements(sh.v, seek.start, seek.end)) {
				if (e.id === 0x53ab) target = uint(sh.v, e);
				if (e.id === 0x53ac) pos = base + uint(sh.v, e);
			}
			if (pos < 0) continue;
			if (target === SEEK_HEAD) further ??= pos;
			else if (!found.has(target)) found.set(target, pos);
		}
		at = further;
	}
	const cuesAt = found.get(CUES);
	if (cuesAt === undefined) return none;
	let scale = 1_000_000, video: number | null = null;
	const info = found.has(INFO) ? await element(found.get(INFO)!) : null;
	if (info) for (const e of elements(info.v, 0, info.v.byteLength)) if (e.id === 0x2ad7b1) scale = uint(info.v, e);
	const tracks = found.has(TRACKS) ? await element(found.get(TRACKS)!) : null;
	if (tracks) for (const entry of elements(tracks.v, 0, tracks.v.byteLength)) {
		if (entry.id !== 0xae) continue;
		let number = 0, type = 0;
		for (const e of elements(tracks.v, entry.start, entry.end)) {
			if (e.id === 0xd7) number = uint(tracks.v, e);
			if (e.id === 0x83) type = uint(tracks.v, e);
		}
		if (type === 1) { video = number; break; }
	}
	const cues = await element(cuesAt);
	if (cues?.id !== CUES || cues.end > size) return none;
	const out: [number, number][] = [];
	for (const point of elements(cues.v, 0, cues.v.byteLength)) {
		if (point.id !== 0xbb) continue;
		let time = -1, pos = -1;
		for (const e of elements(cues.v, point.start, point.end)) {
			if (e.id === 0xb3) time = uint(cues.v, e);
			if (e.id !== 0xb7) continue;
			let track = 0, cluster = -1;
			for (const x of elements(cues.v, e.start, e.end)) {
				if (x.id === 0xf7) track = uint(cues.v, x);
				if (x.id === 0xf1) cluster = uint(cues.v, x);
			}
			if (cluster >= 0 && (video === null || track === video)) pos = base + cluster;
		}
		if (time >= 0 && pos >= 0) out.push([(time * scale) / 1e9, pos]);
	}
	return { entries: out.sort((a, b) => a[0] - b[0]), cues: [cuesAt, cues.end] };
}
