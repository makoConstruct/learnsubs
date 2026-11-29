import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, openAsBlob, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkvSubtitles, mkvSubtitleTracks } from './mkv';
import { assText, parseTimed, type SubCue } from './parse';

const CLIP = '../work/B_kaworu/clip.mkv';
const FIX = 'src/lib/render/fixtures/B_kaworu';
let dir: string;
const ff = (...args: string[]) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);
const at = (name: string) => join(dir, name);

/** The clip (or a generated stand-in) with the Japanese and English subtitles; English as `en` codec. */
function mux(name: string, en: 'srt' | 'ass') {
	const video = existsSync(CLIP) ? ['-i', CLIP] : ['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=200'];
	ff(...video, '-i', `${FIX}.src.srt`, '-i', `${FIX}.en.srt`, '-map', '0:v', '-map', '0:a:0?', '-map', '1', '-map', '2',
		'-c:v', existsSync(CLIP) ? 'copy' : 'libx264', '-c:a', 'copy', '-c:s:0', 'srt', '-c:s:1', en,
		'-metadata:s:s:0', 'language=jpn', '-metadata:s:s:1', 'language=eng', '-metadata:s:s:1', 'title=English',
		'-disposition:s:0', '0', '-disposition:s:1', 'default', at(name));
}

/** The Dialogue lines of an .ass file, as the fields of its Format line name them. */
function assCues(src: string): SubCue[] {
	const time = (s: string) => {
		const [h, m, sec] = s.trim().split(':').map(Number);
		return Math.round(((h * 60 + m) * 60 + sec) * 1000);
	};
	let fields: string[] = [];
	const cues: SubCue[] = [];
	for (const line of src.replace(/\r/g, '').split('\n')) {
		if (line.startsWith('Format:')) fields = line.slice(7).split(',').map((f) => f.trim().toLowerCase());
		else if (line.startsWith('Dialogue:')) {
			const parts = line.slice(9).split(',');
			const v = [...parts.slice(0, fields.length - 1), parts.slice(fields.length - 1).join(',')];
			const get = (k: string) => v[fields.indexOf(k)];
			cues.push({ start: time(get('start')), end: time(get('end')), text: assText(get('text')) });
		}
	}
	return cues;
}
const read = (src: string, ext: string) => (ext === 'ass' ? assCues(src) : parseTimed(src));

/** What ffmpeg extracts for subtitle stream n. */
function extracted(mkv: string, n: number, ext: string): SubCue[] {
	const out = at(`${mkv}.${n}.${ext}`);
	ff('-i', at(mkv), '-map', `0:s:${n}`, out);
	return read(readFileSync(out, 'utf8'), ext);
}

function same(a: SubCue[], b: SubCue[], tol: number) {
	expect(a.length).toBe(b.length);
	a.forEach((c, i) => {
		expect(Math.abs(c.start - b[i].start), `start of ${i}`).toBeLessThanOrEqual(tol);
		expect(Math.abs(c.end - b[i].end), `end of ${i}`).toBeLessThanOrEqual(tol);
		expect(c.text).toBe(b[i].text);
	});
}

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), 'mkv-'));
	mux('srt.mkv', 'srt');
	mux('ass.mkv', 'ass');
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('mkvSubtitleTracks', () => {
	it('lists the subtitle tracks with language, codec and flags', async () => {
		const ts = await mkvSubtitleTracks(await openAsBlob(at('ass.mkv')));
		expect(ts.map(({ codec, language, name, isDefault }) => ({ codec, language, name, isDefault }))).toEqual([
			{ codec: 'S_TEXT/UTF8', language: 'jpn', name: '', isDefault: false },
			{ codec: 'S_TEXT/ASS', language: 'eng', name: 'English', isDefault: true }
		]);
	});
});

describe('mkvSubtitles', () => {
	for (const [mkv, enExt] of [['srt.mkv', 'srt'], ['ass.mkv', 'ass']] as const)
		for (const chunk of [16 << 20, 64 << 10])
			it(`matches ffmpeg's extraction of ${mkv} (${chunk >> 10} KB chunks)`, async () => {
				const f = await openAsBlob(at(mkv));
				const ts = await mkvSubtitleTracks(f);
				let last = 0;
				const got = await mkvSubtitles(f, ts.map((t) => t.number), (p) => (expect(p).toBeGreaterThanOrEqual(last), (last = p)), chunk);
				expect(last).toBe(1);
				for (const [n, ext] of [[0, 'srt'], [1, enExt]] as const) {
					const sub = got.get(ts[n].number)!;
					const tol = ext === 'ass' ? 10 : 1;
					expect(sub.ext).toBe(ext);
					expect(sub.cues.length).toBeGreaterThan(20);
					same(sub.cues, extracted(mkv, n, ext), tol);
					same(read(sub.file, sub.ext), sub.cues, tol);
				}
			}, 60_000);

	it("reads a WebVTT track as ffmpeg muxes one (Te Papa's English for He Paki Taonga i a Māui, no hours, &nbsp;)", async () => {
		const vtt = 'src/lib/subs/fixtures/paki-taonga.en.vtt';
		ff('-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=420', '-i', vtt, '-map', '0:v', '-map', '1', '-c:v', 'libx264',
			'-c:s', 'copy', '-metadata:s:s:0', 'language=eng', at('vtt.mkv'));
		const f = await openAsBlob(at('vtt.mkv'));
		const ts = await mkvSubtitleTracks(f);
		expect(ts.map((t) => t.codec)).toEqual(['D_WEBVTT/SUBTITLES']); // WebM's form: each block its identifier and settings lines, then the payload
		const sub = (await mkvSubtitles(f, [ts[0].number])).get(ts[0].number)!;
		expect(sub.ext).toBe('srt');
		same(sub.cues, parseTimed(readFileSync(vtt, 'utf8')), 1);
		same(read(sub.file, 'srt'), sub.cues, 1);
		expect(sub.file).not.toContain('&nbsp;');
		expect(sub.file).toContain('until the tree crashed to the ground.\u00a0');
	}, 60_000);

	it('ignores non-text and unrequested tracks', async () => {
		const f = await openAsBlob(at('srt.mkv'));
		const ts = await mkvSubtitleTracks(f);
		expect([...(await mkvSubtitles(f, [ts[1].number, 1])).keys()]).toEqual([ts[1].number]);
	});

	it('reads SimpleBlocks in unknown-size Segments and Clusters, at any chunk size', async () => {
		const f = new Blob([live()]);
		expect(await mkvSubtitleTracks(f)).toEqual([{ number: 1, codec: 'S_TEXT/UTF8', language: 'eng', name: '', isDefault: true, isForced: false }]);
		for (const chunk of [3, 17, 1 << 20]) {
			const got = (await mkvSubtitles(f, [1, 2], undefined, chunk)).get(1)!;
			expect(got.cues).toEqual([
				{ start: 1500, end: 3000, text: 'Hello' },
				{ start: 3000, end: 4900, text: 'World\nagain' },
				{ start: 4900, end: 6900, text: 'Last' }
			]);
			expect(parseTimed(got.file)).toEqual(got.cues);
		}
	});

	it('scans the clip quickly', async () => {
		const f = await openAsBlob(at('srt.mkv'));
		const t = performance.now();
		await mkvSubtitles(f, (await mkvSubtitleTracks(f)).map((s) => s.number));
		const dt = performance.now() - t;
		console.log(`${(f.size / 1e6).toFixed(1)} MB scanned in ${dt.toFixed(0)} ms (${(f.size / 1e6 / (dt / 1000)).toFixed(0)} MB/s)`);
		expect(dt).toBeLessThan(5000);
	});
});

/** A hand-built live-style file: unknown-size Segment and Clusters, SimpleBlocks without durations. */
function live(): Uint8Array<ArrayBuffer> {
	const enc = (s: string) => [...new TextEncoder().encode(s)];
	const id = (n: number) => [...Array(4)].map((_, i) => (n >>> (24 - 8 * i)) & 0xff).filter((b, i, a) => a.slice(0, i + 1).some(Boolean));
	const el = (n: number, body: number[]) => [...id(n), 0x10, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff, ...body];
	const open = (n: number) => [...id(n), 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
	const block = (track: number, rel: number, body: number[]) => el(0xa3, [0x80 | track, (rel >> 8) & 0xff, rel & 0xff, 0x80, ...body]);
	return new Uint8Array([
		...el(0x1a45dfa3, el(0x4282, enc('matroska'))),
		...open(0x18538067),
		...el(0x1549a966, el(0x2ad7b1, [0x0f, 0x42, 0x40])),
		...el(0x1654ae6b, [
			...el(0xae, [...el(0xd7, [1]), ...el(0x83, [0x11]), ...el(0x86, enc('S_TEXT/UTF8'))]),
			...el(0xae, [...el(0xd7, [2]), ...el(0x83, [1]), ...el(0x86, enc('V_TEST'))])
		]),
		...open(0x1f43b675),
		...el(0xe7, [0x03, 0xe8]),
		...block(2, 0, Array(1000).fill(7)),
		...block(1, 500, enc('Hello')),
		...block(1, 2000, enc('<i>World</i>\nagain')),
		...open(0x1f43b675),
		...el(0xe7, [0x13, 0x88]),
		...block(1, -100, enc('Last')),
		...el(0x1c53bb6b, Array(50).fill(0))
	]);
}
