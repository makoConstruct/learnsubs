import { getAuthUserId } from '@convex-dev/auth/server';
import { v } from 'convex/values';
import { mutation, query } from './_generated/server';
import type { MutationCtx } from './_generated/server';
import { checkRelay } from './cowatchIce';
import { userError } from './errors';

// The TURN relay a signed-in person saves on their account and brings to the cowatch sessions they control. Its
// password goes to the session's peers as an ICE server, never back to a page of theirs.

/** The caller's relay without its password, or null. */
export const mine = query({
	args: {},
	handler: async (ctx) => {
		const userId = await getAuthUserId(ctx);
		const relay = userId && (await ctx.db.get(userId))?.relay;
		return relay ? { urls: relay.urls, username: relay.username } : null;
	}
});

const signedIn = async (ctx: MutationCtx) => {
	const userId = await getAuthUserId(ctx);
	const user = userId && (await ctx.db.get(userId));
	if (!user) throw userError('relay.signedOut');
	return user;
};

/** Saves the caller's relay; a blank password keeps the saved one. */
export const save = mutation({
	args: { urls: v.array(v.string()), username: v.string(), credential: v.string() },
	handler: async (ctx, a) => {
		const user = await signedIn(ctx);
		const credential = a.credential.trim() ? a.credential : (user.relay?.credential ?? '');
		await ctx.db.patch(user._id, { relay: checkRelay({ ...a, credential }) });
	}
});

export const clear = mutation({
	args: {},
	handler: async (ctx) => {
		const user = await signedIn(ctx);
		await ctx.db.patch(user._id, { relay: undefined });
	}
});
