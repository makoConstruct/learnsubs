import { v } from 'convex/values';
import { internalAction, internalMutation, query, type MutationCtx } from './_generated/server';
import { api, internal } from './_generated/api';
import { format } from '../src/lib/i18n/format';
import MESSAGES from './emailMessages.json';

// Sign-in links by email (auth.ts's `email` provider). Convex can't see who's asking, so the site's Worker
// (src/worker.ts) passes on the caller's IP to http.ts's /auth/email-link, which asks here before starting the sign-in.
// An IP can ask 4 links a day for addresses whose accounts have no ledger lines yet (or no account): nobody known to be
// a person. Each request leaves a permit that sendLink takes, so calling auth:signIn directly sends nothing.
// The browser that asked holds a secret (`wait`) and watches `waiting`: when the link is opened anywhere, handOver gets
// a second code for the same address and leaves it on the request, so that browser signs in too.
export const IP_DAILY = 4;
const DAY = 24 * 60 * 60 * 1000, PERMIT_LIFETIME = 2 * 60 * 1000;
export const LINK_MINUTES = 30;

/** The address an IP is counted under: IPv6 by its /64, which one connection usually has whole. */
export function ipKey(ip: string) {
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
	if (mapped) return mapped[1];
	if (!ip.includes(':')) return ip;
	const [head, tail = ''] = ip.toLowerCase().split('::');
	const left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
	const groups = ip.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
	return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

async function known(ctx: MutationCtx, email: string) {
	const user = await ctx.db.query('users').withIndex('email', (q) => q.eq('email', email)).first();
	return !!user && !!(await ctx.db.query('ledger').withIndex('by_user', (q) => q.eq('userId', user._id)).first());
}

const sha256 = async (text: string) =>
	[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Whether `ip` may have a link sent to `email` now; if so, leaves the permit. */
export const ask = internalMutation({
	args: { email: v.string(), ip: v.string(), locale: v.string(), wait: v.optional(v.string()) },
	handler: async (ctx, { email, ip, locale, wait }) => {
		const counted = (await known(ctx, email)) ? undefined : ipKey(ip);
		if (counted) {
			const since = Date.now() - DAY;
			const today = await ctx.db.query('emailSignins').withIndex('by_ip', (q) => q.eq('ip', counted).gt('_creationTime', since)).take(IP_DAILY);
			if (today.length >= IP_DAILY) return false;
		}
		await ctx.db.insert('emailSignins', { email, ip: counted, locale, wait: wait && await sha256(wait) });
		return true;
	}
});

/** Takes the newest untaken permit for `email`: its locale, and the request whose browser gets the code instead of an
 * email (handOver); null if there is none. */
export const take = internalMutation({
	args: { email: v.string() },
	handler: async (ctx, { email }) => {
		const since = Date.now() - PERMIT_LIFETIME;
		const permit = await ctx.db.query('emailSignins').withIndex('by_email', (q) => q.eq('email', email).gt('_creationTime', since))
			.order('desc').filter((q) => q.neq(q.field('taken'), true)).first();
		if (!permit) return null;
		await ctx.db.patch(permit._id, { taken: true });
		return { locale: permit.locale, handoverOf: permit.handoverOf ?? null };
	}
});

/** After a link for `email` signs a browser in (auth.ts): if the newest request for it, made in the last LINK_MINUTES,
 * has a browser waiting, starts a sign-in whose code goes to that browser. Once per request. */
export const handOver = internalAction({
	args: { email: v.string() },
	handler: async (ctx, { email }) => {
		if (!(await ctx.runMutation(internal.signins.prepareHandOver, { email }))) return;
		await ctx.runAction(api.auth.signIn, { provider: 'email', params: { email, redirectTo: '/you' } });
	}
});

export const prepareHandOver = internalMutation({
	args: { email: v.string() },
	handler: async (ctx, { email }) => {
		const since = Date.now() - LINK_MINUTES * 60 * 1000;
		const request = await ctx.db.query('emailSignins').withIndex('by_email', (q) => q.eq('email', email).gt('_creationTime', since))
			.order('desc').filter((q) => q.neq(q.field('wait'), undefined)).first();
		if (!request || request.handedOver) return false;
		await ctx.db.patch(request._id, { handedOver: true });
		await ctx.db.insert('emailSignins', { email, locale: request.locale, handoverOf: request._id });
		return true;
	}
});

export const leaveCode = internalMutation({
	args: { request: v.id('emailSignins'), code: v.string() },
	handler: async (ctx, { request, code }) => { await ctx.db.patch(request, { code }); }
});

/** The code handed over to the browser holding `wait`, once a link it asked for has been opened; null until then. */
export const waiting = query({
	args: { wait: v.string() },
	handler: async (ctx, { wait }) => {
		const hash = await sha256(wait);
		return (await ctx.db.query('emailSignins').withIndex('by_wait', (q) => q.eq('wait', hash)).first())?.code ?? null;
	}
});

/** Forgets requests a day old (hourly, crons.ts). */
export const sweep = internalMutation({
	args: {},
	handler: async (ctx) => {
		const old = await ctx.db.query('emailSignins').withIndex('by_creation_time', (q) => q.lt('_creationTime', Date.now() - DAY)).take(500);
		for (const row of old) await ctx.db.delete(row._id);
	}
});

const messages = MESSAGES as Record<string, Record<string, string>>;
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The sign-in email, in `locale` where it's translated. */
export function linkEmail(url: string, locale: string) {
	const code = messages[locale] ? locale : 'en';
	const m = (key: string) => format(messages[code][key] ?? messages.en[key], {}, code);
	const [subject, intro, button, note] = ['email.signIn.subject', 'email.signIn.intro', 'email.signIn.button', 'email.signIn.note'].map(m);
	return {
		subject,
		text: `${intro}\n\n${url}\n\n${note}\n`,
		html: `<p>${escape(intro)}</p><p><a href="${escape(url)}">${escape(button)}</a></p><p style="color:#666">${escape(note)}</p>`
	};
}

/** Sends the link through Cloudflare's Email Sending API. */
export async function sendLink(to: string, url: string, locale: string) {
	const { CLOUDFLARE_EMAIL_ACCOUNT_ID: account, CLOUDFLARE_EMAIL_TOKEN: token, AUTH_EMAIL_FROM: from } = process.env;
	if (!account || !token || !from) throw new Error('Sign-in emails need CLOUDFLARE_EMAIL_ACCOUNT_ID, CLOUDFLARE_EMAIL_TOKEN and AUTH_EMAIL_FROM.');
	const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/send`, {
		method: 'POST',
		headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
		body: JSON.stringify({ from, to, ...linkEmail(url, locale) })
	});
	const body = await res.json().catch(() => null) as { success?: boolean; errors?: { code: number; message: string }[]; result?: { permanent_bounces?: string[]; suppressed_recipients?: string[] } } | null;
	if (!res.ok || !body?.success) throw new Error(`Email sending failed (${res.status}): ${body?.errors?.map((e) => `${e.code} ${e.message}`).join(', ') ?? 'no body'}`);
	if (body.result?.permanent_bounces?.length || body.result?.suppressed_recipients?.length) throw new Error('The sign-in email bounced, or its address is suppressed.');
}
