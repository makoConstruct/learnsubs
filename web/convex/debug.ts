import { internalAction, internalMutation, internalQuery } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from './_generated/dataModel';
import { checkSpend, getSettings } from './settings';
import { kindOf } from './economy';
import { recordSpend } from './spend';
import { DEBUG_KEY } from './jobs';
import { r2 } from './r2';

// The relay (learnsubs/relay.py, serve.py's `relay`) lets a local debugging run pay for provider calls with this
// deployment's key, against a grant made here with the deploy key: at most its cap, until it expires, and never while
// everything is locked.

const MINUTE = 60_000;
const GRANT = { capUsd: 5, minutes: 60, maxCapUsd: 50, maxMinutes: 240 };

const utf8 = (s: string) => new TextEncoder().encode(s);
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** A grant's token: its payload `{g: grant id, e: expiry in ms, u: this deployment's site URL}` as JSON in that key order
 * without spaces, its UTF-8 in base64url without padding, then "." and HMAC-SHA256(secret, that base64url) in hex. */
export async function tokenFor(secret: string, { g, e, u }: { g: string; e: number; u: string }) {
	const body = b64url(utf8(JSON.stringify({ g, e, u })));
	const key = await crypto.subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return `${body}.${hex(await crypto.subtle.sign('HMAC', key, utf8(body)))}`;
}

/** A grant of `capUsd` dollars for `minutes` (5 and 60 unless given; at most 50 and 240), and its token for the relay. An
 * action, since mutations can't sign. */
export const grant = internalAction({
	args: { capUsd: v.optional(v.number()), minutes: v.optional(v.number()) },
	handler: async (ctx, { capUsd = GRANT.capUsd, minutes = GRANT.minutes }): Promise<{ token: string; expires: number; capUsd: number }> => {
		if (!(capUsd > 0 && capUsd <= GRANT.maxCapUsd)) throw new ConvexError(`The cap is more than $0 and at most $${GRANT.maxCapUsd}.`);
		if (!(minutes > 0 && minutes <= GRANT.maxMinutes)) throw new ConvexError(`A grant lasts more than 0 and at most ${GRANT.maxMinutes} minutes.`);
		const secret = process.env.PIPELINE_SECRET, site = process.env.CONVEX_SITE_URL;
		if (!secret || !site) throw new ConvexError('PIPELINE_SECRET / CONVEX_SITE_URL are not set on this deployment');
		const expires = Math.round(Date.now() + minutes * MINUTE);
		const g: Id<'debugGrants'> = await ctx.runMutation(internal.debug.newGrant, { capUsd, expires });
		return { token: await tokenFor(secret, { g, e: expires, u: site }), expires, capUsd };
	}
});

export const newGrant = internalMutation({
	args: { capUsd: v.number(), expires: v.number() },
	handler: (ctx, { capUsd, expires }) => ctx.db.insert('debugGrants', { capUsd, usd: 0, expires })
});

type Settings = Awaited<ReturnType<typeof getSettings>>;

/** Whether grant `g` may make another call of `kind` with `spent` dollars spent: not once locked, expired, at its cap or
 * while everything is locked, nor a transcription while transcription is locked, as jobs.ts refuses one. */
const verdict = (g: Doc<'debugGrants'>, s: Settings, kind: string, spent: number) =>
	!g.locked && Date.now() < g.expires && spent < g.capUsd && !s.lockAll && !(kind === 'transcribe' && s.lockTranscribe);

/** The relay's check before a call (debug.spend with no spend and no lock), read-only so it can't collide with the
 * grant's paid reports. */
export const allowed = internalQuery({
	args: { grantId: v.string(), kind: v.string() },
	handler: async (ctx, { grantId, kind }) => {
		const id = ctx.db.normalizeId('debugGrants', grantId), g = id && (await ctx.db.get(id));
		if (!g) return { go: false, usd: 0, capUsd: 0 };
		return { go: verdict(g, await getSettings(ctx.db), kind, g.usd), usd: g.usd, capUsd: g.capUsd };
	}
});

/** The relay's report of `usd` spent for a grant (0: only asking, as `allowed` answers), recorded as spend with no job so
 * the hourly cap and its alerts count it. `go`: whether the grant may make another call (`verdict`); `usd` is what it
 * has spent. Spend is recorded whatever the grant's state, since it was spent. `lock` (with no spend): the provider
 * answered without saying what it cost, so the grant makes no more calls; nothing is recorded as spent, since nothing is
 * known to have been. */
export const spend = internalMutation({
	args: { grantId: v.string(), kind: v.string(), usd: v.number(), lock: v.optional(v.boolean()) },
	handler: async (ctx, { grantId, kind, usd, lock }) => {
		if (!(Number.isFinite(usd) && usd >= 0)) throw new ConvexError('Spend is a number of dollars, 0 or more.');
		if (lock && usd > 0) throw new ConvexError('A lock records no spend.');
		const id = ctx.db.normalizeId('debugGrants', grantId), g = id && (await ctx.db.get(id));
		if (lock) {
			if (g) await ctx.db.patch(g._id, { locked: true });
			return { go: false, usd: g?.usd ?? 0, capUsd: g?.capUsd ?? 0 };
		}
		if (usd > 0) {
			await recordSpend(ctx, { kind, usd, generated: false });
			await checkSpend(ctx, usd);
			if (g) await ctx.db.patch(g._id, { usd: g.usd + usd });
		}
		if (!g) return { go: false, usd: 0, capUsd: 0 };
		const spent = g.usd + usd;
		return { go: verdict(g, await getSettings(ctx.db), kind, spent), usd: spent, capUsd: g.capUsd };
	}
});

/** Where the relay is: DEBUG_RELAY_URL when set, else the pipeline's endpoint for it, which Modal names as it names the
 * site's (PIPELINE_URL) with -relay for -web; null when neither is known. */
export const relayUrl = internalQuery({
	args: {},
	handler: () => {
		if (process.env.DEBUG_RELAY_URL) return process.env.DEBUG_RELAY_URL;
		const site = process.env.PIPELINE_URL ?? '';
		return /-web\.modal\.run\/?$/.test(site) ? site.replace(/-web\.modal\.run\/?$/, '-relay.modal.run') : null;
	}
});

// A job's debug artefact (jobs.ts DEBUG_KEY), for `python -m learnsubs.debug FILM --job=ID` (scripts/debug-artefact.ts).

const about = (job: Doc<'jobs'>) => ({
	id: job._id, status: job.status, kind: kindOf(job), title: job.title, lang: job.lang, target: job.target, targetRegion: job.targetRegion, trLanguage: job.trLanguage,
	audioTrack: job.audioTrack, minutes: job.minutes, error: job.error, created: job._creationTime, finished: job.finishedAt
});

/** A signed URL to read a job's debug artefact, which only the film's key opens, and what the job was. `sourceKind`: of
 * the source it made or added to, once there is one. The URL is signed whether or not anything is stored there. */
export const artefact = internalQuery({
	args: { jobId: v.string() },
	handler: async (ctx, { jobId }) => {
		const id = ctx.db.normalizeId('jobs', jobId), job = id && await ctx.db.get(id);
		if (!job) throw new ConvexError('There is no such job.');
		const sources = job.entryId ? await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', job.entryId!)).collect() : [];
		const source = sources.find((s) => s.jobId === job._id) ?? sources.find((s) => s._id === job.sourceId);
		return { url: await r2.getUrl(DEBUG_KEY(job._id)), job: { ...about(job), sourceKind: source?.kind } };
	}
});

/** The latest jobs, newest first. */
export const jobs = internalQuery({
	args: { limit: v.optional(v.number()) },
	handler: async (ctx, { limit = 20 }) => (await ctx.db.query('jobs').order('desc').take(Math.min(Math.max(1, Math.floor(limit)), 200))).map(about)
});
