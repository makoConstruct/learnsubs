import { userError } from './errors';

/** STUN for everyone, and the TURN relay a session's controller brings from their account. */
export type IceServer = Readonly<{ urls: string | string[]; username?: string; credential?: string }>;
export const STUN_SERVERS: IceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];

export type Relay = { urls: string[]; username: string; credential: string };
export const MAX_RELAYS = 4;
const MAX_SECRET = 256; // characters in a username or password
const TURN_URL = /^turns?:(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:.]+\]):(\d{1,5})(?:\?transport=(?:udp|tcp))?$/;

/** A relay with its URLs and username trimmed (the password is kept as typed), blank URLs dropped: 1 to MAX_RELAYS
 * turn: or turns: URLs with a host and port and no credentials, and a username and password; anything else is
 * `relay.invalid`. */
export function checkRelay(r: Relay): Relay {
	const urls = r.urls.map((u) => u.trim()).filter(Boolean);
	const username = r.username.trim(), credential = r.credential;
	const ok = (u: string) => { const port = Number(TURN_URL.exec(u)?.[1]); return port >= 1 && port <= 65535; };
	const fits = (s: string) => s.length >= 1 && s.length <= MAX_SECRET;
	if (!urls.length || urls.length > MAX_RELAYS || !urls.every(ok) || !fits(username) || !fits(credential))
		throw userError('relay.invalid');
	return { urls, username, credential };
}
