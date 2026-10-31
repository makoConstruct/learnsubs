# Learnsub layers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Price the add-gloss flow, remove JSON learnsubs, and split each sealed learnsub into a family of immutable source and translation layers, with automatic joining and several sources per family.

**Architecture:** `entries` become families and `files` their members, both largely unchanged. Two new tables and one R2 object per layer replace `timingsKey`. A loader assembles layers into today's v3 `Timings`, so the player, `.ass` export and cowatch don't change.

**Tech Stack:** SvelteKit 5, Convex, Cloudflare R2, Python pipeline on Modal, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-10-31-learnsub-layers-design.md`

## Global Constraints

- The five parts ship separately, in order. Each ends with the user pushing; agents never push to `main` or run `./deploy`.
- Before adding or rewording any message, show the user the exact English and get a yes. Approved so far: `Transcribed {date}`, `Supplied subtitles {date}`.
- Every message change applies to all 77 languages and `messages/sources/`. Claude writes translations itself, never a translation service. `node --import tsx scripts/check-catalogue.ts` in `web/` must report 0 problems.
- No public Convex function does admin work. Retirement and regeneration are internal.
- Wire and format changes are hard cutovers: bump the version, no compatibility flags.
- Layers are immutable. Nothing regenerates automatically. Migration never does paid generation.
- Never expose an uploader or a file name on a layer. Signed URLs and keys never reach logs (`safeError`).
- Temporary work products go in `/Users/jmz/git/learnsubs/work/<task>/`.
- Run the narrowest check that proves a change. In `web/` with `PUBLIC_CONVEX_URL=http://127.0.0.1:3210`: `npx vitest --run <file>`, `npm test`, `npm run check`, `npx tsc --noEmit -p convex/tsconfig.json`. Say how long anything over 2 minutes will take, and ask first. Python: `./deploy --test`.

**Not planned:** the console action the spec allows for regenerating a layer. Publishing already handles a newer gloss becoming current (Task 9), so it can be added when an engine change calls for it.

## Review Focus

1. The free pool empties between the offer showing and the click on Add gloss: the viewer sees the new figure and isn't charged. Test in Task 1.
2. A word with empty character runs, a unit with partial readings, or `unknown` provenance survives split and assemble exactly. Test in Task 6.
3. A migration interrupted after uploading but before committing resumes without duplicate layers. Test in Task 8.
4. Cowatch changes film to a family with layers (`next-film.ts`) and plays it. Test in Task 7.
5. A viewer switches source mid-playback: the playhead stays where it was. Test in Task 14.

---

# Part 1: Paid gloss

### Task 1: Price the addition before the click

**Approved English:**

- `watch.gloss.explain`, reworded: "A gloss is a very literal automated translation of each spoken line, animated word by word like the others. Once added, it can be alongside a human-created translation, or by itself. Its literalism may be beneficial for language learning."
- `watch.gloss.signIn`, new: "Sign in to add this {language} gloss translation."
- `site.you.lineGloss`, new: "Added a {language} gloss to “{title}”"

The price lines reuse `make.get.offerPaid`, `offerCredit`, `offerAnon` and `offerAccount`.

**Files:**
- Modify: `web/convex/economy.ts` (`offer`, `statement`), `web/src/routes/watch/+page.svelte`, `web/src/routes/you/+page.svelte`, message catalogues
- Test: `web/convex/economy.spec.ts`, `web/e2e/subtitle-offsets.spec.ts`

**Interfaces:**
- Produces: `economy.offer` takes optional `addition: boolean`. `economy.statement` lines gain `target?: string` for jobs with `baseEntry`.

- [ ] **Step 1: Write the failing tests**

In `economy.spec.ts`, `it('prices an addition as start would decide it')`: with the free pools empty and a signed-in user, `offer` with `addition: true` returns `kind: 'paid'` with `high` equal to `range(jobQ({ ..., addition: true }, cpm), ...).high`, and `addTranslation` with `upTo: high` succeeds.

In `subtitle-offsets.spec.ts`, with the fake `economy:offer` returning `paid` and `high: 20000`: the price line is visible beside the button, and clicking sends `upTo: 20000`. With `signIn` the button is disabled and the sign-in link goes to `/you`. With `jobs:addTranslation` throwing `make.costChanged`, the error shows, the button is still there, and no navigation happens.

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest --run convex/economy.spec.ts`, then `npx playwright test e2e/subtitle-offsets.spec.ts -g "gloss"`
Expected: FAIL.

- [ ] **Step 3: Implement**

`offer`: pass `addition: a.addition ?? false` to `jobQ`. Watch: `useQuery(api.economy.offer, () => missingLanguage && entry.data ? { lang: entry.data.lang, minutes: entry.data.minutes, srcChars: 0, trChars: 0, hasSrcSubs: false, hasTrSubs: false, addition: true } : 'skip')`. `addGloss` sends `upTo: offer.data?.kind === 'paid' ? offer.data.high : 0`. The button is disabled while the offer is loading or is `signIn` or `credit`. `statement` adds `target` from the job, and `/you` shows `site.you.lineGloss` when present. Remove the "free-only" comment at `watch/+page.svelte:143`.

- [ ] **Step 4: Run the tests, `npm run check`, and the catalogue check**

Expected: PASS, 0 errors, 0 problems in 77 languages.

- [ ] **Step 5: Commit**

```bash
git add web docs
git commit -m "Add gloss shows its price, and takes payment"
```

# Part 2: Remove JSON and retire unopenable entries

The retirement and the code removal must land in this order: the release refuses to run while unopenable entries remain.

### Task 2: Find and retire unopenable entries

**Files:**
- Modify: `web/src/lib/learnsub/upgrade-library.ts`, `web/convex/upgrades.ts` (`inventory`), `web/convex/entries.ts`, `web/scripts/deploy-release.ts`, `web/package.json`
- Create: `web/scripts/library-retire.ts`
- Test: `web/src/lib/learnsub/upgrade-library.spec.ts`, `web/convex/library.spec.ts`

**Interfaces:**
- Produces: `findUnopenable(backend: UpgradeBackend, transport?: typeof fetch): Promise<{ no: number; reason: 'unsealed' | 'noKey' | 'noText' | 'unreadable' }[]>`. Internal mutation `entries.retire({ no })`.

- [ ] **Step 1: Write the failing tests**

`upgrade-library.spec.ts`: `findUnopenable` over a fake backend with one good sealed entry, one unsealed, one sealed with `blocked`, and one whose payload has `texts: null`, returns the last three with `unsealed`, `noKey`, `noText`.

`library.spec.ts`: `it('retires an entry, its rows and its objects')`: after `entries.retire`, the entry and its `files`, `entryKeys`, `entryMedia` and `entryRevisions` rows are gone, its library row updates, `deleteObject` got its `timingsKey` and revision keys, and the next entry's number is still higher.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

`retire` shares `remove`'s body and also schedules `upgrades.deleteObjects` with the entry's object keys. `library-retire.ts` follows `library-upgrade.ts`: it prints the list by default, and needs `--apply` to retire. It prints numbers and reasons only. `deploy-release.ts` calls `findUnopenable` in `migrate` and throws, naming the count and `npm run library:retire`, when any remain. Add the `library:retire` script.

- [ ] **Step 4: Run the tests**

- [ ] **Step 5: Commit**

- [ ] **Step 6: Hand over to the user**

Tell the user to push, then run `npm run library:retire` and read the list, then `npm run library:retire -- --apply --entries <numbers>`. `unreadable` entries are resolved by hand (`web/README.md`). Agents can't read prod. Wait for them to report it empty before starting Task 3.

### Task 3: Remove JSON upload and download

**Files:**
- Modify: `web/src/routes/watch/+page.svelte`, `web/src/routes/job/[id]/+page.svelte`, `web/src/lib/render/Player.svelte`, `web/src/lib/DownloadMenu.svelte`, `web/src/lib/library/metadata.ts`, `web/src/lib/learnsub/versions.ts`, message catalogues
- Delete: `web/src/lib/library/backup.spec.ts`
- Test: `web/e2e/player.spec.ts`, `plain-player.spec.ts`, `subtitle-offsets.spec.ts`, `cowatch.spec.ts`

- [ ] **Step 1: Move the browser tests off JSON**

Each spec that does `setInputFiles` on `input[type=file][accept^=".json"]` opens `/watch?entry=1` instead, with its fake `entries:byNo`, `compatibility:fileAccess` and `entries:timingsUrl` serving the same timings, sealed. Delete the tests that exist only to check upload or download of JSON (`old.timings.json`, `dual.timings.json`, `episode.timings.json`).

Add a test: `it('keeps a manual subtitle offset for this file across a reload')`.

Run: `npx playwright test e2e/subtitle-offsets.spec.ts e2e/player.spec.ts e2e/plain-player.spec.ts`
Expected: FAIL only on the new test. `cowatch.spec` is slow: run its touched tests one at a time.

- [ ] **Step 2: Remove the feature**

From `/watch`: `chooseTimings`, `downloadTimings`, both JSON drop zones, the fallback `DownloadMenu`. `plain` becomes `no === null`. From `/job`: `saveTimings`. `DownloadMenu` loses `backup`, and `Player` loses `downloadBackup`. Remove `withMedia` and `media` on `Timings`.

Player: `plain-subs:` stores the offset for plain videos only (`Player.svelte:93-96`). Store and restore it for learnsubs too, under the same fingerprint key.

Remove `site.downloadBackup`, `watch.learnsub.choose`, `watch.learnsub.chooseHint`, `watch.fail.saveTimings`, `watch.fail.fileProblem` from every catalogue and source.

- [ ] **Step 3: Run the specs, `npm test`, `npm run check` and the catalogue check**

Expected: PASS.

- [ ] **Step 4: Commit**

### Task 4: Remove rebuilding text from a viewer's subtitles

**Files:**
- Modify: `web/src/lib/render/timings.ts`, `web/src/lib/render/build.ts`, `web/src/lib/saveas.ts`, `web/src/routes/watch/+page.svelte`, `web/src/routes/job/[id]/+page.svelte`, `web/src/lib/cowatch/next-film.ts`, message catalogues
- Modify tests: `timings.spec.ts`, `current-timings.spec.ts`, `readings.spec.ts`, `pagination.spec.ts`, `next-film.spec.ts`
- Create: `web/src/lib/render/fixtures/B_kaworu.texts.timings.json`

**Interfaces:**
- Produces: `rebuild(t: Timings, selection?: number): { learnsub: Learnsub }`. `learnsubAss(t: Timings, th?: Theme, selection?: number): { ass: string }`.

- [ ] **Step 1: Make the fixture and change the specs to the new signatures**

Generate the fixture once with today's `withTexts` and the fixture `.srt` files, before removing it. Delete tests of cue matching. Keep `readings`, `pagination` and unit-building tests, on the fixture.

Run: `npx vitest --run src/lib/render`
Expected: FAIL on signatures.

- [ ] **Step 2: Remove the path**

From `timings.ts`: `matchTrack`, `TrackMatch`, `match`, `texts`, `subs`, `withTexts`, `hasTexts`, `isTimings` if unused. From `build.ts`: `videoSubs`. From `saveas.ts`: `rememberSubs`, `recallSubs`, `KeptSubs`. From `/watch`: `subs`, `chooseSubs`, the mkv scan, and the prompts. `ready` is `timings !== null`. From `/job`: `subs`, `chooseFiles`, `missingTexts`, `make.job.chooseVideoOrSubs` drop zone, and the `fp` state if nothing else reads it. `.mkv` reading in `/get` and plain-mode `embedded` stay.

Remove `watch.subs.choose`, `watch.subs.hint`, `watch.subs.noMatch`, `make.job.chooseVideoOrSubs`, `make.job.orBothSubs`, `watch.cueSummary`, `watch.cueCount`, `watch.readingVideoSubtitles`.

`forgetData` in `saveas.ts` keeps clearing old `subs:` keys.

- [ ] **Step 3: Run `npm test`, `npm run check` and the catalogue check**

- [ ] **Step 4: Commit**

# Part 3: Layers

### Task 5: Tables and queries

**Files:**
- Modify: `web/convex/schema.ts`, `web/convex/entries.ts`, `web/src/lib/learnsub/versions.ts`
- Test: `web/convex/layers.spec.ts` (create)

**Interfaces:**
- Produces, schema:
  ```
  sources: entryId, kind: 'transcript'|'subtitles', object: string, engine: v.record(v.string(), v.string()),
           anchorOffsetSeconds: number, cues: number, words: number, jobId?: Id<'jobs'>   index by_entry
  translations: sourceId, entryId, kind: 'gloss'|'subtitles', language: string, object: string,
           engine: v.record(v.string(), v.string()), cues: number, units: number, current: boolean,
           jobId?: Id<'jobs'>   indexes by_source, by_entry
  ```
- Produces, public queries:
  - `entries.layers({ entryId })`: `{ sources: { _id, kind, createdAt, cues, words, translations: { _id, kind, language, cues, createdAt }[] }[] }`, with current translations only and no object keys.
  - `entries.layerUrls({ sourceId })`: `{ source: string, translations: string[] } | null`, signed, current translations only.
- Produces: `LAYERS_VERSION = 4` in `versions.ts`, the job and pipeline format. `Timings` stays version 3 in memory.

- [ ] **Step 1: Write the failing test**

`layers.spec.ts`: `layers` returns kinds, dates and counts, never `object`, `engine` or `jobId`, and hides a non-current translation. `layerUrls` returns only current translations.

- [ ] **Step 2: Run, confirm failure, implement, run again**

Old entry fields stay, made optional, until Task 9.

- [ ] **Step 3: Commit**

### Task 6: Split and assemble

**Files:**
- Create: `web/src/lib/learnsub/layers.ts`, `web/src/lib/learnsub/layers.spec.ts`, `learnsubs/layers.py`, `tests/test_layers.py`

**Interfaces:**
- Produces, TypeScript:
  ```ts
  type SourceWord = { cue: number; runs: number[]; start: number | null; end: number | null; read?: [string, string] };
  type SourceLayer = { format: 'learnsub-source'; version: 4; lang: string; cues: Cue[]; texts: string[]; words: SourceWord[] };
  type TranslationUnit = Omit<TimingUnit, 'src' | 'read'> & { src: number[] };
  type TranslationLayer = { format: 'learnsub-translation'; version: 4; kind: TranslationKind; language: string;
    provenance: Translation['provenance']; cues: Cue[]; texts: string[]; units: TranslationUnit[] };
  splitTimings(t: Timings): { source: SourceLayer; translations: TranslationLayer[] };
  assembleTimings(s: { lang: string; audioTrack?: number; subtitleOffsetSeconds?: number; source: SourceLayer; translations: TranslationLayer[] }): Timings;
  ```
- Produces, Python: `split(timings: dict) -> tuple[dict, list[dict]]` with the same shapes.

A word's identity is `[cue, runs, start, end]`. Two identical tuples are the same word: they assemble back identically. A unit's `read` is present in v3 only when some word in it has a non-empty reading, so assemble it only then.

- [ ] **Step 1: Write the failing tests**

`it('round-trips exactly')`: `assembleTimings(splitTimings(t))` deep-equals `t` for `B_kaworu.texts.timings.json`, for a two-translation fixture, and for these cases:
- a word with `runs: []` and null times
- a unit where one word has a reading and another has `['', '']`
- `provenance: 'unknown'`

`it('keeps each word once')`: two translations over one source give `words.length` equal to the source's word count, and the second translation's `src` are indexes.

`test_layers.py`: splitting the fixture gives JSON equal to the TypeScript output. Commit that output as `web/src/lib/render/fixtures/B_kaworu.layers.json`, read by both.

- [ ] **Step 2: Run, confirm failure, implement, run again**

Run: `npx vitest --run src/lib/learnsub/layers.spec.ts` and `./deploy --test`

- [ ] **Step 3: Commit**

### Task 7: Read layers everywhere

**Files:**
- Modify: `web/src/lib/learnsub/open-entry.ts`, `web/src/routes/watch/+page.svelte`, `web/src/routes/job/[id]/+page.svelte`, `web/src/routes/entry/[no]/+page.svelte`, `web/src/lib/sealed.ts`, `web/convex/economy.ts` (calibration rows), `web/scripts/calibrate.ts`
- Test: `web/src/lib/learnsub/open-entry.spec.ts`, `next-film.spec.ts`, `e2e/subtitle-offsets.spec.ts`

**Interfaces:**
- Consumes: Task 5 queries, Task 6 `assembleTimings`.
- Produces: `openEntry(client, entry, file, fp, sourceId?)`, returning `OpenedEntry` as now plus `sourceId`. `unsealLayer(data: ArrayBuffer, keyHex: string): Promise<unknown | null>`: `unseal` with no v3 upgrade.

- [ ] **Step 1: Write the failing tests**

`open-entry.spec.ts`: given one source with two translations served by a fake client, returns assembled `Timings` with both. `null` from `unsealLayer` raises the existing not-this-file error, so `MatchCandidates` still appears.

`next-film.spec.ts`: `learnsubFilm` on a family with layers returns a `learnsub` with its units.

- [ ] **Step 2: Implement**

`openEntry` fetches `layers`, takes the only source (the chooser is Task 14), fetches `layerUrls`, and unseals in parallel. The job page uses `openEntry` too, replacing its own loading. The entry page reads counts from `entries.layers`, and shows `site.entry.transcript` when the source's kind is `transcript`. Calibration rows read `srcCues` and `words` from the job's source row.

Reading can land only with Task 8's migration, in the same release.

- [ ] **Step 3: Run the specs and `npm run check`, then commit**

### Task 8: Migrate the archive

**Files:**
- Modify: `web/src/lib/learnsub/upgrade-library.ts`, `web/convex/upgrades.ts`, `web/scripts/deploy-release.ts`, `web/scripts/library-upgrade.ts`
- Test: `web/src/lib/learnsub/upgrade-library.spec.ts`, `web/convex/upgrades.spec.ts`

**Interfaces:**
- Consumes: `splitTimings`, `assembleTimings`.
- Produces: `upgrades.prepare` returns `{ uploads: { role: string; key: string; url: string }[] }`, with object keys under `learnsubs/layers/{entryId}/{uuid}/`. `upgrades.commit({ entryId, sourceKey, source, translations })` inserts the rows atomically if `timingsKey` is unchanged.

- [ ] **Step 1: Write the failing tests**

`it('splits an entry into layers and checks the result before committing')`: the upgrade uploads one source and one object per translation, and refuses to commit if `assembleTimings` differs from the original. Kind is `transcript` when `generated` includes `src`, otherwise `subtitles`. Engine is `{ unknown: 'migrated' }`.

`it('resumes after an upload with no commit')`: a second run after a failed commit makes one source row, and schedules deletion of the first attempt's objects.

`it('is current once it has a source')`: `inventory` reports `ready` for an entry with a `sources` row.

- [ ] **Step 2: Implement**

Reuse `reserve`'s superseded-attempt cleanup. `current` in `deploy-release.ts` compares with `LAYERS_VERSION`. Dry run and `--require-current` behave as now.

- [ ] **Step 3: Run the specs, then commit**

### Task 9: Write layers from the pipeline

**Files:**
- Modify: `learnsubs/serve.py`, `learnsubs/addition.py`, `web/convex/jobs.ts`, `web/convex/http.ts`, `web/convex/settings.ts`, `web/src/routes/get/+page.svelte`, `web/convex/schema.ts`
- Test: `tests/test_addition.py`, `tests/` serve tests, `web/convex/jobs.spec.ts`, `web/convex/jobs-lifecycle.spec.ts`

**Interfaces:**
- Produces, `done` event:
  ```
  { type: 'done', formatVersion: 4,
    source?: { key, kind, engine, cues, words },
    translations: [{ key, kind, language, provenance, engine, cues, units }], titleSrc?: string, edition: string }
  ```
  `source` is absent for an addition.
- Produces: output roles `source`, `translation-0`, `translation-1`, stored at `learnsubs/jobs/{jobId}/{role}.lse`. `jobs.addTranslation({ sourceId, fp, size, key, target, upTo })`. Job fields `sourceId`, replacing `baseEntry` and `baseKey`. `ENGINES` dict in `serve.py`, one hand-updated string per stage, including `MODEL` from `gloss.py`.

- [ ] **Step 1: Write the failing tests**

`jobs.spec.ts`:
- A `done` for a new job creates the entry, one source and its translations, with `jobId` and `engine`.
- An addition inserts one translation and leaves the source alone.
- Two additions in different languages on one source both publish. A second in the same language is refused while the first runs.
- A gloss arriving when one is current flips the old to `current: false`.

`test_addition.py`: `run_addition` builds from a source object alone, and a wrong key still fails before any spend.

- [ ] **Step 2: Implement**

`serve.py` seals `split` output and uploads each. `rebuild_source` takes a source layer. An addition's `base` is the source object's signed URL. `refusal` checks each key against `OUTPUT_KEYS`. `jobs.create` stops accepting `formatVersion` below 4, and `/get` sends `LAYERS_VERSION`. Remove the v1 and v2 branches of `run`.

- [ ] **Step 3: Run `./deploy --test`, `npm test`, `npm run check`, then commit**

- [ ] **Step 4: Hand over to the user**

Tasks 7, 8 and 9 deploy as one release: Convex and the pipeline move together, under the existing pause. Run the migration dry run against a copy of real sealed entries first. Tell the user this is what deploys, and that old blobs stay until Task 10.

### Task 10: Drop the old layout

Only after the user confirms prod has been running on layers.

**Files:**
- Modify: `web/convex/schema.ts`, `web/convex/cleanup.ts`, `web/convex/entries.ts`, `web/convex/upgrades.ts`, `learnsubs/timings.py`, `web/src/lib/learnsub/`, `DESIGN.md`, `README.md`
- Delete: `web/src/lib/learnsub/v1-to-v2.ts`, `v2-to-v3.ts`, `web/src/lib/learnsub/upgrade-library.ts` once nothing imports them

- [ ] **Step 1: Clear in one release**

`cleanup.ts` deletes old objects and clears `timingsKey`, `translations`, `srcCues`, `enCues`, `words`, `units`, `formatVersion`, `sealed`, `generated`, drops `entryRevisions` and `upgradeAttempts` rows, and clears `outputs` from Convex rows still holding it.

- [ ] **Step 2: Remove the fields in the next release**

After cleanup has run, remove them from `schema.ts`, along with `timings.py`'s `to_v2` and `legacy_v1`. `validateV3` stays, because the in-memory shape is still v3. Rewrite `DESIGN.md`'s "keeps learnsubs sealed" and "One current format" sections for layers.

- [ ] **Step 3: Run `npm test`, `npm run check`, `./deploy --test`, then commit each release separately**

# Part 4: Automatic joining

### Task 11: Test the matcher on real media

The fingerprint ignores language, so two tracks of a dual-audio film with the language check bypassed show how two same-language dubs would look. No same-language pair is needed.

**Files:**
- Create: `web/e2e/match-real-media.spec.ts`
- Modify: `docs/library-validation.md`, `web/playwright.config.ts` (its slow list)

- [ ] **Step 1: Write the spec**

Skipped unless `E2E_SLOW=1` and `MATCH_A`, `MATCH_B`, `MATCH_TRACK_A`, `MATCH_TRACK_B` are set. It runs `probeMedia`, `fingerprintAudio` on `referenceWindows`, then `assessCompatibility`, treating both tracks as one language, and logs status, reason and each window's best score.

- [ ] **Step 2: Run it**

Needs a dual-audio film from the user. Media handling follows the user's notes: copy to jmzmac and drive Chrome there, not on jmzbook. Pairs: the film's two tracks; a true re-encode as a control; original against commentary if a commentary exists. Expected: `incompatible` or `unverified` for different tracks, `compatible` for the control.

- [ ] **Step 3: Record the numbers in `docs/library-validation.md` and report them**

If a wrong pair is accepted, stop and bring the numbers to the user. Thresholds change before Task 13 ships.

### Task 12: Per-track lookup

**Files:**
- Modify: `web/convex/entries.ts`, `web/convex/jobs.ts` (`addEntry`), `web/src/routes/get/+page.svelte`, `web/src/lib/media/archive-match.ts`, `web/src/lib/picked.svelte.ts` (comment)
- Test: `web/convex/compatibility-reuse.spec.ts`, `web/e2e/library-creation.spec.ts`

**Interfaces:**
- Produces: `entries.byFile({ fp, keyId })` returns `{ entry, audioTrack: number | null }[]`. New `files` rows always carry `audioTrack`.

- [ ] **Step 1: Write the failing tests**

`compatibility-reuse.spec.ts`: a fingerprint with rows in two families returns both with their tracks, and another key's row stays hidden.

`library-creation.spec.ts`: a dual-audio file known for track 1 shows Found while track 1 is selected, and the Make form when track 2 is.

- [ ] **Step 2: Implement**

`/get`'s `view` is `found` when a row's `audioTrack` is the selected track, or null. `archive-match.ts`'s `exactCopy` takes the first row. Show the audio and language selectors on the Found view, using existing messages.

- [ ] **Step 3: Run, then commit**

### Task 13: Check automatically, and register automatically

**Files:**
- Modify: `web/src/lib/media/MatchCandidates.svelte`, `web/src/lib/media/compatibility.ts`, `web/convex/compatibility.ts`, `web/src/routes/watch/+page.svelte`, message catalogues
- Test: `web/src/lib/media/compatibility.spec.ts`, `web/e2e/library-creation.spec.ts`, `web/e2e/subtitle-offsets.spec.ts`

- [ ] **Step 1: Write the failing tests**

`compatibility.spec.ts`: both tracks tagged and different is `incompatible`. One track `und` goes on to the fingerprint, with the viewer's selected language passed as `language`.

`library-creation.spec.ts`: with identity and language set and a candidate that has windows, `compatibility:assess` runs with no click. `compatible` navigates to `/watch?entry=N`, and `incompatible` leaves the form usable and shows nothing blocking. Changing the audio track aborts a running check.

`subtitle-offsets.spec.ts`: an exact-file open of an entry with no reference calls `compatibility:registerEntry` once, with no button. A failure there doesn't interrupt playback.

- [ ] **Step 2: Implement**

`MatchCandidates`: an effect checks candidates in order, at most `MAX_AUDIO_CHECKS` from `archive-match.ts`, and the button and `site.match.check` go. Keep the wrong-match report. Share the assess call with `archive-match.ts`'s `sameTitleSameAudio` instead of a second copy.

Remove the `watch.register.*` messages and the `<details>` block. Registration runs as a background effect.

- [ ] **Step 3: Run, run the catalogue check, then commit**

# Part 5: Several sources

### Task 14: Chooser and default source

**Files:**
- Create: `web/src/lib/learnsub/source-choice.ts`, `source-choice.spec.ts`
- Modify: `web/src/lib/learnsub/open-entry.ts`, `web/src/routes/watch/+page.svelte`, message catalogues
- Test: `web/e2e/subtitle-offsets.spec.ts`

**Interfaces:**
- Produces: `defaultSource(sources: { _id: string; kind: 'transcript' | 'subtitles'; createdAt: number; translations: { language: string }[] }[], viewer: string, remembered: string | null): string`. `sourceOffset(member: number, source: number): number`, returning `member - source`.

Messages (approved): `watch.source.transcribed`: `Transcribed {date}`. `watch.source.supplied`: `Supplied subtitles {date}`.

- [ ] **Step 1: Write the failing tests**

`source-choice.spec.ts`, one test per rule in spec order:
- A remembered source wins, if it still exists.
- Then a source with the viewer's language.
- Then `subtitles` over `transcript`.
- Then the newest.

`sourceOffset(1.5, 0.5) === 1`.

`subtitle-offsets.spec.ts`:
- One source shows no chooser.
- Two show the kind and a date, and never a file name.
- Choosing one reloads its translations with `currentTime` unchanged.
- The choice survives a reload.
- The add-gloss offer follows the selected source's translations.

- [ ] **Step 2: Implement**

Remember under `learnsub-source:{entryId}` in localStorage. `openEntry` applies `sourceOffset` to `subtitleOffsetSeconds`. Part 3 sets `anchorOffsetSeconds: 0`, so this is the first real use. Keep the `Player` mounted across a switch, and swap its `learnsub`.

- [ ] **Step 3: Run, run the catalogue check, then commit**

### Task 15: Make a new source in a family

**Gate.** Show the user the Found view's link text before starting. Proposed: "Make another version".

**Files:**
- Modify: `web/convex/jobs.ts`, `web/src/routes/get/+page.svelte`, `learnsubs/serve.py`, message catalogues
- Test: `web/convex/jobs.spec.ts`, `tests/` serve tests, `web/e2e/library-creation.spec.ts`

**Interfaces:**
- Consumes: `done` from Task 9. `source` is present and `entryId` is set on the job.
- Produces: `jobs.create` takes optional `entryId: Id<'entries'>` and `anchorOffsetSeconds: number`. `key` is then the family key the browser unwrapped.

- [ ] **Step 1: Write the failing tests**

`jobs.spec.ts`:
- A job with `entryId` publishes a second source on that entry, with no new entry number, and `anchorOffsetSeconds` from the job.
- The estimate and admission match a new family's for the same inputs.
- A job for an entry that no longer exists fails without charging.

Serve test: a job with `entryId` whose `key` doesn't open that entry's source fails before any spend.

`library-creation.spec.ts`: Found's link opens the form with identity locked to the entry's work, and Start sends `entryId`.

- [ ] **Step 2: Implement**

`/get` holds a `makingFor` entry set by the link. The identity picker is hidden for it. `addEntry`'s branch in `report` inserts the source against `job.entryId`, not a new entry. The pipeline fetches the existing source object and unseals it, as the key check. A `files` row isn't added: the file is already a member.

- [ ] **Step 3: Run `npm test`, `npm run check`, `./deploy --test`, the catalogue check, then commit**
