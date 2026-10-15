// Web Push with WebCrypto only, so it runs in Convex's default runtime: a VAPID JWT (RFC 8292) and an
// aes128gcm-encrypted payload (RFC 8291).
const enc = new TextEncoder();
const b64u = {
	enc: (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
	dec: (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
};
const cat = (...bs: Uint8Array[]): Uint8Array<ArrayBuffer> => {
	const out = new Uint8Array(bs.reduce((a, b) => a + b.length, 0));
	let i = 0;
	for (const b of bs) out.set(b, (i += b.length) - b.length);
	return out;
};
type Bytes = Uint8Array<ArrayBuffer>;
const hkdf = async (salt: Bytes, ikm: Bytes, info: Bytes, bytes: number) =>
	new Uint8Array(
		await crypto.subtle.deriveBits(
			{ name: 'HKDF', hash: 'SHA-256', salt, info },
			await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']),
			bytes * 8
		)
	);

export type Vapid = { publicKey: string; privateKey: string; subject: string }; // keys base64url: 65-byte point, 32-byte scalar

async function vapidHeader(endpoint: string, v: Vapid) {
	const pub = b64u.dec(v.publicKey);
	const key = await crypto.subtle.importKey(
		'jwk',
		{ kty: 'EC', crv: 'P-256', x: b64u.enc(pub.slice(1, 33)), y: b64u.enc(pub.slice(33, 65)), d: v.privateKey },
		{ name: 'ECDSA', namedCurve: 'P-256' },
		false,
		['sign']
	);
	const part = (o: object) => b64u.enc(enc.encode(JSON.stringify(o)));
	const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: v.subject })}`;
	const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned)));
	return `vapid t=${unsigned}.${b64u.enc(sig)}, k=${v.publicKey}`;
}

async function encrypt(payload: string, p256dh: string, auth: string) {
	const uaPublic = b64u.dec(p256dh);
	const local = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
	const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
	const ua = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
	const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: ua }, local.privateKey, 256));
	const ikm = await hkdf(b64u.dec(auth), shared, cat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
	const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
	const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
	const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, cat(enc.encode(payload), new Uint8Array([2]))));
	const header = new Uint8Array(21);
	header.set(salt);
	new DataView(header.buffer).setUint32(16, 4096);
	header[20] = asPublic.length;
	return cat(header, asPublic, body);
}

/** Send one push. Returns the push service's HTTP status (404/410 mean the subscription is gone). */
export async function sendPush(sub: { endpoint: string; p256dh: string; auth: string }, payload: string, vapid: Vapid, ttl = 6 * 3600) {
	const res = await fetch(sub.endpoint, {
		method: 'POST',
		headers: {
			authorization: await vapidHeader(sub.endpoint, vapid),
			'content-encoding': 'aes128gcm',
			'content-type': 'application/octet-stream',
			ttl: String(ttl),
			urgency: 'high'
		},
		body: await encrypt(payload, sub.p256dh, sub.auth)
	});
	return res.status;
}
