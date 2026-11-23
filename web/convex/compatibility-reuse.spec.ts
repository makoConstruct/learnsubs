import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { keyId, unwrapKey } from '../src/lib/media/key-envelope';
import { seal } from '../src/lib/sealed';
import { findUnopenable } from '../src/lib/learnsub/unopenable';
import { layered, deliver, entryEvents, asDispatched } from './jobs.fixture';

vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn(), getUrl: vi.fn(async (object: string) => `https://fixtures.invalid/${object}`) } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./jobs.ts': () => import('./jobs'), './entries.ts': () => import('./entries'),
	'./identity.ts': () => import('./identity'),
	'./compatibility.ts': () => import('./compatibility'), './upgrades.ts': () => import('./upgrades')
};
const originalKey = 'ab'.repeat(32), candidateKey = 'ef'.repeat(32);
const profile = { version: 1 as const, video: { start: 0, end: 600 }, audio: { start: 0, end: 600, track: 2, language: 'ja' } };
const reference = { version: 1 as const, windows: [0, 114, 228, 342, 456, 570].map(start => ({ start, duration: 30, hashes: Array.from({ length: 220 }, (_, i) => Math.imul(i + 1, 2654435761) >>> 0) })) };
beforeEach(() => { vi.useFakeTimers(); vi.stubEnv('LIBRARY_KEY_SECRET', 'cd'.repeat(32)); vi.stubEnv('PIPELINE_FORMAT_VERSION', '5'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function archive() {
	const t = convexTest(schema, modules);
	const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
	const jobId = await t.mutation(api.jobs.create, { fp: 'original', size: 100, lang: 'ja', title: 'Film', minutes: 10, audioTrack: 2, key: originalKey, workId, ...layered });
	await t.action(api.compatibility.registerJob, { jobId, key: originalKey, profile, reference });
	await asDispatched(t, jobId);
	await deliver(t, jobId, entryEvents(jobId));
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	return { t, entryId: (await t.query(api.jobs.get, { jobId }))!.entryId! };
}

it('offers reuse when the library key is configured', async () => {
	const t = convexTest(schema, modules);
	expect(await t.query(api.compatibility.status, {})).toEqual({ retention: true, automaticReuse: true });
});

it('wraps the original unlock key for a matching copy and retains that copy’s selected track', async () => {
	const { t, entryId } = await archive();
	const result = await t.action(api.compatibility.assess, { entryId, fp: 'reencoded', size: 90, key: candidateKey,
		profile: { ...profile, audio: { ...profile.audio, track: 7 } }, reference });
	expect(result.status).toBe('compatible');
	const access = await t.query(api.compatibility.fileAccess, { entryId, fp: 'reencoded' });
	expect(access).toMatchObject({ status: 'compatible', audioTrack: 7, subtitleOffsetSeconds: 0 });
	expect(await unwrapKey(access!.wrappedKey!, candidateKey, `file:${entryId}:reencoded`)).toBe(originalKey);
	await expect(unwrapKey(access!.wrappedKey!, '12'.repeat(32), `file:${entryId}:reencoded`)).rejects.toThrow();
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'original' })).toEqual({ status: 'exact', audioTrack: 2, subtitleOffsetSeconds: 0 });
	expect(await t.query(api.entries.byFile, { fp: 'reencoded', keyId: await keyId(candidateKey) })).toMatchObject([{ entry: { _id: entryId }, audioTrack: 7 }]);
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'reencoded', keyId: await keyId(candidateKey) })).toEqual(access);
	// A duplicate assessment cannot change a known file's key or selected track.
	await t.action(api.compatibility.assess, { entryId, fp: 'reencoded', size: 90, key: candidateKey, profile, reference });
	await t.action(api.compatibility.assess, { entryId, fp: 'reencoded', size: 90, key: '12'.repeat(32), profile, reference });
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'reencoded' })).toEqual(access);
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'reencoded', keyId: await keyId(candidateKey) })).toEqual(access);
});

it('does not let someone naming another file’s fingerprint claim it', async () => {
	const { t, entryId } = await archive();
	const victimKey = '34'.repeat(32), attackerKey = '56'.repeat(32);
	// The attacker has a compatible copy of their own, and names the victim's fingerprint.
	await t.action(api.compatibility.assess, { entryId, fp: 'victim', size: 90, key: attackerKey, profile, reference });
	expect(await t.query(api.entries.byFile, { fp: 'victim', keyId: await keyId(victimKey) })).toEqual([]);
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'victim', keyId: await keyId(victimKey) })).toBeNull();
	// The victim's own assessment still records their key, beside the attacker's.
	await t.action(api.compatibility.assess, { entryId, fp: 'victim', size: 90, key: victimKey, profile, reference });
	const access = await t.query(api.compatibility.fileAccess, { entryId, fp: 'victim', keyId: await keyId(victimKey) });
	expect(await unwrapKey(access!.wrappedKey!, victimKey, `file:${entryId}:victim`)).toBe(originalKey);
	expect(await t.query(api.entries.byFile, { fp: 'victim', keyId: await keyId(victimKey) })).toMatchObject([{ entry: { _id: entryId } }]);
	// And it is never replaced, by a later assessment of the attacker's or anyone else's.
	await t.action(api.compatibility.assess, { entryId, fp: 'victim', size: 90, key: attackerKey, profile, reference });
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'victim', keyId: await keyId(victimKey) })).toEqual(access);
	expect(await t.run(ctx => ctx.db.query('files').withIndex('by_fp', q => q.eq('fp', 'victim')).collect())).toHaveLength(2);
});

it.each([-1, 40])('retains the correction for a %i-step shifted copy across subsequent access', async lag => {
	const { t, entryId } = await archive();
	const shifted = { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: w.hashes.map((_, i) => w.hashes[i - lag] ?? 0) })) };
	const result = await t.action(api.compatibility.assess, { entryId, fp: 'shifted', size: 90, key: candidateKey,
		profile: { ...profile, audio: { ...profile.audio, track: 7 } }, reference: shifted });
	expect(result).toMatchObject({ status: 'compatible', subtitleOffsetSeconds: -lag * (1365 / 11025) });
	const access = await t.query(api.compatibility.fileAccess, { entryId, fp: 'shifted' });
	expect(access).toMatchObject({ status: 'compatible', audioTrack: 7, subtitleOffsetSeconds: -lag * (1365 / 11025) });
	expect(await unwrapKey(access!.wrappedKey!, candidateKey, `file:${entryId}:shifted`)).toBe(originalKey);
	await t.action(api.compatibility.assess, { entryId, fp: 'shifted', size: 90, key: '12'.repeat(32), profile, reference });
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'shifted' })).toEqual(access);
});

it('defaults older compatible mappings to zero offset', async () => {
	const { t, entryId } = await archive();
	await t.run(ctx => ctx.db.insert('files', { entryId, fp: 'legacy', size: 90, audioTrack: 7, wrappedKey: 'old-wrapper' }));
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'legacy' })).toMatchObject({ subtitleOffsetSeconds: 0, audioTrack: 7 });
});

describe('looking up a file with several tracks', () => {
	const found = (rows: { entry: { _id: string }; audioTrack: number | null }[]) => rows.map(r => [r.entry._id, r.audioTrack]);
	async function secondTrack(t: Awaited<ReturnType<typeof archive>>['t']) {
		const jobId = await t.mutation(api.jobs.create, { fp: 'original', size: 100, lang: 'en', title: 'Film', minutes: 10, audioTrack: 3, key: originalKey, ...layered });
		await asDispatched(t, jobId);
		await deliver(t, jobId, entryEvents(jobId));
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		return (await t.query(api.jobs.get, { jobId }))!.entryId!;
	}

	it('returns each family with its track, newest first, and keeps another key’s row hidden', async () => {
		const { t, entryId } = await archive();
		const second = await secondTrack(t), mine = await keyId(originalKey), theirs = await keyId(candidateKey);
		expect(await t.run(ctx => ctx.db.query('files').withIndex('by_fp', q => q.eq('fp', 'original')).collect())).toMatchObject([{ entryId, audioTrack: 2 }, { entryId: second, audioTrack: 3 }]);
		const third = await secondTrack(t);
		await t.run(async ctx => {
			const rows = await ctx.db.query('files').withIndex('by_fp_entry', q => q.eq('fp', 'original').eq('entryId', third)).collect();
			await ctx.db.patch(rows[0]._id, { audioTrack: 5, wrappedKey: 'wrapper', keyId: theirs });
		});
		expect(found(await t.query(api.entries.byFile, { fp: 'original', keyId: mine }))).toEqual([[second, 3], [entryId, 2]]);
		expect(found(await t.query(api.entries.byFile, { fp: 'original' }))).toEqual([[second, 3], [entryId, 2]]);
		expect(found(await t.query(api.entries.byFile, { fp: 'original', keyId: theirs }))).toEqual([[third, 5]]);
	});

	it('gives one result per entry, the exact row over a newer wrapped one, in the exact row’s place', async () => {
		const { t, entryId } = await archive();
		const second = await secondTrack(t), mine = await keyId(originalKey);
		await t.run(ctx => ctx.db.insert('files', { fp: 'original', size: 90, entryId, audioTrack: 9, wrappedKey: 'wrapper', keyId: mine }));
		expect(found(await t.query(api.entries.byFile, { fp: 'original', keyId: mine }))).toEqual([[second, 3], [entryId, 2]]);
	});

	it('puts a viewer’s newer compatible copy on another entry ahead of their exact row, as exactCopy’s first', async () => {
		const { t, entryId } = await archive();
		const other = await secondTrack(t), mine = await keyId(originalKey);
		await t.run(async ctx => {
			const [own] = await ctx.db.query('files').withIndex('by_fp_entry', q => q.eq('fp', 'original').eq('entryId', other)).collect();
			await ctx.db.delete(own._id);
			await ctx.db.insert('files', { fp: 'original', size: 90, entryId: other, audioTrack: 3, wrappedKey: 'wrapper', keyId: mine });
		});
		expect(found(await t.query(api.entries.byFile, { fp: 'original', keyId: mine }))).toEqual([[other, 3], [entryId, 2]]);
	});

	it('takes the track of an older row with none from its entry', async () => {
		const { t, entryId } = await archive();
		await t.run(ctx => ctx.db.insert('files', { fp: 'older', size: 90, entryId }));
		expect(found(await t.query(api.entries.byFile, { fp: 'older' }))).toEqual([[entryId, 2]]);
	});
});

it('does not register a different timeline, silent evidence, or invalid selected language', async () => {
	const { t, entryId } = await archive();
	const input = { entryId, fp: 'wrong', size: 90, key: candidateKey, profile, reference };
	expect((await t.action(api.compatibility.assess, { ...input, profile: { ...profile, video: { start: 0, end: 601 } } })).status).toBe('incompatible');
	expect((await t.action(api.compatibility.assess, { ...input, reference: { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: Array(220).fill(0) })) } })).status).toBe('unverified');
	await expect(t.action(api.compatibility.assess, { ...input, profile: { ...profile, audio: { ...profile.audio, language: 'en' } } })).rejects.toThrow(/cowatch\.compatBadAudio/);
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'wrong' })).toBeNull();
});

describe('an untagged track', () => {
	const untagged = (language: string) => ({ ...profile, audio: { ...profile.audio, language } });
	const wrong = { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: w.hashes.map(h => (~h) >>> 0) })) };

	it.each(['und', 'mul', ''])('tagged "%s" reaches the fingerprint on the server', async language => {
		const { t, entryId } = await archive();
		const input = { entryId, size: 90, key: candidateKey, profile: untagged(language) };
		expect((await t.action(api.compatibility.assess, { ...input, fp: 'other', reference: wrong })).status).toBe('incompatible');
		expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'other' })).toBeNull();
		expect((await t.action(api.compatibility.assess, { ...input, fp: 'copy', reference })).status).toBe('compatible');
		expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'copy' })).toMatchObject({ status: 'compatible' });
	});

	it('can be a reference itself, which a tagged copy in the entry\'s language is compared with', async () => {
		const t = convexTest(schema, modules);
		const jobId = await t.mutation(api.jobs.create, { fp: 'original', size: 100, lang: 'ja', title: 'Film', minutes: 10, audioTrack: 2, key: originalKey, ...layered });
		await t.action(api.compatibility.registerJob, { jobId, key: originalKey, profile: untagged('und'), reference });
		await asDispatched(t, jobId);
		await deliver(t, jobId, entryEvents(jobId));
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		const entryId = (await t.query(api.jobs.get, { jobId }))!.entryId!;
		const input = { entryId, fp: 'copy', size: 90, key: candidateKey, reference };
		await expect(t.action(api.compatibility.assess, { ...input, profile: untagged('en') })).rejects.toThrow(/cowatch\.compatBadAudio/);
		expect((await t.action(api.compatibility.assess, { ...input, profile })).status).toBe('compatible');
	});
});

describe('a Cantonese recording made from a track tagged only Chinese', () => {
	// The Last Dance's tracks as a site tab reports them (reportedAudioLanguage): 粤语 "Cantonese" as `yue`, 国语
	// "Mandarin" as `cmn`. An older tab sends the bare tag `zh` for either, as a new one does for an untitled Chinese track.
	const said = (language: string) => ({ ...profile, audio: { ...profile.audio, language } });
	const job = async (t: ReturnType<typeof convexTest>, lang: 'yue' | 'zh' = 'yue') =>
		t.mutation(api.jobs.create, { fp: 'original', size: 100, lang, title: 'Film', minutes: 10, audioTrack: 2, key: originalKey, ...layered });
	/** An entry in `lang` whose reference came from a track reported as `language`. */
	async function made(lang: 'yue' | 'zh', language: string) {
		const t = convexTest(schema, modules), jobId = await job(t, lang);
		await t.action(api.compatibility.registerJob, { jobId, key: originalKey, profile: said(language), reference });
		await asDispatched(t, jobId);
		await deliver(t, jobId, entryEvents(jobId));
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		return { t, entryId: (await t.query(api.jobs.get, { jobId }))!.entryId! };
	}
	it('keeps the reference of a job from the track titled Cantonese, or from a bare Chinese tag, and refuses one titled Mandarin', async () => {
		for (const language of ['yue', 'zh']) {
			const t = convexTest(schema, modules), jobId = await job(t);
			await t.action(api.compatibility.registerJob, { jobId, key: originalKey, profile: said(language), reference });
			expect(await t.run(ctx => ctx.db.query('jobMedia').collect()), language).toHaveLength(1);
		}
		const t = convexTest(schema, modules), jobId = await job(t);
		await expect(t.action(api.compatibility.registerJob, { jobId, key: originalKey, profile: said('cmn'), reference })).rejects.toThrow(/cowatch\.compatBadAudio/);
		expect(await t.run(ctx => ctx.db.query('jobMedia').collect())).toEqual([]);
	});
	it('matches a copy\'s track titled Cantonese, or an untitled one tagged only Chinese, and refuses its track titled Mandarin', async () => {
		const { t, entryId } = await made('yue', 'yue');
		const input = { entryId, size: 90, key: candidateKey, reference };
		expect((await t.action(api.compatibility.assess, { ...input, fp: 'copy', profile: said('yue') })).status).toBe('compatible');
		expect((await t.action(api.compatibility.assess, { ...input, fp: 'untitled', profile: said('zh') })).status).toBe('compatible');
		await expect(t.action(api.compatibility.assess, { ...input, fp: 'mandarin', profile: said('cmn') })).rejects.toThrow(/cowatch\.compatBadAudio/);
		expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'mandarin' })).toBeNull();
	});
	it('registers an entry\'s reference from its track titled Cantonese, not from the one titled Mandarin', async () => {
		const { t, entryId } = await made('yue', 'yue');
		await t.run(async ctx => { for (const row of await ctx.db.query('entryMedia').collect()) await ctx.db.delete(row._id); });
		await sealedSource();
		await expect(t.action(api.compatibility.registerEntry, { entryId, fp: 'original', key: originalKey, profile: said('cmn'), reference })).rejects.toThrow(/cowatch\.compatBadAudio/);
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toEqual([]);
		await t.action(api.compatibility.registerEntry, { entryId, fp: 'original', key: originalKey, profile: said('yue'), reference });
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toHaveLength(1);
	});
	it('registers an entry\'s reference from a bare Chinese tag, as an older tab on the watch page sends it', async () => {
		const { t, entryId } = await made('yue', 'yue');
		await t.run(async ctx => { for (const row of await ctx.db.query('entryMedia').collect()) await ctx.db.delete(row._id); });
		await sealedSource();
		await t.action(api.compatibility.registerEntry, { entryId, fp: 'original', key: originalKey, profile: said('zh'), reference });
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toMatchObject([{ profile: { audio: { language: 'zh' } } }]);
	});
	it('leaves a Chinese recording matched as before: a Mandarin or plain Chinese track, never a Cantonese one', async () => {
		const { t, entryId } = await made('zh', 'zh');
		const input = { entryId, size: 90, key: candidateKey, reference };
		expect((await t.action(api.compatibility.assess, { ...input, fp: 'mandarin', profile: said('cmn') })).status).toBe('compatible');
		expect((await t.action(api.compatibility.assess, { ...input, fp: 'plain', profile: said('zh') })).status).toBe('compatible');
		await expect(t.action(api.compatibility.assess, { ...input, fp: 'cantonese', profile: said('yue') })).rejects.toThrow(/cowatch\.compatBadAudio/);
	});
});

/** Every object fetched is a source layer sealed with the original key. */
const sealedSource = async () => {
	const sealed = await seal(sourceLayer, originalKey);
	vi.stubGlobal('fetch', async () => new Response(sealed));
};
const sourceLayer = { format: 'learnsub-source', version: 5, lang: 'ja', cues: [[0, 1000, 's']], shifts: [0], texts: ['猫'], words: [{ cue: 0, runs: [0, 1], start: 0, end: 1 }] };
const translationLayer = { format: 'learnsub-translation', version: 5, kind: 'gloss', language: 'en', cues: [[0, 1000, 'e']], texts: ['Cat'], units: [{ start: 0, end: 1, src: [0], tr: [[0, [0, 3]]], influence: [[1]] }] };
type T = Awaited<ReturnType<typeof archive>>['t'];
/** What the release's check finds, reading the entry's layers with its retained key. */
async function unopenable(t: T) {
	const rows = await t.run(async ctx => ({ sources: await ctx.db.query('sources').collect(), translations: await ctx.db.query('translations').collect() }));
	const bodies = new Map<string, Blob>();
	for (const s of rows.sources) bodies.set(s.object, await seal(sourceLayer, originalKey));
	for (const x of rows.translations) bodies.set(x.object, await seal(translationLayer, originalKey));
	return findUnopenable({ inventory: args => t.query(internal.upgrades.inventory, args),
		layers: args => t.action(internal.upgrades.layers, { entryId: args.entryId as never }) },
	(async (url: string) => new Response(bodies.get(String(url).replace('https://fixtures.invalid/', '')))) as typeof fetch);
}
const noRetainedKey = (t: T) => t.run(async ctx => { for (const row of [...await ctx.db.query('entryKeys').collect(), ...await ctx.db.query('entryMedia').collect()]) await ctx.db.delete(row._id); });

describe('a reference no copy could ever match', () => {
	// 60 s gives two windows; a silent last window has one hash.
	const short = { version: 1 as const, video: { start: 0, end: 60 }, audio: { start: 0, end: 60, track: 2, language: 'ja' } };
	const twoWindows = { version: 1 as const, windows: [0, 30].map(start => ({ start, duration: 30, hashes: reference.windows[0].hashes })) };
	const silentEnd = { ...reference, windows: reference.windows.map((w, i) => i === 5 ? { ...w, hashes: Array(220).fill(0) } : w) };
	const made = async () => {
		const t = convexTest(schema, modules);
		const jobId = await t.mutation(api.jobs.create, { fp: 'original', size: 100, lang: 'ja', title: 'Film', minutes: 10, audioTrack: 2, key: originalKey, ...layered });
		return { t, jobId };
	};

	it.each([['a 60 s file', short, twoWindows], ['a silent final window', profile, silentEnd]])('%s is refused from a job', async (_, p, r) => {
		const { t, jobId } = await made();
		await expect(t.action(api.compatibility.registerJob, { jobId, key: originalKey, profile: p, reference: r })).rejects.toThrow(/cowatch\.compatBadAudio/);
		expect(await t.run(ctx => ctx.db.query('jobMedia').collect())).toEqual([]);
	});
	it.each([['a 60 s file', short, twoWindows], ['a silent final window', profile, silentEnd]])('%s is refused from an entry', async (_, p, r) => {
		const { t, entryId } = await archive();
		await t.run(async ctx => { const row = await ctx.db.query('entryMedia').withIndex('by_entry', q => q.eq('entryId', entryId)).unique(); await ctx.db.delete(row!._id); });
		await sealedSource();
		await expect(t.action(api.compatibility.registerEntry, { entryId, fp: 'original', key: originalKey, profile: p, reference: r })).rejects.toThrow(/cowatch\.compatBadAudio/);
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toEqual([]);
	});
});

describe('the key that comes with a refused reference', () => {
	const unmatchable = { ...reference, windows: reference.windows.map((w, i) => i === 5 ? { ...w, hashes: Array(220).fill(0) } : w) };

	it('is kept for an entry with no retained key, with the same refusal and no reference', async () => {
		const { t, entryId } = await archive();
		await noRetainedKey(t);
		await sealedSource();
		await expect(t.action(api.compatibility.registerEntry, { entryId, fp: 'original', key: originalKey, profile, reference: unmatchable })).rejects.toThrow(/cowatch\.compatBadAudio/);
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toEqual([]);
		const [row] = await t.run(ctx => ctx.db.query('entryKeys').collect());
		expect(await unwrapKey(row.wrappedKey, 'cd'.repeat(32), row.context)).toBe(originalKey);
		expect(await unopenable(t)).toEqual([]);
	});
	it('leaves a retained key as it is', async () => {
		const { t, entryId } = await archive();
		const before = await t.run(ctx => ctx.db.query('entryKeys').collect());
		await t.run(async ctx => { for (const row of await ctx.db.query('entryMedia').collect()) await ctx.db.delete(row._id); });
		await sealedSource();
		await expect(t.action(api.compatibility.registerEntry, { entryId, fp: 'original', key: originalKey, profile, reference: unmatchable })).rejects.toThrow(/cowatch\.compatBadAudio/);
		expect(await t.run(ctx => ctx.db.query('entryKeys').collect())).toEqual(before);
	});
	it('isn\'t kept unless it opens the entry', async () => {
		const { t, entryId } = await archive();
		await noRetainedKey(t);
		await sealedSource();
		await expect(t.action(api.compatibility.registerEntry, { entryId, fp: 'original', key: candidateKey, profile, reference: unmatchable })).rejects.toThrow(/cowatch\.compatKeyRequired/);
		expect(await t.run(ctx => ctx.db.query('entryKeys').collect())).toEqual([]);
	});
});

describe('a file that left a compatible family for its own', () => {
	it('finds its new entry first, as an exact file, with the old row still there and no key shown', async () => {
		const { t, entryId } = await archive();
		const copyId = await keyId(candidateKey);
		await t.action(api.compatibility.assess, { entryId, fp: 'copy', size: 90, key: candidateKey, profile, reference });
		expect((await t.query(api.entries.byFile, { fp: 'copy', keyId: copyId })).map(r => [r.entry._id, r.compatible])).toEqual([[entryId, true]]);
		const jobId = await t.mutation(api.jobs.create, { fp: 'copy', size: 90, lang: 'ja', title: 'Film', minutes: 10, audioTrack: 2, key: candidateKey, ...layered });
		await asDispatched(t, jobId);
		await deliver(t, jobId, entryEvents(jobId));
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		const fresh = (await t.query(api.jobs.get, { jobId }))!.entryId!;
		expect(fresh).not.toBe(entryId);
		const rows = await t.query(api.entries.byFile, { fp: 'copy', keyId: copyId });
		// /get's Found, and exactCopy (/watch's search, cowatch), take the first row for the track.
		expect(rows.map(r => [r.entry._id, r.compatible, r.audioTrack])).toEqual([[fresh, false, 2], [entryId, true, 2]]);
		expect(JSON.stringify(rows)).not.toContain('wrappedKey');
		expect(await t.query(api.compatibility.fileAccess, { entryId: fresh, fp: 'copy', keyId: copyId })).toMatchObject({ status: 'exact' });
		expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'copy', keyId: copyId })).toMatchObject({ status: 'compatible' });
		// Without the key, only the exact row.
		expect((await t.query(api.entries.byFile, { fp: 'copy' })).map(r => r.entry._id)).toEqual([fresh]);
	});
});

describe('operator tools', () => {
	const no = async (t: Awaited<ReturnType<typeof archive>>['t'], entryId: Awaited<ReturnType<typeof archive>>['entryId']) => (await t.run(ctx => ctx.db.get(entryId)))!.no;

	it('clearReference removes that entry\'s reference alone, so a later open can give it another', async () => {
		const { t, entryId } = await archive();
		expect(await t.mutation(internal.compatibility.clearReference, { no: await no(t, entryId) })).toBe(true);
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toEqual([]);
		expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'original' })).toMatchObject({ status: 'exact' });
		expect(await t.mutation(internal.compatibility.clearReference, { no: await no(t, entryId) })).toBe(false);
		await expect(t.mutation(internal.compatibility.clearReference, { no: 99999 })).rejects.toThrow(/cowatch\.compatNoEntry/);
	});

	it('clearReference keeps an entry\'s only retained key, and the entry still opens', async () => {
		const { t, entryId } = await archive();
		await t.run(async ctx => { for (const row of await ctx.db.query('entryKeys').collect()) await ctx.db.delete(row._id); });
		const [media] = await t.run(ctx => ctx.db.query('entryMedia').collect());
		expect(await t.mutation(internal.compatibility.clearReference, { no: await no(t, entryId) })).toBe(true);
		expect(await t.run(ctx => ctx.db.query('entryMedia').collect())).toEqual([]);
		expect(await t.run(ctx => ctx.db.query('entryKeys').collect())).toMatchObject([{ entryId, wrappedKey: media.wrappedKey, context: media.context }]);
		expect(await unopenable(t)).toEqual([]);
	});

	it('clearReference leaves a separate retained key as it is', async () => {
		const { t, entryId } = await archive();
		const before = await t.run(ctx => ctx.db.query('entryKeys').collect());
		expect(before).toHaveLength(1);
		await t.mutation(internal.compatibility.clearReference, { no: await no(t, entryId) });
		expect(await t.run(ctx => ctx.db.query('entryKeys').collect())).toEqual(before);
	});

	it('removeCopy removes a fingerprint\'s compatible rows on that entry, and never an exact one', async () => {
		const { t, entryId } = await archive();
		await t.action(api.compatibility.assess, { entryId, fp: 'copy', size: 90, key: candidateKey, profile, reference });
		await t.action(api.compatibility.assess, { entryId, fp: 'copy', size: 90, key: '12'.repeat(32), profile, reference });
		await t.action(api.compatibility.assess, { entryId, fp: 'kept', size: 90, key: candidateKey, profile, reference });
		const n = await no(t, entryId);
		expect(await t.mutation(internal.compatibility.removeCopy, { no: n, fp: 'copy' })).toBe(2);
		expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'copy' })).toBeNull();
		expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'kept' })).toMatchObject({ status: 'compatible' });
		expect(await t.mutation(internal.compatibility.removeCopy, { no: n, fp: 'original' })).toBe(0);
		expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'original' })).toMatchObject({ status: 'exact' });
		await expect(t.mutation(internal.compatibility.removeCopy, { no: 99999, fp: 'copy' })).rejects.toThrow(/cowatch\.compatNoEntry/);
	});

	it('neither is on the public api', () => {
		expect(Object.keys(api.compatibility)).not.toContain('clearReference');
		expect(Object.keys(api.compatibility)).not.toContain('removeCopy');
	});
});
