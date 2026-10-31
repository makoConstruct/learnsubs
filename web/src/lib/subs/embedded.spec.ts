import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, openAsBlob, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { embeddedSubtitleFiles, embeddedSubtitleTracks, embeddedSubtitles } from './embedded';
import { mkvSubtitles } from './mkv';

vi.mock('./mkv', async (original) => {
	const real = await original<typeof import('./mkv')>();
	return { ...real, mkvSubtitles: vi.fn(real.mkvSubtitles) };
});

let dir: string;
const at = (name: string): string => join(dir, name);
const ff = (...args: string[]): void => { execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]); };
const file = async (name: string): Promise<File> => new File([await openAsBlob(at(name))], name);
const srt = '1\n00:00:00,500 --> 00:00:01,750\n<i>Hello</i>\n世界\n\n2\n00:00:03,125 --> 00:00:03,875\nAgain\n';
const expected = [{ start: 500, end: 1750, text: 'Hello\n世界' }, { start: 3125, end: 3875, text: 'Again' }];

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), 'embedded-'));
	writeFileSync(at('one.srt'), srt);
	writeFileSync(at('two.srt'), srt.replace('Hello', 'Bonjour'));
	for (const ext of ['mkv', 'mp4', 'm4v', 'mov']) {
		ff('-f', 'lavfi', '-i', 'color=size=32x32:rate=5:duration=4', '-i', at('one.srt'), '-i', at('two.srt'),
			'-map', '0:v', '-map', '1', '-map', '2', '-c:v', 'libx264', '-c:s', ext === 'mkv' ? 'srt' : 'mov_text',
			...(ext === 'mov' ? ['-tag:s', 'tx3g'] : []),
			'-metadata:s:s:0', 'language=jpn', '-metadata:s:s:0', 'title=Japanese', '-metadata:s:s:0', 'handler_name=Japanese handler',
			'-metadata:s:s:1', 'language=eng', '-metadata:s:s:1', 'title=English',
			'-disposition:s:0', 'default', '-disposition:s:1', 'forced', at(`text.${ext}`));
	}
	ff('-i', at('text.mkv'), '-map', '0', '-c', 'copy', '-c:s', 'ass', at('ass.mkv'));
	ff('-i', at('text.mp4'), '-map', '0', '-c', 'copy', '-tag:s', 'text', at('legacy.mov'));
	ff('-i', at('text.mkv'), '-map', '0:v', '-c', 'copy', at('none.mp4'));
	ff('-i', at('text.mkv'), '-map', '0:v', '-c:v', 'libvpx-vp9', at('none.webm'));
	ff('-i', at('text.mp4'), '-map', '0', '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov', at('fragmented.mp4'));
	ff('-i', at('text.mp4'), '-map', '0', '-c', 'copy', '-output_ts_offset', '1.25', at('delayed.mp4'));
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('embedded subtitles from original media', () => {
	for (const ext of ['mkv', 'mp4']) it(`lists a ${ext}'s text tracks without reading them`, async () => {
		vi.mocked(mkvSubtitles).mockClear();
		const tracks = await embeddedSubtitleTracks(await file(`text.${ext}`));
		expect(tracks.map((t) => [t.language, t.name])).toEqual([['jpn', 'Japanese'], ['eng', 'English']]);
		expect(mkvSubtitles).not.toHaveBeenCalled();
		expect(await embeddedSubtitleTracks(await file('none.mp4'))).toEqual([]);
	});
	it('gives a text track\'s file as the pipeline takes one, and only with embeddedSubtitleFiles', async () => {
		const [mkv] = await embeddedSubtitleFiles(await file('text.mkv')), [mp4] = await embeddedSubtitleFiles(await file('text.mp4')), [ass] = await embeddedSubtitleFiles(await file('ass.mkv'));
		expect(mkv.text).toContain('00:00:00,500 --> 00:00:01,750\n<i>Hello</i>\n世界');
		expect(mp4.text).toBe('1\n00:00:00,500 --> 00:00:01,750\nHello\n世界\n\n2\n00:00:03,125 --> 00:00:03,875\nAgain\n');
		expect(ass.text).toContain('[V4+ Styles]');
		expect((await embeddedSubtitles(await file('text.mkv')))[0]).not.toHaveProperty('file');
		expect(await embeddedSubtitleFiles(await file('none.mp4'))).toEqual([]);
	});
	for (const ext of ['mkv', 'mp4', 'm4v', 'mov']) it(`extracts every text track with timing and metadata from FFmpeg ${ext}`, async () => {
		const progress: number[] = [], got = await embeddedSubtitles(await file(`text.${ext}`), (n) => progress.push(n));
		expect(got).toHaveLength(2);
		expect(got.map((t) => ({ language: t.language, name: t.name, isDefault: t.isDefault, isForced: t.isForced, supported: t.supported }))).toEqual([
			{ language: 'jpn', name: ext === 'm4v' ? 'Japanese handler' : 'Japanese', isDefault: true, isForced: false, supported: true },
			// FFmpeg preserves the forced disposition in MKV, but does not write tx3g displayFlags.
			{ language: 'eng', name: ext === 'm4v' ? '' : 'English', isDefault: false, isForced: ext === 'mkv', supported: true }
		]);
		expect(got[0].cues).toEqual(expected);
		expect(got[1].cues).toEqual(expected.map((c) => ({ ...c, text: c.text.replace('Hello', 'Bonjour') })));
		expect(got[0].codec).toBe(ext === 'mkv' ? 'S_TEXT/UTF8' : 'tx3g');
		expect(got[0].number).not.toBe(got[1].number);
		expect(progress[0]).toBe(0);
		expect(progress.at(-1)).toBe(1);
		expect(progress.every((n, i) => n >= 0 && n <= 1 && (!i || n >= progress[i - 1]))).toBe(true);
	});

	it('reuses ASS text-only extraction (including stripped styling)', async () => {
		const got = await embeddedSubtitles(await file('ass.mkv'));
		expect(got.map((t) => t.codec)).toEqual(['S_TEXT/ASS', 'S_TEXT/ASS']);
		expect(got[0].cues).toEqual(expected);
	});

	it('also delegates Matroska SSA cues to the existing text-only parser', async () => {
		const got = await embeddedSubtitles(modified('ass.mkv', (b) => { replaceCodecs(b, 'S_TEXT/ASS', 'S_TEXT/SSA'); return b; }));
		expect(got[0].codec).toBe('S_TEXT/SSA');
		expect(got[0].cues).toEqual(expected);
	});

	it('returns no tracks for real MP4/WebM with no subtitles', async () => {
		expect(await embeddedSubtitles(await file('none.mp4'))).toEqual([]);
		expect(await embeddedSubtitles(await file('none.webm'))).toEqual([]);
	});

	it('retains fragmented text tracks as unsupported, not empty supported tracks', async () => {
		const got = await embeddedSubtitles(await file('fragmented.mp4'));
		expect(got).toHaveLength(2);
		expect(got.every((t) => !t.supported && /Fragmented/.test(t.reason ?? '') && !t.cues.length)).toBe(true);
		expect(got.map((t) => t.language)).toEqual(['jpn', 'eng']);
	});

	it('applies leading empty edits rather than rebasing the first cue to zero', async () => {
		const got = await embeddedSubtitles(await file('delayed.mp4'));
		expect(got[0].cues).toEqual(expected.map((c) => ({ ...c, start: c.start + 1250, end: c.end + 1250 })));
	});

	it('uses bounded slices, never reads the whole original file into an ArrayBuffer', async () => {
		const f = await file('text.mp4');
		const whole = vi.spyOn(f, 'arrayBuffer').mockRejectedValue(new Error('whole-file read'));
		const slices = vi.spyOn(f, 'slice');
		expect((await embeddedSubtitles(f))[0].cues).toEqual(expected);
		expect(whole).not.toHaveBeenCalled();
		expect(slices.mock.calls.every(([start, end]) => (end ?? f.size) - (start ?? 0) <= (16 << 20))).toBe(true);
	});

	it('labels unknown MP4 subtitle codecs without dropping their metadata', async () => {
		const got = await embeddedSubtitles(modified('text.mp4', (b) => { replaceCodecs(b, 'tx3g', 'wvtt'); return b; }));
		expect(got.map((t) => [t.name, t.codec, t.supported, t.cues.length])).toEqual([['Japanese', 'wvtt', false, 0], ['English', 'wvtt', false, 0]]);
		expect(got[0].reason).toContain('Unsupported subtitle codec');
	});

	it('retains image-based Matroska tracks as explicitly unsupported', async () => {
		const got = await embeddedSubtitles(modified('text.mkv', (b) => { replaceCodecs(b, 'S_TEXT/UTF8', 'S_IMAGE/BMP'); return b; }));
		expect(got).toHaveLength(2);
		expect(got.every((t) => !t.supported && t.codec === 'S_IMAGE/BMP' && /OCR/.test(t.reason ?? ''))).toBe(true);
	});

	it('rejects corrupt tables and truncated containers instead of inventing subtitle timing', async () => {
		const bad = modified('text.mp4', (b) => { const p = positions(b, 'stco')[1]; b.writeUInt32BE(0xfffffff0, p + 12); return b; });
		await expect(embeddedSubtitles(bad)).rejects.toThrow('outside mdat');
		await expect(embeddedSubtitles(new File([new Uint8Array([0, 0, 0, 20, 109, 111, 111, 118])], 'broken.mp4'))).rejects.toThrow('atom size');
		await expect(embeddedSubtitles(new File(['not a movie'], 'broken.mkv'))).rejects.toThrow('EBML');
	});

	it('labels non-unit edit rates rather than approximating them', async () => {
		const got = await embeddedSubtitles(modified('text.mp4', (b) => { for (const p of positions(b, 'elst')) b.writeInt16BE(2, p + 20); return b; }));
		expect(got.every((t) => !t.supported && /edit list/.test(t.reason ?? ''))).toBe(true);
	});

	it('does not confuse some-forced or vertical tx3g flags with an all-forced track', async () => {
		for (const flags of [0x20000000, 0x40000000, 0xc0000000]) {
			const got = await embeddedSubtitles(modified('text.mp4', (b) => { for (const p of positions(b, 'tx3g')) b.writeUInt32BE(flags, p + 12); return b; }));
			expect(got.map((t) => t.isForced)).toEqual([flags === 0xc0000000, flags === 0xc0000000]);
		}
	});

	it('labels legacy QuickTime text as unsupported but preserves its legacy language IDs', async () => {
		const got = await embeddedSubtitles(await file('legacy.mov'));
		expect(got.map((t) => [t.codec, t.language, t.supported])).toEqual([['text', 'jpn', false], ['text', 'eng', false]]);
	});

	it('supports 64-bit chunk offsets on the same real subtitle samples', async () => {
		const got = await embeddedSubtitles(rewriteMovie((type, body) => {
			if (type !== 'stco') return box(type, body);
			const count = body.readUInt32BE(4), out = Buffer.alloc(8 + 8 * count);
			body.copy(out, 0, 0, 8);
			for (let i = 0; i < count; i++) out.writeBigUInt64BE(BigInt(body.readUInt32BE(8 + i * 4)), 8 + i * 8);
			return box('co64', out);
		}));
		expect(got[0].cues).toEqual(expected);
	});

	it('applies composition offsets and clips cues at the edit boundary', async () => {
		const got = await embeddedSubtitles(rewriteMovie((type, body) => {
			if (type !== 'stbl' || !body.includes(Buffer.from('tx3g'))) return box(type, body);
			const at = body.indexOf('stsz'), count = body.readUInt32BE(at + 12);
			const ctts = Buffer.alloc(16); ctts.writeUInt32BE(1, 4); ctts.writeUInt32BE(count, 8); ctts.writeUInt32BE(250_000, 12);
			return box(type, Buffer.concat([body, box('ctts', ctts)]));
		}));
		expect(got[0].cues).toEqual(expected.map((c) => ({ ...c, start: c.start + 250, end: Math.min(c.end + 250, 3875) })));
	});

	it('decodes BOM-marked UTF-16 text without consuming trailing style atoms', async () => {
		for (const encoding of ['le', 'be']) {
			const got = await embeddedSubtitles(modified('text.mp4', (b) => {
				const p = b.indexOf('Hello'), value = Buffer.from('\ufeffABCD', 'utf16le');
				if (encoding === 'be') value.swap16();
				b.writeUInt16BE(value.length, p - 2); value.copy(b, p); return b;
			}));
			expect(got[0].cues[0]).toEqual({ ...expected[0], text: 'ABCD' });
		}
	});

	it('throws on signature-only Matroska instead of reporting no subtitles', async () => {
		await expect(embeddedSubtitles(new File([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], 'broken.mkv'))).rejects.toThrow('EBML');
	});

	it('does not misidentify referenced QuickTime chapter text tracks as subtitles', async () => {
		const got = await embeddedSubtitles(rewriteMovie((type, body) => {
			if (type !== 'trak' || !body.includes(Buffer.from('vide'))) return box(type, body);
			const ids = Buffer.alloc(8); ids.writeUInt32BE(2); ids.writeUInt32BE(3, 4);
			return box(type, Buffer.concat([body, box('tref', box('chap', ids))]));
		}));
		expect(got).toEqual([]);
	});
});

function box(type: string, body: Buffer): Buffer {
	const header = Buffer.alloc(8); header.writeUInt32BE(body.length + 8); header.write(type, 4, 'ascii');
	return Buffer.concat([header, body]);
}
/** FFmpeg writes moov after mdat in these fixtures, so metadata growth does not move sample bytes. */
function rewriteMovie(edit: (type: string, body: Buffer) => Buffer): File {
	const containers = ['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts'];
	const walk = (bytes: Buffer): Buffer => {
		const out: Buffer[] = [];
		for (let p = 0; p < bytes.length;) {
			const size = bytes.readUInt32BE(p), type = bytes.toString('ascii', p + 4, p + 8), body = bytes.subarray(p + 8, p + size);
			out.push(edit(type, containers.includes(type) ? walk(body) : body)); p += size;
		}
		return Buffer.concat(out);
	};
	return new File([new Uint8Array(walk(readFileSync(at('text.mp4'))))], 'modified.mp4');
}

function positions(b: Buffer, code: string): number[] {
	const out: number[] = [];
	for (let p = b.indexOf(code); p >= 0; p = b.indexOf(code, p + code.length)) out.push(p);
	return out;
}
function replaceCodecs(b: Buffer, from: string, to: string): void {
	if (from.length !== to.length) throw new Error('fixture replacement changes size');
	for (const p of positions(b, from)) b.write(to, p, 'ascii');
}
function modified(name: string, edit: (bytes: Buffer) => Buffer): File {
	return new File([new Uint8Array(edit(readFileSync(at(name))))], name);
}