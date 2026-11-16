import { getAuthUserId } from '@convex-dev/auth/server';
import { v } from 'convex/values';
import { action, internalMutation, internalQuery } from './_generated/server';
import type { ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import { post } from './economy';
import { monthNow } from './supports';
import { fault, userError } from './errors';
import { MIN_TOPUP, cardFee } from '../src/lib/money';

// Credit bought by card, through Stripe's REST API (no SDK: this is Convex's default runtime). Real money: every payment
// is credited once, under its PaymentIntent's id, whichever of the three ways it's seen first: the charge's own answer
// (charge), the page Checkout returns to (claim), or Stripe's webhook (http.ts /stripe). A PaymentIntent of ours carries
// the account (`userId`) and the credit it buys (`credit`, µUSD) in its metadata; its amount is that plus the card fee
// (src/lib/money.ts cardFee). The key is STRIPE_KEY (restricted), the webhook's signing secret STRIPE_WEBHOOK_SECRET,
// and the product a payment's credit is sold as STRIPE_PRODUCT_ID.

const MAX_TOPUP = 1_000_000_000; // $1,000: past this a typed amount is a typo
const cents = (micros: number) => Math.round(micros / 10_000);

type Params = { [k: string]: string | number | boolean | undefined | Params | Params[] };
/** Stripe's form encoding of nested parameters: a[b][0][c]=… */
function form(params: Params, prefix = '', out = new URLSearchParams()) {
	for (const [k, value] of Object.entries(params)) {
		const name = prefix ? `${prefix}[${k}]` : k;
		if (value === undefined) continue;
		if (Array.isArray(value)) value.forEach((item, i) => form(item, `${name}[${i}]`, out));
		else if (typeof value === 'object') form(value, name, out);
		else out.append(name, String(value));
	}
	return out;
}

/** A call to Stripe: GET without `params`, else POST. `idempotency` makes a retried POST the same request. */
async function stripe(path: string, params?: Params, idempotency?: string): Promise<{ ok: boolean; body: any }> {
	const key = process.env.STRIPE_KEY;
	if (!key) throw fault('card.off');
	const res = await fetch(`https://api.stripe.com/v1/${path}`, {
		method: params ? 'POST' : 'GET',
		headers: { authorization: `Bearer ${key}`, ...(params && { 'content-type': 'application/x-www-form-urlencoded' }), ...(idempotency && { 'idempotency-key': idempotency }) },
		...(params && { body: form(params) })
	});
	return { ok: res.ok, body: await res.json() };
}

/** A top-up amount as typed: whole cents, MIN_TOPUP up to MAX_TOPUP. */
function checkAmount(amount: number) {
	if (!Number.isSafeInteger(amount) || amount % 10_000 || amount < MIN_TOPUP || amount > MAX_TOPUP) throw fault('card.amount');
}

export const account = internalQuery({ args: { userId: v.id('users') }, handler: (ctx, { userId }) => ctx.db.get(userId) });

export const setCustomer = internalMutation({
	args: { userId: v.id('users'), customer: v.string() },
	handler: (ctx, { userId, customer }) => ctx.db.patch(userId, { customer })
});

export const setCard = internalMutation({
	args: { userId: v.id('users'), card: v.optional(v.object({ id: v.string(), last4: v.string() })) },
	handler: (ctx, { userId, card }) => ctx.db.patch(userId, { card })
});

/** A payment that succeeded: credit its account once, count it (fee included) in the month's card payments, and save the
 * card it was made with when it was made to be kept (`card`). False when it was already credited. */
export const paid = internalMutation({
	args: { intent: v.string(), userId: v.string(), credit: v.number(), gross: v.number(), card: v.optional(v.object({ id: v.string(), last4: v.string() })) },
	handler: async (ctx, a) => {
		const userId = ctx.db.normalizeId('users', a.userId), user = userId && await ctx.db.get(userId);
		if (!user) { console.error(`card payment ${a.intent} is for no account (${a.userId})`); return false; }
		if (!await post(ctx, { userId: user._id, delta: a.credit, kind: 'card', key: `card:${a.intent}` })) return false;
		const month = monthNow(), before = user.cardMonth?.month === month ? user.cardMonth.paid : 0;
		await ctx.db.patch(user._id, { cardMonth: { month, paid: before + a.gross }, ...(a.card && { card: a.card }) });
		return true;
	}
});

/** Credit a PaymentIntent of ours that has succeeded. Its payment method may be expanded (an object) or an id. */
export async function credit(ctx: ActionCtx, pi: any) {
	const credit = Number(pi?.metadata?.credit), userId = pi?.metadata?.userId, gross = (pi?.amount_received ?? 0) * 10_000;
	if (pi?.status !== 'succeeded' || typeof userId !== 'string' || !Number.isSafeInteger(credit) || credit <= 0) return false;
	if (pi.currency !== 'usd' || gross < credit) { console.error(`card payment ${pi.id} is less than its credit`); return false; }
	let card: { id: string; last4: string } | undefined;
	if (pi.setup_future_usage === 'off_session' && pi.payment_method) {
		const pm = typeof pi.payment_method === 'string' ? (await stripe(`payment_methods/${pi.payment_method}`)).body : pi.payment_method;
		if (pm?.id && pm.card?.last4) card = { id: pm.id, last4: String(pm.card.last4) };
	}
	return ctx.runMutation(internal.stripe.paid, { intent: pi.id, userId, credit, gross, ...(card && { card }) });
}

async function caller(ctx: ActionCtx): Promise<Doc<'users'>> {
	const userId = await getAuthUserId(ctx), user = userId && await ctx.runQuery(internal.stripe.account, { userId });
	if (!user) throw fault('card.signedOut');
	return user;
}

/** The caller's Stripe customer, made the first time. */
async function customerOf(ctx: ActionCtx, user: Doc<'users'>) {
	if (user.customer) return user.customer;
	const { ok, body } = await stripe('customers', { email: user.email, metadata: { userId: user._id } }, `customer:${user._id}`);
	if (!ok) { console.error('making a customer:', body?.error?.message); throw fault('card.customer'); }
	await ctx.runMutation(internal.stripe.setCustomer, { userId: user._id, customer: body.id });
	return body.id as string;
}

const intentData = (user: Doc<'users'>, amount: number) => ({ metadata: { userId: user._id, credit: amount } });

/** A Checkout page buying `amount` µUSD of credit, plus the card fee, that saves the card for top-ups. It comes back to
 * `back` (a path on the site) with ?paid={its session}, which claim credits. */
export const checkout = action({
	args: { amount: v.number(), back: v.string() },
	handler: async (ctx, { amount, back }): Promise<string> => {
		checkAmount(amount);
		if (!/^\/[\w\-/]*$/.test(back)) throw fault('card.back');
		const user = await caller(ctx), customer = await customerOf(ctx, user), site = process.env.SITE_URL;
		if (!site || !process.env.STRIPE_PRODUCT_ID) throw fault('card.off');
		const line = (unit: number, product: Params) => ({ price_data: { currency: 'usd', unit_amount: cents(unit), ...product }, quantity: 1 });
		const { ok, body } = await stripe('checkout/sessions', {
			mode: 'payment', customer, locale: 'auto',
			line_items: [line(amount, { product: process.env.STRIPE_PRODUCT_ID }), line(cardFee(amount), { product_data: { name: 'Card fee' } })],
			payment_intent_data: { setup_future_usage: 'off_session', ...intentData(user, amount) },
			success_url: `${site}${back}?paid={CHECKOUT_SESSION_ID}`, cancel_url: `${site}${back}`
		});
		if (!ok) { console.error('making a checkout:', body?.error?.message); throw fault('card.checkout'); }
		return body.url;
	}
});

/** Credit what a Checkout session returned to the site bought, if it's paid (the webhook may already have). */
export const claim = action({
	args: { session: v.string() },
	handler: async (ctx, { session }) => {
		if (!/^cs_\w{1,200}$/.test(session)) throw fault('card.session');
		const { ok, body } = await stripe(`checkout/sessions/${session}?expand[]=payment_intent.payment_method`);
		if (!ok) throw fault('card.session');
		if (body.payment_status === 'paid' && body.payment_intent) await credit(ctx, body.payment_intent);
	}
});

/** Charge `amount` µUSD of credit, plus the card fee, to the caller's saved card now: a top-up as a job starts, or one
 * they chose. The month's limit is the page's to keep (an automatic top-up never passes it; one they choose may). `key`,
 * made by the page for each top-up, makes a resend the same charge. A card that's declined or needs its holder there
 * (3-D Secure) is make.cardDeclined, and nothing is charged. */
export const charge = action({
	args: { amount: v.number(), key: v.string() },
	handler: async (ctx, { amount, key }) => {
		checkAmount(amount);
		if (!/^[\w-]{8,64}$/.test(key)) throw fault('card.key');
		const user = await caller(ctx);
		if (!user.card || !user.customer) throw userError('make.cardDeclined');
		const { ok, body } = await stripe('payment_intents', {
			amount: cents(amount + cardFee(amount)), currency: 'usd', customer: user.customer, payment_method: user.card.id,
			off_session: true, confirm: true, ...intentData(user, amount)
		}, `charge:${user._id}:${key}`);
		if (!ok || body.status !== 'succeeded') {
			console.warn('a top-up failed:', body?.error?.code ?? body?.status);
			throw userError('make.cardDeclined');
		}
		await credit(ctx, body);
	}
});

/** Forget the caller's saved card, at Stripe too. */
export const removeCard = action({
	args: {},
	handler: async (ctx) => {
		const user = await caller(ctx);
		if (!user.card) return;
		const { ok, body } = await stripe(`payment_methods/${user.card.id}/detach`, {});
		if (!ok && body?.error?.code !== 'payment_method_unexpected_state') { console.error('removing a card:', body?.error?.message); throw fault('card.remove'); }
		await ctx.runMutation(internal.stripe.setCard, { userId: user._id });
	}
});

/** Whether `body` is signed by Stripe with `secret`: its Stripe-Signature header, t=…,v1=…, an HMAC-SHA256 of
 * "t.body", at most five minutes old. */
export async function signedByStripe(body: string, header: string, secret: string, now = Date.now()) {
	const parts = header.split(','), t = parts.find((p) => p.startsWith('t='))?.slice(2);
	const sigs = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
	if (!t || !/^\d+$/.test(t) || Math.abs(now / 1000 - Number(t)) > 300 || !sigs.length) return false;
	const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`)));
	const hex = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
	return sigs.some((s) => s.length === hex.length && [...s].reduce((d, c, i) => d | (c.charCodeAt(0) ^ hex.charCodeAt(i)), 0) === 0);
}
