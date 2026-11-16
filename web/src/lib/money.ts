/** µUSD (convex/economy.ts) as dollars: to the cent, or to a hundredth of a cent below a cent. */
export const usd = (micros: number) => `${micros < 0 ? '−' : ''}$${(Math.abs(micros) / 1e6).toFixed(micros !== 0 && Math.abs(micros) < 10_000 ? 4 : 2)}`;

// Card payments (convex/stripe.ts). Every top-up is at least MIN_TOPUP; an automatic one is AUTO_TOPUP or what the
// job needs, whichever is more. A month's limit (TOPUP_LIMIT unless the account sets another, or none) counts every card
// payment, fee included.
export const MIN_TOPUP = 4_000_000;
export const AUTO_TOPUP = 10_000_000;
export const TOPUP_LIMIT = 24_000_000;
/** Stripe's fee on a payment of `credit` µUSD, added on top: an estimate, as the actual fee is known only after the
 * charge. This account is in New Zealand and charges in USD, so most cards are international with a currency
 * conversion (about 3.5% + NZ$0.30, plus about 2%). Whole cents. */
export const cardFee = (credit: number) => Math.ceil((credit * 0.055 + 200_000) / 10_000) * 10_000;
/** µUSD rounded up to whole cents. */
export const upToCent = (micros: number) => Math.ceil(micros / 10_000) * 10_000;
