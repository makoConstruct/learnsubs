import { createBLAKE3 } from 'hash-wasm';

const SAMPLES = 16, CHUNK = 64 * 1024;

/** Hashes `salt`, the file's size and 16 chunks of 64 KB spread evenly through it. Reads ~1 MB however large the
 * file is, so it takes milliseconds. */
async function sampled(file: Blob, salt: string, bits: number) {
	const h = await createBLAKE3(bits);
	h.init();
	h.update(`${salt}:${file.size}`);
	if (file.size <= SAMPLES * CHUNK) h.update(new Uint8Array(await file.arrayBuffer()));
	else
		for (let i = 0; i < SAMPLES; i++) {
			const off = Math.floor(((file.size - CHUNK) * i) / (SAMPLES - 1));
			h.update(new Uint8Array(await file.slice(off, off + CHUNK).arrayBuffer()));
		}
	return h.digest('hex');
}

/** Identifies a video file. Not a torrent infohash, on purpose. */
export const fingerprint = async (file: Blob) => 'fp1-' + (await sampled(file, 'learnsubs-fp1', 128));

/** The key the archive's learnsub for this file is sealed with (sealed.ts): the same samples under another salt, so
 * only someone with the file can make it, and the fingerprint the archive keeps doesn't give it away. Hex, 256 bits. */
export const fileKey = (file: Blob) => sampled(file, 'learnsubs-key1', 256);
