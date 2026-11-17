import type { ConvexClient } from 'convex/browser';
import { api } from '../../convex/_generated/api';

/** A top-up pressed for as part of an action credit doesn't cover (ShortCredit.svelte): `amount` µUSD, charged to the
 * saved card if there is one (`card`), else paid on Stripe's Checkout. */
export type TopUpChoice = { amount: number; card: boolean };

/** The press closed its tab unpaid: the action stops, saying nothing. */
export class TopUpCancelled extends Error {}

/** The tab Checkout opens in, opened blank by the press itself (a browser lets only a press open one), or null with a
 * saved card or nothing to top up. */
export const checkoutTab = (choice: TopUpChoice | null) => (choice && !choice.card ? window.open('', '_blank') : null);

/** Top up as an action goes on (stripe.ts): charged to the saved card now (`key`, one per press, makes a resend the same
 * charge), or paid on Checkout in `tab`, waited for until the caller's available credit `covers` the action, then the
 * tab is closed. Without a tab (the browser blocked it) Checkout replaces this page and the action is cancelled. Throws
 * make.cardDeclined when the card is, and TopUpCancelled when the tab is closed unpaid or `signal` aborts. */
export async function topUp(client: ConvexClient, choice: TopUpChoice, o: { key: string; tab: Window | null; covers: number; signal?: AbortSignal }) {
	if (choice.card) return void (await client.action(api.stripe.charge, { amount: choice.amount, key: o.key }));
	const url = await client.action(api.stripe.checkout, { amount: choice.amount, back: '/you' });
	const tab = o.tab;
	if (!tab) { location.href = url; throw new TopUpCancelled(); }
	tab.location.href = url;
	try {
		await new Promise<void>((resolve, reject) => {
			let closedAt = 0, over = false, stop: (() => void) | undefined;
			const end = (then: () => void) => {
				if (over) return;
				over = true; clearInterval(timer); stop?.(); o.signal?.removeEventListener('abort', cancel); then();
			};
			const cancel = () => end(() => reject(new TopUpCancelled()));
			// Paid, the tab lands on /you, which claims it (or the webhook does); closed unpaid, a few seconds for a payment
			// made just before.
			const timer = setInterval(() => { if (tab.closed && Date.now() - (closedAt ||= Date.now()) > 10_000) cancel(); }, 500);
			o.signal?.addEventListener('abort', cancel, { once: true });
			const unsubscribe = client.onUpdate(api.economy.me, {}, (me) => { if (me && me.available >= o.covers) end(resolve); });
			if (over) unsubscribe(); else stop = unsubscribe;
		});
	} finally {
		tab.close();
	}
}
