import { Password } from '@convex-dev/auth/providers/Password';
import { convexAuth } from '@convex-dev/auth/server';
import type { MutationCtx } from './_generated/server';
import { post } from './economy';
import { getSettings, knobs } from './settings';

// Accounts: email and password for now (no verification or reset yet). The browser side is src/lib/auth.svelte.ts.
export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
	providers: [Password({ profile: (params) => ({ email: String(params.email ?? '').trim().toLowerCase() }) })],
	callbacks: {
		async afterUserCreatedOrUpdated(generic, { userId, existingUserId }) {
			if (existingUserId) return;
			const ctx = generic as unknown as MutationCtx;
			const { signupGrant } = knobs(await getSettings(ctx.db));
			if (signupGrant > 0) await post(ctx, { userId, delta: signupGrant, kind: 'grant.signup', key: `signup:${userId}` });
		}
	}
});
