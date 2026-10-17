/** Coturn TURN REST credentials: the shared signing secret never leaves Convex. */
export type IceServer = Readonly<{ urls: string | string[]; username?: string; credential?: string }>;
export const STUN_SERVERS: IceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];

export async function iceServersFor(urls: string | undefined, secret: string | undefined, peer: string, now = Date.now()): Promise<IceServer[]> {
	if (!urls && !secret) return STUN_SERVERS;
	if (!urls || !secret) throw new Error('TURN_URLS and TURN_SECRET must both be configured.');
	const servers = urls.split(',').map((s) => s.trim());
	if (!servers.length || servers.some((s) => !/^turns?:[a-zA-Z0-9.:[\]-]+(?:\?transport=(?:udp|tcp))?$/.test(s)))
		throw new Error('TURN_URLS must contain comma-separated turn: or turns: URLs without credentials.');
	const username = `${Math.floor(now / 1000) + 3600}:${peer}`;
	const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
	const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(username)));
	const credential = btoa(String.fromCharCode(...signature));
	return [...STUN_SERVERS, { urls: servers, username, credential }];
}
