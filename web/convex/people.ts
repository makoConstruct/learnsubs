import { getAuthUserId } from '@convex-dev/auth/server';
import { ConvexError, v } from 'convex/values';
import { mutation, query, type DatabaseWriter, type QueryCtx } from './_generated/server';
import type { Id } from './_generated/dataModel';
import { cleanAngle, cleanHue, cleanInfo, cleanName, cleanSat, cleanShift } from './cowatchRules';
import { actMessage, ACT_WINDOW_MS, fresh, mergeMessage, MERGE_WINDOW_MS, verify } from '../src/lib/local-key';

// Who someone is (docs/superpowers/specs/2026-10-30-local-Identity-merge-design.md): a person. An account is custodial,
// recoverable by email (auth.ts), and has a users row. A local identity lives only in its browser
// (src/lib/local-identity.ts): a key pair, how it looks, and whether it was ever used. It has no row: a row that refers
// to a person holds an account's users id or a local identity's public key, which the browser proves it holds by
// signing each call that records it (`proof`). Signing in to an account merges the browser's local identity into it
// (`merge`): what the account has set of how it looks wins, and if the identity was used, every reference to its key
// becomes one to the account (`rekey`); if not, it's forgotten. So nothing maps keys to accounts afterwards.

/** A person: an account's users id, or a local identity's public key. */
export type Person = string;

/** A local identity's signature of actMessage for a session (`token`), for the calls that record who someone is. */
export const proof = v.optional(v.object({ key: v.string(), at: v.number(), signature: v.string() }));

/** Who is calling, for a session (`token`): their account if signed in to one, else the local identity whose key signed
 * `by`; null if neither, or the signature isn't good. */
export async function caller(ctx: QueryCtx, token: string, by?: { key: string; at: number; signature: string }): Promise<Person | null> {
	const id = await getAuthUserId(ctx);
	if (id && (await ctx.db.get(id))) return id;
	if (!by || !fresh(by.at, ACT_WINDOW_MS) || !(await verify(by.key, actMessage(by.key, token, by.at), by.signature))) return null;
	return by.key;
}

/** Makes every reference to local identity `key` one to account `into`: the sessions it started and is in, and the
 * control it gave or was given (dropping what that makes a repeat, or the account's own). */
async function rekey(db: DatabaseWriter, key: string, into: Id<'users'>) {
	for (const room of await db.query('cowatchRooms').withIndex('by_starter', (q) => q.eq('starter', key)).collect()) await db.patch(room._id, { starter: into });
	for (const peer of await db.query('cowatchPeers').withIndex('by_user', (q) => q.eq('user', key)).collect()) await db.patch(peer._id, { user: into });
	const rows = [...(await db.query('cowatchTrusted').withIndex('by_pair', (q) => q.eq('by', key)).collect()),
		...(await db.query('cowatchTrusted').withIndex('by_of', (q) => q.eq('of', key)).collect())];
	for (const row of rows) {
		const by = row.by === key ? into : row.by, of = row.of === key ? into : row.of;
		if (by === of || (await db.query('cowatchTrusted').withIndex('by_pair', (q) => q.eq('by', by).eq('of', of)).first())) await db.delete(row._id);
		else await db.patch(row._id, { by, of });
	}
}

const account = async (ctx: QueryCtx) => {
	const id = await getAuthUserId(ctx);
	return id && (await ctx.db.get(id));
};
const lookArgs = { name: v.optional(v.string()), hue: v.optional(v.number()), angle: v.optional(v.number()), sat: v.optional(v.number()), shift: v.optional(v.number()),
	info: v.optional(v.string()) };

/** Merges this browser's local identity into the caller's account: `look`, how it looks as the browser kept it, fills
 * what the account hasn't set; `used`, its key signing this for the account, is given only if the identity was used,
 * and makes references to it the account's. */
export const merge = mutation({
	args: { look: v.object(lookArgs), used: v.optional(v.object({ key: v.string(), at: v.number(), signature: v.string() })) },
	handler: async (ctx, { look, used }) => {
		const into = await account(ctx);
		if (!into) throw new ConvexError('Merge into an account you are signed in to.');
		if (used && (!fresh(used.at, MERGE_WINDOW_MS) || !(await verify(used.key, mergeMessage(used.key, into._id, used.at), used.signature))))
			throw new ConvexError('Bad merge signature.');
		const name = look.name !== undefined && cleanName(look.name), info = look.info !== undefined && cleanInfo(look.info);
		await ctx.db.patch(into._id, { ...(into.name === undefined && name && { name }), ...(into.info === undefined && info && { info }), ...(into.hue === undefined && look.hue !== undefined && { hue: cleanHue(look.hue) }),
			...(into.angle === undefined && look.angle !== undefined && { angle: cleanAngle(look.angle) }),
			...(into.sat === undefined && look.sat !== undefined && { sat: cleanSat(look.sat) }), ...(into.shift === undefined && look.shift !== undefined && { shift: cleanShift(look.shift) }) });
		if (used) await rekey(ctx.db, used.key, into._id);
	}
});

/** How the caller's account looks, as far as they've set it, and the seed the rest is made up from
 * (src/lib/cowatch/look.ts): its id; and `credited: false` when what they make isn't credited to them (credits.ts). Null unless signed in. */
export const profile = query({
	args: {},
	handler: async (ctx) => {
		const user = await account(ctx);
		if (!user) return null;
		return { seed: user._id as Id<'users'>, ...(user.name !== undefined && { name: user.name }),
			...(user.hue !== undefined && { hue: user.hue }), ...(user.angle !== undefined && { angle: user.angle }),
			...(user.sat !== undefined && { sat: user.sat }), ...(user.shift !== undefined && { shift: user.shift }), ...(user.info !== undefined && { info: user.info }),
			...(user.credit === false && { credited: false }) };
	}
});

/** Sets how the caller's account looks: null (or a blank name or bio) unsets a field, so it's made up again; a field left out
 * stays. */
export const setProfile = mutation({
	args: { name: v.optional(v.union(v.string(), v.null())), hue: v.optional(v.union(v.number(), v.null())), angle: v.optional(v.union(v.number(), v.null())),
		sat: v.optional(v.union(v.number(), v.null())), shift: v.optional(v.union(v.number(), v.null())), info: v.optional(v.union(v.string(), v.null())) },
	handler: async (ctx, a) => {
		const user = await account(ctx);
		if (!user) throw new ConvexError('Sign in to an account to keep how you look on it.');
		const name = a.name === undefined ? {} : { name: (a.name !== null && cleanName(a.name)) || undefined };
		const hue = a.hue === undefined ? {} : { hue: a.hue === null ? undefined : cleanHue(a.hue) };
		const angle = a.angle === undefined ? {} : { angle: a.angle === null ? undefined : cleanAngle(a.angle) };
		const info = a.info === undefined ? {} : { info: (a.info !== null && cleanInfo(a.info)) || undefined };
		const sat = a.sat === undefined ? {} : { sat: a.sat === null ? undefined : cleanSat(a.sat) };
		const shift = a.shift === undefined ? {} : { shift: a.shift === null ? undefined : cleanShift(a.shift) };
		await ctx.db.patch(user._id, { ...name, ...hue, ...angle, ...sat, ...shift, ...info });
	}
});
