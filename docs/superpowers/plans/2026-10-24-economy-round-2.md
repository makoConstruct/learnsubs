# Economy Round 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace round 1's shared-cost unlocks with:
- free generation pools, then paid generations charged at actual provider cost × (1 + margin), capped at a promised
  range;
- a per-kind cost estimator, refitted daily from every job's own record.

**Architecture:**
- `convex/estimator.ts` is pure: the variables, prediction, range and fit.
- `convex/economy.ts` holds the money side:
  - admission (pools, balance), settlement at `finish()`;
  - the ledger, grants, and the /get and /you queries.
- `jobs.ts` calls into both at `create`, `start`, `addTranslation`, `finish` and late `report`.
- The pipeline:
  - checks claimed subtitle sizes;
  - reports reading aids as their own spend kind, separate from GPU alignment time.

**Tech Stack:**
- Convex with convex-test and vitest.
- Convex Auth (`@convex-dev/auth`, Password).
- SvelteKit 5 (runes) with the site's i18n catalogues.
- Python 3 pipeline on Modal, tested with `unittest` through `./deploy --test`.

**Spec:** `docs/superpowers/specs/2026-10-24-economy-round-2-design.md`. Read it first; this plan argues from it.

## Global Constraints

- Pre-economic, best effort (`CLAUDE.md`):
  - no backfills, reconciliation, audit trails or receipt tables;
  - idempotency through deterministic ledger keys only.
- Money is integer µUSD ($1 = 1,000,000) everywhere it's stored. Rates may be fractional µUSD per unit.
  - A stored `low` is floored, and a stored `high` is ceiled.
- Pool defaults: `freeAnon` 100, `freeAccount` 400, `freePerAccount` 5, `margin` 0.
- Range:
  - `low = pred × p10 × (1 + margin)`
  - `high = pred × p95 × 1.2 × (1 + margin)`
  - Both the balance check at `start` and the debit cap use `high`.
- Debit: `charged = min(round(cost × (1 + margin)), estimate.high)`. It's posted once, with key `job:<jobId>`, and
  may take the balance below 0.
- Fit:
  - the last 200 done jobs with `q` and `costs`;
  - skipped (`settings.estimator` left as it is) when there are fewer than 20 such jobs;
  - daily cron, plus a console button.
- Defaults when there's no fit:

  | Rate | µUSD per unit |
  |---|---|
  | `transcribe:microsoft/mai-transcribe-2` | 2,000 per minute |
  | `transcribe:elevenlabs/scribe-v2` | 2,000 per minute |
  | `align` | 1,000 per minute, MMS jobs only |
  | `gloss` | 3 per source character |
  | `readings` | 1 per source character, aids languages only |
  | `influence` | 2 per source character per translation |

  Plus p10 = 0.7, p95 = 1.3 and cpm = 600. These are round 1's stub spread across the kinds, until the offline
  export analysis replaces them.
- Character claims:
  - The browser counts code points of the raw subtitle text it uploads (`[...text].length`).
  - The pipeline fails the job when its own count is more than `claim × 1.1 + 200`.
- Translations:
  - Every new or changed user-facing English message goes in `web/src/lib/i18n/messages/en/*.json`.
  - Each one is hand-translated into every catalogue `web/scripts/check-catalogue.ts` lists, with
    `messages/sources/<code>.json` kept equal to the English it was written from.
  - `cd web && node --import tsx scripts/check-catalogue.ts` must report 0 problems.
  - No machine-translation services or other models.
  - /console stays English and untranslated.
- Never push to `main` and never run `./deploy` (except `./deploy --test` and `./deploy --status`). Commits stay on
  `feat/economy-base`.
- Match the surrounding code:
  - tabs, single quotes and dense one-line guards in TS;
  - the comment density of `jobs.ts`;
  - `userError(code, params)` for user-facing errors.

## Review Focus

1. **A job that fails after its paid stages started** (e.g. stuck-job sweep, refused `done`). The user expects no
   debit, and the free slot returned → tests in Task 4.
2. **The same `done` batch retried, or `finish` reached twice.** One debit only → test in Task 4.
3. **Two paid starts in quick succession by one user,** whose balance covers only one `high`. The second is refused
   with "not enough credit" → test in Task 3.
4. **A signed-out visitor once the anonymous pool hits 0.**
   - /get shows "sign in", not a price.
   - `start` refuses with `make.signIn`, not a generic error.
   - → tests in Task 3 and Task 7.
5. **Subtitle text with astral characters or a BOM** (emoji, CJK extension B). The browser's and the pipeline's
   counts agree within the slack → test in Task 6.

---

### Task 1: Merge `origin/main` and strip round 1 to its surviving core

**Files:**
- Merge: everything from `origin/main` (40 commits, the i18n work).
- Modify:
  - `web/convex/economy.ts`
  - `web/convex/economy.spec.ts`
  - `web/convex/schema.ts`
  - `web/convex/jobs.ts`
  - `web/convex/entries.ts`
  - `web/convex/settings.ts`
  - `web/convex/auth.ts`
  - `web/convex/jobs-lifecycle.spec.ts`
  - `web/src/routes/+layout.svelte`
- Delete: `docs/economy-round-1.md`

**Interfaces:**
- Produces, in `economy.ts`:
  - `post(ctx, line: { userId: Id<'users'>; delta: number; kind: 'grant' | 'job'; key: string; jobId?: Id<'jobs'> }, opts?: { allowNegative?: boolean }): Promise<boolean>`
  - `me` (query) → `{ email, balance } | null`
  - `statement` (query) → ledger lines `{ _id, _creationTime, delta, kind, jobId? }`
  - `grant` (mutation, console key)
- Produces, in `schema.ts`:
  - `users` with `balance?`;
  - `ledger` `{ userId, delta, kind, key, jobId? }`, indexed `by_key` and `by_user`.

- [ ] **Step 1: Merge.**
  - Run `git fetch origin main && git merge origin/main` on `feat/economy-base`.
  - For conflicts in these files, take main's side (`git checkout --theirs <path>`):
    - `web/src/routes/get/+page.svelte`
    - `web/src/routes/watch/+page.svelte`
    - `web/src/routes/you/+page.svelte`
    - `CLAUDE.md`
  - For `+layout.svelte`, take main's side and re-add `setupAuth(accountAuth(PUBLIC_CONVEX_URL))` and its import.
  - For `package.json`, keep both sides' dependencies, then run `cd web && npm install` to regenerate
    `package-lock.json`.
  - For `jobs.ts` and `schema.ts`, take main's side. Step 2 re-adds what survives.
- [ ] **Step 2: Strip round 1.**
  - Remove:
    - `unlocks`, `entries.price` and `entries.released`;
    - `users.topUp`;
    - the `jobs.cost` and `jobs.price` of round 1;
    - `settings.economy`, `releaseBelow` and `signupGrant`;
    - `knobs`;
    - `shares`, `canRead`, `unlock`, `access`, `priceEntry`, `quote`, `priceOf`, `quoteFor` and `history`;
    - the `canRead` import and gate in `entries.timingsUrl`;
    - the signup-grant callback in `auth.ts` (keep the `Password` provider);
    - every economy hook in `jobs.ts`;
    - the round-1 tests in `jobs-lifecycle.spec.ts`.
  - Keep:
    - `authTables`, `users` (+ `balance`) and `ledger`;
    - `auth.addHttpRoutes`;
    - `src/lib/auth.svelte.ts`, `src/lib/money.ts` and `scripts/set-auth-env.sh`.
  - Add the `allowNegative` option to `post`, and the `jobId` field to `ledger` (replacing `ref`).
- [ ] **Step 3: Trim `economy.spec.ts`** to the ledger and grant tests:
  - `'posts a key once and refuses to overdraw'`, plus a case that `allowNegative: true` lets the balance go to −1;
  - `'grants from the console only, by email'`, with kind `'grant'`.
- [ ] **Step 4: Verify.** In `web/`, run `npm test && npm run check`. Expected: all pass, and `svelte-check` reports
  0 errors.
- [ ] **Step 5: Commit** "Merge main into economy-base, and strip round 1 to accounts and the ledger".

### Task 2: Language facts for the estimate

**Files:**
- Modify:
  - `learnsubs/langs/languages.json`
  - `web/src/lib/languages.ts`
  - `tests/test_languages.py`
- Test: `web/src/lib/languages.spec.ts` (create it if it's absent).

**Interfaces:**
- Produces, in `languages.ts`:
  - `transcriberOf(lang: string): string`
  - `hasLlmAids(lang: string): boolean`

  Read them from `languages.json`'s `spoken` entries, through two new top-level maps:
  - `"transcribers": {"fa": "elevenlabs/scribe-v2"}`, where any other language gets `"microsoft/mai-transcribe-2"`;
  - `"llmAids": ["ar","fa","he","hi","ru","uk","ur"]`.

  This is the registry both sides already read, used instead of a TS-only mirror.

- [ ] **Step 1: Write the failing Python test** `test_registry_matches_the_language_modules` in
  `tests/test_languages.py`. For every code in `registry["spoken"]`:
  - `langs.get(code).transcriber == registry["transcribers"].get(code, langs.MAI)`;
  - `bool(langs.get(code).aids) == (code in registry["llmAids"])`.
- [ ] **Step 2: Write the failing TS test.**
  - `transcriberOf('fa') === 'elevenlabs/scribe-v2'` and `transcriberOf('ja') === 'microsoft/mai-transcribe-2'`;
  - `hasLlmAids('ru') === true` and `hasLlmAids('ja') === false`.
- [ ] **Step 3: Add the two maps to `languages.json`, and the two functions to `languages.ts`.**
- [ ] **Step 4: Verify.**
  - Run `./deploy --test`. Expected: pass.
  - Run `cd web && npx vitest run src/lib/languages.spec.ts`. Expected: pass.
- [ ] **Step 5: Commit** "Languages: which transcriber and whether an LLM writes reading aids, for cost estimates".

### Task 3: The estimator (pure)

**Files:**
- Create: `web/convex/estimator.ts`
- Test: `web/convex/estimator.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export type Kind = 'transcribe' | 'gloss' | 'align' | 'readings' | 'influence';
  export const KINDS: readonly Kind[];
  // What a job is estimated on. srcGuessed: srcChars is minutes × cpm (transcription, additions), not a count.
  export type Q = { minutes: number; transcriber?: string; srcChars: number; srcGuessed: boolean; trChars: number;
                    mms: boolean; aids: boolean; translations: number };
  export type Estimator = { rates: Record<string, number>; low: number; high: number; cpm: number; n: number;
                            r2: Partial<Record<Kind, number>>; fittedAt: number };
  export const DEFAULT_ESTIMATOR: Estimator;            // the Global Constraints defaults, n 0, fittedAt 0
  export function variable(q: Q, kind: Kind): number;   // the x of each kind (spec "The per-kind model")
  export function rateKey(q: Q, kind: Kind): string;    // 'transcribe:<transcriber>' or the kind
  export function predict(q: Q, e: Estimator): Record<Kind, number>;  // µUSD, fractional
  export function range(q: Q, e: Estimator, margin: number): { low: number; high: number };  // floored / ceiled µUSD
  export type Row = { q: Q; costs: Partial<Record<Kind, number>> };
  export function fit(rows: Row[], now: number, base?: Estimator): Estimator | null;  // null when rows.length < 20
  ```
- `variable`:
  - `transcribe`: `q.transcriber ? q.minutes : 0`
  - `gloss`: `q.srcChars`
  - `align`: `q.mms ? q.minutes : 0`
  - `readings`: `q.aids ? q.srcChars : 0`
  - `influence`: `q.srcChars × q.translations`
- `predict`: `rate[rateKey] × variable`. A transcriber with no rate uses the highest `transcribe:*` rate.
- `fit`:
  - **Rates:** for each rate key, `β = Σxy / Σx²` over the rows where x > 0. If Σx² = 0, the key keeps `base`'s rate.
  - **Ratios:** with the new rates, compute actual ÷ predicted over the rows where pred > 0. `low` is the nearest-rank
    10th percentile and `high` the nearest-rank 95th.
  - **cpm:** the median of `srcChars / minutes` over the rows that have `!srcGuessed && srcChars > 0`.
  - **r2 per kind:** `1 − SSres / SStot`.
  - `base` defaults to `DEFAULT_ESTIMATOR`.

- [ ] **Step 1: Write the failing tests:**
  - `'predicts each kind from its own variable'`: a supplied-subs job, `{minutes: 90, srcChars: 54000, mms: true, aids: false, translations: 2}`, with the defaults gives:
    - `{transcribe: 0, align: 90000, gloss: 162000, readings: 0, influence: 216000}`.
  - `'an unknown transcriber costs as the dearest known one'`.
  - `'the range is p10 to p95 × 1.2, margin included, in whole µUSD'`: with pred 468000, margin 0.5 and the defaults:
    - `low === Math.floor(468000 * 0.7 * 1.5)`;
    - `high === Math.ceil(468000 * 1.3 * 1.2 * 1.5)`.
  - `'fit recovers the rates that made the costs'`: build 30 rows from known rates (vary minutes, srcChars, mms, aids,
    translations and transcriber), with costs = predict exactly. Expect:
    - every fitted rate within 1e-9 relative of the known one;
    - `low` and `high` both 1;
    - r2 ≈ 1.
  - `'fit returns null below 20 jobs'`.
  - `'a rate with no data keeps the base rate'`: no transcribed rows → the transcribe rates equal `base`'s.
  - `'cpm is the median over counted source subtitles only'`.
- [ ] **Step 2: Run it.** `cd web && npx vitest run convex/estimator.spec.ts` → FAIL, because there's no module.
- [ ] **Step 3: Implement `estimator.ts`** to the interfaces above. There's no Convex import; it's pure.
- [ ] **Step 4: Run it.** Same command → PASS.
- [ ] **Step 5: Commit** "Estimator: per-kind cost prediction, range and fit".

### Task 4: Admission and settlement

**Files:**
- Modify:
  - `web/convex/schema.ts`
  - `web/convex/settings.ts`
  - `web/convex/economy.ts`
  - `web/convex/jobs.ts`
  - `web/convex/errors.ts`, if a helper is needed
- Test: `web/convex/economy.spec.ts`

**Interfaces:**
- Consumes:
  - Task 3: `Q`, `range`, `DEFAULT_ESTIMATOR`, `Kind`, `KINDS`;
  - Task 2: `transcriberOf`, `hasLlmAids`;
  - Task 1: `post`.
- Schema additions:
  - `jobs`, as in the spec's Data section: `userId?`, `free?`, `q?` (a `v.object` matching `Q`),
    `estimate?: {low, high}`, `margin?`, `costs?` (an optional number per kind), `cost?`, `charged?` and `srcChars?`,
    `trChars?` (the claims, which `dispatch` sends);
  - the index `by_user: ['userId']`;
  - `settings`: `freeAnon?`, `freeAccount?`, `freePerAccount?`, `margin?` and `estimator?` (a `v.object` matching
    `Estimator`, `rates` as `v.record(v.string(), v.number())`).
- Produces, in `settings.ts`:
  `economyKnobs(s) → { freeAnon: s.freeAnon ?? 100, freeAccount: s.freeAccount ?? 400, freePerAccount: s.freePerAccount ?? 5, margin: s.margin ?? 0, estimator: s.estimator ?? DEFAULT_ESTIMATOR }`.
- Produces, in `economy.ts`:
  - `jobQ(a: { lang: string; minutes: number; srcChars?: number; trChars?: number; hasSrcSubs: boolean; hasTrSubs: boolean; addition: boolean }, cpm: number): Q`:
    - `transcriber` is `transcriberOf(lang)` only when `!hasSrcSubs && !addition`;
    - when there's no counted source text, `srcChars = Math.round(minutes × cpm)` and `srcGuessed` is true;
    - `mms` is `hasSrcSubs && !addition`;
    - `aids` is `hasLlmAids(lang) && !addition`;
    - `translations` is `(hasTrSubs ? 1 : 0) + 1` (the gloss), or 1 for an addition.
  - `decide(ctx: QueryCtx, userId: Id<'users'> | null, high: number): Promise<{ free: 'anon' } | { free: 'account'; left: number } | { paid: true; balance: number } | { refuse: 'signIn' } | { refuse: 'credit'; balance: number }>`:
    - this is the spec's `start` steps 1–4, without writing anything;
    - "left" is `freePerAccount − used`;
    - the credit test is `balance ≥ high + Σ high of the user's queued or running jobs with margin !== undefined`.
  - `admit(ctx: MutationCtx, job: Doc<'jobs'>, q: Q): Promise<Partial<Doc<'jobs'>>>`:
    - computes `estimate = range(q, estimator, margin)` and calls `decide`;
    - throws `userError('make.signIn')`, or `userError('make.noCredit', { amount: usd(high) })`;
    - otherwise decrements the pool it uses;
    - returns the patch: `{ q, estimate, userId?, free? | margin }`.
  - `settle(ctx: MutationCtx, job: Doc<'jobs'>, status: 'done' | 'failed'): Promise<Partial<Doc<'jobs'>>>`:
    - sums `spend` by kind into `costs` and `cost`;
    - on `failed`, gives back a free slot;
    - on `done` with `margin !== undefined && userId`, posts the debit with `allowNegative`;
    - returns `{ costs, cost, charged? }`.
  - `costsOf(ctx, jobId): Promise<{ costs, cost }>`: the summing part, which the late-spend path uses too.
- Hooks in `jobs.ts`:
  - `create` takes optional `srcChars` and `trChars` (whole numbers ≥ 0, else `userError('make.reloadFile')`), and
    stores them.
  - `start` calls `admit` after the locks, then patches its result along with the existing patch.
    `addTranslation` does the same, after its locks, with `jobQ({ ..., addition: true })`.
  - `finish` patches `await settle(ctx, job, end.status)` before anything else.
  - `report`'s `ended` branch: when `spent`, it also patches `costsOf` (which never changes `charged`).
  - `dispatch` sends `srcChars` and `trChars` when set.

- [ ] **Step 1: Write the failing tests** in `economy.spec.ts`. Each drives `create` → `uploadUrl` → `start`, through
  the existing lifecycle helpers in `jobs-lifecycle.spec.ts` (copy or export them), and then `report` with
  `spend` and `done`/`failed` events.
  - `'the anonymous pool is used first, by anyone, without signing in'`: `freeAnon` 1 → the first start is
    `free: 'anon'` and `freeAnon` is 0.
  - `'once it is empty, starting needs an account'`: with `freeAnon` 0 and signed out, it rejects with
    `{ code: 'make.signIn' }`.
  - `'an account gets at most freePerAccount signed-in generations, and failed ones do not count'`: with
    `freePerAccount` 2, after 2 done jobs the third is paid. After one of the two fails instead, the third is free.
  - `'a failed free job gives its slot back'`, for both pools.
  - `'a paid start needs credit for its high plus the highs of the user's other running paid jobs'`: balance =
    exactly one `high`, so the first start passes and the second rejects with `{ code: 'make.noCredit' }`.
  - `'a done paid job is debited cost × (1 + margin), capped at its high, once'`: a 90-minute job, so its high is far
    above 150000. Spend $0.10 at margin 0.5 → debit 150000. Then report the same `done` batch again (same run and seq), and run `finish` via `failStuck` → still one
    ledger line.
  - Spend above the high → the debit equals `estimate.high`.
  - `'a failed paid job is debited nothing'`: spend reported, then `failed` → balance unchanged, and `cost` recorded.
  - `'finish records costs by kind for every job, free ones too'`.
  - `'spend after the end updates costs but not the charge'`.
  - `'an added translation is admitted like any other job'`: `addTranslation` with `freeAnon` 0, signed out → `make.signIn`.
  - `'jobQ guesses source characters from minutes when there are none'`: `{minutes: 10, hasSrcSubs: false}` at cpm
    600 → `srcChars` 6000, `srcGuessed` true, `transcriber` set.
- [ ] **Step 2: Run them.** `cd web && npx vitest run convex/economy.spec.ts` → FAIL.
- [ ] **Step 3: Implement** the schema, `economyKnobs`, `jobQ`, `decide`, `admit`, `settle` and `costsOf`, and the
  `jobs.ts` hooks.
- [ ] **Step 4: Verify.** `cd web && npm test && npm run check` → all pass, including `jobs-lifecycle.spec.ts`
  unchanged.
- [ ] **Step 5: Commit** "Economy: free pools, then generations charged at cost plus margin, capped at the estimate".

### Task 5: The daily fit and the console's data

**Files:**
- Modify: `web/convex/economy.ts`, `web/convex/crons.ts`, `web/convex/settings.ts`
- Test: `web/convex/economy.spec.ts`

**Interfaces:**
- Consumes: Task 3's `fit` and `Row`; Task 4's schema.
- Produces:
  - `refit` (internalMutation): reads `jobs.by_status` `'done'` newest first, takes 400, keeps the rows with `q` and
    `costs`, and uses the first 200 → `fit(rows, Date.now(), current)`. If the result isn't null, it patches
    `settings.estimator`.
  - `refitNow` (mutation, console key) calls the same function.
  - The cron `crons.daily('refit the cost estimator', { hourUTC: 4, minuteUTC: 13 }, internal.economy.refit)`.
  - `consoleEconomy` (query, console key) → `{ pools: {freeAnon, freeAccount, freePerAccount}, margin, estimator, jobs: Array<{ id, at, title, status, q, costs, cost, pred, estimate, charged, free, measured: { transcribed, words, pairs } }> }`:
    - `jobs` is the last 200 jobs with a `q`;
    - `measured` comes from `stages` totals: transcribe, align and influence;
    - `pred` is `Σ predict(q, estimator)`.
  - `settings.set` accepts `freeAnon`, `freeAccount`, `freePerAccount` (whole numbers ≥ 0) and `margin` (finite,
    ≥ 0).

- [ ] **Step 1: Write the failing tests:**
  - `'refit stores a fit once 20 done jobs have costs, and leaves the estimator alone before'`;
  - `'refitNow needs the console key'`;
  - `'consoleEconomy lists jobs with their prediction and measured counts'`;
  - `'settings.set refuses negative or fractional pool sizes'`.
- [ ] **Step 2: Run them** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** `cd web && npm test` → PASS.
- [ ] **Step 5: Commit** "Estimator: refit daily from jobs' recorded costs; console data for pools and fit".

### Task 6: Pipeline — character claims, and readings split from align

**Files:**
- Modify: `learnsubs/serve.py`, `learnsubs/align.py`
- Test: `tests/test_pipeline.py`

**Interfaces:**
- Consumes: the job dict's `srcChars` and `trChars` (from Task 4's `dispatch`), which are optional.
- Produces:
  - Spend kind `readings`, for both `align_section`'s and `asr_section`'s `spend`.
  - Kind `align` = `aligner.gpu_seconds × T4_USD_PER_S`. `Aligner.gpu_seconds` is a float that adds up the wall-clock
    seconds of each remote `mms.logprobs` call in `Aligner.emissions` (0 when `remote=False`).
  - `char_count(path: Path) -> int` in `serve.py`: `len(path.read_text(encoding="utf-8-sig"))`. That's code points
    with any BOM dropped, as the browser counts them.
  - `check_chars(name: str, path: Path, claimed) -> None` in `serve.py`. It raises
    `ValueError(f"the {name} subtitles are {n} characters long, more than the {claimed} the job was started for")`
    when `n = char_count(path)` exceeds `claimed × 1.1 + 200`.
    - Call it right after fetching `src.subs` and `tr.subs`, and before converting them.
    - A non-integer or negative claim raises "the job's srcChars is not a count", like the minutes check.
  - This message stays an untranslated job error, like the duration one. It's shown as the job's error text, not
    through `error.*` codes. (This differs from the spec, which listed it as a code. Job errors from the pipeline are
    raw text throughout.)

- [ ] **Step 1: Write the failing tests** in `tests/test_pipeline.py`, using `produce(...)` and its stubs:
  - `test_subtitles_much_longer_than_claimed_fail_before_any_paid_work`: `srcChars=10` against the fixture's source
    SRT → `ValueError` matching "characters long", with nothing in `self.spent`.
  - `test_honest_character_claims_pass`: the claim equals `len(SRT.format("Bonjour"))`, and is also 5% under it.
  - `test_counts_agree_with_the_browser_on_astral_characters_and_a_bom`: write `"\ufeff" + "\U00020000\U0001F600" * 50`
    (a BOM, then a CJK Extension B character and an emoji, 50 times) to a file. `char_count` of it is exactly 100, which
    is what `[...text].length` gives once `File.text()` has dropped the BOM.
  - `test_reading_aids_and_gpu_time_are_separate_kinds`:
    - make the `align` stub call `spend(0.004)`;
    - set the stub aligner's `gpu_seconds = 3600`;
    - `self.spent` holds `("readings", 0.004, False)` and `("align", 0.59, False)`.
- [ ] **Step 2: Run them.** `./deploy --test` → the new tests FAIL.
- [ ] **Step 3: Implement** `check_chars`, `Aligner.gpu_seconds`, and the `serve.py` changes at the current
  `align_section` / `asr_section` call sites (around `serve.py:390-400`).
- [ ] **Step 4: Verify.** `./deploy --test` → all pass.
- [ ] **Step 5: Commit** "Pipeline: check claimed subtitle sizes; report reading aids apart from GPU alignment time".

### Task 7: /get and /you, in English first

**Files:**
- Modify:
  - `web/src/routes/get/+page.svelte`
  - `web/src/routes/you/+page.svelte`
  - `web/src/lib/i18n/messages/en/make.json`
  - `web/src/lib/i18n/messages/en/site.json`
  - `web/convex/economy.ts`
- Test:
  - `web/convex/economy.spec.ts` (the `offer` and `history` queries);
  - `web/e2e/` (an existing /get spec, if one exercises Start: make sure it still passes signed out with pools > 0).

**Interfaces:**
- Consumes: Task 4's `jobQ`, `decide` and `range`.
- Produces:
  - `offer` (query), args `{ lang, minutes, srcChars, trChars, hasSrcSubs, hasTrSubs }` →
    `{ kind: 'anon'; left } | { kind: 'account'; left } | { kind: 'signIn' } | { kind: 'paid'; low; high; balance } | { kind: 'credit'; high; balance }`;
  - `history` (query) → the caller's last 50 jobs `{ _id, _creationTime, title, status, estimate?, charged?, free? }`;
  - `statement` lines carry the job's `title` when they have a `jobId`.
- Copy (the English, verbatim; `{amount}`-style params are preformatted with `usd()`):

  | Key | English |
  |---|---|
  | `make.get.offerAnon` | `Free: {n, plural, one {# community generation} other {# community generations}} left.` |
  | `make.get.offerAccount` | `Free with your account: {n, plural, one {# generation} other {# generations}} left.` |
  | `make.get.offerSignIn` | `Sign in to make a learnsub.` |
  | `make.get.offerPaid` | `Estimated cost {low}–{high}. You have {balance}. You’re charged what it actually costs, never more than {high}.` |
  | `make.get.offerCredit` | `This could cost up to {high}, and you have {balance}.` |
  | `error.make.signIn` | `Sign in to make a learnsub.` |
  | `error.make.noCredit` | `Not enough credit: this could cost up to {amount}.` |
  | `site.you.intro` | changed to `Your account, and the settings kept in this browser.` |
  | `site.you.account` | `Account` |
  | `site.you.email` | `Email` |
  | `site.you.password` | `Password` |
  | `site.you.signIn` | `Sign in` |
  | `site.you.signUp` | `Create an account` |
  | `site.you.signOut` | `Sign out` |
  | `site.you.balance` | `{amount} in credit` |
  | `site.you.signInFailed` | `That email and password don’t match an account.` |
  | `site.you.signUpFailed` | `That email can’t be used for a new account. It may already have one.` |
  | `site.you.statement` | `Statement` |
  | `site.you.when` | `When` |
  | `site.you.what` | `What` |
  | `site.you.amount` | `Amount` |
  | `site.you.lineGrant` | `Credit from the archive` |
  | `site.you.lineJob` | `Made “{title}”` |
  | `site.you.history` | `Learnsubs you made` |
  | `site.you.film` | `Title` (not `site.you.title`, which is the page's title) |
  | `site.you.status` | `Status` |
  | `site.you.charged` | `Charged` |
  | `site.you.free` | `free` |

  Job status words reuse existing `make.*` status messages, if the catalogue has them. If not, add
  `site.you.status.{uploading,queued,running,done,failed}`.

- [ ] **Step 1: Write the failing Convex tests:**
  - `'offer says anon, then account, then signIn or paid, as start would decide'`;
  - `'history lists only the caller's jobs'`;
  - `'statement lines name their job's film'`.
- [ ] **Step 2: Run them** → FAIL. **Step 3: Implement** `offer` and `history`, and extend `statement`.
- [ ] **Step 4: Wire up /get.**
  - Count `srcChars` and `trChars` (`[...text].length`) where the subtitle texts are read (around `+page.svelte:236-245`).
  - Pass them to `jobs.create`.
  - Show the offer line above the existing "What will be sent" notice, from `offer` with the current selections.
    `hasSrcSubs` comes from `srcSubs.kind !== 'none'`. Until the subtitle text is read, `srcChars` is 0 (the query
    then guesses it from minutes).
  - Disable Start for `signIn` and `credit`.
- [ ] **Step 5: Wire up /you.**
  - Above the language sections, add the account section: round 1's sign-in form and tables (see `git show 7cc77fa
    -- web/src/routes/you/+page.svelte`), rewritten with `t()`.
  - Sign-in errors map to `site.you.signInFailed` and `site.you.signUpFailed`.
- [ ] **Step 6: Verify.**
  - `cd web && npm test && npm run check` → pass.
  - `node --import tsx scripts/check-catalogue.ts en` → 0 problems.
  - Run the app (`npm run dev` against the dev deployment). Check:
    - /get shows "Free: N community generations left";
    - /you signs up, signs in and shows a balance;
    - a console grant shows on the statement.
- [ ] **Step 7: Commit** "/get shows what making a learnsub costs; /you has the account, statement and history".

### Task 8: /console

**Files:**
- Modify: `web/src/routes/console/+page.svelte`

**Interfaces:**
- Consumes: Task 5's `consoleEconomy`, `refitNow` and `settings.set`; Task 1's `grant`.
- Produces, in English, inside the existing console layout:
  - **"Economy" section:**
    - number inputs for anonymous left, signed-in left, per account, and margin (%), saved through `settings.set`;
    - grant credit by email (in dollars, sent as µUSD).
  - **"Estimator" section:**
    - a table of rates, n, r2 per kind, p10, p95, cpm and fittedAt;
    - a "Refit now" button;
    - the last 50 jobs: title, minutes, pred, cost, cost ÷ pred, low–high and charged, with a row marked `warn` when
      `cost × (1 + margin) > estimate.high`;
    - a "Download CSV" button that builds the file in the browser from `consoleEconomy.jobs`. The columns are the `q`
      fields, the measured fields, each kind of `costs`, `cost`, pred, low, high, charged and free.

- [ ] **Step 1: Implement**, following the existing sections' markup (`<section>`, `<h3>`, `table.list`).
- [ ] **Step 2: Verify.**
  - `cd web && npm run check` → 0 errors.
  - Run the app and check:
    - setting the pools changes /get's offer;
    - "Refit now" with fewer than 20 jobs leaves the defaults;
    - the CSV opens with one row per job.
- [ ] **Step 3: Commit** "Console: pools, margin, grants, and the estimator with predicted against actual cost".

### Task 9: Translate the new messages into every catalogue

**Files:**
- Modify: `web/src/lib/i18n/messages/<code>.json` and `web/src/lib/i18n/messages/sources/<code>.json`, for every
  catalogue code.

**Interfaces:**
- Consumes: Task 7's English keys, final.

- [ ] **Step 1: Split the codes** that `check-catalogue.ts` lists into batches of about 8, grouped by family or
  script (like the recent "Catalogues reviewed by hand" commits).
- [ ] **Step 2: Translate each batch by hand.** Read every new or changed message against its English, with the
  language's grammar, register and terminology in mind:
  - plural categories in `{n, plural, …}`;
  - how a quoted `{title}` sits;
  - one term each for "credit", "generation" and "account".

  Set `sources/<code>.json` for those keys to the English. Say plainly, in the batch's commit message body, where
  command of a language is weak.
- [ ] **Step 3: Check each batch.** `cd web && node --import tsx scripts/check-catalogue.ts <codes…>` → 0 problems.
  Then commit "Catalogues: the account and cost messages in <languages>".
- [ ] **Step 4: Check them all at the end.** `node --import tsx scripts/check-catalogue.ts` → 0 problems, and
  `npm test` (which includes `catalogue.spec.ts`) → pass.

### Task 10: The round-2 doc and the final check

**Files:**
- Create: `docs/economy-round-2.md`

- [ ] **Step 1: Write the doc**, in the shape of `docs/economy-round-1.md` (`git show 7cc77fa:docs/economy-round-1.md`):
  - what it does;
  - the knobs and where they are;
  - the one prod step (`sh scripts/set-auth-env.sh`, once);
  - the offline-calibration step (the user runs `npx convex export --prod --path …`, and Claude fits the starting
    rates from it into `DEFAULT_ESTIMATOR`);
  - trial steps;
  - open questions, if any are left.
- [ ] **Step 2: Run the final verification:**
  - `cd web && npm test && npm run check && node --import tsx scripts/check-catalogue.ts`;
  - `cd .. && ./deploy --test`;
  - `./deploy --status`.

  All must pass. The status lists `web` and `pipeline` as not on main.
- [ ] **Step 3: Commit.** Push `feat/economy-base` only. Tell the user it's ready to merge into `main`, and that:
  - CI deploys both targets on that push;
  - `set-auth-env.sh` must have been run on prod;
  - the order the two targets deploy in doesn't matter: the old pipeline ignores the new `srcChars` and `trChars`
    fields, and the new one treats them as optional.
