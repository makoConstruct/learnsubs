/** µUSD (convex/economy.ts) as dollars: to the cent, or to a hundredth of a cent below a cent. */
export const usd = (micros: number) => `${micros < 0 ? '−' : ''}$${(Math.abs(micros) / 1e6).toFixed(micros !== 0 && Math.abs(micros) < 10_000 ? 4 : 2)}`;
