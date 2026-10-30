// A local identity's key pair (convex/people.ts): ECDSA P-256, made and kept in one browser. Its public key, raw and in
// base64url, is what the identity is known by. The browser signs one of these messages to act as it in a cowatch
// session (timed by the server's clock, which the session knows), or to merge it into the account it has just signed
// in to (timed by its own, which may be badly set).

export const ACT_WINDOW_MS = 10 * 60 * 1000, MERGE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const actMessage = (key: string, token: string, at: number) => `learnsubs cowatch\n${key}\n${token}\n${at}`;
export const mergeMessage = (key: string, into: string, at: number) => `learnsubs merge\n${key}\n${into}\n${at}`;

const ALG = { name: 'ECDSA', namedCurve: 'P-256' } as const, SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;
export const KEY = /^[A-Za-z0-9_-]{87}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/; // 65 and 64 bytes

export const toBase64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromBase64url = (s: string) =>
	Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));

export type LocalKey = { key: string; secret: JsonWebKey };

export async function makeKey(): Promise<LocalKey> {
	const pair = (await crypto.subtle.generateKey(ALG, true, ['sign', 'verify'])) as CryptoKeyPair;
	return { key: toBase64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), secret: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}

export async function sign({ secret }: LocalKey, message: string) {
	const key = await crypto.subtle.importKey('jwk', secret, ALG, false, ['sign']);
	return toBase64url(new Uint8Array(await crypto.subtle.sign(SIGN, key, new TextEncoder().encode(message))));
}

/** Whether `signature` is `key`'s, of `message`. */
export async function verify(key: string, message: string, signature: string) {
	if (!KEY.test(key) || !SIGNATURE.test(signature)) return false;
	try {
		const pub = await crypto.subtle.importKey('raw', fromBase64url(key), ALG, false, ['verify']);
		return await crypto.subtle.verify(SIGN, pub, fromBase64url(signature), new TextEncoder().encode(message));
	} catch { return false; }
}

/** Whether a signature made at `at` may be taken now, `window` ms either side. */
export const fresh = (at: number, window: number, now = Date.now()) => Number.isFinite(at) && Math.abs(now - at) <= window;

/** A local identity's signature of actMessage, for a cowatch session. */
export type Proof = { key: string; at: number; signature: string };
