import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileKey } from '../src/lib/fingerprint';
import { seal } from '../src/lib/sealed';

/** Makes /watch?entry=1 on the server under test an archive entry holding `timings`, really sealed with `film`'s key.
 * Only the entry's three queries are faked, in the page's Convex client; the rest of the app talks to the backend. */
export async function fakeEntry(page: Page, film: string, timings: unknown, entry: { lang?: string; audioTrack?: number } = {}) {
	const sealed = await seal(timings, await fileKey(new Blob([readFileSync(film)])));
	const body = Buffer.from(await sealed.arrayBuffer());
	await page.route('**/fake-entry-timings', (r) => r.fulfill({ contentType: 'application/octet-stream', body }));
	const fake = JSON.stringify({ _id: 'entry-1', no: 1, title: 'Fixture', sealed: true, ...entry });
	await page.route('**/node_modules/.vite/deps/convex-svelte.js*', async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, body: `${await response.text()}
{
	const named = (ref) => ref[Symbol.for('functionName')], client = ConvexClient.prototype, { onUpdate, query } = client;
	client.onUpdate = function (ref, args, update, error) {
		if (named(ref) !== 'entries:byNo') return onUpdate.call(this, ref, args, update, error);
		// useQuery reads the result from here, and the update only tells it to look.
		const base = this.client, { localQueryResult } = base;
		base.localQueryResult = (name, ...rest) => name === 'entries:byNo' ? ${fake} : localQueryResult.call(base, name, ...rest);
		queueMicrotask(() => update(${fake}));
		return Object.assign(() => {}, { unsubscribe() {}, getCurrentValue: () => undefined });
	};
	client.query = function (ref, args) {
		if (named(ref) === 'compatibility:fileAccess') return Promise.resolve({ status: 'exact' });
		if (named(ref) === 'entries:timingsUrl') return Promise.resolve('/fake-entry-timings');
		return query.call(this, ref, args);
	};
}` });
	});
}
