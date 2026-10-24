# Economy round 2: free pools, then generations paid at cost plus margin

Branch `feat/economy-base`. It replaces round 1 (`docs/economy-round-1.md`, commit `7cc77fa`), which nobody has used:
round 1 was never merged, so prod has no economic data to carry over. Everything here is pre-economic, best-effort
work (see the top of `CLAUDE.md`).

## The model

- **Pay once, then it's free for everyone.** A generation costs whoever starts it, at most once. The learnsub it
  makes is open to everyone, signed in or not. There are no unlocks, no cost sharing, no release threshold and no
  economy switch.
- **Free pools come first.** They're counted in generations, not dollars, and set in /console:
  - **Anonymous:** starts at 100. No login is needed, and it's used first, by anyone.
  - **Signed-in:** starts at 400. It needs a login and gives at most 5 per account (`freePerAccount`, also a console
    setting).
  - **When both are empty,** a generation is paid. It needs an account with enough credit.
- **A failed job costs nothing.** A free job gives its slot back to its pool. A paid job isn't charged, and we absorb
  that provider spend.
- **The price:**
  - Before starting, the user sees an estimated range with the margin included.
  - When the job finishes, they're debited its actual provider cost × (1 + margin), capped at the top of that range.
  - So the top of the range is a promise to the user. An overrun is ours to absorb, and it tells us to fix the
    estimate.
- **Credit comes in only through console grants.** Stripe is deferred.
- **Money is in integer µUSD** ($1 = 1,000,000).

## What round 1 loses

- **Tables and fields:** the `unlocks` table, `entries.price`, `entries.released` and `users.topUp`.
- **Settings:** `settings.economy`, `releaseBelow` and `signupGrant`. The pools replace the signup grant.
- **Code:** `shares`, `unlock`, `access`, `canRead` and `priceEntry`, the `canRead` gate on `entries.timingsUrl`, the
  signup-grant callback in `convex/auth.ts`, and round 1's quote stub.
- **UI:** the unlock offer on /get and the unlock notice on /watch.
- **Docs:** `docs/economy-round-1.md` (its trial steps move into the doc this round ends with).

What stays from round 1:
- Convex Auth with email and password, with no verification or reset yet.
- `src/lib/auth.svelte.ts`, `scripts/set-auth-env.sh` and `auth.addHttpRoutes`.
- `post()` and the ledger, made thinner (below).
- Console grants by email.

## Data

```ts
users:  ...authTables' users, + balance: v.optional(v.number())            // µUSD, sum of ledger deltas; missing is 0
ledger: { userId, delta, kind: 'grant' | 'job', key, jobId?: Id<'jobs'> }  // index by_key (unique use), by_user
jobs:   + userId?    // who started it, when signed in (set at start)
        + free?: 'anon' | 'account'   // the pool that paid for it; absent: paid
        + q?: { minutes, transcriber?, srcChars, trChars, aids, translations }   // what it was estimated on
        + estimate?: { low, high }    // µUSD shown to the user, margin included
        + margin?    // on paid jobs
        + costs?     // µUSD by spend kind ({ transcribe, gloss, align, readings, influence }), summed at finish
        + cost?      // µUSD, their total
        + charged?   // µUSD debited
        index by_user
settings: + freeAnon (100), freeAccount (400), freePerAccount (5), margin (0)
          + estimator?: { rates: Record<string, number>, low, high, n, fittedAt }   // the latest fit; missing: defaults
```

The ledger keys are `job:<jobId>` for job debits and `grant:<uuid>` for grants. `post()` is round 1's: a key is
posted at most once, and the balance is patched in the same transaction.

## Flows

### `jobs.create`

- It takes two new arguments: `srcChars` and `trChars`. Each is the character count (code points) of the raw
  subtitle file the browser is about to upload for that side, or 0 if none is supplied.
- No login is required.

### `jobs.start`

This runs after the existing locks and checks. The job's estimate is computed first and recorded whichever pool pays
(`q`, `estimate`).

1. **If `freeAnon > 0`:** decrement it, and set `free: 'anon'`.
2. **Otherwise the caller must be signed in.** If not, refuse with "Sign in to make a learnsub".
3. **If `freeAccount > 0`:** check how many of the caller's jobs have `free: 'account'` and status other than
   `failed`. If that's fewer than `freePerAccount`, decrement `freeAccount` and set `free: 'account'`.
4. **Otherwise the job is paid.** The caller's balance must be at least
   `estimate.high + Σ estimate.high of their other queued or running paid jobs` (from `jobs.by_user`). If it isn't,
   refuse with "Not enough credit". If it is, record `margin`.
5. **Whenever a caller is signed in,** set `userId`.

### `finish()` (every job's single exit)

1. **Record the actual cost:** sum the job's `spend` rows by kind into `costs` (µUSD, rounded), and their total into
   `cost`. Every regression row is then a single job document.
2. **If the job failed:** give a `free` job's slot back (increment its pool).
3. **If the job is done and paid:** `charged = min(round(cost × (1 + margin)), estimate.high)`. Post it once as
   `{ kind: 'job', key: 'job:<id>', delta: -charged, jobId }`.
   - The balance may dip below 0 only if concurrent spending beat the check at `start`. That's accepted.

Jobs that add a translation (`addTranslation`) are generations like any other: pooled, estimated and charged the same
way.

**Known soft spot:** spend reported after `finish()` isn't counted. The implementation plan checks whether the
pipeline can report spend after its final event. If it can, that spend is accepted as lost.

## The estimate

### Variables known at `start`

| Variable | Source |
|---|---|
| `minutes` | already claimed at create; the pipeline fails the job if the audio runs longer than `minutes × 1.1 + 2` |
| `transcriber` | only when no source subtitles are supplied. It comes from `lang`, through a mirror in `src/lib/languages.ts` of the pipeline's `Lang.transcriber` (`elevenlabs/scribe-v2` for `fa`, `microsoft/mai-transcribe-2` otherwise) |
| `srcChars` | claimed at create. When transcribing, it's `minutes × cpm`, where cpm is the median characters per minute over jobs with supplied source subtitles (stored with the fit; default in code) |
| `trChars` | claimed at create |
| `aids` | whether `lang`'s pipeline module calls the reading-aids LLM (ar, fa, he, hi, ru, uk, ur): mirrored in `languages.ts` |
| `translations` | (supplied translation subtitles ? 1 : 0) + (gloss ? 1 : 0) |

**Character claims are checked** the same way minutes are. The pipeline counts the code points of each raw subtitle
file it downloads. It fails the job before any paid stage if a count exceeds `claim × 1.1 + 200`. A failed job costs
nothing, so claiming low gets you nothing.

### The per-kind model

Each spend kind is predicted from its own drivers, through the origin, and the predictions are summed:

| Kind | Prediction |
|---|---|
| `transcribe` | `rate[transcribe:<transcriber>] × minutes` (0 when not transcribing) |
| `gloss` | `rate[gloss] × srcChars` |
| `align` | `rate[align] × minutes × (source subtitles supplied ? 1 : 0)`: the MMS GPU time |
| `readings` | `rate[readings] × srcChars × aids`: the reading-aids LLM |
| `influence` | `rate[influence] × srcChars × translations` |

Every kind has one variable, so every rate has a closed form.

The prediction is `pred = Σ kinds`. The range shown, checked against the balance and used to cap the debit, is:

- **low** = `pred × ratio[p10] × (1 + margin)`
- **high** = `pred × ratio[p95] × 1.2 × (1 + margin)`

Here ratio is actual ÷ predicted over the jobs in the fit.

### The periodic fit

- **When:** a daily cron, `estimator.fit`. A console button runs it on demand too.
- **Training set:** the last 200 done jobs that have a `q` and `costs`, free and paid alike.
- **Rates, for each kind:** least squares through the origin, `β = Σxy / Σx²`, where y is the job's `costs[kind]`.
  The rate is non-negative whenever costs and variables are.
- **Range ratios:** the quantiles of actual ÷ pred (in-sample) over the training set.
- **Characters per minute:** the median over the training set's jobs with supplied source subtitles.
- **Too little data:** with fewer than 20 jobs, the fit is skipped, and the rates fall back to the defaults written in
  code:
  - The rates come from a one-off offline analysis of a prod export (`npx convex export --prod`, run by the user):
    - each old job's spend is summed by kind;
    - its variables are inferred as well as the record allows: `minutes`; `generated` and `trLanguage` for
      transcription and translations; the entry's `words` as the stand-in for characters.
  - That analysis only sets the defaults in code. Old jobs never enter the cron's fit, and nothing is backfilled.
  - Until the export has been analysed, the rates are round 1's stub (6,000 µUSD a minute, plus 2,000 when
    transcribing), spread across the kinds.
  - The ratios: p10 = 0.7 and p95 = 1.3. The range's high is still × 1.2 on top of that.
  - cpm = 600.
- **Stored on `settings.estimator`:**
  - the rates, the ratios and cpm;
  - n;
  - R² per kind, for display;
  - `fittedAt`.

The CPU container `run_job` runs in reports no spend and isn't modelled. The margin covers it.

## UI

New user-facing strings stay few, because each is translated by hand into every catalogue (`CLAUDE.md`). There are
about 20–25 messages in all.

### /get

One offer line by the Start button, from a query `economy.offer({ lang, minutes, srcChars, trChars, translations })`.
It shows one of:
- "Free: N community generations left"
- "Free with an account: N of 5 left. Sign in"
- "Estimated $a–$b · balance $c"
- "Not enough credit (needs up to $b)"
- "Sign in to make a learnsub"

### /you

Sign in, sign up and sign out (as in round 1), then:
- the balance;
- the statement: the ledger, where job lines show the film's title;
- the history: the caller's jobs, with status, estimate and charge.

### Server errors

New `error.*` codes, through `src/lib/errors.ts`:
- not enough credit;
- sign in to make a learnsub;
- subtitles longer than claimed (from the pipeline's job error).

### /console (English, not translated)

- **Pools:** anonymous left, signed-in left, per-account limit.
- **Margin.**
- **Grant credit by email.**
- **Estimator panel:**
  - the rates, n, R² per kind, the ratios and `fittedAt`;
  - a "Refit now" button;
  - the last 50 jobs with predicted against actual cost and the ratio, marking any above the top of their range;
  - **"Download CSV":** one row per job with a `q`, for fitting by hand. The columns are:
    - the variables in `q`;
    - the measured counts already in `jobs.stages` (transcribed minutes, aligned words, influence word pairs);
    - `costs` by kind and `cost`;
    - the prediction, `estimate` and `charged`.

    The CSV is built in the browser from one console-key query, so it needs no new endpoint.

### Unchanged

/watch and the header are unchanged. The only route to /you is its existing link.

## Pipeline changes

- **Character-claim check:** the job takes `srcChars` and `trChars`. A check next to the duration check fails the job
  when a count runs over (above).
- **Split `readings` out of `align`.** Today, `serve.py:393-397` reports the wall-clock time of the whole of
  `align_section` × `T4_USD_PER_S` as `align`. That time includes cold start and the reading-aids LLM calls made inside
  it (`align.py:198`), and those calls' own `usage.cost` is reported under `align` as well. So the LLM wait is counted
  twice, and the two costs can't be told apart. The fix:
  - The reading-aids LLM spend is reported under its own kind, `readings`.
  - The GPU spend is timed only around the remote MMS calls, so `align` is GPU time alone.
  - It needs no other new spend reporting.

## Testing

**Convex unit tests (`convex-test`, replacing `economy.spec.ts`):**
- The pools are used in order: anonymous, then signed-in, then paid.
- An account gets at most `freePerAccount` signed-in slots, and failed jobs don't count towards it.
- A failed free job gives back its slot.
- A paid start is refused when the balance doesn't cover its high plus the user's other running jobs' highs.
- A done paid job is debited `min(cost × (1 + margin), high)`, once, even if `finish` runs twice. A failed paid job
  is debited nothing.
- Starting while signed out is refused once the anonymous pool is empty.
- Grants still come from the console only.

**Estimator tests:**
- On synthetic jobs built from known rates, the fit recovers them.
- `finish` sums `spend` rows into `costs` by kind.
- The quantile ratios are correct.
- With fewer than 20 jobs, the defaults are used.

**Pipeline tests (`./deploy --test`):**
- The character-claim check fails an over-claim and passes an honest claim.
- With alignment stubbed, `readings` and `align` are reported as separate kinds, and the GPU timing excludes the
  readings calls.

**i18n:** `node --import tsx scripts/check-catalogue.ts <code>` reports 0 problems for every language.

## Rebuild and merge route

1. On `feat/economy-base`, merge `origin/main`, which brings in the 40 i18n commits. Resolve the conflicts towards
   main: round 1's UI in /get, /watch and /you is about to be rewritten anyway.
2. Rebuild the economy on that base, removing round 1's unlock code instead of adapting it. Write the new UI strings
   as `messages/en/*.json` keys from the start.
3. Translate the new messages into every catalogue by hand, keeping `messages/sources/<code>.json` in step, with the
   catalogue check at 0 problems.
4. Replace `docs/economy-round-1.md` with a short `docs/economy-round-2.md`: what it does, the knobs, the trial steps,
   and the `set-auth-env.sh` step.
5. Hand over to the user to merge into `main` and push. The prod steps:
   - run `sh scripts/set-auth-env.sh` once;
   - the pools default to 100/400/5, so generation stays free until they're used up.
