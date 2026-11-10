import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getFunctionName } from 'convex/server';
import type { ConvexClient } from 'convex/browser';
import type { Id } from '../../../convex/_generated/dataModel';
import { fileKey } from '../fingerprint';
import { wrapKey } from '../media/key-envelope';
import { seal } from '../sealed';
import { t } from '../i18n/index.svelte';
import { clear, entries } from '../report/log';
import { splitTimings } from './layers';
import { AnotherCopyError, familyAccess, openEntry, openForViewer, openLayers } from './open-entry';
import type { Timings, Translation } from './versions';

const translation = (kind: Translation['kind'], language: string, text: string): Translation => ({ kind, language,
	cues: [[0, 1000, 'c1']], texts: [text], units: [{ start: 0, end: 1, src: [[0, [0, 5], 0.1, 0.9]], tr: [[0, [0, text.length]]], influence: [[1]], read: [['こ', 'ko']] }] });
const timings: Timings = { format: 'learnsub-timings', version: 3, lang: 'ja', source: { cues: [[0, 1000, 'c0']], texts: ['こんにちは'] },
	translations: [translation('subtitles', 'en', 'Hello'), translation('gloss', 'fr', 'Bonjour')] };
const { source, translations: [english, french] } = splitTimings(timings);

const id = 'entry1' as Id<'entries'>, sourceId = 'source1' as Id<'sources'>;
const entry = { _id: id, audioTrack: 1, lang: 'ja' };
const file = new File([new Uint8Array(4096).fill(7)], 'film.mkv'), fp = 'fp1-abc';
const urls = { source: 'https://l/source', translations: ['https://l/en', 'https://l/fr'] };
const row = { _id: sourceId, kind: 'transcript', createdAt: 1, anchorOffsetSeconds: 0, cues: 1, words: 1, translations: [] };
type Access = { wrappedKey?: string; audioTrack: number; subtitleOffsetSeconds: number; status: 'exact' | 'compatible' } | null;

/** Answers by function name. */
const fake = (o: { access?: Access; rows?: object[]; urls?: object | null; broken?: (sourceId: string) => boolean } = {}) => ({
	query: vi.fn(async (ref: never, args: { sourceId?: string }) => {
		const name = getFunctionName(ref);
		if (name === 'compatibility:fileAccess') return o.access ?? { audioTrack: 2, subtitleOffsetSeconds: 1.5, status: 'exact' };
		if (name === 'entries:layers') return { sources: o.rows ?? [row] };
		if (name === 'entries:layerUrls' && o.broken?.(args.sourceId!)) return { source: 'https://l/gone', translations: [] };
		if (name === 'entries:layerUrls') return o.urls === undefined ? urls : o.urls;
		throw new Error(`unexpected query ${name}`);
	})
}) as unknown as ConvexClient & { query: ReturnType<typeof vi.fn> };

let objects: Record<string, Blob>, key: string;
/** Seals the layers as the signed URLs serve them. */
const store = async (with_: string, layers: Record<string, unknown> = {}) => {
	const all = { 'https://l/source': source, 'https://l/en': english, 'https://l/fr': french, ...layers };
	objects = Object.fromEntries(await Promise.all(Object.entries(all).map(async ([url, o]) => [url, await seal(o, with_)] as const)));
};
beforeEach(async () => {
	key = await fileKey(file);
	await store(key);
	vi.stubGlobal('fetch', vi.fn(async (url: string) => objects[url] ? new Response(objects[url]) : new Response('', { status: 404 })));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('openEntry', () => {
	it('assembles a source and its two translations, with the file\'s track and offset', async () => {
		const opened = await openEntry(fake(), entry, file, fp);
		expect(opened).toEqual({ timings: { ...timings, audioTrack: 2, subtitleOffsetSeconds: 1.5 }, matchedAudioTrack: 2, fileMatch: 'exact', key, sourceId });
	});
	it("has the entry's audio track when the file record has none, and no file match with no record", async () => {
		const client = fake();
		client.query.mockImplementationOnce(async () => null); // fileAccess is asked first
		const opened = await openEntry(client, entry, file, fp);
		expect(opened).toMatchObject({ timings: { audioTrack: 1, subtitleOffsetSeconds: 0 }, matchedAudioTrack: undefined, fileMatch: null });
	});
	it('takes each translation from inside its object, not from its place in the list', async () => {
		// Published between the two queries: `layers` lists en and fr, the URLs have de first.
		const german = splitTimings({ ...timings, translations: [translation('gloss', 'de', 'Hallo')] }).translations[0];
		await store(key, { 'https://l/de': german });
		const rows = [{ ...row, translations: [{ _id: 't1', kind: 'subtitles', language: 'en', cues: 1, createdAt: 1 }, { _id: 't2', kind: 'gloss', language: 'fr', cues: 1, createdAt: 1 }] }];
		const { timings: opened } = await openEntry(fake({ rows, urls: { source: urls.source, translations: ['https://l/de', ...urls.translations] } }), entry, file, fp);
		expect(opened.translations.map((x) => [x.kind, x.language, x.texts![0]])).toEqual([['gloss', 'de', 'Hallo'], ['subtitles', 'en', 'Hello'], ['gloss', 'fr', 'Bonjour']]);
	});
	it("unwraps a compatible copy's key", async () => {
		const original = 'ab'.repeat(32);
		await store(original);
		const wrappedKey = await wrapKey(original, key, `file:${id}:${fp}`);
		const opened = await openEntry(fake({ access: { wrappedKey, audioTrack: 2, subtitleOffsetSeconds: 1.5, status: 'compatible' } }), entry, file, fp);
		expect(opened.key).toBe(original);
		expect(opened.matchedAudioTrack).toBe(2);
		expect(opened.timings).toMatchObject({ audioTrack: 2, subtitleOffsetSeconds: 1.5 });
		expect(opened.fileMatch).toBe('compatible');
	});
	it('takes the first source, or the one asked for', async () => {
		const other = 'source2' as Id<'sources'>, rows = [row, { ...row, _id: other }];
		const first = fake({ rows });
		expect((await openEntry(first, entry, file, fp)).sourceId).toBe(sourceId);
		expect(first.query.mock.calls.find(([ref]) => getFunctionName(ref as never) === 'entries:layerUrls')![1]).toEqual({ sourceId });
		const chosen = fake({ rows });
		expect((await openEntry(chosen, entry, file, fp, other)).sourceId).toBe(other);
		expect(chosen.query.mock.calls.find(([ref]) => getFunctionName(ref as never) === 'entries:layerUrls')![1]).toEqual({ sourceId: other });
	});
	it("offsets by the member's offset less the source's, whichever source opens", async () => {
		const other = 'source2' as Id<'sources'>, rows = [row, { ...row, _id: other, anchorOffsetSeconds: 0.5 }];
		expect((await openEntry(fake({ rows }), entry, file, fp, other)).timings.subtitleOffsetSeconds).toBe(1);
		expect((await openEntry(fake({ rows }), entry, file, fp)).timings.subtitleOffsetSeconds).toBe(1.5);
	});
	it('is not available for a source the family no longer has', async () => {
		await expect(openEntry(fake(), entry, file, fp, 'gone' as Id<'sources'>)).rejects.toThrow(t('watch.error.noTimings'));
	});
	it('is not available with no source or no URLs', async () => {
		await expect(openEntry(fake({ rows: [] }), entry, file, fp)).rejects.toThrow(t('watch.error.noTimings'));
		await expect(openEntry(fake({ urls: null }), entry, file, fp)).rejects.toThrow(t('watch.error.noTimings'));
	});
	it("asks to try again when an object can't be fetched, and notes why for a problem report, without its URL", async () => {
		clear();
		await expect(openEntry(fake({ urls: { ...urls, translations: ['https://l/gone?signature=secret'] } }), entry, file, fp)).rejects.toThrow(t('error.common.retry'));
		expect(entries().map((e) => [e.kind, e.text])).toEqual([['note', 'layer fetch: HTTP 404']]);
		clear();
		vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
		await expect(openEntry(fake(), entry, file, fp)).rejects.toThrow(t('error.common.retry'));
		expect(entries()[0].text).toMatch(/^layer fetch: TypeError: network/);
	});
	it('says the film is another copy when the key opens no layer, or not all of them', async () => {
		const another = t('compat.otherCopy');
		await store('cd'.repeat(32));
		await expect(openEntry(fake(), entry, file, fp)).rejects.toThrow(another);
		await store(key);
		objects['https://l/fr'] = await seal(french, 'cd'.repeat(32));
		await expect(openEntry(fake(), entry, file, fp)).rejects.toThrow(another);
	});
	it.each([
		['the source has none', { 'https://l/source': { ...source, texts: undefined } }],
		['a translation has none', { 'https://l/fr': { ...french, texts: undefined } }],
		['a cue of the source has none', { 'https://l/source': { ...source, texts: [null] } }],
		['a cue of a translation has none', { 'https://l/fr': { ...french, texts: [null] } }]
	])('is not available when %s', async (_, layers) => {
		await store(key, layers);
		await expect(openEntry(fake(), entry, file, fp)).rejects.toThrow(t('watch.error.noTimings'));
	});
	it.each([
		['the source is format 4', { 'https://l/source': { ...source, version: 4 } }],
		['a translation is format 4', { 'https://l/fr': { ...french, version: 4, provenance: 'generated' } }],
		['a layer is of a later format', { 'https://l/en': { ...english, version: 6 } }],
		['a layer says no version', { 'https://l/source': { ...source, version: undefined } }]
	])('is not available when %s: only the current format is read', async (_, layers) => {
		await store(key, layers);
		await expect(openEntry(fake(), entry, file, fp)).rejects.toThrow(t('watch.error.noTimings'));
	});
});

describe('openLayers', () => {
	it('opens with a key this browser already has, and no file', async () => {
		const client = fake();
		expect(await openLayers(client, entry, key)).toEqual({ timings: { ...timings, audioTrack: 1 }, sourceId });
		expect(client.query.mock.calls.map(([ref]) => getFunctionName(ref as never))).toEqual(['entries:layers', 'entries:layerUrls']);
	});
	it('applies no offset with no member given, as a job\'s page has none', async () => {
		const client = fake({ rows: [{ ...row, anchorOffsetSeconds: 0.5 }] });
		expect((await openLayers(client, entry, key, sourceId)).timings.subtitleOffsetSeconds).toBeUndefined();
	});
	it("says it isn't available for a job's source taken out since, and asks for no URLs", async () => {
		const client = fake();
		await expect(openLayers(client, entry, key, 'removed' as Id<'sources'>)).rejects.toThrow(t('watch.error.noTimings'));
		expect(client.query.mock.calls.map(([ref]) => getFunctionName(ref as never))).toEqual(['entries:layers']);
	});
});

describe('openForViewer', () => {
	const good = 'source2' as Id<'sources'>;
	const family = [{ ...row, kind: 'transcript' as const, createdAt: 1 }, { ...row, kind: 'transcript' as const, _id: good, createdAt: 2 }]; // the newer is the default
	let items: Record<string, string>;
	beforeEach(() => {
		items = {};
		vi.stubGlobal('localStorage', { getItem: (k: string) => items[k] ?? null, setItem: (k: string, v: string) => { items[k] = v; }, removeItem: (k: string) => { delete items[k]; } });
	});
	const asked = (client: ReturnType<typeof fake>) => client.query.mock.calls.filter(([ref]) => getFunctionName(ref as never) === 'entries:layerUrls').map(([, args]) => (args as { sourceId: string }).sourceId);
	/** The remembered source's URLs give nothing it can open, or every source's do. */
	const brokenFirst = (o: { all?: boolean } = {}) => fake({ rows: family, broken: (id) => o.all || id === sourceId });

	it('opens the default, and nothing is remembered by it', async () => {
		const client = fake({ rows: family });
		expect((await openForViewer(client, entry, file, fp, 'en', family)).sourceId).toBe(good);
		expect(asked(client)).toEqual([good]);
		expect(items).toEqual({});
	});
	it("prefers supplied subtitles only in the work's original language", async () => {
		const mixed = [{ ...row, kind: 'subtitles' as const, createdAt: 1 }, { ...row, kind: 'transcript' as const, _id: good, createdAt: 2 }];
		const media = { version: 1 as const, kind: 'movie' as const, verification: 'unverified' as const, titles: [{ language: 'ja', native: true, text: '映画' }] };
		const open = (over: object) => openForViewer(fake({ rows: mixed }), { ...entry, ...over }, file, fp, 'en', mixed);
		expect((await open({ media })).sourceId).toBe(sourceId);
		expect((await open({ media, lang: 'en' })).sourceId).toBe(good);
		expect((await open({})).sourceId).toBe(good);
	});
	it('opens the remembered source', async () => {
		items[`learnsub-source:${id}`] = sourceId;
		const client = fake({ rows: family });
		expect((await openForViewer(client, entry, file, fp, 'en', family)).sourceId).toBe(sourceId);
		expect(items).toEqual({ [`learnsub-source:${id}`]: sourceId });
	});
	it('falls back once to the default when the remembered source fails, and forgets it', async () => {
		items[`learnsub-source:${id}`] = sourceId;
		const client = brokenFirst();
		expect((await openForViewer(client, entry, file, fp, 'en', family)).sourceId).toBe(good);
		expect(asked(client)).toEqual([sourceId, good]);
		expect(items).toEqual({});
	});
	it('keeps the remembered source when the fallback fails too', async () => {
		items[`learnsub-source:${id}`] = sourceId;
		const client = brokenFirst({ all: true });
		await expect(openForViewer(client, entry, file, fp, 'en', family)).rejects.toThrow(t('error.common.retry'));
		expect(asked(client)).toEqual([sourceId, good]);
		expect(items).toEqual({ [`learnsub-source:${id}`]: sourceId });
	});
	it('does not try again when the default itself fails, or when the remembered source is the default', async () => {
		const client = brokenFirst({ all: true });
		await expect(openForViewer(client, entry, file, fp, 'en', family)).rejects.toThrow(t('error.common.retry'));
		expect(asked(client)).toEqual([good]);
		items[`learnsub-source:${id}`] = good;
		const again = brokenFirst({ all: true });
		await expect(openForViewer(again, entry, file, fp, 'en', family)).rejects.toThrow(t('error.common.retry'));
		expect(asked(again)).toEqual([good]);
	});
	it('says at once that the key is wrong, without trying another source or forgetting', async () => {
		items[`learnsub-source:${id}`] = sourceId;
		await store('cd'.repeat(32));
		const client = fake({ rows: family });
		await expect(openForViewer(client, entry, file, fp, 'en', family)).rejects.toBeInstanceOf(AnotherCopyError);
		expect(asked(client)).toEqual([sourceId]);
		expect(items).toEqual({ [`learnsub-source:${id}`]: sourceId });
	});
	it('is not available for a family with no sources', async () => {
		await expect(openForViewer(fake({ rows: [] }), entry, file, fp, 'en', [])).rejects.toThrow(t('watch.error.noTimings'));
	});
});

describe('familyAccess', () => {
	it('is the file\'s own key for an exact file, with its offset', async () => {
		const own = await fileKey(file);
		expect(await familyAccess(fake({ access: { audioTrack: 2, subtitleOffsetSeconds: 0, status: 'exact' } }), id, file, fp)).toMatchObject({ key: own, offset: 0 });
	});
	it('is the family key a compatible copy unwraps, with its offset', async () => {
		const family = 'cd'.repeat(32), wrappedKey = await wrapKey(family, await fileKey(file), `file:${id}:${fp}`);
		expect(await familyAccess(fake({ access: { wrappedKey, audioTrack: 2, subtitleOffsetSeconds: 1.5, status: 'compatible' } }), id, file, fp)).toMatchObject({ key: family, offset: 1.5 });
	});
});
