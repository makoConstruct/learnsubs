import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileKey } from '../src/lib/fingerprint';
import { splitTimings } from '../src/lib/learnsub/layers';
import type { Timings } from '../src/lib/learnsub/versions';
import { seal } from '../src/lib/sealed';

/** What the fake entry's state is: whether its translations are published, and whether the job that made its source is
 * still going. */
type State = { translations?: boolean; making?: boolean };

/** Makes /watch?entry=1 on the server under test an archive entry holding `timings`, split into layers and really sealed
 * with `film`'s key; /entry/1 shows it, and /listings lists it as its own row. With `translations: false` the entry has
 * the source only, as one does while its job is making the translations (`making: true`), or once a job that made none
 * has ended. Only the entry's queries are faked, in the page's Convex client; the rest of the app talks to the backend,
 * but for a translation added to the entry's source (jobs:addTranslation), which is kept in window.fakeEntryAdded and
 * answered with the job 'job-9', and, with `offer`, the price of one (economy:offer).
 * The returned `set` changes that state in the open page, as Convex would tell it: the subscribed queries update, and
 * the queries asked for once answer anew. */
export async function fakeEntry(page: Page, film: string, timings: object,
	{ translations: withTranslations = true, making = false, offer, ...entry }: State & { lang?: string; audioTrack?: number; minutes?: number; offer?: object } = {}) {
	const key = await fileKey(new Blob([readFileSync(film)]));
	const split = splitTimings(timings as Timings), { source, audioTrack } = split;
	const bodies = await Promise.all([source, ...split.translations].map(async (layer) => Buffer.from(await (await seal(layer, key)).arrayBuffer())));
	await page.route('**/fake-entry-layer/*', (r) => r.fulfill({ contentType: 'application/octet-stream', body: bodies[Number(r.request().url().split('/').at(-1))] }));
	const fake = { _id: 'entry-1', no: 1, title: 'Fixture', ...(audioTrack !== undefined && { audioTrack }), ...entry };
	/** The signed URLs and the subscribed queries' results, in a state. */
	const answers = ({ translations: published = true, making = false }: State) => {
		const translations = published ? split.translations : [];
		const urls = { source: '/fake-entry-layer/0', translations: translations.map((_, i) => `/fake-entry-layer/${i + 1}`) };
		const listed = translations.map((x, i) => ({ _id: `translation-${i + 1}`, kind: x.kind, language: x.language, ...(x.region !== undefined && { region: x.region }), cues: x.cues.length, createdAt: 1 }));
		const layers = { sources: [{ _id: 'source-1', kind: 'transcript', level: 2, mine: false, createdAt: 1, anchorOffsetSeconds: 0, cues: source.cues.length, words: source.words.length, making, translations: listed }] };
		// Its library row, as library.ts buildRow makes one for an entry with no identity.
		const languages = [...new Set(translations.map((x) => x.language))].sort();
		const row = { id: 'entry-1', kind: 'unresolved', title: fake.title, entryCount: 1, languages: [source.lang], href: '/entry/1',
			pairs: [{ spoken: source.lang, works: 1, translations: languages.map((language) => {
				const has = (kind: string) => translations.some((x) => x.language === language && x.kind === kind) ? 1 : 0;
				return { language, subtitles: has('subtitles'), gloss: has('gloss'), any: 1 };
			}) }] };
		return { urls, subscribed: { 'entries:byNo': fake, 'entries:layers': layers, 'library:browse': { items: [row], nextCursor: null }, ...(offer && { 'economy:offer': offer }) } };
	};
	await page.route('**/node_modules/.vite/deps/convex-svelte.js*', async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, body: `${await response.text()}
{
	const named = (ref) => ref[Symbol.for('functionName')], client = ConvexClient.prototype, { onUpdate, query, mutation } = client;
	let { urls, subscribed } = ${JSON.stringify(answers({ translations: withTranslations, making }))};
	const updates = new Set(); // [name, update] of each subscription that is on
	client.onUpdate = function (ref, args, update, error) {
		const name = named(ref);
		if (!(name in subscribed)) return onUpdate.call(this, ref, args, update, error);
		// useQuery reads the result from here, and the update only tells it to look.
		const base = this.client, { localQueryResult } = base;
		base.localQueryResult = (asked, ...rest) => asked in subscribed ? subscribed[asked] : localQueryResult.call(base, asked, ...rest);
		const on = [name, update], off = () => void updates.delete(on);
		updates.add(on);
		queueMicrotask(() => update(subscribed[name]));
		return Object.assign(off, { unsubscribe: off, getCurrentValue: () => undefined });
	};
	// The entry in another state (fakeEntry's set): every subscription is told, as when Convex's data changes.
	window.fakeEntrySet = (next) => {
		({ urls, subscribed } = next);
		for (const [name, update] of updates) update(subscribed[name]);
	};
	client.query = function (ref, args) {
		if (named(ref) === 'entries:byFile') return Promise.resolve(window.fakeEntryMatches ? [{ entry: subscribed['entries:byNo'], audioTrack: null }] : []);
		if (named(ref) === 'compatibility:fileAccess') return Promise.resolve({ status: 'exact' });
		if (named(ref) === 'entries:layers') return Promise.resolve(subscribed['entries:layers']);
		if (named(ref) === 'entries:layerUrls') return Promise.resolve(urls);
		return query.call(this, ref, args);
	};
	client.mutation = function (ref, args, ...rest) {
		if (named(ref) !== 'jobs:addTranslation') return mutation.call(this, ref, args, ...rest);
		(window.fakeEntryAdded ??= []).push(args);
		return Promise.resolve('job-9');
	};
}` });
	});
	return { set: (state: State) => page.evaluate((next) => (window as unknown as { fakeEntrySet(next: unknown): void }).fakeEntrySet(next), answers(state)) };
}
