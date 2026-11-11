# learnsubs

## Economic model: pre-economic phase (best effort)

Accounts, credits, ledgers, unlocks, rewards and generation history are being designed and tested in rounds. Until the
user says otherwise, this is pre-revenue and nobody has expectations: everything is built and carried over on a
best-effort basis. Don't hold this work to the strictness real money will need later:

- Credit balances, ledger rows, unlocks and history may be reset, migrated lossily or wiped between iterations. Don't
  write backfills, continuity guarantees or compatibility shims for earlier economic data, and don't infer ownership
  or attribution for existing jobs/entries.
- Don't add reconciliation tooling, audit/provenance trails, receipt tables, reversal chains or multi-state
  dispatch/settlement machines to make the money "correct". Cheap idempotency (deterministic keys, a sequence number
  on the row) is fine; anything heavier needs the user's ask.
- Prefer the leanest schema that lets the model be changed quickly. Drop or reshape fields instead of carrying
  legacy variants alongside them.
- Strictness starts when real money is taken (e.g. Stripe live mode). The user will announce that; agents don't
  decide it has begun. Docs that describe strict requirements for real money are targets for later, not rules for
  now.

Still real now: provider spend (keep the console locks and spend alerts working), secrets and file keys, and what the
public archive and job pages give away about people (fingerprints, filenames, logs). The people in a cowatch session
are watching together and may see the film's details (title, fingerprint): don't hide them from each other.

## Admin

Admin functions are internal-only: never add a public Convex function that does admin work. The console runs locally
(`npm run console` in `web/`, using `../env`); it isn't part of the deployed site.

## Translating the site

Don't rely on machine-translation services or other models (DeepSeek, Gemini, translation APIs) for the site's
catalogues (`web/src/lib/i18n/messages/<code>.json`). In 2026-10 the generated catalogues passed every automatic check and
were still largely wrong: Georgian mostly Russian, Albanian and Irish invented words, Serbian in the wrong script, "peer"
as "enemy", "could not" as "was able to". Claude writes and reviews translations itself, reading every changed message
against its English (`messages/en/*.json`) with the language's grammar, register and terminology in mind (how `{language}`
names fit, plural categories, one term per concept), keeps `messages/sources/<code>.json` equal to the English each
message was written from, and runs `node --import tsx scripts/check-catalogue.ts <code>` (in `web/`), which must report
0 problems. Say plainly where your command of a language is weak.

The catalogues are in two tiers (DESIGN.md, "Languages"). When English changes, update the languages in `EVERY_CHANGE`
(`web/scripts/catalogue.ts`; those marked `"site": "every"` in `learnsubs/langs/languages.json`) the same way, in the same change. Leave the others as they are: a new message shows in
English and a reworded one keeps its older translation until the user asks for a batch, which brings whole catalogues
up to date (`check-catalogue.ts --behind` names what each lacks). The checker counts those as behind, not as problems.
An older translation that no longer takes its English's arguments is a problem: take the message out of that
catalogue and its `sources` file, so English shows.

Every new message is still written in 77 languages in the end, so the bar for adding text is high. Before adding or rewording
any translatable message, show the user the exact English and ask; don't add it as part of a change they approved in
general terms. Prefer no text: a label the layout already explains, an existing message, or an untranslated technical
term (TURN, NAT, kb/s). Hints, notes and explanations especially need the user's yes. An error the viewer can't act on
gets no message at all: it is a code (`fault` in `web/convex/errors.ts`, `Fault` in `web/src/lib/fault.ts`, a
`FailureCode` when watching together), shown after the general sentence and carried in problem reports.

## Tests

Run the narrowest check that proves the change. Before starting anything that will take more than about 2 minutes, say
how long it will take and ask.

- In `web/`: `npm run check` and `npm test` (vitest) are quick. For a layout or styling change, a screenshot of the
  affected state is the test.
- e2e runs against a running dev server and the Convex backend in `web/.env.local`:
  `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/<file>:<line>`. Most specs take seconds a test.
- `cowatch.spec` and `peer-relay.spec` pass films between browsers over WebRTC, 30 s or more a
  test (all of cowatch.spec is about half an hour). `playwright.config.ts` skips them unless `E2E_SLOW=1`; run them one
  test at a time (`file:line` or `-g`), and the whole set only when the user asks.

## Shipping to prod

GitHub CI (`.github/workflows/deploy.yml`) deploys prod on every push to `main`, for each target whose sources changed:

- `web`: tests, then Convex functions (prod `usable-guineapig-437`) and the Worker at learnsubs.dreamshrine.org
- `pipeline`: the Modal apps `learnsubs-ctc` and `learnsubs-pipeline` (`learnsubs/serve.py` ships the whole `learnsubs`
  package); `./deploy --test` runs the offline Python tests CI runs

The user pushes, Claude doesn't: never push to main or run `./deploy`. When a change to `web/` or `learnsubs/` is finished and
tested, say so and tell the user it's ready to commit and push. `./deploy --status` lists targets with changes not yet on
`origin/main`. A Stop hook (`.claude/hooks/prod-stale.sh`) runs that check at the end of each turn and makes Claude mention it.
`./deploy web|pipeline|all` deploys the working tree by hand (credentials from `./env`), for when CI can't. A failed CI deploy
can be rerun from the Actions tab ("Run workflow" forces a target). The file lists in `./deploy`'s `sources()` and the
workflow's paths filters must match. Changes to Convex env vars, the Modal secret, or the GitHub repo secrets aren't covered:
tell the user which `npx convex env set --prod` / `modal secret` / `gh secret set` commands to run.
