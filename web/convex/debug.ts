import { internalAction, internalMutation, internalQuery } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v } from 'convex/values';
import type { Id } from './_generated/dataModel';
import { checkSpend, getSettings } from './settings';

// The relay (learnsubs/serve.py) lets a local debugging run pay for provider calls with this deployment's key, against
// a grant made here with the deploy key: at most its cap, until it expires, and never while everything is locked.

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

/** The relay's report of `usd` spent for a grant (0: only asking), recorded as spend with no job so the hourly cap and
 * its alerts count it. `go`: whether the grant may make another call; `usd` is what it has spent. Spend is recorded
 * whatever the grant's state, since it was spent. */
export const spend = internalMutation({
	args: { grantId: v.string(), kind: v.string(), usd: v.number() },
	handler: async (ctx, { grantId, kind, usd }) => {
		if (!(Number.isFinite(usd) && usd >= 0)) throw new ConvexError('Spend is a number of dollars, 0 or more.');
		const id = ctx.db.normalizeId('debugGrants', grantId), g = id && (await ctx.db.get(id));
		if (usd > 0) {
			await ctx.db.insert('spend', { kind, usd, generated: false });
			await checkSpend(ctx, usd);
			if (g) await ctx.db.patch(g._id, { usd: g.usd + usd });
		}
		if (!g) return { go: false, usd: 0, capUsd: 0 };
		const spent = g.usd + usd;
		return { go: Date.now() < g.expires && spent < g.capUsd && !(await getSettings(ctx.db)).lockAll, usd: spent, capUsd: g.capUsd };
	}
});

/** Where the relay is: the pipeline's web endpoint. */
export const relayUrl = internalQuery({ args: {}, handler: () => process.env.PIPELINE_URL ?? null });
