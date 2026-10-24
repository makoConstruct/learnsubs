# Local Admin Console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Remove every privileged public Convex function, and give the owner a console that runs only on their machine, plus a calibration script, both using the deploy key.

**Architecture:**
- Admin functions become `internal*`.
- A Vite plugin, which exists only in `--mode admin`, proxies an allow-list of internal calls through `scripts/admin.ts`.
- /console renders only in admin mode and is compiled out of production.
- `scripts/calibrate.ts` reads prod through the same adapter and fits starting rates.

**Tech Stack:** Convex 1.46 (convex-test, vitest), SvelteKit 3 with adapter-static (SPA), Vite 8, Node scripts run with tsx.

**Spec:** `docs/superpowers/specs/2026-10-24-local-admin-console-design.md`

## Global Constraints

- **No public function may take a console key.** `isConsoleKey`, `consoleOnly` and `CONSOLE_KEY` disappear from the code.
- **The proxy allow-list is exactly:**
  - `console.spend`;
  - `settings.get`, `set`, `subscribe`, `unsubscribe` and `test`;
  - `economy.grant`, `refitNow`, `consoleEconomy` and `calibrationRows`;
  - `library.unresolved`, `linkEntry`, `entryIdentity`, `setRomanization` and `applyIdentity`.
- **Proxy checks:**
  - the request is `POST` with `Content-Type: application/json`;
  - `Host` is `127.0.0.1:<port>` or `localhost:<port>`;
  - `Origin` is absent or the same origin;
  - the server binds 127.0.0.1;
  - the deploy key never reaches the browser.
- **Production:** `vite build` output contains no console code; /console renders the site's not-found page.
- **The console is English only:** no `t()`, no catalogue keys. Every public user-facing page is otherwise unchanged.
- **Never deploy to prod, and never run anything against prod.** Live checks use a local Convex backend (the cached `convex-local-backend` binary in the scratchpad, as in earlier work). Don't push.
- Match the surrounding style: tabs, single quotes, dense guards, comment density as in `jobs.ts`.

---

### Task 1: Convex — admin functions become internal

**Files:**
- Modify: `web/convex/console.ts`, `settings.ts`, `economy.ts`, `library.ts`, and the specs that use them (`economy.spec.ts`, `jobs-lifecycle.spec.ts`, `library.spec.ts`, `metadata-identity.spec.ts`).
- Create: `web/convex/admin-surface.spec.ts`.

**Interfaces:**
- **Produces:**
  - the 15 functions as `internalQuery` / `internalMutation` / `internalAction`, with the same names and the same args minus `key`;
  - queries that answered null for a wrong key now always answer;
  - `economy.calibrationRows` (internalQuery):
    - args `{ cursor?: string }`;
    - returns `{ rows: Array<{ jobId, minutes, lang, generated?, trLanguage?, generateGloss?, baseEntry?, formatVersion?, q?, srcCues?, words?, costs: Record<string, number> }>, nextCursor: string | null }`;
    - reads `done` jobs newest-first, 200 a page;
    - `costs` is µUSD per spend kind, summed from the job's `spend` rows;
    - `srcCues` and `words` come from the job's entry.

- [ ] **Step 1: Write the failing test** `admin-surface.spec.ts` → `'no public function takes a key argument'`. It reads every exported module's functions through `convex-test` or the generated API types, checks that none of the 15 names exists on `api`, and that all exist on `internal`. If generated types can't express it, read `convex/*.ts` source and assert that no `query(`/`mutation(`/`action(` declaration contains `key: v.string()`.
- [ ] **Step 2: Convert the functions, and update every spec** to call `internal.*` without `key`. Drop the `vi.stubEnv('CONSOLE_KEY', …)` lines and the wrong-key tests, which now have nothing to test.
- [ ] **Step 3: Add `calibrationRows`** with a test: two done jobs with spend rows of two kinds and an entry → rows carry the summed costs, cues and words, and pagination works.
- [ ] **Step 4: Regenerate** `convex/_generated/api.d.ts` consistently, with `npx convex codegen` against the local backend, or edit it by hand to match.
- [ ] **Step 5: Verify.** `cd web && npm test && npm run check && npx tsc --noEmit -p convex/tsconfig.json`. The UI will not type-check until Task 3, so in this task leave `console/+page.svelte`, `LibraryAdmin.svelte` and `ProviderRomanization.svelte` compiling, with minimal temporary call-site edits if needed, and say so.
- [ ] **Step 6: Commit.** "Admin functions are internal: no console key on the public API".

### Task 2: The local admin proxy

**Files:**
- Create: `web/scripts/console-proxy.ts`, `web/scripts/console-proxy.spec.ts`.
- Modify: `web/vite.config.ts`, `web/package.json` (scripts `console`, `admin:calibrate`), `web/scripts/admin.ts` if the adapter needs a generic `run(fn, args)`.

**Interfaces:**
- **Produces, in `console-proxy.ts`:**
  - `ADMIN_FUNCTIONS`: a record mapping each allow-listed name (`'economy.grant'` etc.) to `{ kind: 'query' | 'mutation' | 'action', ref }`, where `ref` is the `internal.*` reference.
  - `check(req: { method: string; headers: Record<string, string | undefined> }, port: number): string | null`. It returns the reason for refusing, or null.
  - `handle(body: unknown, client: AdminClient): Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }>`.
- **Produces, in `vite.config.ts`:** a plugin `adminConsole()`, included when `mode === 'admin'`. Its `configureServer` adds the middleware for `POST /__admin`. It builds the client with `admin().client` from `scripts/admin.ts`, and fails clearly if `CONVEX_DEPLOY_KEY` or `PUBLIC_CONVEX_URL` is missing.
- **Produces, in `package.json`:**
  - `"console": "sh -c 'set -a; [ -f ../env ] && . ../env; set +a; vite dev --mode admin --host 127.0.0.1 --strictPort --open /console'"`;
  - `admin:calibrate`, likewise sourcing `../env`, then `node --import tsx scripts/calibrate.ts` (the script arrives in Task 4).

- [ ] **Step 1: Write the failing tests** for `check` and `handle`:
  - a wrong method, a wrong content type, `Host: evil.example`, `Origin: https://evil.example`, and an unknown function are all refused;
  - `localhost:<port>` and `127.0.0.1:<port>` with no Origin pass;
  - `handle` passes `fn` and `args` to the right client method;
  - a thrown `ConvexError` comes back as `{ ok: false, error: data }`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify.** `npx vitest run scripts/console-proxy.spec.ts`, `npm test`, `npm run check`.
- [ ] **Step 4: Commit.** "Local admin proxy: an allow-list of internal functions over the deploy key, localhost only".

### Task 3: The console UI runs only locally

**Files:**
- Create: `web/src/lib/admin.ts`, `web/src/lib/console/Console.svelte` (today's console body).
- Modify: `web/src/routes/console/+page.svelte`, `web/src/lib/library/LibraryAdmin.svelte`, `web/src/lib/library/ProviderRomanization.svelte`.
- Test: a build check, `web/scripts/console-build.spec.ts` or an existing build test location.

**Interfaces:**
- **Consumes:** `POST /__admin` from Task 2.
- **Produces, in `src/lib/admin.ts`:**
  - `adminCall<T>(fn: string, args?: object): Promise<T>`, which throws an `Error` with a readable message on `{ ok: false }`;
  - `adminQuery<T>(fn, args, everyMs = 15_000)`, a Svelte 5 rune-friendly poller: `{ data, error, refresh() }`.

- [ ] **Step 1: Move the console's body** from `routes/console/+page.svelte` into `src/lib/console/Console.svelte`. Replace every `useQuery` / `client.mutation` / `client.query` with the new helpers, calling `refresh()` after mutations. Remove the key form and `localStorage`. Keep every section and behaviour, including push subscribe/unsubscribe/test.
- [ ] **Step 2: Make the route a gate.** `routes/console/+page.svelte` renders `Console` (dynamic import) only when `import.meta.env.MODE === 'admin'`, and otherwise the site's not-found presentation (reuse what `+error.svelte` or the SPA fallback shows; check how a 404 looks today).
- [ ] **Step 3: Library components** use `adminCall` and lose the `consoleKey` prop.
- [ ] **Step 4: Build check.** Run `vite build`; the test asserts no file under `build/` contains `__admin` or `Refit now`.
- [ ] **Step 5: Live check** against a local backend:
  - `npm run console` (with env vars pointing at the local backend) shows the console, grants credit, sets pools, refits, and runs a library action;
  - after `vite build && vite preview`, `/console` shows not-found.

  Stop every server afterwards.
- [ ] **Step 6: Verify.** `npm test && npm run check`, and the relevant e2e (`npx playwright test`) if any spec visits /console.
- [ ] **Step 7: Commit.** "Console runs only locally (npm run console); compiled out of the site".

### Task 4: Calibration script

**Files:**
- Create: `web/scripts/calibrate.ts`, `web/scripts/calibrate.spec.ts`.

**Interfaces:**
- **Consumes:** `economy.calibrationRows` (Task 1), `estimator.fit` / `Row` / `KINDS` / `DEFAULT_ESTIMATOR`, `languages.ts` `transcriberOf` / `hasLlmAids`.
- **Produces:**
  - `inferQ(row): Q | null`. It returns the row's own `q` if present; otherwise it uses the inference in the spec (`srcChars ≈ words × 6 + srcCues × 40`). It returns null when words or cues are missing.
  - `calibrate(rows): { estimator: Estimator | null; mixedAlign: boolean; n: number }`.
  - A CLI that pages through all rows, fits (with `MIN_ROWS` still applying), and prints: a table of rates, n and R²; `low`/`high`/`cpm`; a note when old rows mix readings into align; and a `DEFAULT_ESTIMATOR` literal ready to paste.

- [ ] **Step 1: Write the failing tests:**
  - `inferQ` for a transcribed job, a job with supplied subtitles and translation, an addition, and a row with its own `q`;
  - `calibrate` on fixture rows built from known rates recovers them;
  - the literal printer outputs valid TS.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify** with a run against the local backend seeded with a few jobs, and `npm test`.
- [ ] **Step 4: Commit.** "admin:calibrate: fit starting rates from prod's finished jobs".

### Task 5: Docs

**Files:**
- Modify: `docs/economy-round-2.md`, `CLAUDE.md` (the shipping section's mention of the console, if any; add one line on the local console and the Convex dashboard), `README.md` if it mentions /console.

- [ ] **Step 1: Describe `npm run console`, the dashboard alternative, and `npm run admin:calibrate`** (what each needs: `../env` with `CONVEX_DEPLOY_KEY`, `PUBLIC_CONVEX_URL`). Include the prod clean-up command, `npx convex env remove --prod CONSOLE_KEY`, and the note about push subscriptions.
- [ ] **Step 2: Commit.** "Docs: the local console, the dashboard, and calibration".
