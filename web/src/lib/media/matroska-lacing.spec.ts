import { expect, test } from 'vitest';
import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } from 'mediabunny';

// Matroska files often lace several Opus packets into one SimpleBlock (Link Click, [Judas] releases). A SimpleBlock
// that ends its cluster states no duration, and these tracks have no DefaultDuration, so mediabunny gave every packet
// of such a lace the block's timestamp and duration 0: MediaSource and the sample sinks then lost all but one, about
// one lace every 3 s, as audio that skipped ahead of the picture. patches/mediabunny+1.65.2.patch fixes the demuxer
// (web/README.md, "Patched dependencies"); this checks the packets every reader of a file gets.

/** An EBML element: its ID's bytes, an 8-byte size, the body. */
const el = (id: number, ...body: (Uint8Array | number[])[]) => {
	const idBytes: number[] = [];
	for (let v = id; v > 0; v = Math.floor(v / 256)) idBytes.unshift(v & 255);
	const data = body.flatMap((b) => [...b]);
	const size = [0x01, 0, 0, 0, 0, 0, 0, 0];
	for (let i = 7, n = data.length; i > 0; i--, n = Math.floor(n / 256)) size[i] = n & 255;
	return [...idBytes, ...size, ...data];
};
const uint = (id: number, v: number) => el(id, [Math.floor(v / 2 ** 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
const float = (id: number, v: number) => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, v); return el(id, new Uint8Array(b.buffer)); };
const text = (id: number, s: string) => el(id, [...new TextEncoder().encode(s)]);

/** A 20 ms CELT fullband stereo Opus packet (TOC 0xFC: config 31, one frame), told apart by its payload. */
const packet = (n: number) => [0xfc, n, n, n, 1 + (n % 5)].slice(0, 3 + (n % 3));

/** A SimpleBlock of track 1 at `time` ms in its cluster: Xiph-laced when it holds more than one packet. */
function simpleBlock(time: number, packets: number[][]) {
	const head = [0x81, (time >> 8) & 255, time & 255];
	if (packets.length === 1) return el(0xa3, [...head, 0x80], packets[0]);
	const sizes = packets.slice(0, -1).flatMap((p) => [p.length]); // all < 255
	return el(0xa3, [...head, 0x82, packets.length - 1, ...sizes], ...packets);
}

const opusHead = [...new TextEncoder().encode('OpusHead'), 1, 2, 0, 0, 0x80, 0xbb, 0, 0, 0, 0, 0];

/** Two clusters of 20 ms packets 0.00-0.30 s. Cluster 1: laces at 0 and 100 ms (the second ends the cluster).
 * Cluster 2 (at 200 ms): a lace, then one unlaced packet ending the file. */
function file() {
	let n = 0;
	const lace = (count: number) => Array.from({ length: count }, () => packet(n++));
	const ebml = el(0x1a45dfa3, uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8),
		text(0x4282, 'matroska'), uint(0x4287, 4), uint(0x4285, 2));
	const info = el(0x1549a966, uint(0x2ad7b1, 1_000_000), float(0x4489, 320));
	const tracks = el(0x1654ae6b, el(0xae, uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 2), text(0x86, 'A_OPUS'),
		el(0x63a2, opusHead), el(0xe1, float(0xb5, 48000), uint(0x9f, 2))));
	const cluster1 = el(0x1f43b675, uint(0xe7, 0), simpleBlock(0, lace(5)), simpleBlock(100, lace(5)));
	const cluster2 = el(0x1f43b675, uint(0xe7, 200), simpleBlock(0, lace(5)), simpleBlock(100, lace(1)));
	return new Uint8Array([...ebml, ...el(0x18538067, info, tracks, cluster1, cluster2)]);
}

test('every packet of a laced Opus block that ends its cluster keeps its own time', async () => {
	const input = new Input({ source: new BufferSource(file().buffer), formats: ALL_FORMATS });
	const [track] = await input.getAudioTracks();
	expect(track.codec).toBe('opus');
	const packets = [];
	for await (const p of new EncodedPacketSink(track).packets()) packets.push(p);
	expect(packets.map((p) => p.data[1])).toEqual(Array.from({ length: 16 }, (_, i) => i));
	packets.forEach((p, i) => {
		expect(p.timestamp, `packet ${i}`).toBeCloseTo(i * 0.02, 6);
		expect(p.duration, `packet ${i}`).toBeCloseTo(0.02, 6);
	});
	input.dispose();
});
