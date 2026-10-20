/** The archive's sealed learnsub (learnsubs/sealed.py): the timings file with its subtitle text, gzipped and
 * encrypted with the key of the video it was made from (fingerprint.ts `fileKey`).
 *
 *   "LSE1" + 12-byte nonce + AES-256-GCM(gzip(JSON)) */
import { upgradeTimings, type Timings, type MigrationContext } from './learnsub/versions';

const MAGIC = 'LSE1';

/** A file key is 32 bytes as hex (fingerprint.ts `fileKey`). */
function keyBytes(keyHex: string) {
	if (!/^[0-9a-f]{64}$/i.test(keyHex)) throw new Error('not a learnsub key: it must be 64 hex digits');
	return Uint8Array.from(keyHex.match(/../g)!, (b) => parseInt(b, 16));
}
const aes = (keyHex: string, use: KeyUsage) => crypto.subtle.importKey('raw', keyBytes(keyHex), 'AES-GCM', false, [use]);
const pipe = (data: BufferSource, t: CompressionStream | DecompressionStream) => new Response(new Blob([data]).stream().pipeThrough(t)).arrayBuffer();

export async function seal(obj: unknown, keyHex: string): Promise<Blob> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const plain = await pipe(new TextEncoder().encode(JSON.stringify(obj)), new CompressionStream('gzip'));
	const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes(keyHex, 'encrypt'), plain);
	return new Blob([MAGIC, iv, ct], { type: 'application/octet-stream' });
}

/** The learnsub, or null when `keyHex` isn't its key: the video it came from is another file. */
export async function unseal(data: ArrayBuffer, keyHex: string): Promise<unknown | null> {
	if (new TextDecoder().decode(data.slice(0, 4)) !== MAGIC) throw new Error('not a sealed learnsub');
	const key = await aes(keyHex, 'decrypt'); // a malformed key is an error, not another file's key
	let plain: ArrayBuffer;
	try {
		plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(4, 16) }, key, data.slice(16));
	} catch {
		return null;
	}
	return JSON.parse(new TextDecoder().decode(await pipe(plain, new DecompressionStream('gzip'))));
}

/** An entry's learnsub from its signed URL: sealed ones need the key of the viewer's video, older ones are plain
 * timings. Throws when the key is another file's. */
export async function loadLearnsub(url: string, keyHex: string | null, context: MigrationContext = {}): Promise<Timings> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`Couldn't load the learnsub (${response.status}).`);
	const data = await response.arrayBuffer();
	const sealed = new TextDecoder().decode(data.slice(0, 4)) === MAGIC;
	if (sealed && !keyHex) throw new Error('the video it was made from is needed to open it');
	const t = sealed ? await unseal(data, keyHex!) : JSON.parse(new TextDecoder().decode(data));
	if (t === null) throw new Error('it was made from another copy of this film');
	return upgradeTimings(t, context);
}
