import { getAuthUserId } from '@convex-dev/auth/server';
import { ConvexError, v } from 'convex/values';
import { mutation, query, type DatabaseReader, type QueryCtx } from './_generated/server';
import type { Id } from './_generated/dataModel';
import { cleanAngle, cleanHue, cleanName } from './cowatchRules';
import { actMessage, ACT_WINDOW_MS, fresh, mergeMessage, MERGE_WINDOW_MS, verify } from '../src/lib/local-key';

// Who someone is (docs/superpowers/specs/2026-10-30-local-Identity-merge-design.md): a person. An account is custodial,
// recoverable by email (auth.ts), and has a users row. A local identity lives only in its browser
// (src/lib/local-identity.ts): a key pair, how it looks, and whether it was ever used. It has no row: a row that refers
// to a person holds an account's users id or a local identity's public key, which the browser proves it holds by
// signing each call that records it (`proof`). Signing in to an account merges the browser's local identity into it
// (`merge`): what the account has set of how it looks wins, and if the identity was used, its key is recorded as the
// account's (mergedKeys); if not, it's forgotten. So a reference stands for `canonical` of it, and is the same person
// as any of its `aliases`.

/** A person: an account's users id, or a local identity's public key. */
export type Person = string;

/** A local identity's signature of actMessage for a session (`token`), for the calls that record who someone is. */
export const proof = v.optional(v.object({ key: v.string(), at: v.number(), signature: v.string() }));

/** Who is calling, for a session (`token`): their account if signed in to one, else the local identity whose key signed
 * `by` (as canonical gives it); null if neither, or the signature isn't good. */
export async function caller(ctx: QueryCtx, token: string, by?: { key: string; at: number; signature: string }): Promise<Person | null> {
	const id = await getAuthUserId(ctx);
	if (id && (await ctx.db.get(id))) return id;
	if (!by || !fresh(by.at, ACT_WINDOW_MS) || !(await verify(by.key, actMessage(by.key, token, by.at), by.signature))) return null;
	return canonical(ctx.db, by.key);
}

/** Whom a reference stands for now: the account a local identity was merged into, else itself. */
export async function canonical(db: DatabaseReader, person: Person): Promise<Person> {
	if (db.normalizeId('users', person)) return person;
	return (await db.query('mergedKeys').withIndex('by_key', (q) => q.eq('key', person)).first())?.into ?? person;
}
/** Every reference that is the same person: the canonical one first, then the keys merged into it. */
export async function aliases(db: DatabaseReader, person: Person): Promise<Person[]> {
	const to = await canonical(db, person), id = db.normalizeId('users', to);
	if (!id) return [to];
	return [to, ...(await db.query('mergedKeys').withIndex('by_into', (q) => q.eq('into', id)).collect()).map((m) => m.key)];
}

const account = async (ctx: QueryCtx) => {
	const id = await getAuthUserId(ctx);
	return id && (await ctx.db.get(id));
};
const lookArgs = { name: v.optional(v.string()), hue: v.optional(v.number()), angle: v.optional(v.number()) };

/** Merges this browser's local identity into the caller's account: `look`, how it looks as the browser kept it, fills
 * what the account hasn't set; `used`, its key signing this for the account, is given only if the identity was used,
 * and makes references to it stand for the account. */
export const merge = mutation({
	args: { look: v.object(lookArgs), used: v.optional(v.object({ key: v.string(), at: v.number(), signature: v.string() })) },
	handler: async (ctx, { look, used }) => {
		const into = await account(ctx);
		if (!into) throw new ConvexError('Merge into an account you are signed in to.');
		if (used && (!fresh(used.at, MERGE_WINDOW_MS) || !(await verify(used.key, mergeMessage(used.key, into._id, used.at), used.signature))))
			throw new ConvexError('Bad merge signature.');
		const name = look.name !== undefined && cleanName(look.name);
		await ctx.db.patch(into._id, { ...(into.name === undefined && name && { name }), ...(into.hue === undefined && look.hue !== undefined && { hue: cleanHue(look.hue) }),
			...(into.angle === undefined && look.angle !== undefined && { angle: cleanAngle(look.angle) }) });
		const key = used?.key;
		if (key && !(await ctx.db.query('mergedKeys').withIndex('by_key', (q) => q.eq('key', key)).first())) await ctx.db.insert('mergedKeys', { key, into: into._id });
	}
});

/** How the caller's account looks, as far as they've set it, and the seed the rest is made up from
 * (src/lib/cowatch/look.ts): its id. Null unless signed in. */
export const profile = query({
	args: {},
	handler: async (ctx) => {
		const user = await account(ctx);
		if (!user) return null;
		return { seed: user._id as Id<'users'>, ...(user.name !== undefined && { name: user.name }),
			...(user.hue !== undefined && { hue: user.hue }), ...(user.angle !== undefined && { angle: user.angle }) };
	}
});

/** Sets how the caller's account looks: null (or a blank name) unsets a field, so it's made up again; a field left out
 * stays. */
export const setProfile = mutation({
	args: { name: v.optional(v.union(v.string(), v.null())), hue: v.optional(v.union(v.number(), v.null())), angle: v.optional(v.union(v.number(), v.null())) },
	handler: async (ctx, a) => {
		const user = await account(ctx);
		if (!user) throw new ConvexError('Sign in to an account to keep how you look on it.');
		const name = a.name === undefined ? {} : { name: (a.name !== null && cleanName(a.name)) || undefined };
		const hue = a.hue === undefined ? {} : { hue: a.hue === null ? undefined : cleanHue(a.hue) };
		const angle = a.angle === undefined ? {} : { angle: a.angle === null ? undefined : cleanAngle(a.angle) };
		await ctx.db.patch(user._id, { ...name, ...hue, ...angle });
	}
});
