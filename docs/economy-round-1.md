# Economy, round 1: accounts, credits and shared unlocks

Branch `feat/economy-base`. This is the first working base for the economic model we talked about: accounts, credit
balances, paid generation, and unlocks where buyers share the cost. Everything is a placeholder we can reshape freely:
this is pre-revenue, and balances and ledger rows may be wiped between rounds (see the top of `CLAUDE.md`).

It all sits behind an **"Economy on" switch in /console, off by default**. With it off, the site behaves exactly as it
does now. Deploying this changes nothing for visitors until someone ticks it.

## One thing to do: set the sign-in keys on prod

Sign-in (Convex Auth) needs a signing key pair and the site URL in the prod deployment's environment. From `web/`,
with the prod Convex credentials you normally use for `npx convex env set --prod`:

```sh
sh scripts/set-auth-env.sh
```

- It generates a fresh RS256 key pair and sets `JWT_PRIVATE_KEY`, `JWKS` and `SITE_URL`.
- The private key isn't printed or kept anywhere else.
- Run it once. Running it again replaces the keys and signs everyone out.
- It can run before or after the branch is merged. Without the keys, everything except signing in still works.

## How it works

- **Money** is USD in whole millionths of a dollar ("full granularity").
  - It comes in only through console grants for now (/console → Economy → Grant credit).
  - There's no Stripe yet. The account has a reserved `topUp` setting for the $1 → $10 auto top-up when Stripe arrives.
- **Accounts:** email and password, on /you, which also shows the balance, a statement and the learnsubs you made.
  There's no email verification or password reset yet.
- **Making a learnsub,** with the economy on:
  - It costs a quote, `cost × (1 + margin)`, charged when the job starts.
  - If the job fails, it's refunded.
  - /get shows the price before you start.
- **Unlocking** works the way you described.
  - The maker is buyer 1. Each later buyer pays an even share of the price, and every earlier buyer is refunded down to
    the same share.
  - Once the next share would be at or below the "free below" threshold, the learnsub becomes free for everyone.
  - Learnsubs made before this, or while the economy is off, are free.

  Example: a $2.00 learnsub with a $0.25 threshold.

  | Buyer | Pays | Each earlier buyer gets back |
  |---|---|---|
  | 2 | $1.00 | $1.00 |
  | 3 | $0.67 | $0.33 |
  | … | … | … |
  | 7 | $0.29 | $0.05 |

  After buyer 7 it's free, and all seven have paid about $0.29.
- **The knobs** are in /console: margin, the free-below threshold and a sign-up credit. The sign-up credit defaults to
  $0, because it's spent on real provider costs and anyone can sign up.

## Where to play

- **`web/convex/economy.ts`** holds the whole model.
  - `shares(price, n)` decides what each of n buyers ends up paying. Replace the even split with a tilt towards early
    funders (even into a surplus) and nothing else needs to change. The code refuses any version that would charge an
    earlier buyer again.
  - `quote()` holds the per-minute rates. They're stubs: about $0.54 for a 90-minute film, or $0.72 if it has to be
    transcribed. They should be calibrated against the real spend in /console.
- **Not built yet:** Stripe, the auto top-up, separate kinds of credit (paid, earned, promo), and a general rules
  engine for bonuses and referrals. The schema has room for each.

## Questions for you

1. Should people see the cost and the margin, or only the price? Both are stored for every job.
2. What shape should the early-funder tilt have, and should our profit ever come from it?
3. How is the free-below threshold set: a fixed amount (as now), a fraction of the price, or by hand per film? Do
   earlier buyers get anything when a learnsub is released?
4. When a learnsub is re-made on a newer pipeline, is the upgrade free to everyone who has it?
5. How big should the sign-up credit be, and do people have to make the first $5 purchase before their first
   generation?

## Trying it

1. Set the keys (above).
2. Create an account on /you.
3. Grant yourself credit in /console.
4. Turn the economy on.
5. Make a short learnsub. The charge, or the refund if it fails, appears on /you.
6. From a second account (another browser), unlock it and watch both balances move.
7. Turn the economy off again whenever you like: everything becomes free and open.
