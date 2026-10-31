import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getFunctionName } from 'convex/server';
import type { ConvexClient } from 'convex/browser';
import type { Id } from '../../../convex/_generated/dataModel';
import { fileKey } from '../fingerprint';
import { wrapKey } from '../media/key-envelope';
import { loadLearnsub } from '../sealed';
import { t } from '../i18n/index.svelte';
import { loadWithText, openEntry } from './open-entry';
import type { Timings } from './versions';

vi.mock('../sealed', () => ({ loadLearnsub: vi.fn() }));
const load = vi.mocked(loadLearnsub);
const loaded = { version: 3, lang: 'ja', audioTrack: 0, subtitleOffsetSeconds: 0,
	source: { cues: [], texts: ['こんにちは'] }, translations: [{ cues: [], texts: ['Hello'] }, { cues: [], texts: ['Bonjour'] }] } as unknown as Timings;
beforeEach(() => { load.mockReset(); load.mockResolvedValue(loaded); });

const id = 'entry1' as Id<'entries'>;
const entry = (sealed: boolean) => ({ _id: id, sealed, generated: ['en' as const], audioTrack: 0 });
type Access = { wrappedKey?: string; audioTrack: number; subtitleOffsetSeconds: number; status: 'exact' | 'compatible' } | null;
// Answers by function name; timingsUrl by version.
const fake = (access: Access, urls: Record<number, string | null>) => ({
	query: vi.fn(async (ref: never, args: { version?: number }) => {
		const name = getFunctionName(ref);
		if (name === 'compatibility:fileAccess') return access;
		if (name === 'entries:timingsUrl') return urls[args.version!] ?? null;
		throw new Error(`unexpected query ${name}`);
	})
}) as unknown as ConvexClient;

describe('openEntry', () => {
	it('opens an unsealed entry without a key', async () => {
		const opened = await openEntry(fake(null, { 3: 'https://t/3' }), entry(false), null, null);
		expect(opened).toEqual({ timings: { ...loaded, subtitleOffsetSeconds: 0 }, matchedAudioTrack: undefined, fileMatch: null, key: null });
		expect(load).toHaveBeenCalledWith('https://t/3', null, { generated: ['en'], audioTrack: 0 });
	});
	it("unwraps a compatible copy's key", async () => {
		const file = new File([new Uint8Array(4096).fill(7)], 'film.mkv'), fp = 'fp1-abc';
		const original = 'ab'.repeat(32);
		const wrappedKey = await wrapKey(original, await fileKey(file), `file:${id}:${fp}`);
		const client = fake({ wrappedKey, audioTrack: 2, subtitleOffsetSeconds: 1.5, status: 'compatible' }, { 3: 'https://t/3' });
		const opened = await openEntry(client, entry(true), file, fp);
		expect(opened.key).toBe(original);
		expect(opened.matchedAudioTrack).toBe(2);
		expect(opened.timings).toMatchObject({ audioTrack: 2, subtitleOffsetSeconds: 1.5 });
		expect(opened.fileMatch).toBe('compatible');
		expect(load).toHaveBeenCalledWith('https://t/3', original, { generated: ['en'], audioTrack: 0 });
	});
	it('falls back to version 1 timings', async () => {
		await openEntry(fake(null, { 3: null, 1: 'https://t/1' }), entry(false), null, null);
		expect(load).toHaveBeenCalledWith('https://t/1', null, { generated: ['en'], audioTrack: 0 });
	});
	it('throws with no timings', async () => {
		await expect(openEntry(fake(null, {}), entry(false), null, null)).rejects.toThrow(t('watch.error.noTimings'));
		expect(load).not.toHaveBeenCalled();
	});
	it.each([
		['the source has none', { source: { cues: [] } }],
		['a translation has none', { translations: [loaded.translations[0], { cues: [] }] }],
		['a cue of the source has none', { source: { cues: [], texts: ['こんにちは', null] } }],
		['a cue of a translation has none', { translations: [loaded.translations[0], { cues: [], texts: [null] }] }]
	])('is not available when %s', async (_, missing) => {
		load.mockResolvedValue({ ...loaded, ...missing } as unknown as Timings);
		await expect(openEntry(fake(null, { 3: 'https://t/3' }), entry(false), null, null)).rejects.toThrow(t('watch.error.noTimings'));
		await expect(loadWithText('https://t/3', null)).rejects.toThrow(t('watch.error.noTimings'));
	});
});
