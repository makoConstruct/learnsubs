import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getFunctionName } from 'convex/server';
import type { ConvexClient } from 'convex/browser';
import { checkAudio, findArchiveMatch, sameTitleSameAudio, type Strategy } from './archive-match';
import { mediaTitles, probeMedia, videoDuration } from './probe';
import { fingerprintAudio } from './fingerprint-audio';
import { embeddedAudio } from '../render/embedded-audio';
import { assessCompatibility, referenceWindows, type AudioReference, type MediaProfile } from './compatibility';

vi.mock('../fingerprint', () => ({ fileKey: vi.fn(async () => 'ab'.repeat(32)) }));
vi.mock('./probe', () => ({ mediaTitles: vi.fn(), probeMedia: vi.fn(), videoDuration: vi.fn() }));
vi.mock('./fingerprint-audio', () => ({ fingerprintAudio: vi.fn() }));
vi.mock('../render/embedded-audio', () => ({ embeddedAudio: vi.fn() }));


const profile = (seconds: number, language = 'ja') => ({ version: 1, video: { start: 0, end: seconds }, audio: { start: 0, end: seconds, track: 1, language } });
type Candidate = { entryId: string; no: number; lang: string; profile?: ReturnType<typeof profile>; windows?: { start: number; duration: number }[] };
const candidate = (n: number, seconds = 600, windows = true, lang = 'ja'): Candidate =>
	({ entryId: `entry${n}`, no: n, lang, profile: profile(seconds, lang), ...windows ? { windows: [{ start: 10, duration: 20 }] } : {} });
const track = (number: number, language: string, name = '') => ({ number, language, name, isDefault: false, supported: true, codec: 'aac', channels: 2 });

beforeEach(() => {
	vi.mocked(mediaTitles).mockReset().mockResolvedValue([]);
	vi.mocked(videoDuration).mockReset().mockResolvedValue(600);
	vi.mocked(probeMedia).mockReset().mockResolvedValue(profile(600) as never);
	vi.mocked(fingerprintAudio).mockReset().mockResolvedValue({ version: 1, windows: [] });
	vi.mocked(embeddedAudio).mockReset().mockResolvedValue([track(1, 'jpn')]);
});

// Answers by function name; `compatible` lists the entry ids whose assessment is compatible.
// `failing` lists the entry ids whose assessment throws.
function fake(o: { byFile?: unknown; works?: Record<string, { id: string }[]>; playable?: string | null; candidates?: Record<string, Candidate[]>;
	compatible?: string[]; failing?: string[]; automaticReuse?: boolean }) {
	const client = {
		query: vi.fn(async (ref: never, args: Record<string, unknown>) => {
			const name = getFunctionName(ref);
			if (name === 'compatibility:status') return { retention: true, automaticReuse: o.automaticReuse ?? true };
			if (name === 'entries:byFile') return o.byFile ?? [];
			if (name === 'identity:suggest') return o.works?.[`${args.kind}:${args.title}`] ?? [];
			if (name === 'identity:playable') return o.playable ?? null;
			if (name === 'compatibility:candidates') return o.candidates?.[args.workId as string] ?? [];
			throw new Error(`unexpected query ${name}`);
		}),
		action: vi.fn(async (ref: never, args: { entryId: string }) => {
			const name = getFunctionName(ref);
			if (name !== 'compatibility:assess') throw new Error(`unexpected action ${name}`);
			if (o.failing?.includes(args.entryId)) throw new Error('compatBadAudio');
			return o.compatible?.includes(args.entryId) ? { status: 'compatible', reason: '', subtitleOffsetSeconds: 0 } : { status: 'incompatible', reason: 'no' };
		})
	};
	return client as typeof client & ConvexClient;
}
const called = (client: ReturnType<typeof fake>, name: string) =>
	client.query.mock.calls.filter(([ref]) => getFunctionName(ref) === name).map(([, args]) => args);
const assessed = (client: ReturnType<typeof fake>) => client.action.mock.calls.map(([, args]) => args.entryId);
const film = new File([new Uint8Array(64)], 'Spirited.Away.2001.1080p.mkv');
const options = () => ({ signal: new AbortController().signal, onProgress: vi.fn() });
const works = { 'movie:Spirited Away': [{ id: 'work1' }] };

describe('findArchiveMatch', () => {
	it('tries exact copy first', async () => {
		const client = fake({ byFile: [{ entry: { _id: 'entry9', no: 9 }, audioTrack: 2 }, { entry: { _id: 'entry8', no: 8 }, audioTrack: 1 }], works });
		expect(await findArchiveMatch(client, film, 'fp1-x', options())).toEqual({ entryId: 'entry9', no: 9 });
		expect(called(client, 'entries:byFile')[0]).toMatchObject({ fp: 'fp1-x', keyId: expect.any(String) });
		expect(called(client, 'identity:suggest')).toEqual([]);
	});
	it('stops at the first compatible candidate', async () => {
		const client = fake({ works, candidates: { work1: [1, 2, 3, 4].map(n => candidate(n)) }, compatible: ['entry2', 'entry3'] });
		const o = options();
		expect(await findArchiveMatch(client, film, 'fp1-x', o)).toEqual({ entryId: 'entry2', no: 2 });
		expect(assessed(client)).toEqual(['entry1', 'entry2']);
		expect(client.action.mock.calls[0][1]).toMatchObject({ fp: 'fp1-x', size: film.size, key: 'ab'.repeat(32) });
	});
	it('checks at most three candidates', async () => {
		const client = fake({ works, candidates: { work1: [1, 2, 3, 4, 5].map(n => candidate(n)) } });
		expect(await findArchiveMatch(client, film, 'fp1-x', options())).toBeNull();
		expect(client.action).toHaveBeenCalledTimes(3);
	});
	it('orders candidates by runtime', async () => {
		const client = fake({ works, candidates: { work1: [candidate(1, 600.2), candidate(2, 600.01), candidate(3, 600.1)] } });
		await findArchiveMatch(client, film, 'fp1-x', options());
		expect(assessed(client)).toEqual(['entry2', 'entry3', 'entry1']);
	});
	it('searches series episodes', async () => {
		const client = fake({ works: { 'series:Show': [{ id: 'show1' }] }, playable: 'episode1', candidates: { episode1: [candidate(1)] }, compatible: ['entry1'] });
		const episode = new File([new Uint8Array(64)], 'Show.S01E02.mkv');
		expect(await findArchiveMatch(client, episode, 'fp1-x', options())).toEqual({ entryId: 'entry1', no: 1 });
		expect(called(client, 'identity:suggest')).toEqual([{ title: 'Show', kind: 'series' }]);
		expect(called(client, 'identity:playable')).toEqual([{ rootId: 'show1', seasonNumber: 1, episodeNumber: 2 }]);
		expect(called(client, 'compatibility:candidates')).toEqual([{ workId: 'episode1' }]);
	});
	it('skips candidates with no reference audio', async () => {
		const client = fake({ works, candidates: { work1: [candidate(1, 600, false), candidate(2)] } });
		await findArchiveMatch(client, film, 'fp1-x', options());
		expect(assessed(client)).toEqual(['entry2']);
	});
	it('moves on when a candidate fails', async () => {
		const client = fake({ works, candidates: { work1: [candidate(1), candidate(2)] }, failing: ['entry1'], compatible: ['entry2'] });
		expect(await findArchiveMatch(client, film, 'fp1-x', options())).toEqual({ entryId: 'entry2', no: 2 });
		expect(assessed(client)).toEqual(['entry1', 'entry2']);
	});
	it('checks only candidates in a language one of the tracks is in, with that track', async () => {
		vi.mocked(embeddedAudio).mockResolvedValue([track(1, 'jpn'), track(2, 'fre')]);
		vi.mocked(probeMedia).mockImplementation(async (_file, n) => profile(600, n === 2 ? 'fr' : 'ja') as never);
		const client = fake({ works, candidates: { work1: [candidate(1, 600, true, 'de'), candidate(2, 600, true, 'fr'), candidate(3), candidate(4), candidate(5)] } });
		await findArchiveMatch(client, film, 'fp1-x', options());
		expect(assessed(client)).toEqual(['entry2', 'entry3', 'entry4']);
		expect(vi.mocked(probeMedia).mock.calls.map(([, track]) => track)).toEqual([2, 1, 1]);
	});
	it('checks a Cantonese candidate with the Chinese-tagged track titled Cantonese, and a Chinese one with the one titled Mandarin', async () => {
		// The Last Dance: 国语 "Mandarin" and 粤语 "Cantonese", both tagged only Chinese, as the browser reads them, each
		// probed as it reports it (reportedAudioLanguage). The Chinese recording's reference is from before titles were read.
		vi.mocked(embeddedAudio).mockResolvedValue([track(1, 'zh', '国语'), track(2, 'zh', '粤语')]);
		vi.mocked(probeMedia).mockImplementation(async (_file, n) => profile(600, n === 1 ? 'cmn' : 'yue') as never);
		const client = fake({ works, candidates: { work1: [candidate(1, 600, true, 'yue'), candidate(2, 600, true, 'zh')] } });
		await findArchiveMatch(client, film, 'fp1-x', options());
		expect(vi.mocked(probeMedia).mock.calls.map(([, track]) => track)).toEqual([2, 1]);
		expect(assessed(client)).toEqual(['entry1', 'entry2']);
		// Each with the other's track: refused on its language before the server is asked.
		vi.mocked(probeMedia).mockClear().mockImplementation(async (_file, n) => profile(600, n === 1 ? 'yue' : 'cmn') as never);
		const swapped = fake({ works, candidates: { work1: [candidate(1, 600, true, 'yue'), candidate(2, 600, true, 'zh')] } });
		await findArchiveMatch(swapped, film, 'fp1-x', options());
		expect(assessed(swapped)).toEqual([]);
	});
	it('tries no untagged track, with no language chosen on this path', async () => {
		vi.mocked(embeddedAudio).mockResolvedValue([track(1, 'und'), track(2, ''), track(3, 'mul'), track(4, 'und', 'Japanese')]);
		const client = fake({ works, candidates: { work1: [candidate(1)] }, compatible: ['entry1'] });
		expect(await findArchiveMatch(client, film, 'fp1-x', options())).toBeNull();
		expect(probeMedia).not.toHaveBeenCalled();
	});
	it('tries no track whose name or disposition marks it secondary', async () => {
		vi.mocked(embeddedAudio).mockResolvedValue([track(1, 'jpn', 'Director\'s Commentary'), { ...track(2, 'jpn'), description: true }, { ...track(3, 'jpn'), commentary: true }]);
		let client = fake({ works, candidates: { work1: [candidate(1)] }, compatible: ['entry1'] });
		expect(await findArchiveMatch(client, film, 'fp1-x', options())).toBeNull();
		expect(probeMedia).not.toHaveBeenCalled();
		vi.mocked(embeddedAudio).mockResolvedValue([track(1, 'jpn', 'Commentary'), track(2, 'jpn', 'Main')]);
		client = fake({ works, candidates: { work1: [candidate(1)] }, compatible: ['entry1'] });
		await findArchiveMatch(client, film, 'fp1-x', options());
		expect(vi.mocked(probeMedia).mock.calls.map(([, n]) => n)).toEqual([2]);
	});
	it('checks no audio where automatic reuse is off', async () => {
		const client = fake({ works, candidates: { work1: [candidate(1)] }, compatible: ['entry1'], automaticReuse: false });
		expect(await findArchiveMatch(client, film, 'fp1-x', options())).toBeNull();
		expect(probeMedia).not.toHaveBeenCalled();
		expect(client.action).not.toHaveBeenCalled();
	});
	it('stops at a signal aborted during a check', async () => {
		const controller = new AbortController();
		vi.mocked(fingerprintAudio).mockImplementation(async () => { controller.abort(); throw new DOMException('aborted', 'AbortError'); });
		const client = fake({ works, candidates: { work1: [candidate(1), candidate(2)] } });
		await expect(findArchiveMatch(client, film, 'fp1-x', { signal: controller.signal, onProgress: vi.fn() })).rejects.toMatchObject({ name: 'AbortError' });
		expect(fingerprintAudio).toHaveBeenCalledTimes(1);
	});
	it('stops at an aborted signal without running later strategies', async () => {
		const controller = new AbortController();
		const first: Strategy = async () => { controller.abort(); return null; };
		const second = vi.fn<Strategy>(async () => null);
		await expect(findArchiveMatch(fake({}), film, 'fp1-x', { signal: controller.signal, onProgress: vi.fn() }, [first, second]))
			.rejects.toMatchObject({ name: 'AbortError' });
		expect(second).not.toHaveBeenCalled();
	});
	it('reports overall progress', async () => {
		vi.mocked(fingerprintAudio).mockImplementation(async (_file, _track, _windows, onProgress) => { onProgress?.(0.5); return { version: 1, windows: [] }; });
		const client = fake({ works, candidates: { work1: [candidate(1), candidate(2)] } });
		const o = options();
		await sameTitleSameAudio({ client, file: film, fp: 'fp1-x', key: 'ab'.repeat(32), keyId: 'id', ...o });
		expect(o.onProgress.mock.calls.map(([p]) => p)).toEqual([25, 75]);
	});
});

describe('checkAudio', () => {
	const check = (n: number, track = 1) => ({ entryId: `entry${n}` as never, no: n, lang: 'ja', windows: [{ start: 10, duration: 20 }], track });
	const ctx = (client: ReturnType<typeof fake>, signal = new AbortController().signal) =>
		({ client, file: film, fp: 'fp1-x', key: 'ab'.repeat(32), signal, onProgress: vi.fn() });

	it('stops at the first match, and says what each check found, a failure included', async () => {
		const client = fake({ failing: ['entry1'], compatible: ['entry3', 'entry4'] });
		const outcomes: unknown[] = [];
		expect(await checkAudio(ctx(client), [check(1), check(2), check(3), check(4)], { onOutcome: o => outcomes.push(o) })).toEqual({ entryId: 'entry3', no: 3 });
		expect(assessed(client)).toEqual(['entry1', 'entry2', 'entry3']);
		expect(outcomes).toEqual([expect.any(Error), { status: 'incompatible', reason: 'no' }, expect.objectContaining({ status: 'compatible' })]);
	});
	it('checks each with its own track, and at most three', async () => {
		const client = fake({});
		await checkAudio(ctx(client), [check(1, 4), check(2, 5), check(3, 6), check(4, 7)]);
		expect(vi.mocked(probeMedia).mock.calls.map(([, track]) => track)).toEqual([4, 5, 6]);
	});
	it('says when the server is asked, before it answers', async () => {
		const events: string[] = [];
		const client = fake({ failing: ['entry1'], compatible: ['entry2'] });
		const ask = client.action.getMockImplementation()!;
		client.action.mockImplementation(async (ref, args) => { events.push('asked'); return ask(ref, args); });
		await checkAudio(ctx(client), [check(1), check(2)], { onAsking: () => events.push('asking'), onOutcome: () => events.push('answered') });
		expect(events).toEqual(['asking', 'asked', 'answered', 'asking', 'asked', 'answered']);
	});
	it('rejects at an abort, with nothing more asked', async () => {
		const controller = new AbortController();
		vi.mocked(fingerprintAudio).mockImplementation(async () => { controller.abort(); throw new DOMException('aborted', 'AbortError'); });
		const client = fake({});
		const outcomes: unknown[] = [];
		await expect(checkAudio(ctx(client, controller.signal), [check(1), check(2)], { onOutcome: o => outcomes.push(o) })).rejects.toMatchObject({ name: 'AbortError' });
		expect(client.action).not.toHaveBeenCalled();
		expect(outcomes).toEqual([]);
	});
	it('decodes nothing for a timeline or tag that can\'t match, and that doesn\'t use up a check', async () => {
		const client = fake({ compatible: ['entry5'] });
		const outcomes: unknown[] = [];
		const match = await checkAudio(ctx(client), [
			{ ...check(1), profile: profile(700) }, { ...check(2), profile: profile(600, 'en') }, { ...check(3), lang: 'en' }, { ...check(4), profile: profile(599) }, { ...check(5), profile: profile(600.1) }
		] as never, { onOutcome: o => outcomes.push(o) });
		expect(match).toEqual({ entryId: 'entry5', no: 5 });
		expect(fingerprintAudio).toHaveBeenCalledTimes(1);
		expect(assessed(client)).toEqual(['entry5']);
		expect(outcomes.slice(0, 4)).toEqual([
			{ status: 'incompatible', reason: 'timelines' }, { status: 'incompatible', reason: 'languages' },
			{ status: 'incompatible', reason: 'languages' }, { status: 'incompatible', reason: 'timelines' }]);
	});
	it.each([['ending 20 ms early', { end: 599.98 }], ['starting 20 ms late', { start: 0.02 }]])('matches a copy %s, on the anchor\'s windows, through the real assessment', async (_, audio) => {
		const anchor = { version: 1 as const, video: { start: 0, end: 600 }, audio: { start: 0, end: 600, track: 1, language: 'ja' } };
		const copy = { ...anchor, audio: { ...anchor.audio, ...audio } };
		const hashes = Array.from({ length: 220 }, (_, i) => Math.imul(i + 1, 2654435761) >>> 0);
		const windows = referenceWindows(anchor);
		const reference = { version: 1 as const, windows: windows.map(w => ({ ...w, hashes })) };
		vi.mocked(probeMedia).mockResolvedValue(copy as never);
		vi.mocked(fingerprintAudio).mockImplementation(async (_file, _profile, requested) => ({ version: 1, windows: requested!.map(w => ({ ...w, hashes })) }));
		const client = fake({});
		client.action.mockImplementation((async (_ref: never, args: { profile: MediaProfile; reference: AudioReference }) =>
			({ ...assessCompatibility(anchor, args.profile, reference, args.reference), entryNo: 1 })) as never);
		expect(await checkAudio(ctx(client), [{ ...check(1), profile: anchor, windows }] as never)).toEqual({ entryId: 'entry1', no: 1 });
	});
});
