import { afterAll, beforeAll, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';
import { remux } from './media-segment';

let directory: string;
let fixture: string;
beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-hevc-'));
	fixture = join(directory, 'open-gop.mkv');
	execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=24:d=8',
		'-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=8',
		'-c:v', 'libx265', '-pix_fmt', 'yuv420p10le', '-preset', 'fast',
		'-x265-params', 'log-level=error:pools=1:frame-threads=1:keyint=48:min-keyint=48:scenecut=0:open-gop=1:bframes=4:b-adapt=0',
		'-c:a', 'aac', fixture]);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

// Read the actual length-prefixed HEVC output independently of the production filter.
function pictureTypes(bytes: Uint8Array): number[] {
	const types: number[] = [];
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let position = 0; position < bytes.length;) {
		const length = view.getUint32(position);
		const type = (bytes[position + 4] >> 1) & 63;
		if (type <= 31) types.push(type);
		position += 4 + length;
	}
	return types;
}

test.each([true, false])('HEVC segment preserves exactly the decodable pictures (discontinuity=%s)', async (discontinuity) => {
	const input = new Input({ source: new BlobSource(new Blob([readFileSync(fixture)])), formats: ALL_FORMATS });
	try {
		const visual = (await input.getPrimaryVideoTrack())!;
		const audio = (await input.getAudioTracks())[0];
		const sink = new EncodedPacketSink(visual);
		const first = (await sink.getKeyPacket(2.5, { verifyKeyPackets: true }))!;
		const end = await sink.getNextKeyPacket(first, { verifyKeyPackets: true });
		const original: number[] = [];
		for await (const packet of sink.packets(first, end ?? undefined)) original.push(...pictureTypes(packet.data));
		expect(original[0]).toBe(21); // CRA, not an independently closed IDR GOP.
		expect(original.some(type => type === 8 || type === 9)).toBe(true);
		const { video: bytes } = await remux(visual, audio, { kind: 'copy' }, first, end, end!.timestamp, () => {}, () => {}, discontinuity);
		const segment = new Input({ source: new BlobSource(new Blob([bytes])), formats: ALL_FORMATS });
		try {
			const emitted: number[] = [];
			const packets = new EncodedPacketSink((await segment.getPrimaryVideoTrack())!);
			for await (const packet of packets.packets()) emitted.push(...pictureTypes(packet.data));
			expect(emitted[0]).toBe(21);
			expect(emitted).toEqual(discontinuity ? original.filter(type => type !== 8 && type !== 9) : original);
			const outputPath = join(directory, 'seek.mp4');
			writeFileSync(outputPath, new Uint8Array(bytes));
			if (discontinuity) expect(() => execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', outputPath, '-map', '0:v', '-f', 'null', '-'])).not.toThrow();
		} finally { segment.dispose(); }
	} finally { input.dispose(); }
});
