# A local admin console: no privileged surface on the web

Branch `feat/economy-base`, after economy round 2 went live (main `d763b18`).

## Why

Today 15 Convex functions are public and guarded only by a shared secret, `CONSOLE_KEY`, passed as an argument:
- `console.spend`;
- `settings.get`, `set`, `subscribe`, `unsubscribe` and `test`;
- `economy.grant`, `refitNow` and `consoleEconomy`;
- `library.unresolved`, `linkEntry`, `entryIdentity`, `setRomanization` and `applyIdentity`.

Anyone on the internet can call them. They do nothing without the key, but the key is a single password:
- it has no 2FA and no rate limit;
- /console stores it in `localStorage`, where any XSS on the site or any browser extension could read it;
- every new admin function has to remember its own guard.

The owner doesn't want a privileged surface on the web, even an authenticated one.

## The design

**1. No privileged public functions.**
- All 15 functions become `internalQuery`, `internalMutation` or `internalAction`, and lose their `key` argument.
- `isConsoleKey` and `consoleOnly` are deleted. `CONSOLE_KEY` is no longer read, and is removed from prod afterwards with `npx convex env remove --prod CONSOLE_KEY`.
- Internal functions can be reached only with deployment admin credentials: the deploy key, the Convex CLI, or the Convex dashboard behind the owner's Convex login.

**2. The Convex dashboard covers occasional operations from anywhere, the phone included.** Granting credit, changing pools or margin, `lockAll` and a refit are each one function call there. No code is needed for this; the doc says how.

**3. A console that runs only on the owner's machine.**
- `npm run console`, in `web/`:
  - loads `../env` (`CONVEX_DEPLOY_KEY`, `PUBLIC_CONVEX_URL`, as `./deploy` does);
  - runs `vite dev --mode admin --host 127.0.0.1 --strictPort`;
  - opens `/console`.
- **The local endpoint:** a Vite plugin in `vite.config.ts`, registered only when `mode === 'admin'`, adds `POST /__admin`.
  - It runs `{ fn, args }` through the admin client in `scripts/admin.ts` (`setAdminAuth(CONVEX_DEPLOY_KEY)`), only for functions on an explicit allow-list: the 15 above, `economy.calibrationRows`, and nothing else.
  - It answers JSON `{ ok: true, value }` or `{ ok: false, error }`, where `error` is a ConvexError's data or message text.
- **The checks live in a pure module** (`scripts/console-proxy.ts`), so they can be tested:
  - `Content-Type` must be `application/json`. A cross-site request with that type needs a CORS preflight, which the endpoint never grants.
  - The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`, which stops DNS rebinding.
  - The `Origin` header must be absent or be the same origin.
  - `fn` must be on the allow-list.
  - The deploy key never reaches the browser.
- **Production:**
  - `vite build` never runs `configureServer`, so the endpoint can't exist there.
  - The /console page renders its console only when `import.meta.env.MODE === 'admin'`, through a dynamic import that is compiled out of the production build. In production the route shows the site's not-found page.
  - The built `build/` folder contains no console code; a test checks that.
- **The UI:** the console keeps today's sections (switches, spend, films, by kind, generations, economy, estimator, the library tools). It calls `/__admin` through `adminQuery` / `adminMutation` helpers (`src/lib/admin.ts`) instead of convex-svelte.
  - Queries refresh every 15 s and after each mutation; there's no live subscription.
  - The key form and `localStorage` key go.
  - `LibraryAdmin.svelte` and `ProviderRomanization.svelte` move to the same helpers and lose their `consoleKey` prop.
- **Push alerts:**
  - Subscribing from the local console registers a subscription for the localhost origin. It works while that browser runs, and clicks open the local dev server.
  - Subscriptions made earlier from the public site stay stored and keep receiving alerts, because `notify` sends to every stored subscription.
  - The site's service worker keeps its push handler.

**4. Calibration from prod without an export.**
- `npm run admin:calibrate`, in `web/` with `../env` loaded, reads prod's finished jobs through a new internal query, `economy.calibrationRows`. The query is paginated and reads at most 200 jobs a page.
- It infers a `Q` for each job that has none (jobs from before round 2) and fits with `estimator.fit`. It then prints:
  - the fitted rates, `low`, `high` and `cpm`;
  - n and R² per kind;
  - a ready-to-paste `DEFAULT_ESTIMATOR` literal.
- It writes nothing: the owner or Claude pastes the result.
- **How the `Q` is inferred** (documented as an approximation, used only for the defaults):
  - `minutes`;
  - `transcriber` set when `generated` includes `src`;
  - `srcChars ≈ words × 6 + srcCues × 40`, from the job's entry: the raw SRT text plus a per-cue overhead for the index and timing lines;
  - `srcGuessed: true`;
  - `mms`: not transcribed and not an addition;
  - `aids` from `hasLlmAids(lang)`;
  - `translations` = (`trLanguage` ? 1 : 0) + (gloss ? 1 : 0).
- **Costs by kind** come from the job's `spend` rows. For jobs from before the split, reading-aid spend is still inside `align`, so the `readings` and `align` fits are flagged in the output as mixed for old jobs.

## Not changed

- The pipeline and the public site's behaviour.
- The economy.
- `./deploy`.
- CI. It never had `CONSOLE_KEY`; its deploy key is what the release scripts already use through `scripts/admin.ts`.

## Testing

- **Convex specs:** they call the converted functions through `internal.*`. A new test checks that no public function takes a `key` argument, by scanning the generated `api` against `internal`.
- **`console-proxy` unit tests:**
  - a wrong `Content-Type`, `Host` or `Origin` is refused;
  - a function off the allow-list is refused;
  - an allowed call is passed to the client with its args;
  - errors are mapped to `{ ok: false }`.
- **Build test:** after `vite build`, no file in `build/` contains the console's marker strings (`__admin`, `Refit now`).
- **Live check:** against a local Convex backend, as earlier tasks did, never prod. Check that `npm run console`:
  - shows the console;
  - grants credit;
  - changes the pools;
  - runs a library action;
  - and that a production `vite preview` 404s `/console`.
- **Calibration:** unit tests of the `Q` inference and of the script's output against fixture rows.
