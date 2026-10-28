import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getFunctionName } from 'convex/server';
import type { ConvexClient } from 'convex/browser';
import type { Id } from '../../../convex/_generated/dataModel';
import { t } from '../i18n/index.svelte';
import { openEntry } from '../learnsub/open-entry';
import type { Timings } from '../learnsub/versions';
import { videoDuration } from '../media/probe';
import { embeddedAudio, type AudioChoice } from '../render/embedded-audio';
import { embeddedSubtitles, type EmbeddedSubtitle } from '../subs/embedded';
import { parseMeta } from './meta';
import { isVideoFile, learnsubFilm, plainFilm, sameFilm } from './next-film';

vi.mock('../media/probe', () => ({ videoDuration: vi.fn() }));
vi.mock('../render/embedded-audio', () => ({ embeddedAudio: vi.fn() }));
vi.mock('../subs/embedded', () => ({ embeddedSubtitles: vi.fn() }));
vi.mock('../learnsub/open-entry', () => ({ openEntry: vi.fn() }));

const audio = (number: number, supported: boolean): AudioChoice =>
	({ number, language: 'jpn', name: '', isDefault: number === 1, supported, codec: 'aac', channels: 2 });
const subtitle: EmbeddedSubtitle = { number: 3, codec: 'S_TEXT/UTF8', language: 'eng', name: '', isDefault: true, isForced: false,
	cues: [{ start: 0, end: 1000, text: 'Hi' }], supported: true };
const file = new File(['x'], 'Film (2020).mkv', { type: 'video/x-matroska' });

beforeEach(() => {
	vi.mocked(videoDuration).mockReset().mockResolvedValue(5400);
	vi.mocked(embeddedAudio).mockReset().mockResolvedValue([audio(1, true), audio(2, true)]);
	vi.mocked(embeddedSubtitles).mockReset().mockResolvedValue([subtitle]);
	vi.mocked(openEntry).mockReset();
});

describe('the next film', () => {
	it('isVideoFile accepts video types and extensions only', () => {
		expect(isVideoFile(new File([], 'a', { type: 'video/mp4' }))).toBe(true);
		expect(isVideoFile(new File([], 'a.mkv'))).toBe(true);
		expect(isVideoFile(new File([], 'a.srt'))).toBe(false);
		expect(isVideoFile(new File([], 'a.timings.json'))).toBe(false);
	});

	it('sameFilm', () => {
		expect(sameFilm({ fp: 'fp1', source: 'me' }, 'fp1', 'me')).toBe(true);
		expect(sameFilm(null, 'fp1', 'me')).toBe(false);
		expect(sameFilm({ fp: 'fp2', source: 'me' }, 'fp1', 'me')).toBe(false);
		expect(sameFilm({ fp: 'fp1', source: 'peer' }, 'fp1', 'me')).toBe(false);
	});

	it('plainFilm rejects a file with no decodable audio', async () => {
		vi.mocked(embeddedAudio).mockResolvedValue([audio(1, false), audio(2, false)]);
		await expect(plainFilm(file)).rejects.toThrow(t('watch.error.noDecodableAudio'));
	});

	it('plainFilm rejects a file with no video', async () => {
		vi.mocked(videoDuration).mockResolvedValue(undefined);
		await expect(plainFilm(file)).rejects.toThrow(t('site.series.noVideo'));
	});

	it('plainFilm meta round-trips', async () => {
		const { meta, duration } = await plainFilm(file);
		expect(duration).toBe(5400);
		expect(meta).toMatchObject({ kind: 'plain', title: 'Film (2020).mkv', audioTrack: 1, subtitles: [subtitle] });
		expect(parseMeta(JSON.parse(JSON.stringify(meta)))).toEqual(meta);
	});

	it('plainFilm goes without the subtitles it cannot read', async () => {
		vi.mocked(embeddedSubtitles).mockRejectedValue(new Error('unreadable'));
		expect((await plainFilm(file)).meta).toMatchObject({ kind: 'plain', subtitles: [] });
	});

	const translation = (language: string, text: string) => ({ kind: 'subtitles' as const, language, provenance: 'provided' as const,
		cues: [[0, 1000, 'c1']] as [number, number, string][], texts: [text],
		units: [{ start: 0, end: 1000, src: [[0, [0, 4], 0, 1000]] as [number, number[], number, number][], tr: [[0, [0, text.length]]] as [number, number[]][], influence: [[1]] }] });
	const timings: Timings = { format: 'learnsub-timings', version: 3, lang: 'ja', audioTrack: 1, subtitleOffsetSeconds: 1.5,
		source: { cues: [[0, 1000, 'c0']], texts: ['こんにちは'] }, translations: [translation('en', 'Hello'), translation('fr', 'Bonjour')] };
	const entry = { _id: 'e1' as Id<'entries'>, no: 7, title: 'Film', sealed: true, generated: [], audioTrack: 0 };
	const match = { entryId: entry._id, no: 7 };
	const client = { query: vi.fn(async (ref: never, args: { no: number }) => {
		expect(getFunctionName(ref)).toBe('entries:byNo');
		return args.no === 7 ? entry : null;
	}) } as unknown as ConvexClient;
	const opens = (opened: Timings) => vi.mocked(openEntry).mockResolvedValue({ timings: opened, matchedAudioTrack: 2, fileMatch: 'compatible', key: 'k' });

	it("learnsubFilm picks the viewer's translation", async () => {
		opens(timings);
		const { meta, duration } = await learnsubFilm(client, file, 'fp1', match, 'fr');
		expect(openEntry).toHaveBeenCalledWith(client, entry, file, 'fp1');
		expect(duration).toBe(5400);
		expect(meta).toMatchObject({ title: 'Film', lang: 'ja', learnsub: { audioTrack: 2, subtitleOffsetSeconds: 1.5 } });
		if ('kind' in meta && meta.kind === 'plain') throw new Error('not a learnsub');
		expect(meta.learnsub.units[0].tr_words.map((w) => w.surface)).toEqual(['Bonjour']);
		// parseLearnsub takes the first translation's units as selected; a peer's Player picks its own from `translations`.
		expect(parseMeta(JSON.parse(JSON.stringify(meta)))).toEqual({ ...meta, learnsub: { ...meta.learnsub, units: meta.learnsub.translations[0].units } });

		await expect(learnsubFilm(client, file, 'fp1', { ...match, no: 8 }, 'fr')).rejects.toThrow(t('watch.error.noTimings'));
	});

	it('learnsubFilm rejects a file with no decodable audio', async () => {
		opens(timings);
		vi.mocked(embeddedAudio).mockResolvedValue([audio(1, false), audio(2, false)]);
		await expect(learnsubFilm(client, file, 'fp1', match, 'fr')).rejects.toThrow(t('watch.error.noDecodableAudio'));
	});

	it('learnsubFilm rejects timings with no text', async () => {
		opens({ ...timings, source: { cues: timings.source.cues }, translations: timings.translations.map(({ texts: _, ...x }) => x) });
		await expect(learnsubFilm(client, file, 'fp1', match, 'fr')).rejects.toThrow(t('watch.error.noTimings'));
	});
});
