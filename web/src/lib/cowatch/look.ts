// How someone looks in a session: a name, a hue and a facing. A local identity's is kept in its browser (`keptLook`),
// an account's on the account (convex/people.ts profile); what isn't set is made from the identity's seed
// (`generatedLook`), so the same identity gets the same ones on every page load.

/** Where the coloured half of someone's disc can point, in degrees counterclockwise from rightwards. Stored as one
 * of the eight multiples of 45; straight up and down aren't offered. */
export const ANGLES = [
	{ angle: 0 },
	{ angle: 45 },
	{ angle: 135 },
	{ angle: 180 },
	{ angle: 225 },
	{ angle: 315 }
];
const ADJECTIVES = ['Quiet', 'Amber', 'Curious', 'Gentle', 'Rapid', 'Velvet', 'Lucky', 'Misty', 'Brave', 'Sleepy', 'Silver', 'Merry', 'Wandering', 'Cosmic', 'Patient', 'Nimble'];
const NOUNS = ['Heron', 'Otter', 'Lantern', 'Comet', 'Fox', 'Teapot', 'Badger', 'Harbor', 'Moth', 'Kestrel', 'Pebble', 'Walrus', 'Maple', 'Narwhal', 'Lynx', 'Tram'];

/** FNV-1a of `salt` and `seed`, its bits mixed (MurmurHash3's finalizer) so that its low ones vary too. */
function hash(seed: string, salt: string) {
	let h = 0x811c9dc5;
	for (const c of `${salt}:${seed}`) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193);
	h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
	h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
	return (h ^ (h >>> 16)) >>> 0;
}

export type Look = { name: string; hue: number; angle: number };
export function generatedLook(seed: string): Look {
	return {
		name: `${ADJECTIVES[hash(seed, 'adjective') % ADJECTIVES.length]} ${NOUNS[hash(seed, 'noun') % NOUNS.length]}`,
		hue: hash(seed, 'hue') % 360,
		angle: ANGLES[hash(seed, 'angle') % ANGLES.length].angle
	};
}

export const randomHue = () => crypto.getRandomValues(new Uint16Array(1))[0] % 360;

/** A local identity's look, as far as the visitor set it, kept in this browser where it was before there were local
 * identities. `generated`: a made-up name kept by a browser from then (names weren't made from a seed yet), which
 * stands in for the one its seed would make. `chosen`: the visitor has been through the form on this browser. */
export type KeptLook = Partial<Look> & { generated?: string; chosen?: boolean };
const KEPT = 'cowatch-identity';
export function keptLook(): KeptLook {
	try { return JSON.parse(localStorage.getItem(KEPT) ?? '{}') ?? {}; } catch { return {}; }
}
export function keepLook(look: KeptLook) {
	try { localStorage.setItem(KEPT, JSON.stringify(look)); } catch { /* private window: this page only */ }
}
/** What of a kept look the visitor set, for an account it's merged into (an empty name is none). */
export function setFields({ name, hue, angle }: KeptLook): Partial<Look> {
	return { ...(name?.trim() && { name: name.trim() }), ...(hue !== undefined && { hue }), ...(angle !== undefined && { angle }) };
}
