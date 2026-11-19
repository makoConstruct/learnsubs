# Debug tooling can't run up database I/O: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bound what the console, admin scripts and release passes read from the prod Convex database, and make the
console's spend view read running totals instead of every spend row.

**Architecture:** Spend is recorded through one helper that also keeps per-day and per-job running totals; the console
reads those through cache-friendly queries. Every admin call goes through `admin()`, which enforces per-function token
buckets persisted under `~/.cache/learnsubs/` and reuses recent query answers. The console polls only while seen and
used. The release's library pass becomes one versioned pass that runs only when `LIBRARY_VERSION` changes; the one-off
cleanup and its legacy fields go.

**Tech Stack:** Convex (functions, schema, convex-test), SvelteKit 5 runes (console), Node scripts run with tsx, vitest.

**Spec:** `docs/superpowers/specs/2026-11-19-tooling-db-usage-design.md`

## Global Constraints

- Never reset, wipe or lossily migrate balances, ledger rows or card fields (CLAUDE.md). `spend` rows are never rewritten or removed; new tables and optional fields only.
- No new translatable messages. The console (`src/lib/console/`, `src/lib/library/LibraryAdmin.svelte`) is English-only admin UI outside the catalogues; add no visible words except "+" after a capped count.
- Protocol and stored-format changes replace the old outright: no compatibility flags (`jobs:watch` args, `console:spend` args).
- Run commands from `web/`. The worktree has no `web/.env.local` or `node_modules`: once, `ln -s /Users/jmz/git/learnsubs/web/node_modules node_modules`, and prefix test runs with `PUBLIC_CONVEX_URL=$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | cut -d= -f2-)` (written `$ENV` below). Don't print it.
- Type checks: `npx convex codegen` after schema or function changes; `npm run check` stops on two false `./$types` errors in a worktree with symlinked node_modules, so run `npx svelte-check --tsconfig ./tsconfig.json` (ignore exactly those two), `npx tsc --noEmit -p tsconfig.service-worker.json` and `npx tsc --noEmit -p tsconfig.scripts.json`.
- Never push and never run `./deploy` or anything against prod. Commit to this branch; the user pushes.
- Commit messages: one plain sentence or more saying what now happens, as in `git log` (no `feat:` prefixes, no attribution lines).
- Day numbers are UTC: `day = Math.floor(ms / 86_400_000)`.
- Debug-function claim the tests check: each debug function ≤ 10 MB an hour, all together ≤ 80 MB, computed as `(burst + 3_600_000 / everyMs) × maxReadKb`.

## Review Focus

1. Spend arriving exactly at a UTC day boundary lands in the day its row's `_creationTime` says, in both the live helper and the rebuild (test in Task 1).
2. The rebuild run twice, or run while spend is arriving, gives totals equal to the sum of `spend` rows: no double counting (Task 1).
3. A missing, empty or corrupt budget file means full buckets, never a crash or a permanent refusal (Task 4).
4. A window with no spend gives empty `byKind`, `total` 0 and `share` 0, not NaN (Task 2).
5. `watch-job` resubscribing between updates neither drops nor repeats a log line or spend row, with separate cursors for the two tables (Task 6).

---

### Task 1: Running spend totals

**Files:**
- Create: `web/convex/spend.ts`, `web/convex/spend.spec.ts`
- Modify: `web/convex/schema.ts` (`spend` area ~line 284; `jobs` ~line 258), `web/convex/jobs.ts:655`, `web/convex/debug.ts:65`, `web/convex/admin-surface.spec.ts`

**Interfaces:**
- Produces: table `spendDays: { day: number; kind: string; usd: number; generated: number; n: number }`, index `by_day: ['day', 'kind']`. Jobs gain `spentUsd?: number`, `spentGenerated?: number`.
- Produces (`spend.ts`): `DAY = 86_400_000`; `dayOf(ms: number): number`; `recordSpend(ctx: MutationCtx, s: { jobId?: Id<'jobs'>; kind: string; usd: number; generated: boolean }): Promise<void>` (inserts the `spend` row, adds to that day's `spendDays` row for the kind (`generated` adds `usd` when `s.generated`), adds to the job's `spentUsd` / `spentGenerated`); `rebuild = internalMutation({ args: { phase?: 'days' | 'jobs'; day?: number; cursor?: string | null } })`.

- [ ] **Step 1: Write the failing tests** in `spend.spec.ts` (convex-test, fake timers, modules for `spend.ts`, `jobs.ts`, `debug.ts`, `settings.ts`, `push.ts` as `debug.spec.ts` does):
  - `records a row, the day's total and the job's`: one `recordSpend` of `{ jobId, kind: 'gloss', usd: 0.5, generated: true }` gives one `spend` row, `spendDays` `[{ day: dayOf(now), kind: 'gloss', usd: 0.5, generated: 0.5, n: 1 }]`, and the job's `spentUsd` 0.5, `spentGenerated` 0.5.
  - `splits at UTC midnight`: spend at `2026-11-15T23:59:59.999Z` and `2026-11-16T00:00:00.000Z` gives two `spendDays` rows with days 20407 and 20408.
  - `rebuild sets totals from rows, and is idempotent`: insert raw `spend` rows over three days and two jobs (no helper), run `spend.rebuild` + `finishAllScheduledFunctions`, totals equal the rows' sums per day/kind and per job; run it again, unchanged.
  - `rebuild then live spend doesn't double count`: helper, rebuild, helper again → `spendDays` usd equals the sum of all `spend` rows.
  - `jobs.report and debug.spend record through the helper`: a pipeline report with a spend event and a paid relay report each leave a matching `spendDays` row.

- [ ] **Step 2: Run to see them fail.** `$ENV npx vitest --run convex/spend.spec.ts` → FAIL (no `spend.ts`).

- [ ] **Step 3: Implement.** Schema fields and table; `spend.ts`; replace the inserts at `jobs.ts:655` and `debug.ts:65` with `recordSpend`. `rebuild`'s `days` phase starts at the oldest `spend` row's day (by `_creationTime`) and does one day a transaction: read that day's rows through the default `by_creation_time` index, replace that day's `spendDays` rows (delete kinds no longer present), schedule the next day until today; then the `jobs` phase pages `jobs` 50 at a time and sets each job's two totals from its `by_job` rows (absent fields → 0 when it has none). Add `spend: ['rebuild']` to `ADMIN` in `admin-surface.spec.ts`.

- [ ] **Step 4: Run.** `$ENV npx vitest --run convex/spend.spec.ts convex/debug.spec.ts convex/jobs.spec.ts convex/economy.spec.ts convex/admin-surface.spec.ts` → PASS.

- [ ] **Step 5: Commit** ("Spend keeps running totals per day and kind and per job, and spend:rebuild sets them from the rows").

### Task 2: The console's spend view reads the totals

**Files:**
- Modify: `web/convex/console.ts`, `web/src/lib/console/Console.svelte` (lines ~18-19, 123-140, 230-270), `web/scripts/console-proxy.ts` (add `console.films`), `web/convex/admin-surface.spec.ts` (`console: ['spend', 'films']`)
- Create: `web/convex/console.spec.ts`

**Interfaces:**
- Consumes: `spendDays`, `jobs.spentUsd` / `spentGenerated`, `DAY`, `dayOf` (Task 1).
- Produces: `console.spend = internalQuery({ args: { fromDay: v.number() } })` → `{ total: number; generated: number; share: number; byKind: Record<string, { usd: number; generated: number; n: number }> }`, reading `spendDays` through `by_day` with `q.gte('day', fromDay)` and `.take(91 * 16)` (the bound the budget's `maxReadKb` argues from).
- Produces: `console.films = internalQuery({ args: { since: v.number() } })` → `{ jobs: number; more: boolean; films: Film[]; genJobs: GenJob[] }` where `films`/`genJobs` keep today's fields (`usd` from `spentUsd ?? 0`, genJobs' `usd` from `spentGenerated ?? 0`). Reads the newest 51 jobs with `_creationTime > since` (`more` = 51 came back; `jobs` = min(count, 50)), plus `take(10)` per status `uploading`, `queued`, `running` through `by_status`, deduplicated; unfinished first, then newest. Neither query calls `Date.now()`.

- [ ] **Step 1: Write the failing tests** in `console.spec.ts`:
  - `adds up the window's days`: `spendDays` rows on days 100, 101, 105 → `spend({ fromDay: 101 })` totals only 101 and 105; `share` = generated / total.
  - `an empty window is zeros`: `spend({ fromDay: 0 })` on an empty table → `{ total: 0, generated: 0, share: 0, byKind: {} }`.
  - `lists the newest 50 and the unfinished`: 55 done jobs since `since` and one `running` job created before it → `films` has 51 rows with the running one first, `jobs` 50, `more` true; a job's `usd` is its `spentUsd`.
  - `generated jobs among those`: a job with `generated: ['src']` and `spentGenerated` 0.2 appears in `genJobs` with `usd` 0.2.

- [ ] **Step 2: Run to see them fail.** `$ENV npx vitest --run convex/console.spec.ts` → FAIL.

- [ ] **Step 3: Implement** both queries. In `Console.svelte`: `fromDay = Math.floor(Date.now() / 86_400_000) - days + 1` and `since = fromDay * 86_400_000`, computed when `days` changes; `spend = adminQuery('console.spend', () => ({ fromDay }))`, `films = adminQuery('console.films', () => ({ since }))`; the Jobs line reads `films.data`, showing `{jobs}{more ? '+' : ''}`, and the Films/Generations tables read `films.data`. Keep every visible word as it is.

- [ ] **Step 4: Run.** `$ENV npx vitest --run convex/console.spec.ts convex/admin-surface.spec.ts scripts/console-proxy.spec.ts` → PASS; `npx svelte-check --tsconfig ./tsconfig.json` → only the two known `./$types` errors.

- [ ] **Step 5: Commit** ("The console's spend view reads daily totals and the newest 50 jobs, through queries Convex can cache").

### Task 3: The relay's checks are read-only

**Files:**
- Modify: `web/convex/debug.ts`, `web/convex/http.ts:93-104`, `web/convex/debug.spec.ts`, `web/convex/admin-surface.spec.ts` (`debug: [..., 'allowed']`)

**Interfaces:**
- Produces: `debug.allowed = internalQuery({ args: { grantId: v.string(), kind: v.string() } })` → `{ go: boolean; usd: number; capUsd: number }`, the same answer `debug.spend` gives for `usd: 0` without a lock. Share the `go` computation between the two (one function `verdict(grant, settings, kind, spent)`).
- `/pipeline/debug`: `usd === 0 && !lock` → `ctx.runQuery(internal.debug.allowed, ...)`; otherwise `debug.spend` as now.

- [ ] **Step 1: Write the failing tests** in `debug.spec.ts`: `allowed answers as a check does`: for a fresh grant, a spent-out grant, an expired one and one under `lockAll`, `t.query(internal.debug.allowed, { grantId, kind: 'gloss' })` equals `t.mutation(internal.debug.spend, { grantId, kind: 'gloss', usd: 0 })`. `a check through the route writes nothing`: POST `{grant, kind: 'gloss', usd: 0}` to `/pipeline/debug` → that answer, with `spend`, `spendMinutes` and `spendDays` empty and the grant row unchanged.
- [ ] **Step 2: Run to see them fail** (no `debug.allowed`). `$ENV npx vitest --run convex/debug.spec.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `$ENV npx vitest --run convex/debug.spec.ts convex/admin-surface.spec.ts` → PASS.
- [ ] **Step 5: Commit** ("The relay's free checks are a query, so they can't collide with its paid reports").

### Task 4: Budgets in admin()

**Files:**
- Create: `web/scripts/admin-budget.ts`, `web/scripts/admin-budget.spec.ts`
- Modify: `web/scripts/admin.ts`, `web/scripts/console-proxy.ts` (unchanged surface; its client is now guarded), `web/scripts/console-proxy.spec.ts` if it constructs clients

**Interfaces:**
- Produces (`admin-budget.ts`, no Node imports so the browser can import it):
  - `type Budget = { use: 'debug' | 'release'; everyMs: number; burst: number; maxReadKb: number }`
  - `const BUDGETS: Record<string, Budget>` keyed `module.name` (as `getFunctionName` gives it with `:` replaced by `.`), each with a one-line comment arguing `maxReadKb` from the code's bounds. Values (debug):
    `console.spend` 30_000/3/50 · `console.films` 60_000/3/120 · `settings.get` 15_000/6/2 · `settings.set`, `settings.subscribe`, `settings.unsubscribe`, `settings.test` 30_000/20/2 · `economy.consoleEconomy` 300_000/3/600 · `economy.calibrationRows` 300_000/20/250 · `economy.grant` 30_000/20/5 · `economy.refitNow` 3_600_000/3/600 · `library.unresolved` 300_000/10/300 · `library.entryIdentity` 300_000/20/20 · `library.setRomanization`, `library.applyIdentity` 60_000/30/50 · `reports.list` 300_000/3/400 · `reports.get` 600_000/20/50 · `reports.resolve`, `reports.remove` 30_000/30/5 · `debug.jobs` 600_000/3/300 · `debug.artefact` 300_000/10/20 · `debug.relayUrl` 60_000/10/1 · `debug.grant` 60_000/5/1. (Worst case with these: about 64 MB an hour in all, every one under 10 MB.)
    Release (`use: 'release'`, sized for one release per hour over up to 5,000 entries): `upgrades.inventory` 500/5_000/40 · `upgrades.layers` 500/5_000/40 · `upgrades.releaseStatus` 10_000/10/20 · `upgrades.beginRelease`, `upgrades.endRelease` 60_000/5/2 · `entries.retire` 10_000/20/50 · `library.releaseRebuild` 60_000/5/2 · `library.rebuild` 60_000/5/2 · `spend.rebuild` 60_000/5/2.
    Adjust any debug value only if the claim test fails, and keep each change argued in its comment.
  - `type Bucket = { tokens: number; at: number }`
  - `take(b: Budget, state: Bucket | undefined, now: number): { ok: boolean; state: Bucket; waitMs: number }` — refill `(now - at) / everyMs` tokens up to `burst`, missing state = full.
  - `worstPerHourKb(b: Budget): number` = `(b.burst + 3_600_000 / b.everyMs) * b.maxReadKb`.
- Produces (`admin.ts`): `admin(opts?: { store?: BudgetStore; now?: () => number })` returns `{ client, backend }` with `client` guarded; `type BudgetStore = { read(): Record<string, Bucket>; write(s: Record<string, Bucket>): void }`; `fileStore(path: string): BudgetStore` (missing/corrupt file → `{}`; writes the whole map); default path `~/.cache/learnsubs/admin-budget-<deployment host's first label>.json`; `guard(raw: AdminClient, store: BudgetStore, now: () => number): AdminClient`. A refused call throws `Error(\`${name} is over its budget for the database: try again in ${Math.ceil(waitMs / 1000)} s.\`)`; a function with no budget throws `Error(\`${name} has no budget in scripts/admin-budget.ts.\`)`. Query answers (the promise) are kept per `name + JSON(args)` for `everyMs` and reused without spending; a rejected promise isn't kept; any mutation or action clears them.

- [ ] **Step 1: Write the failing tests** in `admin-budget.spec.ts`:
  - `the debug claim`: every `use: 'debug'` budget has `worstPerHourKb ≤ 10_000`, and their sum `≤ 80_000`.
  - `every function the console and scripts call has a budget`: every key of `ADMIN_FUNCTIONS` (console-proxy) and every `internal.x.y` named in `scripts/*.ts` (read the files, regex `internal\.(\w+)\.(\w+)`, excluding specs and `watch-job.ts`, whose subscription doesn't go through `admin()` and is bounded by Task 6) is in `BUDGETS`.
  - `take refills one per interval up to the burst`: burst 2, everyMs 1000: two takes at t=0 ok, third refused with `waitMs` 1000, ok again at t=1000; at t=10_000 tokens are 2, not 10.
  - `guard reuses an answer and spends nothing`: fake raw client counting calls; two `query(settings.get)` at t=0 and t=10_000 → raw called once; at t=15_000 → twice; a mutation in between → the next query calls raw.
  - `guard refuses past the burst and unknown functions`: burst-many distinct-arg queries pass, the next throws "over its budget"; a ref with no budget throws "has no budget".
  - `a corrupt or missing budget file means full buckets`: `fileStore` on a nonexistent path reads `{}`; on a file containing `not json` reads `{}`; after a call the file holds valid JSON.
- [ ] **Step 2: Run to see them fail.** `$ENV npx vitest --run scripts/admin-budget.spec.ts` → FAIL.
- [ ] **Step 3: Implement.** Function names from `getFunctionName(ref)` (`convex/server`), `'module:name'` → `'module.name'`.
- [ ] **Step 4: Run.** `$ENV npx vitest --run scripts/` → PASS; `npx tsc --noEmit -p tsconfig.scripts.json` → clean.
- [ ] **Step 5: Commit** ("Every admin call spends from a per-function budget kept across processes, and repeats of a query inside its interval reuse the last answer").

### Task 5: The console polls only while seen and used

**Files:**
- Create: `web/src/lib/attention.svelte.ts`, `web/src/lib/attention.spec.ts`
- Modify: `web/src/lib/admin.svelte.ts`, callers' explicit intervals (`ReportsAdmin.svelte`'s `30_000` and `600_000` go: the default comes from `BUDGETS`)

**Interfaces:**
- Consumes: `BUDGETS` (Task 4), imported from `../../scripts/admin-budget`.
- Produces: `IDLE_MS = 600_000`; `isAwake(now: number, lastInput: number, visible: boolean, idleMs = IDLE_MS): boolean`; `attention` with a reactive `awake` getter, true while the document is visible and there was `pointerdown`, `keydown`, `wheel` or `pointermove` in the last `IDLE_MS` (a timer flips it false; no listeners outside the browser).
- `adminQuery(fn, args, everyMs = BUDGETS[fn].everyMs)`: polls only while `attention.awake`; when it turns true, polls at once.

- [ ] **Step 1: Write the failing test** in `attention.spec.ts`: `isAwake` is true at `lastInput + IDLE_MS - 1` when visible, false at `lastInput + IDLE_MS`, false whenever not visible.
- [ ] **Step 2: Run to see it fail.** `$ENV npx vitest --run src/lib/attention.spec.ts` → FAIL.
- [ ] **Step 3: Implement**, reading `attention.awake` inside `adminQuery`'s `$effect` so a wake re-runs it.
- [ ] **Step 4: Run.** `$ENV npx vitest --run src/lib/attention.spec.ts`; `npx svelte-check --tsconfig ./tsconfig.json` → only the two known errors.
- [ ] **Step 5: Commit** ("The console polls only while its page is visible and was used in the last 10 minutes, at each query's budgeted interval").

### Task 6: watch-job reads only what's new

**Files:**
- Modify: `web/convex/jobs.ts:773-791` (`watch`), `web/scripts/watch-job.ts`, `web/scripts/watch-job-lib.ts`, `web/scripts/watch-job-lib.spec.ts`, `web/convex/jobs.spec.ts` (if it covers `watch`)

**Interfaces:**
- Produces: `jobs.watch = internalQuery({ args: { jobId?: Id<'jobs'>; logAfter?: number; spendAfter?: number } })`; `log` and `spend` hold only rows with `_creationTime` greater than their cursor, and `Watched` gains `logAfter: number` and `spendAfter: number` (the newest `_creationTime` returned, or the cursor given, or 0). `spend` rows carry `_creationTime`.
- Produces (`watch-job-lib.ts`): `merge(was: Watched | null, now: Watched): Watched` — `now` with `log` and `spend` appended to `was`'s when it is the same job, replacing them when the job changed.
- `watch-job.ts`: after each update, when either cursor advanced, unsubscribe and subscribe again with the new cursors; print `changes(last, merged)`, keep `merged` as `last`.

- [ ] **Step 1: Write the failing tests.** `watch-job-lib.spec.ts`: `merge appends a job's new rows and starts over for another job`; `changes(merge(a, b))` prints each log line once when b holds only the new line. `jobs.spec.ts`: `watch returns only rows after its cursors`: three log lines and two spend rows; `watch({ jobId, logAfter: <second line's _creationTime> })` returns the third line and both spend rows, and `logAfter` equals the third line's `_creationTime`.
- [ ] **Step 2: Run to see them fail.** `$ENV npx vitest --run scripts/watch-job-lib.spec.ts convex/jobs.spec.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same → PASS; `npx tsc --noEmit -p tsconfig.scripts.json` clean.
- [ ] **Step 5: Commit** ("watch-job reads only the log and spend rows newer than what it has shown").

### Task 7: The one-off cleanup goes, with its legacy fields

**Files:**
- Delete: `web/convex/cleanup.ts`, `web/convex/cleanup.spec.ts`
- Modify: `web/convex/schema.ts` (drop `metadataRequests.data` and its comment ~line 132-136, `jobs.run` / `seq` ~245-247, `settings.freeAnon` / `freeAccount` ~306-308), `web/scripts/deploy-release.ts:85-86`, `web/README.md:213`, any comment naming `cleanup.ts`

- [ ] **Step 1: Remove** them; `git grep -n "cleanup\.\(run\|ts\)\|freeAnon: v\.\|run: v.optional(v.string())"` in `web/` shows nothing left that refers to them (settings' `freeAnon` *arguments* in `settings.set` stay: they write `counters`).
- [ ] **Step 2: Check.** `npx convex codegen`; `npx tsc --noEmit -p tsconfig.scripts.json`; `$ENV npm test` → PASS.
- [ ] **Step 3: Commit** ("The one-off cleanup has run on every release since 2026-10-25, so it goes with the legacy fields it cleared; Convex refuses the schema if a row still has one").

### Task 8: One versioned library pass

**Files:**
- Modify: `web/convex/library.ts` (`rebuild` ~line 235; add `LIBRARY_VERSION`, `releaseRebuild`), `web/convex/entries.ts` (drop `backfill`, export `setCounter`, comments naming backfill), `web/convex/library.spec.ts` (lines ~204, ~454: call `library.rebuild`), `web/scripts/deploy-release.ts` (cleanup step), `web/README.md`
- Create: `web/convex/library-version.spec.ts`, `web/convex/library-version.json`

**Interfaces:**
- Consumes: `syncGroup`, `groupKey`, `firstSource` (library.ts); `setCounter(db, name: 'entries' | 'entry_words' | 'library_version', value: (old: number) => number)` exported from `entries.ts`.
- Produces: `LIBRARY_VERSION = 1`; `library.rebuild = internalMutation({ args: { phase?: 'rows' | 'entries'; cursor?: string | null; count?: number; words?: number } })` — `rows`: page `libraryItems` 50 at a time, `syncGroup(row.key)`; then `entries`: page `entries` 100 at a time, count them and their first source's words, and `syncGroup(key)` only for a group with no `libraryItems` row; on the last page set `entries`, `entry_words` and `library_version` (= `LIBRARY_VERSION`). `library.releaseRebuild = internalMutation({ args: {} })` → `boolean`: starts `rebuild` and returns true unless the stored `library_version` equals `LIBRARY_VERSION`.
- `deploy-release.ts` cleanup: `if (await client.mutation(internal.library.releaseRebuild, {})) console.log('Rebuilding the library rows: LIBRARY_VERSION changed.'); else console.log('Library rows are current.');`

- [ ] **Step 1: Write the failing tests.**
  - In `library.spec.ts`, change the two `entries.backfill` calls to `library.rebuild`; existing expectations stay.
  - `library-version.spec.ts`:
    - `releaseRebuild runs once per version`: first call → true and, after `finishAllScheduledFunctions`, `library_version` is `LIBRARY_VERSION`; second call → false.
    - `the rows match LIBRARY_VERSION`: fixture with an entry alone (unresolved), a movie with two entries and a translation, a series with two episodes each with an entry, and a group whose entry was deleted after its row was made (raw delete, row left); wipe `libraryItems`, `libraryFacets`, `counters` but the orphaned row; run `rebuild`; normalise `libraryItems` (sorted by `sort`, without `_id` / `_creationTime`), `libraryFacets` (sorted), the `entries` / `entry_words` counters and each entry's `title`/`year`/`media`, replacing every document id string with the fixture's name for it; sha256 the JSON. Read `library-version.json` (`{ version, hash }`): if `version === LIBRARY_VERSION`, expect the hash to equal, with message `library rows changed: bump LIBRARY_VERSION in convex/library.ts and set library-version.json to { version, hash: "<new>" }`; otherwise fail with `set library-version.json to { version: <LIBRARY_VERSION>, hash: "<hash>" }`. The orphaned row is gone after `rebuild`.
- [ ] **Step 2: Run to see them fail.** `$ENV npx vitest --run convex/library-version.spec.ts convex/library.spec.ts`.
- [ ] **Step 3: Implement**, then write `library-version.json` with the hash the test reports for version 1.
- [ ] **Step 4: Run.** `$ENV npm test` → PASS; `npx convex codegen`; `npx tsc --noEmit -p tsconfig.scripts.json` clean.
- [ ] **Step 5: Commit** ("A release rebuilds the library rows in one pass, once per LIBRARY_VERSION, and a test says when the version must be bumped").

### Task 9: Whole-branch check

- [ ] **Step 1:** `$ENV npm test` → all pass; `npx svelte-check --tsconfig ./tsconfig.json` → only the two known errors; both `tsc` projects clean.
- [ ] **Step 2: Console on the local backend** (memory: `web/scripts/convex-local up`; never prod): start it, seed a few jobs and spend rows through `t.run`-style local mutations or the local pipeline fixture, run the console against it, screenshot the spend summary and Films table at deviceScaleFactor 1, and confirm in the dev server log that hiding the tab stops `/__admin` requests and showing it resumes them. Save screenshots under `/Users/jmz/git/learnsubs/work/convex-usage-audit/`.
- [ ] **Step 3:** Report to the user: ready to commit and push; after CI deploys `web`, run `npx convex run --prod spend:rebuild` once (the console's spend totals are incomplete until then); the first release runs the library pass once to record `LIBRARY_VERSION`.
