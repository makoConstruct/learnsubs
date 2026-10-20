import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { keyId, unwrapKey } from '../src/lib/media/key-envelope';

vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn() } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./jobs.ts': () => import('./jobs'), './entries.ts': () => import('./entries'),
	'./identity.ts': () => import('./identity'),
	'./compatibility.ts': () => import('./compatibility')
};
const originalKey = 'ab'.repeat(32), candidateKey = 'ef'.repeat(32);
const profile = { version: 1 as const, video: { start: 0, end: 600 }, audio: { start: 0, end: 600, track: 2, language: 'ja' } };
const reference = { version: 1 as const, windows: [0, 114, 228, 342, 456, 570].map(start => ({ start, duration: 30, hashes: Array.from({ length: 220 }, (_, i) => Math.imul(i + 1, 2654435761) >>> 0) })) };
beforeEach(() => { vi.useFakeTimers(); vi.stubEnv('LIBRARY_KEY_SECRET', 'cd'.repeat(32)); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function archive() {
	const t = convexTest(schema, modules);
	const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
	const jobId = await t.mutation(api.jobs.create, { fp: 'original', size: 100, fileName: 'film.mkv', lang: 'ja', title: 'Film', minutes: 10, audioTrack: 2, key: originalKey, workId });
	await t.action(api.compatibility.registerJob, { jobId, key: originalKey, profile, reference });
	await t.run(ctx => ctx.db.patch(jobId, { status: 'running' })); // as the pipeline found it
	await t.mutation(internal.jobs.report, { jobId, events: [{ type: 'done', timingsKey: `learnsubs/${jobId}.lse`, entry: { edition: 'Original', srcCues: 1, enCues: 1, words: 1, units: 1 } }] });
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
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'original' })).toEqual({ status: 'exact', subtitleOffsetSeconds: 0 });
	expect((await t.query(api.entries.byFile, { fp: 'reencoded', keyId: await keyId(candidateKey) }))?._id).toBe(entryId);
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
	expect(await t.query(api.entries.byFile, { fp: 'victim', keyId: await keyId(victimKey) })).toBeNull();
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'victim', keyId: await keyId(victimKey) })).toBeNull();
	// The victim's own assessment still records their key, beside the attacker's.
	await t.action(api.compatibility.assess, { entryId, fp: 'victim', size: 90, key: victimKey, profile, reference });
	const access = await t.query(api.compatibility.fileAccess, { entryId, fp: 'victim', keyId: await keyId(victimKey) });
	expect(await unwrapKey(access!.wrappedKey!, victimKey, `file:${entryId}:victim`)).toBe(originalKey);
	expect((await t.query(api.entries.byFile, { fp: 'victim', keyId: await keyId(victimKey) }))?._id).toBe(entryId);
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

it('does not register a different timeline, silent evidence, or invalid selected language', async () => {
	const { t, entryId } = await archive();
	const input = { entryId, fp: 'wrong', size: 90, key: candidateKey, profile, reference };
	expect((await t.action(api.compatibility.assess, { ...input, profile: { ...profile, video: { start: 0, end: 601 } } })).status).toBe('incompatible');
	expect((await t.action(api.compatibility.assess, { ...input, reference: { ...reference, windows: reference.windows.map(w => ({ ...w, hashes: Array(220).fill(0) })) } })).status).toBe('unverified');
	await expect(t.action(api.compatibility.assess, { ...input, profile: { ...profile, audio: { ...profile.audio, language: 'en' } } })).rejects.toThrow('Invalid selected-audio evidence');
	expect(await t.query(api.compatibility.fileAccess, { entryId, fp: 'wrong' })).toBeNull();
});
