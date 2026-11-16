import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { topUpOf } from './economy';
import { signedByStripe } from './stripe';
import { monthNow } from './supports';
import { AUTO_TOPUP, MIN_TOPUP, cardFee } from '../src/lib/money';

const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./economy.ts': () => import('./economy'), './settings.ts': () => import('./settings'), './supports.ts': () => import('./supports'),
	'./stripe.ts': () => import('./stripe'), './http.ts': () => import('./http'), './auth.ts': () => import('./auth'),
	'./signins.ts': () => import('./signins')
};
const USD = 1_000_000;
type T = TestConvex<typeof schema>;
const user = (t: T, extra: Partial<Doc<'users'>> = {}) => t.run((ctx) => ctx.db.insert('users', { email: 'ana@example.com', balance: 0, ...extra }));
const as = (t: T, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
const get = async (t: T, id: Id<'users'>) => (await t.run((ctx) => ctx.db.get(id)))!;
const card = { id: 'pm_1', last4: '4242' };
const u = (extra: Partial<Doc<'users'>> = {}) => ({ _id: 'x', _creationTime: 0, ...extra }) as Doc<'users'>;

beforeEach(() => { vi.stubEnv('STRIPE_KEY', 'rk_test_x'); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('topUpOf', () => {
	it('tops up AUTO_TOPUP, or what the job needs, from a saved card', () => {
		expect(topUpOf(u({ card }), 3 * USD, 1 * USD)).toEqual({ need: MIN_TOPUP, auto: AUTO_TOPUP });
		expect(topUpOf(u({ card, topUpLimit: null }), 30 * USD, 1 * USD)).toEqual({ need: 29 * USD, auto: 29 * USD });
	});
	it('needs a card and the setting on', () => {
		expect(topUpOf(u(), 3 * USD, 0)).toEqual({ need: MIN_TOPUP });
		expect(topUpOf(u({ card, autoTopUp: false }), 3 * USD, 0)).toEqual({ need: MIN_TOPUP });
	});
	it('cuts down to what the month leaves, fee included, and stops short of a top-up under the minimum', () => {
		const month = monthNow();
		const cut = topUpOf(u({ card, cardMonth: { month, paid: 16 * USD } }), 3 * USD, 0); // $8 left
		expect(cut.auto! + cardFee(cut.auto!)).toBeLessThanOrEqual(8 * USD);
		expect(cut.auto!).toBeGreaterThan(7 * USD);
		expect(topUpOf(u({ card, cardMonth: { month, paid: 21 * USD } }), 1 * USD, 0)).toEqual({ need: MIN_TOPUP, pastLimit: true });
		// Last month's payments don't count.
		expect(topUpOf(u({ card, cardMonth: { month: '2000-01', paid: 24 * USD } }), 1 * USD, 0).auto).toBe(AUTO_TOPUP);
	});
});

describe('paid', () => {
	it('credits a payment once, counts it in the month, and keeps its card', async () => {
		const t = convexTest(schema, modules), id = await user(t);
		const pay = { intent: 'pi_1', userId: id, credit: 10 * USD, gross: 10.75 * USD, card };
		expect(await t.mutation(internal.stripe.paid, pay)).toBe(true);
		expect(await t.mutation(internal.stripe.paid, pay)).toBe(false);
		const after = await get(t, id);
		expect(after.balance).toBe(10 * USD);
		expect(after.cardMonth).toEqual({ month: monthNow(), paid: 10.75 * USD });
		expect(after.card).toEqual(card);
	});
});

describe('offer', () => {
	it('offers a top-up when the credit is short and a card is saved', async () => {
		const t = convexTest(schema, modules), id = await user(t, { card, customer: 'cus_1' });
		await t.run((ctx) => ctx.db.insert('settings', { lockAll: false, lockTranscribe: false, notifyOnUse: false, milestoneAt: [], dailyAllowance: 0 }));
		for (const name of ['freeAnon', 'freeAccount']) await t.run((ctx) => ctx.db.insert('counters', { name, value: 0 }));
		const o = await as(t, id).query(api.economy.offer, { lang: 'ja', minutes: 24, srcChars: 8000, trChars: 0, hasSrcSubs: true, hasTrSubs: false });
		expect(o).toMatchObject({ kind: 'topUp', amount: AUTO_TOPUP, fee: cardFee(AUTO_TOPUP) });
		await as(t, id).mutation(api.economy.setTopUp, { auto: false });
		expect(await as(t, id).query(api.economy.offer, { lang: 'ja', minutes: 24, srcChars: 8000, trChars: 0, hasSrcSubs: true, hasTrSubs: false }))
			.toMatchObject({ kind: 'credit', need: MIN_TOPUP });
	});
});

describe('charge', () => {
	it('charges the saved card the credit plus its fee, and credits it', async () => {
		const t = convexTest(schema, modules), id = await user(t, { card, customer: 'cus_1' });
		const fetch = vi.fn(async (_url: string, init: RequestInit) => {
			const body = new URLSearchParams(init.body as string);
			return Response.json({ id: 'pi_9', status: 'succeeded', currency: 'usd', amount_received: Number(body.get('amount')),
				metadata: { userId: body.get('metadata[userId]'), credit: body.get('metadata[credit]') } });
		});
		vi.stubGlobal('fetch', fetch);
		await as(t, id).action(api.stripe.charge, { amount: AUTO_TOPUP, key: 'k-12345678' });
		const sent = new URLSearchParams(fetch.mock.calls[0][1].body as string);
		expect(Number(sent.get('amount'))).toBe((AUTO_TOPUP + cardFee(AUTO_TOPUP)) / 10_000);
		expect(sent.get('off_session')).toBe('true');
		expect((await get(t, id)).balance).toBe(AUTO_TOPUP);
	});
	it('is make.cardDeclined when the card is', async () => {
		const t = convexTest(schema, modules), id = await user(t, { card, customer: 'cus_1' });
		vi.stubGlobal('fetch', async () => Response.json({ error: { code: 'card_declined' } }, { status: 402 }));
		await expect(as(t, id).action(api.stripe.charge, { amount: AUTO_TOPUP, key: 'k-12345678' })).rejects.toMatchObject({ data: { code: 'make.cardDeclined' } });
		expect((await get(t, id)).balance).toBe(0);
	});
});

const sign = async (body: string, t: number, secret: string) => {
	const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`)));
	return `t=${t},v1=${[...mac].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
};

describe('signedByStripe', () => {
	it('takes a fresh signature by the secret, and nothing else', async () => {
		const now = 1_800_000_000_000, t = now / 1000;
		expect(await signedByStripe('{}', await sign('{}', t, 'whsec_a'), 'whsec_a', now)).toBe(true);
		expect(await signedByStripe('{}', await sign('{}', t, 'whsec_b'), 'whsec_a', now)).toBe(false);
		expect(await signedByStripe('{ }', await sign('{}', t, 'whsec_a'), 'whsec_a', now)).toBe(false);
		expect(await signedByStripe('{}', await sign('{}', t - 600, 'whsec_a'), 'whsec_a', now)).toBe(false);
	});
});

// Attempts to get credit without paying for it, or to make the site charge or send someone somewhere it shouldn't.
describe('attacks', () => {
	const SECRET = 'whsec_test';
	const intent = (userId: string, extra: Record<string, unknown> = {}) => ({ id: 'pi_a', object: 'payment_intent', status: 'succeeded', currency: 'usd',
		amount_received: 1075, metadata: { userId, credit: String(10 * USD) }, ...extra });
	const event = (pi: unknown, type = 'payment_intent.succeeded') => JSON.stringify({ id: 'evt_1', type, data: { object: pi } });
	const hook = async (t: T, body: string, signature?: string) => (await t.fetch('/stripe', { method: 'POST', body,
		headers: signature === undefined ? {} : { 'stripe-signature': signature } })).status;
	const signed = async (body: string, secret = SECRET) => sign(body, Math.floor(Date.now() / 1000), secret);
	const noFetch = () => { const f = vi.fn(async () => Response.json({})); vi.stubGlobal('fetch', f); return f; };
	beforeEach(() => vi.stubEnv('STRIPE_WEBHOOK_SECRET', SECRET));

	it('the webhook credits nothing unsigned, signed with another secret, or with no secret set', async () => {
		const t = convexTest(schema, modules), id = await user(t), body = event(intent(id));
		expect(await hook(t, body)).toBe(401);
		expect(await hook(t, body, 't=1,v1=00')).toBe(401);
		expect(await hook(t, body, await signed(body, 'whsec_guess'))).toBe(401);
		expect(await hook(t, body, (await signed('{}')))).toBe(401); // a signature for some other body
		vi.stubEnv('STRIPE_WEBHOOK_SECRET', '');
		expect(await hook(t, body, await signed(body))).toBe(401); // signed with the old secret, none set now
		expect((await get(t, id)).balance).toBe(0);
	});
	it('a replayed or repeated payment is credited once', async () => {
		const t = convexTest(schema, modules), id = await user(t), body = event(intent(id)), sig = await signed(body);
		for (let i = 0; i < 3; i++) expect(await hook(t, body, sig)).toBe(204);
		expect(await hook(t, event(intent(id)), await signed(event(intent(id))))).toBe(204);
		expect((await get(t, id)).balance).toBe(10 * USD);
	});
	it('credits nothing for a payment under its credit, in another currency, not succeeded, or not ours', async () => {
		const t = convexTest(schema, modules), id = await user(t);
		for (const pi of [intent(id, { amount_received: 999 }), intent(id, { currency: 'nzd' }), intent(id, { status: 'processing' }),
			intent(id, { metadata: {} }), intent(id, { metadata: { userId: id, credit: '-5000000' } }), intent(id, { metadata: { userId: id, credit: '1.5' } }),
			intent('users|not-an-id'), intent(id, { metadata: { userId: id } })]) {
			const body = event({ ...pi, id: `pi_${Math.random()}` });
			expect(await hook(t, body, await signed(body))).toBe(204);
		}
		const other = event(intent(id), 'payment_intent.created');
		expect(await hook(t, other, await signed(other))).toBe(204);
		expect((await get(t, id)).balance).toBe(0);
		expect(await t.run((ctx) => ctx.db.query('ledger').collect())).toEqual([]);
	});
	it('a stale signature is refused (no replay after five minutes)', async () => {
		const t = convexTest(schema, modules), id = await user(t), body = event(intent(id));
		expect(await hook(t, body, await sign(body, Math.floor(Date.now() / 1000) - 600, SECRET))).toBe(401);
	});

	it('claim credits only a paid session, and only the account that paid', async () => {
		const t = convexTest(schema, modules), ana = await user(t), eve = await user(t, { email: 'eve@example.com' });
		vi.stubGlobal('fetch', async () => Response.json({ payment_status: 'unpaid', payment_intent: intent(ana, { status: 'requires_payment_method' }) }));
		await as(t, eve).action(api.stripe.claim, { session: 'cs_1' });
		expect((await get(t, ana)).balance).toBe(0);
		vi.stubGlobal('fetch', async () => Response.json({ payment_status: 'paid', payment_intent: intent(ana) }));
		await as(t, eve).action(api.stripe.claim, { session: 'cs_1' });
		await t.action(api.stripe.claim, { session: 'cs_1' });
		expect((await get(t, ana)).balance).toBe(10 * USD);
		expect((await get(t, eve)).balance).toBe(0);
	});
	it("claim won't take a session id that reaches another API path", async () => {
		const t = convexTest(schema, modules), f = noFetch();
		for (const session of ['cs_1/../../customers', 'cs_1?expand[]=x', '../balance', 'pi_1', ''])
			await expect(t.action(api.stripe.claim, { session })).rejects.toMatchObject({ data: { code: 'card.session' } });
		expect(f).not.toHaveBeenCalled();
	});

	it('checkout refuses odd amounts, a way back off the site, and signed-out callers, before calling Stripe', async () => {
		const t = convexTest(schema, modules), id = await user(t, { customer: 'cus_1' }), f = noFetch();
		vi.stubEnv('SITE_URL', 'https://site'); vi.stubEnv('STRIPE_PRODUCT_ID', 'prod_1');
		for (const amount of [0, -10 * USD, MIN_TOPUP - 10_000, 4_005_000, 4.5, NaN, Infinity, 1_000_010_000])
			await expect(as(t, id).action(api.stripe.checkout, { amount, back: '/you' })).rejects.toMatchObject({ data: { code: 'card.amount' } });
		for (const back of ['https://evil.example', '//evil.example', '/you?x=1', '/you#x', 'you', '/you/../..\\evil', ' /you'])
			await expect(as(t, id).action(api.stripe.checkout, { amount: MIN_TOPUP, back })).rejects.toMatchObject({ data: { code: 'card.back' } });
		await expect(t.action(api.stripe.checkout, { amount: MIN_TOPUP, back: '/you' })).rejects.toMatchObject({ data: { code: 'card.signedOut' } });
		expect(f).not.toHaveBeenCalled();
	});
	it('checkout asks Stripe for the amount and fee it decides, returning to the site', async () => {
		const t = convexTest(schema, modules), id = await user(t, { customer: 'cus_1' });
		vi.stubEnv('SITE_URL', 'https://site'); vi.stubEnv('STRIPE_PRODUCT_ID', 'prod_1');
		const f = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ url: 'https://checkout.stripe.com/x' }));
		vi.stubGlobal('fetch', f);
		expect(await as(t, id).action(api.stripe.checkout, { amount: 10 * USD, back: '/you' })).toBe('https://checkout.stripe.com/x');
		const sent = new URLSearchParams(f.mock.calls[0][1].body as string);
		expect(sent.get('line_items[0][price_data][unit_amount]')).toBe('1000');
		expect(sent.get('line_items[1][price_data][unit_amount]')).toBe(String(cardFee(10 * USD) / 10_000));
		expect(sent.get('line_items[0][quantity]')).toBe('1');
		expect(sent.get('payment_intent_data[metadata][userId]')).toBe(id);
		expect(sent.get('payment_intent_data[metadata][credit]')).toBe(String(10 * USD));
		expect(sent.get('success_url')).toBe('https://site/you?paid={CHECKOUT_SESSION_ID}');
		expect(sent.get('customer')).toBe('cus_1');
	});

	it("charge won't run signed out, without a card, or for an odd amount; and needs the card to succeed now", async () => {
		const t = convexTest(schema, modules), bare = await user(t), id = await user(t, { email: 'b@example.com', card, customer: 'cus_1' }), f = noFetch();
		await expect(t.action(api.stripe.charge, { amount: MIN_TOPUP, key: 'k-12345678' })).rejects.toMatchObject({ data: { code: 'card.signedOut' } });
		await expect(as(t, bare).action(api.stripe.charge, { amount: MIN_TOPUP, key: 'k-12345678' })).rejects.toMatchObject({ data: { code: 'make.cardDeclined' } });
		await expect(as(t, id).action(api.stripe.charge, { amount: -MIN_TOPUP, key: 'k-12345678' })).rejects.toMatchObject({ data: { code: 'card.amount' } });
		await expect(as(t, id).action(api.stripe.charge, { amount: MIN_TOPUP, key: 'x' })).rejects.toMatchObject({ data: { code: 'card.key' } });
		expect(f).not.toHaveBeenCalled();
		// 3-D Secure wanted: the card holder isn't there, so nothing is credited.
		vi.stubGlobal('fetch', async () => Response.json({ id: 'pi_3', status: 'requires_action', currency: 'usd', amount_received: 0, metadata: { userId: id, credit: String(MIN_TOPUP) } }));
		await expect(as(t, id).action(api.stripe.charge, { amount: MIN_TOPUP, key: 'k-12345678' })).rejects.toMatchObject({ data: { code: 'make.cardDeclined' } });
		expect((await get(t, id)).balance).toBe(0);
	});
	it("charge sends Stripe a key per account, so one account's key can't replay another's charge", async () => {
		const t = convexTest(schema, modules), a = await user(t, { card, customer: 'cus_a' }), b = await user(t, { email: 'b@example.com', card: { id: 'pm_b', last4: '1111' }, customer: 'cus_b' });
		const keys: string[] = [];
		vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
			keys.push((init.headers as Record<string, string>)['idempotency-key']);
			const body = new URLSearchParams(init.body as string);
			return Response.json({ id: `pi_${keys.length}`, status: 'succeeded', currency: 'usd', amount_received: Number(body.get('amount')), metadata: { userId: body.get('metadata[userId]'), credit: body.get('metadata[credit]') } });
		});
		await as(t, a).action(api.stripe.charge, { amount: MIN_TOPUP, key: 'same-key-1' });
		await as(t, b).action(api.stripe.charge, { amount: MIN_TOPUP, key: 'same-key-1' });
		expect(keys[0]).not.toBe(keys[1]);
		expect((await get(t, a)).balance).toBe(MIN_TOPUP);
		expect((await get(t, b)).balance).toBe(MIN_TOPUP);
	});

	it('setTopUp takes only the caller, and a whole, non-negative limit', async () => {
		const t = convexTest(schema, modules), id = await user(t);
		await expect(t.mutation(api.economy.setTopUp, { auto: false })).rejects.toMatchObject({ data: { code: 'topUp.signedOut' } });
		for (const limit of [-1, 1.5, NaN]) await expect(as(t, id).mutation(api.economy.setTopUp, { limit })).rejects.toMatchObject({ data: { code: 'topUp.limit' } });
		await as(t, id).mutation(api.economy.setTopUp, { limit: null });
		expect((await get(t, id)).topUpLimit).toBeNull();
	});
});
