# Debug tooling can't run up database I/O

## Why

The 2026-11-19 usage audit (raw data in `work/convex-usage-audit/`) found November's database I/O at 1.02 GB, past the
1 GB a Free/Starter team includes, and 75% of it was the local console: `console:spend` re-reads every `spend` and
`jobs` row in its window (30 days by default) every 15 s while the console is open, about 337 KB a call on Nov 17. The
debug relay grows that table by a `spend` row per paid call (about 2,000 on Nov 16), so the two feed each other. Real
money is live, so a deployment paused or billed for tooling would hurt.

## Goals

- No debug or admin tool can read more than a known, small amount an hour, however long it is left open, in however
  many tabs, or if it loops.
- The console shows what it shows now.
- The relay's free checks stop colliding with its paid reports.

- A release reads whole tables only when what it rebuilds has changed. Each web release now runs three whole-table
  passes (`entries:backfill`, `library:rebuild`, `cleanup:run`), about 100 MB of November's reads, whether or not
  anything they compute changed.

Non-goals: public pages (a small share of reads today; static copies on R2 are the lever when they grow);
`npx convex data` / dashboard browsing, which no code here can limit.

Anti-goal: library rows or totals left stale on the public site because a needed rebuild was skipped.

## Approaches

1. **Chosen.** Running totals so each console call reads a few dozen rows; the console polls only while it is visible
   and in use; the proxy reuses answers and caps calls as a backstop; the relay's checks become queries.
2. Live subscriptions held by the proxy instead of polling: quieter when nothing changes, more moving parts, still
   re-runs on every pipeline write while open.
3. Guards only, no running totals: smallest, but each call still grows with the tables.

## Design

**Running spend totals.** A `spendDays` table, one row per UTC day and kind: `usd`, `generated` (dollars spent
generating text) and `n`. One helper records spend (the `spend` row, that day's `spendDays` row, and the job's running
totals) and both writers use it: `jobs.report` and `debug.spend`. Jobs get optional `spentUsd` and `spentGenerated`,
added to as spend arrives. `spend` rows stay as they are: nothing is removed or rewritten.

A rebuild mutation sets (not adds) each day's totals from that day's `spend` rows, a day a transaction, and each job's
totals from its rows, a page of jobs a transaction, so it can be rerun and is consistent with spend arriving meanwhile.
It runs once by hand after the deploy (`npx convex run --prod spend:rebuild`); until then the console shows
incomplete totals.

**The console's spend view** is two queries, neither calling `Date.now()`, so Convex's query cache answers a repeat
for free until the data changes: `console:spend {fromDay}` reads `spendDays` from that UTC day on (at most 90 days ×
a handful of kinds); `console:films {since}` reads the newest 50 jobs since then plus up to 10 unfinished ones per
unfinished status, using the jobs' running totals. The job count shows "50+" past 50 (changed from the 200 first
proposed, so the count costs no extra reads); generated-text jobs are those among the 50.

**Console polling** (`adminQuery`): a query polls only while the page is visible and there was input in the last 10
minutes; it refreshes at once when either comes back, and after an action. Each query polls at its function's interval
in the budget table (`scripts/admin-budget.ts`); at the time of writing `console.spend` 120 s, `console.films` 60 s,
`settings.get` 15 s, and `economy.consoleEconomy` and the worklists (`library.unresolved`, `reports.list`, and the
selected report and entry) 5 minutes.

**Budget backstop, in `admin()`** (`scripts/admin.ts`), which every admin call goes through: the console's proxy and
every script (`debug-artefact`, `calibrate`, `debug-grant`, the release). Every function it may call has a budget in
one table: an interval, a burst, and the most it reads in a call (a claim, argued from the code's `take`s beside it).
A call spends a token from that function's bucket, which refills one per interval up to the burst; an empty bucket
refuses the call with how long to wait (a release's call waits for its token instead). Buckets are kept in a file
under `~/.cache/learnsubs/`, per deployment, so restarting a script or opening another tab doesn't refill them. A query called again with the same arguments inside
its interval gets the last answer without asking Convex, and spends nothing; any mutation or action clears those
answers. A function not in the table is refused, and so is any call whose spend can't be written to the file. Budgets
come in three classes. Debug ones (the polled dashboards and the scripts' reads) carry the hourly claim the tests check:
no one of them can read more than 10 MB an hour, and all of them together no more than 80 MB, computed as
(burst + 3600 / interval) × largest read. Action ones (what the person in the console drives: its mutations, and the
worklists refreshed after them, which also poll every 5 minutes while the console is in use) are bounded per working
session instead, not by the hourly claim: at most 30 banked, refilled no faster than every 30 s. Release ones are sized
for a release (one call per entry), and a call past its burst waits for its next token rather than being refused, so a
release is slowed to the refill rate, never failed by its budget.

**`watch-job`** follows a job through `jobs:watch`, which re-reads the job's whole log and spend on every change, so
watching a long job costs the square of its length. It takes cursors (`logAfter`, `spendAfter`) and returns only
newer rows; the script resubscribes with the newest and keeps the rest itself.

Left outside, since no code here can limit them: `npx convex run`, `npx convex data` and the dashboard. Every function
the console and scripts may call reads a bounded amount, so a one-off `convex run` of one is cheap.

**Relay checks.** A check (`usd` 0, no lock) runs a read-only query (`debug.allowed`) in place of the mutation, so
it can't collide with a paid report on the grant row.

**Release passes.**

- `cleanup:run` goes, with the legacy fields schema.ts says to drop once it has run (`metadataRequests.data`,
  `jobs.run` / `seq`, `settings.freeAnon` / `freeAccount`). Everything it does is one-off: new Wikidata metadata has
  been trimmed as it is read since 2026-10-25 (`wikidata.ts`), and the rest predates that. It has run on every release
  since, and dropping the fields checks it: Convex refuses the schema while any row still has one.
- `entries:backfill` and `library:rebuild` both call `syncGroup` for every group, so each release builds every library
  row twice. They become one pass that syncs each group once, removes rows whose group is gone, and recomputes the
  entry and word totals.
- That pass runs only when `LIBRARY_VERSION` (a constant beside `syncGroup`) differs from the one stored in `counters`
  when it last finished; the release compares them and skips it otherwise. `npx convex run` can still force it. A test
  builds the library rows and totals for a fixture with convex-test and keeps their hash beside the version: if the
  output changes while the version doesn't, it fails and says to bump it. It catches only what the fixture exercises,
  so the fixture covers each kind of group (an entry alone, a work, a series of episodes, an emptied group).

## Left to the builder

Exact bounds and how the worst-case test computes them; the rebuild's page sizes; whether the console's films list
needs an index for unfinished jobs (`by_status` exists); how the merged pass finds groups whose entries are all gone
without building every group twice.
