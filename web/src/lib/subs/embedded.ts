/** Original-file subtitle extraction. No media decode, subtitle uploads, or full-file buffers. */
import { mkvSubtitleTracks, mkvSubtitles, type MkvSubTrack } from './mkv';
import { canon, srtOf, type SubCue } from './parse';

export type EmbeddedSubtitle = Readonly<MkvSubTrack> & {
	readonly cues: readonly SubCue[];
	readonly supported: boolean;
	readonly reason?: string;
};

type Atom = Readonly<{ type: string; data: number; end: number }>;
type Edit = Readonly<{ offset: number; start: number; end: number }>;
const MAX_TABLE = 16 << 20, MAX_METADATA = 64 << 20, MAX_SAMPLES = 500_000;
// QuickTime's legacy mdhd language IDs are not packed ISO-639 codes (notably 0=English, 11=Japanese).
const QT_LANGUAGES = ('eng fra deu ita nld swe spa dan por nor heb jpn ara fin ell isl mlt tur hrv zho urd hin tha kor lit pol hun est lav sme fao fas rus zho und gle sqi ron ces slk slv yid srp mkd bul ukr bel uzb kaz aze aze hye kat ron kir tgk tuk mon mon pus kur kas snd bod nep san mar ben asm guj pan ori mal kan tam tel sin mya khm lao vie ind tgl msa msa amh tir orm som swa kin run nya mlg epo').split(' ');
const QT_EXTRA_LANGUAGES = 'cym eus cat lat que grn aym tat uig dzo jav'.split(' ');
function subtitleLanguage(code: number): string {
	if (code < 0x400) return QT_LANGUAGES[code] ?? QT_EXTRA_LANGUAGES[code - 128] ?? 'und';
	if (code === 0x7fff) return 'und';
	const language = [10, 5, 0].map((s) => String.fromCharCode(((code >> s) & 31) + 96)).join('');
	return /^[a-z]{3}$/.test(language) ? language : invalid('invalid subtitle language');
}
const utf8 = new TextDecoder('utf-8', { fatal: true });
function invalid(reason: string): never { throw new Error(`Invalid embedded subtitles: ${reason}`); }
const unavailable = (track: Readonly<MkvSubTrack>, reason: string): EmbeddedSubtitle => ({ ...track, cues: [], supported: false, reason });
const ascii = (v: DataView, p: number, n = 4): string => String.fromCharCode(...new Uint8Array(v.buffer, v.byteOffset + p, n));
const text = (v: DataView, p = 0): string => utf8.decode(new Uint8Array(v.buffer, v.byteOffset + p, v.byteLength - p)).replace(/\0+$/, '');
function need(v: DataView, n: number): void { if (v.byteLength < n) invalid('truncated metadata'); }
function safe(n: number): number { return Number.isSafeInteger(n) ? n : invalid('unsafe integer'); }
function uint64(v: DataView, p: number, signed = false): number {
	need(v, p + 8);
	return safe(Number(signed ? v.getBigInt64(p) : v.getBigUint64(p)));
}

/** Header-only traversal skips mdat; allocation limits apply to subtitle metadata, not movie size. */
function mp4Reader(file: Blob) {
	let metadata = 0, atomCount = 0;
	const read = async (start: number, end: number): Promise<DataView> => {
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > file.size) invalid('out-of-file read');
		return new DataView(await file.slice(start, end).arrayBuffer());
	};
	const body = async (a: Atom): Promise<DataView> => {
		const size = a.end - a.data;
		metadata += size;
		if (size > MAX_TABLE || metadata > MAX_METADATA) invalid('subtitle metadata exceeds safety limit');
		return read(a.data, a.end);
	};
	const atoms = async (start: number, end: number): Promise<readonly Atom[]> => {
		const out: Atom[] = [];
		for (let p = start; p < end;) {
			if (++atomCount > 100_000 || end - p < 8) invalid('invalid atom list');
			const h = await read(p, Math.min(p + 16, end));
			const size32 = h.getUint32(0), header = size32 === 1 ? 16 : 8;
			const size = size32 === 1 ? uint64(h, 8) : size32 || end - p;
			if (size < header || safe(p + size) > end) invalid('invalid atom size');
			out.push({ type: ascii(h, 4), data: p + header, end: p + size });
			p += size;
		}
		return out;
	};
	const children = (a: Atom): Promise<readonly Atom[]> => atoms(a.data, a.end);
	return { read, body, atoms, children };
}
type Reader = ReturnType<typeof mp4Reader>;
function one(atoms: readonly Atom[], type: string): Atom {
	const matches = atoms.filter((a) => a.type === type);
	return matches.length === 1 ? matches[0] : invalid(`missing or duplicate ${type}`);
}
function optional(atoms: readonly Atom[], type: string): Atom | undefined {
	const matches = atoms.filter((a) => a.type === type);
	if (matches.length > 1) invalid(`duplicate ${type}`);
	return matches[0];
}
function timescale(v: DataView): number {
	need(v, 24);
	if (v.getUint8(0) > 1) invalid('unsupported header version');
	const scale = v.getUint32(v.getUint8(0) === 1 ? 20 : 12);
	return scale > 0 ? scale : invalid('zero timescale');
}
function rows(v: DataView, width: number, offset = 8): number {
	need(v, offset);
	const count = v.getUint32(offset - 4);
	if (count > MAX_SAMPLES || offset + count * width !== v.byteLength) invalid('invalid sample table length');
	return count;
}

/** One unit-rate media edit with optional leading empty edits; complex edits are labeled unsupported. */
async function edits(r: Reader, trak: readonly Atom[], movieScale: number, mediaScale: number): Promise<Edit | string> {
	const edts = optional(trak, 'edts');
	if (!edts) return { offset: 0, start: 0, end: Infinity };
	const elst = optional(await r.children(edts), 'elst');
	if (!elst) return { offset: 0, start: 0, end: Infinity };
	const v = await r.body(elst);
	need(v, 8);
	const version = v.getUint8(0);
	if (version > 1) return 'Unsupported subtitle edit-list version';
	const width = version === 1 ? 20 : 12, count = rows(v, width);
	let delay = 0;
	let edit: Edit | undefined;
	for (let i = 0; i < count; i++) {
		const p = 8 + i * width;
		const duration = (version ? uint64(v, p) : v.getUint32(p)) * 1000 / movieScale;
		const time = version ? uint64(v, p + 8, true) : v.getInt32(p + 4);
		if (v.getInt16(p + width - 4) !== 1 || v.getInt16(p + width - 2) !== 0 || edit) return 'Unsupported subtitle edit list (multiple edits or non-unit rate)';
		if (time === -1) delay += duration;
		else if (time < 0) return 'Unsupported negative subtitle edit';
		else edit = { offset: delay - time * 1000 / mediaScale, start: delay, end: delay + duration };
	}
	return edit ?? (count ? 'Unsupported empty-only subtitle edit list' : { offset: 0, start: 0, end: Infinity });
}

type Mp4Track = Readonly<{
	meta: Readonly<MkvSubTrack>; tables: readonly Atom[]; scale: number; edit: Edit | string; reason?: string;
}>;
async function trackInfo(r: Reader, trak: Atom, movieScale: number): Promise<Mp4Track | undefined> {
	const t = await r.children(trak), mdia = await r.children(one(t, 'mdia'));
	const hdlr = await r.body(one(mdia, 'hdlr'));
	need(hdlr, 24);
	if (!['text', 'sbtl', 'subt', 'clcp'].includes(ascii(hdlr, 8))) return;
	const tkhd = await r.body(one(t, 'tkhd')), mdhd = await r.body(one(mdia, 'mdhd'));
	need(tkhd, 24);
	if (tkhd.getUint8(0) > 1) invalid('unsupported track-header version');
	const number = tkhd.getUint32(tkhd.getUint8(0) === 1 ? 20 : 12);
	if (!number) invalid('zero track ID');
	const scale = timescale(mdhd), langAt = mdhd.getUint8(0) === 1 ? 32 : 20;
	need(mdhd, langAt + 2);
	const lang = mdhd.getUint16(langAt);
	let language = subtitleLanguage(lang);
	const elng = optional(mdia, 'elng');
	if (elng) { const v = await r.body(elng); need(v, 4); language = text(v, 4); }
	// MP4 names are C strings; QuickTime handler names may be Pascal strings.
	let name = hdlr.byteLength > 24 ? text(hdlr, hdlr.getUint8(24) === hdlr.byteLength - 25 ? 25 : 24) : '';
	if (['SubtitleHandler', 'TextHandler'].includes(name)) name = '';
	const udta = optional(t, 'udta');
	if (udta) { const title = optional(await r.children(udta), 'name'); if (title) name = text(await r.body(title)); }
	const minf = await r.children(one(mdia, 'minf')), tables = await r.children(one(minf, 'stbl'));
	const stsd = one(tables, 'stsd'), desc = await r.read(stsd.data, Math.min(stsd.data + 8, stsd.end));
	need(desc, 8);
	const entries = await r.atoms(stsd.data + 8, stsd.end);
	if (entries.length !== desc.getUint32(4) || !entries.length) invalid('invalid sample descriptions');
	const codec = entries.map((e) => e.type).join(', '), entry = entries[0];
	let reason = entries.length !== 1 ? 'Unsupported multiple subtitle sample descriptions' : undefined;
	let isForced = false;
	if (codec === 'tx3g') {
		const sample = await r.body(entry);
		need(sample, 30);
		isForced = (sample.getUint32(8) & 0x80000000) !== 0;
		if (sample.getUint16(6) !== 1) reason = 'Unsupported subtitle data reference';
	} else reason ??= `Unsupported subtitle codec (${codec})`;
	// Track-enabled is MP4's available selection flag; it is not a Matroska default disposition.
	const meta = { number, codec, language, name, isDefault: (tkhd.getUint32(0) & 1) !== 0, isForced };
	const dinf = optional(minf, 'dinf');
	if (dinf) {
		const dref = one(await r.children(dinf), 'dref');
		const refs = await r.atoms(dref.data + 8, dref.end);
		if (refs.length !== 1 || refs[0].type !== 'url ') reason ??= 'Unsupported subtitle data reference';
		else { const ref = await r.body(refs[0]); need(ref, 4); if (!(ref.getUint32(0) & 1)) reason ??= 'External subtitle data references are unsupported'; }
	}
	return { meta, tables, scale, edit: await edits(r, t, movieScale, scale), reason };
}

type Samples = Readonly<{ sizes: readonly number[]; offsets: readonly number[]; starts: readonly number[]; durations: readonly number[] }>;
async function sampleTables(r: Reader, tables: readonly Atom[]): Promise<Samples | string> {
	if (optional(tables, 'stz2')) return 'Unsupported compact subtitle sample sizes';
	const sizes = await r.body(one(tables, 'stsz'));
	need(sizes, 12);
	const constant = sizes.getUint32(4), count = sizes.getUint32(8);
	if (count > MAX_SAMPLES || sizes.byteLength !== 12 + (constant ? 0 : count * 4)) invalid('invalid subtitle sample sizes');
	const sampleSizes = Array.from({ length: count }, (_, i) => constant || sizes.getUint32(12 + i * 4));
	const stsc = await r.body(one(tables, 'stsc')), stts = await r.body(one(tables, 'stts'));
	const chunks = optional(tables, 'co64') ?? one(tables, 'stco');
	if (chunks.type === 'co64' && optional(tables, 'stco')) invalid('duplicate chunk offset tables');
	const offsets = await r.body(chunks), chunkCount = rows(offsets, chunks.type === 'co64' ? 8 : 4);
	const runs = rows(stsc, 12), timeRuns = rows(stts, 8);
	const sampleOffsets: number[] = [], starts: number[] = [], durations: number[] = [];
	let time = 0;
	for (let i = 0; i < timeRuns; i++) {
		const n = stts.getUint32(8 + i * 8), duration = stts.getUint32(12 + i * 8);
		if (!n || starts.length + n > count) invalid('invalid subtitle timing count');
		for (let j = 0; j < n; j++) { starts.push(time); durations.push(duration); time = safe(time + duration); }
	}
	if (starts.length !== count) invalid('subtitle timing/sample mismatch');
	let run = 0;
	for (let i = 0; i < runs; i++) {
		const first = stsc.getUint32(8 + i * 12);
		if ((i === 0 && first !== 1) || (i > 0 && first <= stsc.getUint32(8 + (i - 1) * 12)) || first > chunkCount || !stsc.getUint32(12 + i * 12)) invalid('invalid subtitle chunk mapping');
		if (stsc.getUint32(16 + i * 12) !== 1) return 'Unsupported subtitle sample-description mapping';
	}
	if (chunkCount && !runs) invalid('missing subtitle chunk mapping');
	for (let chunk = 1; chunk <= chunkCount; chunk++) {
		while (run + 1 < runs && stsc.getUint32(8 + (run + 1) * 12) <= chunk) run++;
		let pos = chunks.type === 'co64' ? uint64(offsets, 8 + (chunk - 1) * 8) : offsets.getUint32(8 + (chunk - 1) * 4);
		const n = stsc.getUint32(12 + run * 12);
		if (sampleOffsets.length + n > count) invalid('subtitle chunk/sample mismatch');
		for (let j = 0; j < n; j++) { const size = sampleSizes[sampleOffsets.length]; sampleOffsets.push(pos); pos = safe(pos + size); }
	}
	if (sampleOffsets.length !== count) invalid('subtitle chunk/sample mismatch');
	const ctts = optional(tables, 'ctts');
	if (ctts) {
		const v = await r.body(ctts), n = rows(v, 8);
		if (v.getUint8(0) > 1) return 'Unsupported subtitle composition-time version';
		let index = 0;
		for (let i = 0; i < n; i++) {
			const repeat = v.getUint32(8 + i * 8), offset = v.getUint8(0) ? v.getInt32(12 + i * 8) : v.getUint32(12 + i * 8);
			if (!repeat || index + repeat > count) invalid('invalid composition-time count');
			for (let j = 0; j < repeat; j++) { starts[index] = safe(starts[index] + offset); index++; }
		}
		if (index !== count) invalid('composition-time/sample mismatch');
	}
	return { sizes: sampleSizes, offsets: sampleOffsets, starts, durations };
}

function timedText(v: DataView): string {
	need(v, 2);
	const size = v.getUint16(0);
	need(v, 2 + size);
	if (!size) return '';
	const b = new Uint8Array(v.buffer, v.byteOffset + 2, size);
	const encoding = size >= 2 && b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : size >= 2 && b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : 'utf-8';
	return canon(new TextDecoder(encoding, { fatal: true }).decode(b));
}
/** An MP4's subtitle tracks from its metadata: no sample is read. */
async function mp4Tracks(r: Reader, size: number) {
	const top = await r.atoms(0, size);
	const moov = await r.children(one(top, 'moov')), mvhd = await r.body(one(moov, 'mvhd'));
	const movieScale = timescale(mvhd), fragmented = new Set<number>();
	const mvex = optional(moov, 'mvex');
	if (mvex) for (const a of await r.children(mvex)) if (a.type === 'trex') { const v = await r.body(a); need(v, 8); fragmented.add(v.getUint32(4)); }
	for (const a of top.filter((a) => a.type === 'moof')) {
		for (const traf of (await r.children(a)).filter((a) => a.type === 'traf')) {
			const v = await r.body(one(await r.children(traf), 'tfhd')); need(v, 8); fragmented.add(v.getUint32(4));
		}
	}
	const tracks: Mp4Track[] = [], chapterTracks = new Set<number>(), traks = moov.filter((a) => a.type === 'trak');
	for (const a of traks) {
		const tref = optional(await r.children(a), 'tref');
		if (!tref) continue;
		const chap = optional(await r.children(tref), 'chap');
		if (!chap) continue;
		const ids = await r.body(chap);
		if (ids.byteLength % 4) invalid('invalid chapter track references');
		for (let p = 0; p < ids.byteLength; p += 4) chapterTracks.add(ids.getUint32(p));
	}
	for (const a of traks) { const track = await trackInfo(r, a, movieScale); if (track && !chapterTracks.has(track.meta.number)) tracks.push(track); }
	if (new Set(tracks.map((t) => t.meta.number)).size !== tracks.length) invalid('duplicate subtitle track IDs');
	const reasonOf = (track: Mp4Track) => track.reason ?? (fragmented.has(track.meta.number) ? 'Fragmented MP4 subtitles are unsupported' : undefined) ?? (typeof track.edit === 'string' ? track.edit : undefined);
	return { top, tracks, reasonOf };
}
async function mp4Subtitles(file: Blob, progress?: (n: number) => void): Promise<readonly EmbeddedSubtitle[]> {
	const r = mp4Reader(file), { top, tracks, reasonOf } = await mp4Tracks(r, file.size);
	const out: EmbeddedSubtitle[] = [], media = top.filter((a) => a.type === 'mdat');
	for (const [index, track] of tracks.entries()) {
		const reason = reasonOf(track);
		if (reason) { out.push(unavailable(track.meta, reason)); continue; }
		const samples = await sampleTables(r, track.tables);
		if (typeof samples === 'string') { out.push(unavailable(track.meta, samples)); continue; }
		const edit = track.edit as Edit, cues: SubCue[] = [];
		let payloadBytes = 0;
		for (let i = 0; i < samples.sizes.length; i++) {
			const size = samples.sizes[i], pos = samples.offsets[i];
			payloadBytes += size;
			if (size > (1 << 20) || payloadBytes > MAX_METADATA) invalid('subtitle payload exceeds safety limit');
			if (!media.some((m) => pos >= m.data && safe(pos + size) <= m.end)) invalid('subtitle sample is outside mdat');
			const start = Math.max(edit.start, samples.starts[i] * 1000 / track.scale + edit.offset);
			const end = Math.min(edit.end, (samples.starts[i] + samples.durations[i]) * 1000 / track.scale + edit.offset);
			if (size && end > start) { const text = timedText(await r.read(pos, pos + size)); if (text) cues.push({ start: Math.round(start), end: Math.round(end), text }); }
			progress?.((index + (i + 1) / samples.sizes.length) / tracks.length);
		}
		cues.sort((a, b) => a.start - b.start);
		out.push({ ...track.meta, cues, supported: true });
	}
	return out;
}

type EbmlElement = Readonly<{ id: number; data: number; end: number }>;
/** Validate just Matroska's structural metadata. The existing helper remains the only block scan. */
async function matroskaMetadata(file: Blob): Promise<ReadonlyMap<number, string>> {
	const header = async (pos: number, end: number): Promise<EbmlElement> => {
		const b = new Uint8Array(await file.slice(pos, Math.min(pos + 12, end)).arrayBuffer());
		const vint = (at: number, id: boolean): readonly [number, number] => {
			if (!b[at]) return invalid('truncated EBML header');
			const width = Math.clz32(b[at]) - 23;
			if (width > (id ? 4 : 8) || at + width > b.length) invalid('invalid EBML integer');
			let value = id ? b[at] : b[at] & (0xff >> width), unknown = !id && value === (0xff >> width);
			for (let i = 1; i < width; i++) { value = value * 256 + b[at + i]; unknown &&= b[at + i] === 0xff; }
			return [unknown ? -1 : safe(value), width];
		};
		const [id, idWidth] = vint(0, true), [size, sizeWidth] = vint(idWidth, false), data = pos + idWidth + sizeWidth;
		const stop = size < 0 ? end : safe(data + size);
		if (stop > end) invalid('truncated EBML element');
		return { id, data, end: stop };
	};
	const children = async (parent: EbmlElement): Promise<readonly EbmlElement[]> => {
		const out: EbmlElement[] = [];
		for (let p = parent.data; p < parent.end;) {
			if (out.length > 100_000) invalid('too many EBML metadata elements');
			const child = await header(p, parent.end); out.push(child); p = child.end;
		}
		return out;
	};
	const ebml = await header(0, file.size);
	if (ebml.id !== 0x1a45dfa3) invalid('not an EBML file');
	let segment: EbmlElement | undefined;
	for (let p = ebml.end; p < file.size;) {
		const e = await header(p, file.size);
		if (e.id === 0x18538067) { segment = e; break; }
		p = e.end;
	}
	if (!segment) invalid('missing Matroska segment');
	let tracks: EbmlElement | undefined, trackSeek: number | undefined;
	for (let p = segment.data, count = 0; p < segment.end && count < 100_000; count++) {
		const e = await header(p, segment.end);
		if (e.id === 0x1654ae6b) { tracks = e; break; }
		if (e.id === 0x114d9b74) {
			for (const seek of await children(e)) if (seek.id === 0x4dbb) {
				let id = 0, pos = 0;
				for (const f of await children(seek)) if (f.id === 0x53ab || f.id === 0x53ac) {
					if (f.end - f.data > 8) invalid('invalid Matroska seek');
					const value = safe(new Uint8Array(await file.slice(f.data, f.end).arrayBuffer()).reduce((n, b) => n * 256 + b, 0));
					if (f.id === 0x53ab) id = value; else pos = value;
				}
				if (id === 0x1654ae6b) trackSeek = segment.data + pos;
			}
		}
		if (e.id === 0x1f43b675 && trackSeek !== undefined) {
			const target = await header(trackSeek, segment.end);
			if (target.id !== 0x1654ae6b) invalid('invalid Tracks seek');
			tracks = target; break;
		}
		p = e.end;
	}
	if (!tracks) invalid('missing Matroska Tracks');
	if (tracks.end - tracks.data > MAX_TABLE) invalid('Matroska Tracks exceeds safety limit');
	const reasons = new Map<number, string>();
	for (const entry of await children(tracks)) if (entry.id === 0xae) {
		const fields = await children(entry), numberField = fields.find((e) => e.id === 0xd7);
		if (!numberField || numberField.end - numberField.data > 8) invalid('missing Matroska track number');
		const number = safe(new Uint8Array(await file.slice(numberField.data, numberField.end).arrayBuffer()).reduce((n, b) => n * 256 + b, 0));
		if (fields.some((f) => f.id === 0x6d80)) reasons.set(number, 'Compressed or encrypted Matroska subtitles are unsupported');
		if (fields.some((f) => [0x23314f, 0x537f, 0x56aa].includes(f.id))) reasons.set(number, 'Matroska subtitle track timing overrides are unsupported');
	}
	return reasons;
}

/** MKV/WebM UTF8/ASS/SSA and non-fragmented MP4/M4V/MOV tx3g (mov_text), rendered text-only.
 * Other embedded subtitle codecs remain in the inventory with an explicit reason. */
export async function embeddedSubtitles(file: File, onProgress?: (n: number) => void): Promise<readonly EmbeddedSubtitle[]> {
	return (await readEmbedded(file, onProgress)).map(({ file: _, ...track }) => track);
}

/** The text tracks that can be read, as they describe themselves, from the file's head and metadata alone. */
export async function embeddedSubtitleTracks(file: File): Promise<readonly Readonly<MkvSubTrack>[]> {
	if (/\.(mkv|webm)$/i.test(file.name)) {
		const reasons = await matroskaMetadata(file);
		return (await mkvSubtitleTracks(file)).filter((t) => /^S_TEXT\/(UTF8|ASS|SSA)$/.test(t.codec) && !reasons.has(t.number));
	}
	if (!/\.(mp4|m4v|mov)$/i.test(file.name)) return [];
	const { tracks, reasonOf } = await mp4Tracks(mp4Reader(file), file.size);
	return tracks.filter((t) => !reasonOf(t)).map((t) => t.meta);
}

/** The text tracks that can be read, each with its file as the pipeline takes one: Matroska's own SRT or ASS, with its
 * styles, or the cues of MP4's tx3g as SRT. A Matroska file is read through. */
export async function embeddedSubtitleFiles(file: File, onProgress?: (n: number) => void): Promise<readonly (EmbeddedSubtitle & { readonly text: string })[]> {
	return (await readEmbedded(file, onProgress)).flatMap(({ file: text, ...track }) => (track.supported ? [{ ...track, text: text ?? srtOf(track.cues) }] : []));
}

async function readEmbedded(file: File, onProgress?: (n: number) => void): Promise<readonly (EmbeddedSubtitle & { readonly file?: string })[]> {
	onProgress?.(0);
	let result: readonly (EmbeddedSubtitle & { readonly file?: string })[];
	if (/\.(mkv|webm)$/i.test(file.name)) {
		const reasons = await matroskaMetadata(file);
		const tracks = await mkvSubtitleTracks(file);
		if (tracks.some((t) => !Number.isSafeInteger(t.number) || t.number < 1 || !t.codec) || new Set(tracks.map((t) => t.number)).size !== tracks.length) invalid('invalid Matroska subtitle tracks');
		const supported = tracks.filter((t) => /^S_TEXT\/(UTF8|ASS|SSA)$/.test(t.codec) && !reasons.has(t.number));
		const extracted = await mkvSubtitles(file, supported.map((t) => t.number), onProgress);
		result = tracks.map((t) => reasons.has(t.number) ? unavailable(t, reasons.get(t.number)!) : /^S_TEXT\/(UTF8|ASS|SSA)$/.test(t.codec)
			? { ...t, cues: extracted.get(t.number)?.cues ?? [], file: extracted.get(t.number)?.file, supported: true }
			: unavailable(t, `Unsupported subtitle codec (${t.codec})${/^S_(HDMV\/PGS|VOBSUB|IMAGE\/|DVBSUB)/.test(t.codec) ? '; image subtitles require OCR' : ''}`));
	} else if (/\.(mp4|m4v|mov)$/i.test(file.name)) result = await mp4Subtitles(file, onProgress);
	else result = [];
	onProgress?.(1);
	return result;
}