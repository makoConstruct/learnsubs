// How someone looks in a session: a name, their mark (Disc.svelte) and their bio. A local identity's is kept in its browser (`keptLook`),
// an account's on the account (convex/people.ts profile); what isn't set is made from the identity's seed
// (`generatedLook`), so the same identity gets the same ones on every page load.

/** Where a mark's coloured part points, in degrees counterclockwise from rightwards, to a tenth, for a pointer
 * `degrees` round from its centre. Within `hold` degrees of one of the eight compass directions (a multiple of 45) it
 * points that way; the rest of the way to the next is stretched over the whole 45, so it turns without a jump and can
 * point anywhere. */
export function facing(degrees: number, hold: number) {
	hold = Math.min(Math.max(hold, 0), 22);
	const a = ((degrees % 360) + 360) % 360, near = Math.round(a / 45) * 45, off = a - near;
	const out = near + Math.sign(off) * Math.max(0, Math.abs(off) - hold) * (22.5 / (22.5 - hold));
	return ((Math.round(out * 10) % 3600) + 3600) % 3600 / 10;
}
/** A pointer direction `facing` turns into `angle`: on a compass direction, its middle of the hold. */
export function unfacing(angle: number, hold: number) {
	hold = Math.min(Math.max(hold, 0), 22);
	const near = Math.round(angle / 45) * 45, off = angle - near;
	return near + Math.sign(off) * (Math.abs(off) * ((22.5 - hold) / 22.5) + hold);
}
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

export type Look = { name: string; hue: number; angle: number; sat: number; shift: number; info: string };
export function generatedLook(seed: string): Look {
	return {
		name: `${ADJECTIVES[hash(seed, 'adjective') % ADJECTIVES.length]} ${NOUNS[hash(seed, 'noun') % NOUNS.length]}`,
		hue: hash(seed, 'hue') % 360,
		angle: (hash(seed, 'angle') % 3600) / 10,
		sat: 0,
		shift: 0,
		info: ''
	};
}

/** A mark (Disc.svelte) at random: any hue and facing, strength and shift. */
export function randomMark() {
	const [hue, angle, sat, shift] = crypto.getRandomValues(new Uint16Array(4));
	return { hue: hue % 360, angle: (angle % 3600) / 10, sat: sat % 101, shift: (shift % 41) - 20 };
}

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
export function setFields({ name, hue, angle, sat, shift, info }: KeptLook): Partial<Look> {
	return { ...(name?.trim() && { name: name.trim() }), ...(hue !== undefined && { hue }), ...(angle !== undefined && { angle }), ...(sat !== undefined && { sat }),
		...(shift !== undefined && { shift }), ...(info?.trim() && { info: info.trim() }) };
}
