// Shared rules for cowatching, used by the server (cowatch.ts) and the browser (src/lib/cowatch/).
//
// Nobody waits for anyone. Each peer plays the film on its own, following the room's playback: a peer whose
// buffer runs dry falls behind and plays on from where it got to. A pause stops everyone at the pausing
// controller's position: peers behind it play on until they reach it, which is how controllers let laggers catch
// up. A peer joining, or after a seek, aims a little ahead of the room (as far as it took to be able to play the last
// time) and comes in when the room gets there.

export const FUTURE_MS = 1000; // a film, playback or grant stamped further ahead of the server's clock is held (room/state.ts)
export const STALE_MS = 40_000; // a peer not heard from for this long has left
export const KEY_TAKEN = 'that key is in this session'; // what join refuses a key with: the browser takes another
export const KEEP_MS = 14 * 86_400_000; // a session nobody has been in for this long is deleted
export const CHAT_SHOWN = 300; // the latest messages a session shows and keeps
export const JOIN_BUFFER = 30; // seconds of film a joining peer's swarm asks for first, from where it aims
export const JOIN_LEAD = 2; // how far ahead of the room a joining peer first aims, before it knows how long it takes
export const MAX_LEAD = 60; // ... and the furthest
export const START_DELAY = 250; // ms: a play is scheduled this far ahead, so every peer starts together
export const MAX_FILM = 256 * 2 ** 30; // bytes: the largest film that can be put on (a peer's welcome can't claim more)
export const MAX_META = 64 * 2 ** 20; // bytes: the largest learnsub and details a film's source sends
/** A film's type as streamed to the <video>: a plain media type, as File.type gives it. */
export const MEDIA_TYPE = /^(?:video|audio)\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;
export const filmType = (t: string) => (MEDIA_TYPE.test(t) ? t.toLowerCase() : 'video/mp4');

/** How someone looks in a session: a name of at most 40 characters ('' for none); their mark (src/lib/cowatch/Disc.svelte):
 * a hue, a facing in tenths of a degree, and its shade's strength (a percentage) and its hue's shift from the mark's
 * (at most SHIFT degrees either way); and their bio (cleanInfo). */
export const cleanName = (name: string) => name.trim().replace(/\s+/g, ' ').slice(0, 40);
export const cleanHue = (hue: number) => (Number.isFinite(hue) ? ((Math.round(hue) % 360) + 360) % 360 : 220);
export const cleanAngle = (angle: number) => (Number.isFinite(angle) ? (((Math.round(angle * 10) % 3600) + 3600) % 3600) / 10 : 0);
export const SHIFT = 20;
export const cleanSat = (sat: number) => (Number.isFinite(sat) ? Math.min(100, Math.max(0, Math.round(sat))) : 0);
export const cleanShift = (shift: number) => (Number.isFinite(shift) ? Math.min(SHIFT, Math.max(-SHIFT, Math.round(shift))) : 0);
/** What someone says about themselves, shown when someone clicks their name or mark: plain text of at most INFO
 * characters, its http(s) URLs links (src/lib/linkify.ts). Lines are kept, at most one of them blank in a row. */
export const INFO = 500;
// eslint-disable-next-line no-control-regex
export const cleanInfo = (info: string) => info.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
	.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, INFO).replace(/[\ud800-\udbff]$/, '').trim();

export type Playback = { paused: boolean; pos: number; at: number; rate: number };

/** Where the room's film is at server time `now`. */
export function position(s: Playback, now: number) {
	return s.paused ? s.pos : s.pos + (Math.max(0, now - s.at) / 1000) * s.rate;
}

/** What a following peer's video should do, given where it is (`cur`) and where the room is. */
export function follow(s: Playback, now: number, cur: number): { play: boolean; stopAt?: number } {
	if (s.paused) {
		// Behind the pause point: play on up to it. At or past it: stay where it is.
		return cur < s.pos - 0.05 ? { play: true, stopAt: s.pos } : { play: false };
	}
	// Ahead of the room (it paused past where the others stopped, or a start is scheduled): wait for the room.
	return { play: position(s, now) >= cur - 0.3 && now >= s.at - 20 };
}

/** Where a joining peer aims: `lead` seconds past the room, or the pause point when paused. */
export const joinTarget = (s: Playback, now: number, lead: number, duration: number) =>
	s.paused ? s.pos : Math.min(position(s, now) + lead, Math.max(0, duration - JOIN_BUFFER));

/** Seconds a peer is behind the room (never negative). The room's clock runs on past the film's end, but nobody can be
 * behind it there. */
export const lag = (s: Playback, now: number, cur: number, duration = Infinity) =>
	Math.max(0, Math.min(position(s, now), duration) - cur);
