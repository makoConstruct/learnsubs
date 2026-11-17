/** µUSD (convex/economy.ts) as dollars: to the cent, or to a hundredth of a cent below a cent. */
export const usd = (micros: number) => `${micros < 0 ? '−' : ''}$${(Math.abs(micros) / 1e6).toFixed(micros !== 0 && Math.abs(micros) < 10_000 ? 4 : 2)}`;

// Card payments (convex/stripe.ts), each one pressed for: a top-up is at least MIN_TOPUP, and one made as an action that
// credit doesn't cover is pressed for (ShortCredit.svelte) is what it needs, or another amount, TOPUP_OTHER at first.
export const MIN_TOPUP = 4_000_000;
export const TOPUP_OTHER = 10_000_000;
/** Stripe's fee on a payment of `credit` µUSD, added on top: an estimate, as the actual fee is known only after the
 * charge. This account is in New Zealand and charges in USD, so most cards are international with a currency
 * conversion (about 3.5% + NZ$0.30, plus about 2%). Whole cents. */
export const cardFee = (credit: number) => Math.ceil((credit * 0.055 + 200_000) / 10_000) * 10_000;
/** µUSD rounded up to whole cents. */
export const upToCent = (micros: number) => Math.ceil(micros / 10_000) * 10_000;
