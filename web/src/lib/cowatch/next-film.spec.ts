import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getFunctionName } from 'convex/server';
import type { ConvexClient } from 'convex/browser';
import type { Id } from '../../../convex/_generated/dataModel';
import { fileKey } from '../fingerprint';
import { t } from '../i18n/index.svelte';
import { splitTimings } from '../learnsub/layers';
import { openForViewer } from '../learnsub/open-entry';
import { rememberSource } from '../learnsub/source-choice';
import type { Timings } from '../learnsub/versions';
import { bestVersion } from '../picked.svelte';
import { seal } from '../sealed';
import { videoDuration } from '../media/probe';
import { embeddedAudio, type AudioChoice } from '../render/embedded-audio';
import { embeddedSubtitles, type EmbeddedSubtitle } from '../subs/embedded';
import { parseMeta } from './meta';
import { isVideoFile, learnsubFilm, plainFilm, sameFilm } from './next-film';

vi.mock('../media/probe', () => ({ videoDuration: vi.fn() }));
vi.mock('../render/embedded-audio', () => ({ embeddedAudio: vi.fn() }));
vi.mock('../subs/embedded', () => ({ embeddedSubtitles: vi.fn() }));
vi.mock('../learnsub/open-entry', async (original) => ({ ...await original<typeof import('../learnsub/open-entry')>(), openForViewer: vi.fn() }));

const audio = (number: number, supported: boolean): AudioChoice =>
	({ number, language: 'jpn', name: '', isDefault: number === 1, supported, codec: 'aac', channels: 2 });
const subtitle: EmbeddedSubtitle = { number: 3, codec: 'S_TEXT/UTF8', language: 'eng', name: '', isDefault: true, isForced: false,
	cues: [{ start: 0, end: 1000, text: 'Hi' }], supported: true };
const file = new File(['x'], 'Film (2020).mkv', { type: 'video/x-matroska' });

beforeEach(() => {
	vi.mocked(videoDuration).mockReset().mockResolvedValue(5400);
	vi.mocked(embeddedAudio).mockReset().mockResolvedValue([audio(1, true), audio(2, true)]);
	vi.mocked(embeddedSubtitles).mockReset().mockResolvedValue([subtitle]);
	vi.mocked(openForViewer).mockReset();
});

describe('the next film', () => {
	it('isVideoFile accepts video types and extensions only', () => {
		expect(isVideoFile(new File([], 'a', { type: 'video/mp4' }))).toBe(true);
		expect(isVideoFile(new File([], 'a.mkv'))).toBe(true);
		expect(isVideoFile(new File([], 'a.srt'))).toBe(false);
		expect(isVideoFile(new File([], 'a.avi'))).toBe(false); // offered nowhere; one typed video/ is refused when read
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

	const translation = (language: string, text: string) => ({ kind: 'subtitles' as const, language,
		cues: [[0, 1000, 'c1']] as [number, number, string][], texts: [text],
		units: [{ start: 0, end: 1000, src: [[0, [0, 4], 0, 1000]] as [number, number[], number, number][], tr: [[0, [0, text.length]]] as [number, number[]][], influence: [[1]] }] });
	const timings: Timings = { format: 'learnsub-timings', version: 3, lang: 'ja', audioTrack: 1, subtitleOffsetSeconds: 1.5,
		source: { cues: [[0, 1000, 'c0']], texts: ['こんにちは'] }, translations: [translation('en', 'Hello'), translation('fr', 'Bonjour')] };
	const entry = { _id: 'e1' as Id<'entries'>, no: 7, title: 'Film', sealed: true, generated: [], audioTrack: 0 };
	const match = { entryId: entry._id, no: 7 };
	const client = { query: vi.fn(async (ref: never, args: { no: number }) => {
		if (getFunctionName(ref) === 'entries:layers') return { sources: family };
		expect(getFunctionName(ref)).toBe('entries:byNo');
		return args.no === 7 ? entry : null;
	}) } as unknown as ConvexClient;
	let family: object[] = [];
	beforeEach(() => { family = []; });
	const opens = (opened: Timings) => vi.mocked(openForViewer).mockResolvedValue({ timings: opened, matchedAudioTrack: 2, fileMatch: 'compatible', key: 'k', sourceId: 's1' as Id<'sources'> });

	it("learnsubFilm picks the viewer's translation", async () => {
		opens(timings);
		const { meta, duration } = await learnsubFilm(client, file, 'fp1', match, 'fr');
		expect(openForViewer).toHaveBeenCalledWith(client, entry, file, 'fp1', 'fr', [], undefined);
		expect(duration).toBe(5400);
		expect(meta).toMatchObject({ title: 'Film', lang: 'ja', learnsub: { audioTrack: 2, subtitleOffsetSeconds: 1.5 } });
		if ('kind' in meta && meta.kind === 'plain') throw new Error('not a learnsub');
		expect(meta.learnsub.units[0].tr_words.map((w) => w.surface)).toEqual(['Bonjour']);
		// parseLearnsub takes the first translation's units as selected; a peer's Player picks its own from `translations`.
		expect(parseMeta(JSON.parse(JSON.stringify(meta)))).toEqual({ ...meta, learnsub: { ...meta.learnsub, units: meta.learnsub.translations[0].units } });

		await expect(learnsubFilm(client, file, 'fp1', { ...match, no: 8 }, 'fr')).rejects.toThrow(t('watch.error.noTimings'));
	});

	it('learnsubFilm picks the Taiwan gloss for a viewer whose browser names Taiwan, and the mainland one for others', async () => {
		const gloss = (text: string, region?: string) => ({ ...translation('zh', text), kind: 'gloss' as const, ...(region && { region }) });
		opens({ ...timings, translations: [gloss('你好'), gloss('您好', 'TW')] });
		const surfaces = async (region?: string) => {
			const { meta } = await learnsubFilm(client, file, 'fp1', match, 'zh', region);
			if ('kind' in meta && meta.kind === 'plain') throw new Error('not a learnsub');
			return meta.learnsub.units[0].tr_words.map((w) => w.surface);
		};
		expect(await surfaces('TW')).toEqual(['您好']);
		expect(await surfaces()).toEqual(['你好']);
	});

	it("learnsubFilm opens the family's sources for the viewer", async () => {
		opens(timings);
		family = [{ _id: 's1', kind: 'subtitles', level: 3, mine: false, createdAt: 2, anchorOffsetSeconds: 0, cues: 1, words: 1, translations: [] }];
		await learnsubFilm(client, file, 'fp1', match, 'de');
		expect(openForViewer).toHaveBeenCalledWith(client, entry, file, 'fp1', 'de', family, 's1');
	});

	it('learnsubFilm opens the version /watch would, or the first it would offer, as nothing asks', async () => {
		const items: Record<string, string> = {};
		vi.stubGlobal('localStorage', { getItem: (k: string) => items[k] ?? null, setItem: (k: string, v: string) => { items[k] = v; }, removeItem: (k: string) => { delete items[k]; } });
		const row = { anchorOffsetSeconds: 0, cues: 1, words: 1, mine: false, translations: [{ kind: 'gloss', language: 'de' }] };
		family = [{ ...row, _id: 't', kind: 'transcript', level: 2, createdAt: 10 }, { ...row, _id: 's', kind: 'subtitles', level: 3, createdAt: 20 }];
		const first = async () => {
			vi.mocked(openForViewer).mockClear();
			await learnsubFilm(client, file, 'fp1', match, 'de');
			return vi.mocked(openForViewer).mock.calls[0][6];
		};
		try {
			opens(timings);
			expect(await first()).toBe('s'); // no choice yet: the first offered
			rememberSource(entry._id, 't', 30);
			expect(await first()).toBe('t'); // chosen after the better one was made
			bestVersion.on = true;
			expect(await first()).toBe('s');
		} finally { bestVersion.on = false; vi.unstubAllGlobals(); }
	});

	it('learnsubFilm opens a family with layers, and gives its units', async () => {
		const { openForViewer: real } = await vi.importActual<typeof import('../learnsub/open-entry')>('../learnsub/open-entry');
		vi.mocked(openForViewer).mockImplementation(real);
		const key = await fileKey(file), layers = splitTimings(timings);
		const objects: Record<string, Blob> = { '/source': await seal(layers.source, key), '/en': await seal(layers.translations[0], key), '/fr': await seal(layers.translations[1], key) };
		vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(objects[url])));
		const family = { query: vi.fn(async (ref: never) => {
			const name = getFunctionName(ref);
			if (name === 'entries:byNo') return entry;
			if (name === 'compatibility:fileAccess') return { audioTrack: 2, subtitleOffsetSeconds: 1.5, status: 'exact' };
			if (name === 'entries:layers') return { sources: [{ _id: 's1', kind: 'transcript', level: 2, mine: false, createdAt: 1, anchorOffsetSeconds: 0, cues: 1, words: 1, translations: [] }] };
			if (name === 'entries:layerUrls') return { source: '/source', translations: ['/en', '/fr'] };
			throw new Error(`unexpected query ${name}`);
		}) } as unknown as ConvexClient;
		try {
			const { meta } = await learnsubFilm(family, file, 'fp1', match, 'fr');
			if ('kind' in meta && meta.kind === 'plain') throw new Error('not a learnsub');
			expect(meta).toMatchObject({ title: 'Film', lang: 'ja', learnsub: { audioTrack: 2, subtitleOffsetSeconds: 1.5 } });
			expect(meta.learnsub.units.map((u) => u.tr_words.map((w) => w.surface))).toEqual([['Bonjour']]);
			expect(meta.learnsub.translations.map((x) => x.language)).toEqual(['en', 'fr']);
		} finally { vi.unstubAllGlobals(); }
	});

	it('learnsubFilm puts on a learnsub with no translation yet as a plain film, in its audio track', async () => {
		opens({ ...timings, translations: [] });
		const { meta, duration } = await learnsubFilm(client, file, 'fp1', match, 'fr');
		expect(duration).toBe(5400);
		expect(meta).toEqual({ kind: 'plain', title: 'Film', audioTrack: 2, subtitles: [] });
		expect(parseMeta(JSON.parse(JSON.stringify(meta)))).toEqual(meta);
	});

	it('learnsubFilm rejects a file with no decodable audio', async () => {
		opens(timings);
		vi.mocked(embeddedAudio).mockResolvedValue([audio(1, false), audio(2, false)]);
		await expect(learnsubFilm(client, file, 'fp1', match, 'fr')).rejects.toThrow(t('watch.error.noDecodableAudio'));
	});

	it('learnsubFilm passes on an entry that opens without its text', async () => {
		vi.mocked(openForViewer).mockRejectedValue(new Error(t('watch.error.noTimings')));
		await expect(learnsubFilm(client, file, 'fp1', match, 'fr')).rejects.toThrow(t('watch.error.noTimings'));
	});
});
