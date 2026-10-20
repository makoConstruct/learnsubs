/** A small AES-GCM envelope for a learnsub key. Context binds it to an entry and purpose. */
export function keyBytes(hex: string): Uint8Array<ArrayBuffer> {
	if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error('Expected a 256-bit hexadecimal key.');
	return Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16));
}

const contextBytes = (context: string) => new TextEncoder().encode(`learnsubs-library-key-v1:${context}`);
const aes = (hex: string, usage: KeyUsage) => crypto.subtle.importKey('raw', keyBytes(hex), 'AES-GCM', false, [usage]);

export async function wrapKey(key: string, wrappingKey: string, context: string): Promise<string> {
	const plain = keyBytes(key), iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: contextBytes(context) }, await aes(wrappingKey, 'encrypt'), plain);
	const bytes = new Uint8Array(iv.length + ciphertext.byteLength);
	bytes.set(iv); bytes.set(new Uint8Array(ciphertext), iv.length);
	return `LK1:${btoa(String.fromCharCode(...bytes))}`;
}

export async function unwrapKey(envelope: string, wrappingKey: string, context: string): Promise<string> {
	if (!/^LK1:[A-Za-z0-9+/]{80}$/.test(envelope)) throw new Error('Invalid library key envelope.');
	const bytes = Uint8Array.from(atob(envelope.slice(4)), c => c.charCodeAt(0));
	const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: contextBytes(context) }, await aes(wrappingKey, 'decrypt'), bytes.slice(12));
	if (plain.byteLength !== 32) throw new Error('Invalid library key.');
	return Array.from(new Uint8Array(plain), n => n.toString(16).padStart(2, '0')).join('');
}

/** A public name for a file key: which compatible-copy record (convex `files`) is this file's, without giving the key away. */
export async function keyId(key: string): Promise<string> {
	const prefix = new TextEncoder().encode('learnsubs-key-id-v1:'), bytes = new Uint8Array(prefix.length + 32);
	bytes.set(prefix); bytes.set(keyBytes(key), prefix.length);
	return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
}
