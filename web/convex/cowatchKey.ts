import { isKey, type Key } from '../src/lib/cowatch/room/wire';

// The deployment's cowatch signing key, COWATCH_SIGNING_JWK: an Ed25519 private JWK whose `x` is `root` to every room
// (cowatch.ts attest). Checked here, and before a release (scripts/deploy-release.ts). An error names the variable,
// never its value.
export type SigningKey = JsonWebKey & { d: string; x: Key };

/** Its shape: JSON, an Ed25519 private key, `d` there and `x` a key spelled the one way it can be. */
export function signingKeyOf(raw: string | undefined): SigningKey {
	if (!raw) throw new Error('COWATCH_SIGNING_JWK is not set');
	let jwk: unknown;
	try { jwk = JSON.parse(raw); }
	catch { throw new Error('COWATCH_SIGNING_JWK is not JSON'); }
	const k = jwk as Partial<SigningKey> | null;
	if (!k || typeof k !== 'object' || k.kty !== 'OKP' || k.crv !== 'Ed25519' || typeof k.d !== 'string' || !k.d || typeof k.x !== 'string' || !isKey(k.x))
		throw new Error('COWATCH_SIGNING_JWK is not an Ed25519 private key with d and x');
	return k as SigningKey;
}

/** Whether its `x` is `d`'s public key: a constant signed with one verifies with the other. */
export async function isPair(jwk: SigningKey): Promise<boolean> {
	try {
		const data = new TextEncoder().encode('cowatch signing key');
		const signer = await crypto.subtle.importKey('jwk', jwk, 'Ed25519', false, ['sign']);
		const verifier = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, 'Ed25519', false, ['verify']);
		return await crypto.subtle.verify('Ed25519', verifier, await crypto.subtle.sign('Ed25519', signer, data), data);
	} catch { return false; }
}

/** A new one, as COWATCH_SIGNING_JWK holds it. */
export async function newSigningKey(): Promise<string> {
	const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
	const { kty, crv, d, x } = await crypto.subtle.exportKey('jwk', pair.privateKey);
	return JSON.stringify({ kty, crv, d, x });
}
