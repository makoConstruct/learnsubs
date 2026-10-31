import { action, internalMutation, internalQuery, query, type MutationCtx } from './_generated/server';
import { v } from 'convex/values';
import { userError } from './errors';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { audioReference, mediaProfile, privateMediaFields } from './compatibilityModel';
import { lang } from './schema';
import { identitySnapshot } from './identity';
import { titlesIn } from '../src/lib/library/metadata';
import { assessCompatibility, AUTOMATIC_REUSE_VALIDATED, languagesAgree, validProfile, validReference,
	type MediaProfile, type AudioReference, type Compatibility } from '../src/lib/media/compatibility';
import { keyBytes, keyId, unwrapKey, wrapKey } from '../src/lib/media/key-envelope';
import { r2 } from './r2';

const configured = () => /^[a-f0-9]{64}$/.test(process.env.LIBRARY_KEY_SECRET ?? '');
function secret(): string {
	if (!configured()) throw userError('cowatch.compatUnavailable');
	return process.env.LIBRARY_KEY_SECRET!;
}
function evidence(profile: MediaProfile, reference: AudioReference, language: string, track?: number) {
	if (!validProfile(profile) || !validReference(reference, profile) || !languagesAgree(profile.audio.language, language)
		|| track !== undefined && profile.audio.track !== track) throw userError('cowatch.compatBadAudio');
}
/** A reference is kept for good, so it must be one a copy could match: it has to match itself, by the same rules. */
const matchesItself = (profile: MediaProfile, reference: AudioReference) => assessCompatibility(profile, profile, reference, reference).status === 'compatible';
export const status = query({ args: {}, handler: () => ({ retention: configured(), automaticReuse: configured() && AUTOMATIC_REUSE_VALIDATED }) });

export const jobSource = internalQuery({ args: { jobId: v.id('jobs') }, handler: async (ctx, { jobId }) => ({
	job: await ctx.db.get(jobId), key: (await ctx.db.query('jobKeys').withIndex('by_job', q => q.eq('jobId', jobId)).unique())?.key
}) });
export const storeJob = internalMutation({ args: { jobId: v.id('jobs'), ...privateMediaFields }, handler: async (ctx, data) => {
	const job = await ctx.db.get(data.jobId);
	if (!job || job.status !== 'uploading') throw userError('cowatch.compatJobClosed');
	const existing = await ctx.db.query('jobMedia').withIndex('by_job', q => q.eq('jobId', data.jobId)).unique();
	if (existing) await ctx.db.replace(existing._id, data); else await ctx.db.insert('jobMedia', data);
} });
export const registerJob = action({ args: { jobId: v.id('jobs'), key: v.string(), profile: mediaProfile, reference: audioReference }, handler: async (ctx, a): Promise<void> => {
	const wrappingKey = secret();
	const source = await ctx.runQuery(internal.compatibility.jobSource, { jobId: a.jobId });
	if (!source.job || source.job.status !== 'uploading' || source.key !== a.key) throw userError('cowatch.compatKeyRequired');
	evidence(a.profile, a.reference, source.job.lang, source.job.audioTrack);
	if (!matchesItself(a.profile, a.reference)) throw userError('cowatch.compatBadAudio');
	const context = `job:${a.jobId}`;
	await ctx.runMutation(internal.compatibility.storeJob, { jobId: a.jobId, profile: a.profile, reference: a.reference,
		context, wrappedKey: await wrapKey(a.key, wrappingKey, context) });
} });

export const entrySource = internalQuery({ args: { entryId: v.id('entries') }, handler: async (ctx, { entryId }) => ({
	entry: await ctx.db.get(entryId), source: await ctx.db.query('sources').withIndex('by_entry', q => q.eq('entryId', entryId)).first(), media: await ctx.db.query('entryMedia').withIndex('by_entry', q => q.eq('entryId', entryId)).unique(),
	files: await ctx.db.query('files').withIndex('by_entry', q => q.eq('entryId', entryId)).collect()
}) });
export const storeEntry = internalMutation({ args: { entryId: v.id('entries'), ...privateMediaFields }, handler: async (ctx, data) => {
	if (!await ctx.db.get(data.entryId)) throw userError('cowatch.compatNoEntry');
	const old = await ctx.db.query('entryMedia').withIndex('by_entry', q => q.eq('entryId', data.entryId)).unique();
	// A first valid registration owns the reference; subsequent viewers cannot replace it.
	if (!old) await ctx.db.insert('entryMedia', data);
} });

/** Retains a proved key for an entry with none, without a reference. */
export const keepKey = internalMutation({ args: { entryId: v.id('entries'), wrappedKey: v.string(), context: v.string() }, handler: async (ctx, data) => {
	if (!await ctx.db.get(data.entryId)) throw userError('cowatch.compatNoEntry');
	const held = await ctx.db.query('entryKeys').withIndex('by_entry', q => q.eq('entryId', data.entryId)).first()
		?? await ctx.db.query('entryMedia').withIndex('by_entry', q => q.eq('entryId', data.entryId)).first();
	if (!held) await ctx.db.insert('entryKeys', data);
} });

/** AES-GCM authentication proves the supplied key opens the entry's sealed source layer, without
 * decompressing or exposing any subtitle text in this service. */
export async function verifyOriginalKey(url: string, key: string): Promise<void> {
	const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
	if (!response.ok || !response.body) throw userError('cowatch.compatUnreadable');
	const reader = response.body.getReader(), chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) { const { done, value } = await reader.read(); if (done) break;
			size += value.length; if (size > 64 * 1024 * 1024) throw userError('cowatch.compatTooLarge'); chunks.push(value); }
	} finally { await reader.cancel(); }
	const data = new Uint8Array(size); let offset = 0;
	for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
	if (new TextDecoder().decode(data.slice(0, 4)) !== 'LSE1') throw userError('cowatch.compatSealedOnly');
	try {
		const aes = await crypto.subtle.importKey('raw', keyBytes(key), 'AES-GCM', false, ['decrypt']);
		await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(4, 16) }, aes, data.slice(16));
	} catch { throw userError('cowatch.compatKeyRequired'); }
}
export const registerEntry = action({ args: { entryId: v.id('entries'), fp: v.string(), key: v.string(), profile: mediaProfile, reference: audioReference }, handler: async (ctx, a): Promise<void> => {
	const wrappingKey = secret(), source = await ctx.runQuery(internal.compatibility.entrySource, { entryId: a.entryId });
	if (!source.entry || !source.files.some(f => f.fp === a.fp && !f.wrappedKey)) throw userError('cowatch.compatWrongFile');
	evidence(a.profile, a.reference, source.entry.lang, source.entry.audioTrack);
	if (!source.source) throw userError('cowatch.compatUnreadable');
	await verifyOriginalKey(await r2.getUrl(source.source.object), a.key);
	const context = `entry:${a.entryId}`, wrappedKey = await wrapKey(a.key, wrappingKey, context);
	if (!matchesItself(a.profile, a.reference)) {
		// The key is proved, and this may be the only way an entry gets one back (web/README.md).
		await ctx.runMutation(internal.compatibility.keepKey, { entryId: a.entryId, wrappedKey, context });
		throw userError('cowatch.compatBadAudio');
	}
	await ctx.runMutation(internal.compatibility.storeEntry, { entryId: a.entryId, profile: a.profile, reference: a.reference, context, wrappedKey });
} });

export const candidates = query({ args: { workId: v.optional(v.id('works')), entryId: v.optional(v.id('entries')), lang: v.optional(lang), display: v.optional(v.string()) }, handler: async (ctx, a) => {
	const rows: Doc<'entries'>[] = a.entryId ? [await ctx.db.get(a.entryId)].filter((e): e is Doc<'entries'> => !!e)
		: a.workId ? await ctx.db.query('entries').withIndex('by_work', q => q.eq('workId', a.workId)).take(30) : [];
	return Promise.all(rows.filter(e => !a.lang || e.lang === a.lang).map(async entry => {
		const media = await ctx.db.query('entryMedia').withIndex('by_entry', q => q.eq('entryId', entry._id)).unique();
		const identity = entry.workId ? await identitySnapshot(ctx.db, entry.workId) ?? entry.media : entry.media;
		return { entryId: entry._id, no: entry.no, title: entry.title, ...(identity ? { titles: titlesIn(identity.titles, a.display ?? 'en') } : {}), edition: entry.edition, lang: entry.lang, registered: !!media,
			profile: media?.profile, windows: media?.reference.windows.map(({ start, duration }) => ({ start, duration })) };
	}));
} });

async function entryByNo(ctx: MutationCtx, no: number): Promise<Doc<'entries'>> {
	const entry = await ctx.db.query('entries').withIndex('by_no', q => q.eq('no', no)).unique();
	if (!entry) throw userError('cowatch.compatNoEntry');
	return entry;
}
/** Takes back a bad reference, by hand (web/README.md); the entry's exact file gives it another when it next opens. Where
 * the reference holds the entry's only retained key, the key stays, as an `entryKeys` row. */
export const clearReference = internalMutation({ args: { no: v.number() }, handler: async (ctx, { no }): Promise<boolean> => {
	const entry = await entryByNo(ctx, no);
	const media = await ctx.db.query('entryMedia').withIndex('by_entry', q => q.eq('entryId', entry._id)).unique();
	if (!media) return false;
	if (!await ctx.db.query('entryKeys').withIndex('by_entry', q => q.eq('entryId', entry._id)).first())
		await ctx.db.insert('entryKeys', { entryId: entry._id, wrappedKey: media.wrappedKey, context: media.context });
	await ctx.db.delete(media._id);
	return true;
} });
/** Takes back a false match, by hand (web/README.md): that fingerprint's compatible rows on this entry, never an exact one. */
export const removeCopy = internalMutation({ args: { no: v.number(), fp: v.string() }, handler: async (ctx, { no, fp }): Promise<number> => {
	const entry = await entryByNo(ctx, no);
	const rows = (await ctx.db.query('files').withIndex('by_fp_entry', q => q.eq('fp', fp).eq('entryId', entry._id)).collect()).filter(f => f.wrappedKey);
	await Promise.all(rows.map(f => ctx.db.delete(f._id)));
	return rows.length;
} });

// Compatible-copy records one fingerprint may have per entry, one per file key that matched it.
const MAX_COPIES = 8;
/** How this file opens the entry: directly (`exact`), or with the entry's key wrapped for this file's key
 * (`compatible`). `keyId` (key-envelope.ts) picks this file key's own record; without it (clients from before it),
 * the oldest record is returned. */
export const fileAccess = query({ args: { entryId: v.id('entries'), fp: v.string(), keyId: v.optional(v.string()) }, handler: async (ctx, { entryId, fp, keyId }) => {
	const rows = await ctx.db.query('files').withIndex('by_fp_entry', q => q.eq('fp', fp).eq('entryId', entryId)).take(MAX_COPIES + 1);
	const mine = (f: Doc<'files'>) => keyId === undefined || f.keyId === undefined || f.keyId === keyId;
	const record = rows.find(f => !f.wrappedKey && mine(f)) ?? rows.find(f => f.wrappedKey && (keyId === undefined || f.keyId === keyId))
		?? rows.find(f => f.wrappedKey && f.keyId === undefined);
	if (!record) return null;
	return { wrappedKey: record.wrappedKey, audioTrack: record.audioTrack, subtitleOffsetSeconds: record.subtitleOffsetSeconds ?? 0,
		status: record.wrappedKey ? 'compatible' as const : 'exact' as const };
} });
export const storeFile = internalMutation({ args: { entryId: v.id('entries'), fp: v.string(), size: v.number(), audioTrack: v.number(), subtitleOffsetSeconds: v.number(), wrappedKey: v.string(), keyId: v.string() }, handler: async (ctx, data) => {
	const rows = await ctx.db.query('files').withIndex('by_fp_entry', q => q.eq('fp', data.fp).eq('entryId', data.entryId)).take(MAX_COPIES + 1);
	// Nothing proves a fingerprint is the caller's, so a record is only ever for the file key that made it: never
	// replace one, and keep another key's (someone else's, or a pre-claim of theirs) beside it.
	if (rows.some(f => !f.wrappedKey || f.keyId === data.keyId)) return;
	if (rows.filter(f => f.wrappedKey).length >= MAX_COPIES) throw userError('cowatch.compatTooMany');
	await ctx.db.insert('files', data);
} });
export const assess = action({ args: { entryId: v.id('entries'), fp: v.string(), size: v.number(), key: v.string(), profile: mediaProfile, reference: audioReference }, handler: async (ctx, a): Promise<Compatibility & { entryNo?: number }> => {
	if (!AUTOMATIC_REUSE_VALIDATED || !configured()) return { status: 'unverified', reason: 'We cannot yet verify this copy for reuse. You can make a new learnsub.' };
	keyBytes(a.key);
	if (a.fp.length > 200 || !Number.isSafeInteger(a.size) || a.size <= 0) throw userError('cowatch.compatBadMedia');
	const source = await ctx.runQuery(internal.compatibility.entrySource, { entryId: a.entryId });
	if (!source.entry || !source.media) return { status: 'unverified', reason: 'This entry has no reference audio yet.' };
	evidence(a.profile, a.reference, source.entry.lang);
	const outcome = assessCompatibility(source.media.profile, a.profile, source.media.reference, a.reference);
	if (outcome.status !== 'compatible') return outcome;
	const originalKey = await unwrapKey(source.media.wrappedKey, secret(), source.media.context);
	await ctx.runMutation(internal.compatibility.storeFile, { entryId: a.entryId, fp: a.fp, size: a.size, audioTrack: a.profile.audio.track,
		subtitleOffsetSeconds: outcome.subtitleOffsetSeconds, keyId: await keyId(a.key),
		wrappedKey: await wrapKey(originalKey, a.key, `file:${a.entryId}:${a.fp}`) });
	return { ...outcome, entryNo: source.entry.no };
} });
