import { defineConfig } from '@playwright/test';

// The suites that pass a film between browser contexts over WebRTC take 30 s or more a test (all of cowatch.spec,
// half an hour), so they run only with E2E_SLOW=1: one test at a time (file:line or -g), or all at once with
// `npm run test:e2e:slow`. match-real-media.spec reads real films, named by its own variables. cowatch-calls.spec is a
// measurement, run only with CALLS_MINUTES set.
const slow = ['cowatch.spec.ts', 'cowatch-tap.spec.ts', 'peer-relay.spec.ts', 'match-real-media.spec.ts', 'cowatch-calls.spec.ts'];

export default defineConfig({
	testDir: 'e2e',
	testIgnore: process.env.E2E_SLOW ? [] : slow.map((f) => `**/${f}`)
});
