import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decimate, filmIndex, filmTables, indexedMeta } from './film-index';
import { MAX_INDEX } from './meta';

// VBR films made by ffmpeg: 8 s of busy test pattern, 8 s of still grey, 8 s busy again, a keyframe every 2 s, with
// sound, in the containers a source may put on.
let directory: string;
const films: Record<string, string> = {};
beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-index-'));
	const parts = ['busy1', 'still', 'busy2'].map((n) => join(directory, `${n}.mkv`)), list = join(directory, 'list.txt');
	const x264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '24', '-g', '48', '-keyint_min', '48', '-sc_threshold', '0', '-c:a', 'aac'];
	const make = (src: string, out: string, rate: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `${src}s=320x180:r=24:d=8`,
		'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=8', ...x264, ...rate, out]);
	make('testsrc2=', parts[0], ['-b:v', '2M']);
	make('color=c=gray:', parts[1], ['-crf', '35']);
	make('testsrc2=', parts[2], ['-b:v', '2M']);
	writeFileSync(list, parts.map((p) => `file '${p}'`).join('\n'));
	const concat = (out: string, extra: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', ...extra, out]);
	concat(films.faststart = join(directory, 'faststart.mp4'), ['-movflags', '+faststart']);
	concat(films.moovLast = join(directory, 'moov-last.mp4'), []);
	concat(films.mkv = join(directory, 'film.mkv'), []);
	execFileSync('ffmpeg', ['-v', 'error', '-i', films.mkv, '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-g', '48', '-keyint_min', '48',
		'-b:v', '1M', '-c:a', 'libopus', films.webm = join(directory, 'film.webm')]);
}, 60_000);
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** ffprobe's video keyframes: [seconds, byte offset of the packet]. */
function keyframes(path: string): [number, number][] {
	const csv = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,pos,flags', '-of', 'csv=p=0', path], { encoding: 'utf8' });
	return csv.trim().split('\n').map((l) => l.split(',')).filter((f) => f[2]?.startsWith('K')).map((f) => [Number(f[0]), Number(f[1])] as [number, number]).sort((a, b) => a[0] - b[0]);
}
/** A Blob that counts the bytes read from it. */
function counted(path: string) {
	const blob = new Blob([readFileSync(path)]), stats = { bytes: 0, reads: 0 };
	const wrap = { size: blob.size, slice: (a?: number, z?: number) => { const s = blob.slice(a, z); stats.bytes += s.size; stats.reads++; return s; } };
	return { blob: wrap as unknown as Blob, stats };
}

describe('a film’s index from its container', () => {
	it.each(['faststart', 'moovLast', 'mkv', 'webm'])('%s: one entry per keyframe, at the keyframe’s time, within one keyframe of its bytes', async (name) => {
		const { blob, stats } = counted(films[name]), keys = keyframes(films[name]);
		const index = (await filmIndex(blob))!;
		expect(index).not.toBeNull();
		expect(index).toHaveLength(keys.length);
		for (const [k, [t, b]] of index.entries()) {
			expect(t).toBeCloseTo(keys[k][0], 1);
			// MP4's sample tables give the keyframe's own bytes; Matroska's Cues its cluster's, which starts at most a
			// keyframe before it.
			if (name.endsWith('mkv') || name === 'webm') {
				expect(b).toBeLessThanOrEqual(keys[k][1]);
				expect(b).toBeGreaterThan(keys[k - 1]?.[1] ?? -1);
			} else expect(b).toBe(keys[k][1]);
		}
		// The film is VBR: the still stretch takes far fewer bytes a second than the busy ones around it.
		const rate = (a: number, z: number) => (index[z][1] - index[a][1]) / (index[z][0] - index[a][0]);
		expect(rate(0, 4)).toBeGreaterThan(5 * rate(4, 8));
		expect(stats.bytes).toBeLessThan(readFileSync(films[name]).length / 2); // its tables, not the film
	});

	it('has none for what it can’t read, and gives up on a read that doesn’t come', async () => {
		expect(await filmIndex(new Blob([new Uint8Array(4096)]))).toBeNull();
		const blob = new Blob([readFileSync(films.faststart)]);
		const stuck = { size: blob.size, slice: () => ({ arrayBuffer: () => new Promise(() => {}) }) } as unknown as Blob;
		const t = performance.now();
		expect(await filmIndex(stuck, 50)).toBeNull();
		expect(performance.now() - t).toBeLessThan(1000);
	});

	it('has none for a Matroska film without Cues, or whose Cues no SeekHead points to', async () => {
		const piped = execFileSync('ffmpeg', ['-v', 'error', '-i', films.mkv, '-c', 'copy', '-f', 'matroska', 'pipe:1'], { maxBuffer: 64 << 20 });
		expect(await filmIndex(new Blob([piped]))).toBeNull(); // written to a pipe: no Cues
		const mkv = readFileSync(films.mkv), seek = mkv.indexOf(Buffer.from([0x53, 0xab, 0x84, 0x1c, 0x53, 0xbb, 0x6b])); // SeekID Cues
		expect(seek).toBeGreaterThan(0);
		mkv[seek + 6] = 0x6c; // now the SeekHead points to an element that isn't there
		expect(await filmIndex(new Blob([mkv]))).toBeNull();
	});

	// A minimal MP4: one video track whose sample tables are given.
	const be = (...xs: number[]) => { const b = new Uint8Array(4 * xs.length), v = new DataView(b.buffer); xs.forEach((x, k) => v.setUint32(4 * k, x)); return b; };
	const box = (type: string, ...parts: Uint8Array[]) => {
		const len = 8 + parts.reduce((n, p) => n + p.length, 0), out = new Uint8Array(len);
		new DataView(out.buffer).setUint32(0, len);
		out.set(new TextEncoder().encode(type), 4);
		parts.reduce((at, p) => (out.set(p, at), at + p.length), 8);
		return out;
	};
	const mp4 = (o: { stts: number[]; stsc: number[]; stsz: number[]; stco: number[] }) => new Blob([box('ftyp', new TextEncoder().encode('isom'), be(0)),
		box('moov', box('trak', box('mdia', box('mdhd', be(0, 0, 0, 1000, 0)), box('hdlr', be(0, 0), new TextEncoder().encode('vide')),
			box('minf', box('stbl', box('stts', be(0, ...o.stts)), box('stsc', be(0, ...o.stsc)), box('stsz', be(0, ...o.stsz)), box('stco', be(0, ...o.stco)))))))]);
	it('holds an MP4’s counts to what its tables hold', async () => {
		// stsz claims a billion samples and holds three; stts times three of a second each, in one chunk at 1000.
		const film = mp4({ stts: [1, 3, 1000], stsc: [1, 1, 3, 1], stsz: [0, 1e9, 100, 200, 300], stco: [1, 1000] });
		expect(await filmIndex(film)).toEqual([[0, 1000], [1, 1100], [2, 1300]]);
	});
	it('walks a crafted MP4’s endless samples within its time and memory', async () => {
		// Every sample a keyframe of 100 bytes, 25 a second, 2³² − 1 of them, all in one chunk.
		const film = mp4({ stts: [1, 0xffffffff, 40], stsc: [1, 1, 0xffffffff, 1], stsz: [100, 0xffffffff], stco: [1, 1000] });
		const t = performance.now(), index = await filmIndex(film, 200);
		expect(performance.now() - t).toBeLessThan(1500);
		expect(index === null || index.length <= MAX_INDEX).toBe(true);
	});

	it('goes in the meta the source sends, which keeps everything else', async () => {
		const meta = { kind: 'plain' as const, title: 'Film', subtitles: [] };
		const blob = new Blob([readFileSync(films.faststart)]);
		expect(await indexedMeta(blob, meta)).toEqual({ ...meta, index: await filmIndex(blob) });
		expect(await indexedMeta(new Blob([new Uint8Array(4096)]), meta)).toEqual(meta);
		const mkv = new Blob([readFileSync(films.mkv)]);
		expect(await indexedMeta(mkv, meta)).toEqual({ ...meta, ...(await filmTables(mkv)) });
	});

	it.each(['mkv', 'webm'])('%s: says where its Cues are, the whole element, as the SeekHead has them', async (name) => {
		const bytes = readFileSync(films[name]), { cues } = await filmTables(new Blob([bytes]));
		expect(cues).not.toBeNull();
		const [a, z] = cues!;
		expect(bytes.readUInt32BE(a)).toBe(0x1c53bb6b); // the Cues element's ID
		expect(z).toBeLessThanOrEqual(bytes.length);
		expect(bytes.lastIndexOf(Buffer.from([0x1c, 0x53, 0xbb, 0x6b]))).toBe(a); // after the clusters, as ffmpeg writes them
		expect(z - a).toBeLessThan(64 << 10); // a few CuePoints: a piece holds them
		for (const film of ['faststart', 'moovLast']) expect((await filmTables(new Blob([readFileSync(films[film])]))).cues).toBeNull();
	});

	it('keeps at most one entry a second and MAX_INDEX in all', () => {
		expect(decimate([[0, 10], [0.5, 20], [1, 30], [1.2, 40], [2.5, 50]])).toEqual([[0, 10], [1, 30], [2.5, 50]]);
		const long = decimate(Array.from({ length: 3 * MAX_INDEX }, (_, i) => [i, i * 100] as [number, number]))!;
		expect(long.length).toBeLessThanOrEqual(MAX_INDEX);
		expect(long.length).toBeGreaterThan(MAX_INDEX / 2);
		expect(decimate([])).toBeNull();
	});
});
