import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileKey } from '../src/lib/fingerprint';
import { splitTimings } from '../src/lib/learnsub/layers';
import { upgradeTimings } from '../src/lib/learnsub/versions';
import { seal } from '../src/lib/sealed';

/** Translations in the order entries.layerUrls gives them: by language, a language's rows keeping their order. */
export const inServerOrder = <T extends { language: string }>(translations: readonly T[]) =>
	[...translations].sort((a, b) => a.language < b.language ? -1 : a.language > b.language ? 1 : 0);

/** Makes /watch?entry=1 on the server under test an archive entry holding `timings`, split into layers and really sealed
 * with `film`'s key. Only the entry's queries are faked, in the page's Convex client; the rest of the app talks to the backend. */
export async function fakeEntry(page: Page, film: string, timings: unknown, entry: { lang?: string; audioTrack?: number } = {}) {
	const key = await fileKey(new Blob([readFileSync(film)]));
	const { source, translations: filed, audioTrack } = splitTimings(upgradeTimings(timings));
	const translations = inServerOrder(filed);
	const urls = { source: '/fake-entry-layer/0', translations: translations.map((_, i) => `/fake-entry-layer/${i + 1}`) };
	const bodies = await Promise.all([source, ...translations].map(async (layer) => Buffer.from(await (await seal(layer, key)).arrayBuffer())));
	await page.route('**/fake-entry-layer/*', (r) => r.fulfill({ contentType: 'application/octet-stream', body: bodies[Number(r.request().url().split('/').at(-1))] }));
	const layers = JSON.stringify({ sources: [{ _id: 'source-1', kind: 'transcript', createdAt: 1, cues: source.cues.length, words: source.words.length, translations: [] }] });
	const fake = JSON.stringify({ _id: 'entry-1', no: 1, title: 'Fixture', ...(audioTrack !== undefined && { audioTrack }), ...entry });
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
		if (named(ref) === 'entries:layers') return Promise.resolve(${layers});
		if (named(ref) === 'entries:layerUrls') return Promise.resolve(${JSON.stringify(urls)});
		return query.call(this, ref, args);
	};
}` });
	});
}
