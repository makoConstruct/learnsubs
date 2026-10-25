import { Email } from '@convex-dev/auth/providers/Email';
import { convexAuth } from '@convex-dev/auth/server';
import { ConvexError } from 'convex/values';
import { internal } from './_generated/api';
import type { ActionCtx, MutationCtx } from './_generated/server';
import { LINK_MINUTES, sendLink } from './signins';

export const normal = (email: unknown) => String(email ?? '').trim().toLowerCase();

// Accounts: a sign-in link sent by email (signins.ts), which only the code in it needs. The browser side is
// src/lib/auth.svelte.ts.
export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
	providers: [
		Email({
			id: 'email',
			maxAge: LINK_MINUTES * 60,
			authorize: undefined,
			// Convex Auth passes the action's ctx too, which Auth.js's type leaves out.
			sendVerificationRequest: (async ({ identifier, url, token }: { identifier: string; url: string; token: string }, ctx: ActionCtx) => {
				const permit = await ctx.runMutation(internal.signins.take, { email: identifier });
				if (permit === null) throw new ConvexError('Ask for sign-in links through /auth/email-link.');
				if (permit.handoverOf) await ctx.runMutation(internal.signins.leaveCode, { request: permit.handoverOf, code: token });
				else await sendLink(identifier, url, permit.locale);
			}) as unknown as (params: { identifier: string; url: string; token: string }) => Promise<void>
		})
	],
	callbacks: {
		// One user per email: a link for an address joins the user who has it (accounts from before links included).
		// A link opened signs in the browser that asked for it too (signins.ts handOver).
		async createOrUpdateUser(generic, { existingUserId, type, profile }) {
			const ctx = generic as unknown as MutationCtx;
			if (type === 'verification') await ctx.scheduler.runAfter(0, internal.signins.handOver, { email: normal(profile.email) });
			if (existingUserId) return existingUserId;
			const email = normal(profile.email);
			const same = await ctx.db.query('users').withIndex('email', (q) => q.eq('email', email)).first();
			return same?._id ?? await ctx.db.insert('users', { email });
		}
	}
});
