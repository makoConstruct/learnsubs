import { Password } from '@convex-dev/auth/providers/Password';
import { convexAuth } from '@convex-dev/auth/server';

// Accounts: email and password for now (no verification or reset yet). The browser side is src/lib/auth.svelte.ts.
export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
	providers: [Password({ profile: (params) => ({ email: String(params.email ?? '').trim().toLowerCase() }) })]
});
