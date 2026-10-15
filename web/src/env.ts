import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	// Written to .env.local by `npx convex dev`. Static: the site is plain files, with no server to read it later.
	PUBLIC_CONVEX_URL: { public: true, static: true, description: 'The Convex deployment the site talks to' }
});
