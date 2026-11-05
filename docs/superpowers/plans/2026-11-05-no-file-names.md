# No File Names Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The site stops sending, storing and showing uploaders' file names; matching keeps working by fingerprint and
audio compatibility.

**Architecture:** Pages stop reading `entries.edition` / `jobs.fileName` first, then the server and pipeline stop
writing them and `cleanup.ts` strips old values (push 1); a later push deletes the fields (Task 7). The job page finds
its video through a handle remembered locally per job. Cowatch drops the file name from its wire with a hard cutover.

**Tech Stack:** SvelteKit + Svelte 5 runes, Convex (+ convex-test, vitest), Modal Python pipeline, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-11-05-no-file-names-design.md`

## Global Constraints

- All paths below are relative to `web/` unless they start with `learnsubs/` or `docs/`.
- No new translatable text except the reworded `make.job.locked`: **"The learnsub is locked with a key only its video gives"** (no placeholder).
- Messages deleted: `make.job.kicker`, `site.entry.edition`, `make.get.edition`, `site.work.colEdition`, from `messages/en/*.json`, every `messages/<code>.json` and every `messages/sources/<code>.json`.
- Translations are written by Claude, never by a translation service or another model (CLAUDE.md "Translating the site"); `node --import tsx scripts/check-catalogue.ts <code>` reports 0 problems for every code.
- A visitor's own file name on their own screen stays (`/get`, `/watch`, player drop, error messages, cowatch source's reopen prompt).
- Cowatch cutover: `ROOM_CHANNEL = 'room/2'`, `CHANNEL = 'film/9'`; no compatibility path.
- Never push or deploy; Task 7 waits until the user says push 1 is on prod.
- Commits end with the session's attribution lines if any are given; no model names in commits.

## Review Focus

1. A job page opened in a browser with no remembered handle (Firefox, another machine): the download must still get a usable name (the title, unsafe characters replaced) and dropping the right video must unlock it — Task 2 Step 1 tests `downloadName`.
2. A title with `/`, `:` or `?` (e.g. "Fate/Zero", "Re:Zero") used as a download name — Task 2 Step 1.
3. A `done` event from a pipeline deployed before push 1, still carrying `edition`, arriving after push 1's Convex deploy — Task 4 Step 1 asserts it's accepted and not stored.
4. An episode job's kicker: series episode with season 0 (specials) or a missing episode number must not render "Season 0, episode 0"-style junk — Task 2 Step 1 tests `jobKicker`.
5. A cowatch source reloading after the kept film record expired (`film:` keeps 30 days) — reopen falls back to the unnamed messages; Task 5 Step 1.

---

### Task 1: Reword the locked prompt in every language

**Files:**
- Modify: `src/lib/i18n/messages/en/make.json:47`, every `src/lib/i18n/messages/<code>.json`, every `src/lib/i18n/messages/sources/<code>.json`
- Modify: `src/routes/job/[id]/+page.svelte:192`

- [ ] **Step 1:** Set the English of `make.job.locked` to `The learnsub is locked with a key only its video gives`, and in `job/[id]/+page.svelte:192` call `t('make.job.locked')` with no arguments.
- [ ] **Step 2:** For each of the 77 languages, write the new translation yourself from the English (no `{file}`; "learnsub" as that catalogue already renders it; "video" with the catalogue's existing term for the visitor's video), and set `sources/<code>.json`'s `make.job.locked` to the new English. Work in batches of about ten languages; for each, read the language's other `make.job.*` messages first for terminology. Note any language where your command is weak.
- [ ] **Step 3:** Run `for c in $(ls src/lib/i18n/messages/*.json | xargs -n1 basename | sed 's/.json//'); do node --import tsx scripts/check-catalogue.ts $c; done` — Expected: every language reports 0 problems.
- [ ] **Step 4:** Run `npm run check && npx vitest run src/lib/i18n` — Expected: pass.
- [ ] **Step 5:** Commit: `Job page: the locked prompt names no file`

### Task 2: Job page without the job's file name

**Files:**
- Modify: `src/lib/saveas.ts` (KEEP, new helpers)
- Create: `src/lib/job-labels.ts`, Test: `src/lib/job-labels.spec.ts`
- Modify: `src/routes/get/+page.svelte:410`, `src/routes/watch/+page.svelte:207`, `:273`
- Modify: `src/routes/job/[id]/+page.svelte` (`:53-61`, `:107-112`, `:133-136`, `:158`)
- Modify: `src/lib/i18n/messages/en/make.json`, all catalogues and sources (delete `make.job.kicker`)

**Interfaces:**
- Produces in `saveas.ts`: `rememberJobVideo(jobId: string, h: FileSystemFileHandle | null): Promise<void>` (stores under `video:job:<jobId>` through `remember`, with `KEEP['video:'] = { n: 50, days: 365 }`; null does nothing) and `recallJobVideo(jobId: string): Promise<FileSystemFileHandle | null>`.
- Produces in `job-labels.ts`: `downloadName(handleName: string | null, title: string): string` and `jobKicker(job: { title: string; year?: number; media?: { kind: string; seasonNumber?: number; episodeNumber?: number } }, seasonEpisode: (season: number, episode: number) => string): string`.

- [ ] **Step 1: Write the failing tests** in `src/lib/job-labels.spec.ts`:

```ts
it('names the download after the video when there is one', () => expect(downloadName('Film (2001).mkv', 'Film')).toBe('Film (2001).ass'));
it('falls back to the title, made safe for a file system', () => {
	expect(downloadName(null, 'Fate/Zero: Re?')).toBe('Fate_Zero_ Re_.ass');
	expect(downloadName(null, '  ')).toBe('learnsub.ass');
});
const se = (s: number, e: number) => `S${s}E${e}`;
it('joins title, year and episode', () => {
	expect(jobKicker({ title: 'Show', year: 2024, media: { kind: 'episode', seasonNumber: 1, episodeNumber: 3 } }, se)).toBe('Show · 2024 · S1E3');
	expect(jobKicker({ title: 'Film', year: 2001 }, se)).toBe('Film · 2001');
	expect(jobKicker({ title: 'Show', media: { kind: 'episode', seasonNumber: 0, episodeNumber: 2 } }, se)).toBe('Show · S0E2');
	expect(jobKicker({ title: 'Show', media: { kind: 'episode', seasonNumber: 1 } }, se)).toBe('Show');
});
```

- [ ] **Step 2:** Run `npx vitest run src/lib/job-labels.spec.ts` — Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `job-labels.ts`. `downloadName` replaces `[\\/:*?"<>|\u0000-\u001f]` with `_`, trims, falls back to `learnsub`, and uses `baseName` from `saveas.ts` on a handle name. `jobKicker` adds the episode part only when `media.kind === 'episode'` and both numbers are present (season 0 is valid). Add the two `saveas.ts` helpers.
- [ ] **Step 4:** Run `npx vitest run src/lib/job-labels.spec.ts` — Expected: PASS.
- [ ] **Step 5:** After each `rememberKey(`job:${jobId}`, …)` in `get/+page.svelte:410` and `watch/+page.svelte:207`, `:273`, call `rememberJobVideo(jobId, picked.handle)`, awaited before the page navigates to `/job/<id>` so the job page's recall finds it.
- [ ] **Step 6:** Job page: `video` comes from `recallJobVideo(jobId)` (no name comparison); the key-scan effect (`:107-112`) tries `video` first, then `picked.file` only when `picked.fp` passes `client.query(api.jobs.isFile, { jobId, fp: picked.fp })`; `saveLearnsub` saves as `downloadName(video?.name ?? null, j.title)`; the kicker (`:158`) renders `jobKicker(j, (season, episode) => t('site.work.seasonEpisode', { season, episode }))`. Nothing on the page reads `j.fileName`; drop `fileName` from the report `provide` (`:144`).
- [ ] **Step 7:** Delete `make.job.kicker` from `en/make.json`, every `<code>.json` and every `sources/<code>.json` (a node one-liner over the files; keep each file's key order and tab indentation).
- [ ] **Step 8:** Run `npm run check && npm test` — Expected: pass (including `catalogue.spec.ts` "has no message the code doesn't use").
- [ ] **Step 9:** Update the `jobs:get` mock in `e2e/job-log.spec.ts:16` (no `fileName`, add `title: 'Episode'`), then with the dev server up run `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/job-log.spec.ts` — Expected: pass. Screenshot a done film job and an episode job kicker into `/Users/jmz/git/learnsubs/work/no-file-names/`.
- [ ] **Step 10:** Commit: `Job page: kicker from the title, video found by a handle kept per job, download named after it or the title`

### Task 3: Pages stop showing the edition

**Files:**
- Modify: `src/routes/entry/[no]/+page.svelte:62`, `:81`
- Modify: `src/routes/library/[id]/+page.svelte:63-64`, `:70`
- Modify: `src/routes/get/+page.svelte:312`, `:507`
- Modify: `src/lib/media/MatchCandidates.svelte:35`, `:57`
- Modify: `src/lib/library/IdentityPicker.svelte:140`, `src/lib/library/LibraryAdmin.svelte:53`, `:69`
- Modify: `convex/compatibility.ts:107`, `convex/identity.ts:36-41`
- Modify: catalogues (delete `site.entry.edition`, `make.get.edition`, `site.work.colEdition`)
- Modify: `e2e/library-creation.spec.ts`, `e2e/library-ui.spec.ts`, `e2e/identity-picker.spec.ts` mocks; `convex/compatibility.spec.ts`, `convex/identity.spec.ts`

**Interfaces:**
- Produces: `compatibility.candidates` rows without `edition`; `identity.suggest` examples typed `{ no: number; minutes: number }[]`.

- [ ] **Step 1:** In `convex/identity.spec.ts`, change the duplicate-title examples assertion to expect `{ no, minutes }` and no `edition`; in `convex/compatibility.spec.ts`, assert a candidate has no `edition` key (`expect(c).not.toHaveProperty('edition')`).
- [ ] **Step 2:** Run `npx vitest run convex/identity.spec.ts convex/compatibility.spec.ts` — Expected: FAIL on those assertions.
- [ ] **Step 3:** Make the two Convex changes.
- [ ] **Step 4:** Run the same command — Expected: PASS.
- [ ] **Step 5:** Pages: entry page drops the Edition row and the `site.entry.edition` paragraph (keep `site.entry.timingOnly`); library table drops the Edition column and the `.edition` rule, and the entry-number cell becomes `<a href="/entry/{entry.no}">`; `/get` drops the Edition row and `edition` from the report context; MatchCandidates links `{candidate.title} · {entryNo(candidate.no)}`; IdentityPicker examples render `#{example.no} · {t('site.entry.minutes', { n: example.minutes })}`; LibraryAdmin drops the edition text and column.
- [ ] **Step 6:** Delete the three messages from `en/*.json`, every `<code>.json` and every `sources/<code>.json`; update the e2e mocks listed above to drop `edition` (add `minutes` to identity examples).
- [ ] **Step 7:** Run `npm run check && npm test` — Expected: pass. Run `npx playwright test e2e/library-ui.spec.ts e2e/identity-picker.spec.ts e2e/library-creation.spec.ts` against the dev server — Expected: pass. Screenshot the entry page and a library table into `/Users/jmz/git/learnsubs/work/no-file-names/`.
- [ ] **Step 8:** Commit: `Archive pages show no uploader's file name`

### Task 4: Server and pipeline stop storing file names (push 1)

**Files:**
- Modify: `convex/schema.ts:128`, `:171` (`v.optional(v.string())`, with a comment that cleanup clears it and it goes next)
- Modify: `convex/jobs.ts:48-51` (`MAX_FILE_NAME`, `checkSizes`), `:65`, `:172`, `:360-361`, `:397`, `:417`, `:443`, `:472` (`edition: v.optional(v.string())`, unused), `:687`
- Modify: `convex/reports.ts:75-77`, `convex/cleanup.ts`
- Modify: `src/routes/get/+page.svelte:403`
- Modify: `learnsubs/serve.py:514` and wherever it reads `job["edition"]`
- Modify: `convex/jobs.fixture.ts:14-18` and every Convex spec inserting `fileName`/`edition` (`grep -ln "fileName\|edition" convex/*.spec.ts`)
- Test: `convex/cleanup.spec.ts`, `convex/jobs.spec.ts`

- [ ] **Step 1: Write the failing tests.** `cleanup.spec.ts`: `it('clears uploaders\' file names from jobs and entries')` inserts a job with `fileName: 'x.mkv'` and an entry with `edition: 'x.mkv'`, runs `run`, and asserts `(await ctx.db.get(jobId))!.fileName` and `(await ctx.db.get(entryId))!.edition` are `undefined` while `title` is unchanged. `jobs.spec.ts`: a `done` event carrying `edition: 'old.mkv'` (old pipeline) completes the job and its entry has no `edition`; `jobs.get` result has no `fileName` key.
- [ ] **Step 2:** Run `npx vitest run convex/cleanup.spec.ts convex/jobs.spec.ts` — Expected: FAIL on the new cases.
- [ ] **Step 3:** Implement: schema fields optional; `jobs.create` loses the `fileName` arg and its size check; nothing writes `fileName`/`edition` (`:172`, `:687`) or returns them (`:360`, `:397` and the pipeline payload at `:443`); report snapshot drops `fileName`; `cleanup.ts` adds `'entries'` to `TABLES` with a branch that patches `edition: undefined` when set, and its `jobs` branch also patches `fileName: undefined` when set; `/get` stops sending `fileName`. Fixtures and specs drop the fields.
- [ ] **Step 4:** Run `npm run check && npm test` — Expected: pass.
- [ ] **Step 5:** `serve.py`: stop sending `edition` in the done payload and stop reading it from the job inputs. Run `./deploy --test` from the repo root — Expected: pass.
- [ ] **Step 6:** Run `grep -rnE "fileName|\bedition\b" convex src --include='*.ts' --include='*.svelte' | grep -v "spec\|_generated"` — Expected: only `schema.ts` (optional fields), `cleanup.ts` and `jobs.ts:472`'s optional validator, plus unrelated `fileName` uses in reports attachments, `series-creation.ts` (local) and `saveas.ts`.
- [ ] **Step 7:** Commit: `The server keeps no file names: jobs and entries stop storing them, the pipeline stops passing them, cleanup clears old ones`

### Task 5: Cowatch drops the file name from the wire

**Files:**
- Modify: `src/lib/cowatch/room/wire.ts:9`, `:22`, `:149`, `:194`; `src/lib/cowatch/room/state.ts:7`, `:116`
- Modify: `src/lib/cowatch/protocol.ts:8`, `:28`, `:75-76`; `src/lib/cowatch/swarm.ts:79`, `:213`
- Modify: `src/lib/cowatch/session.svelte.ts:41-43`, `:57`, `:356`, `:761-765`, `:787`, plus a new method
- Modify: `src/lib/cowatch/CowatchView.svelte:61-71`, `:84`
- Modify: `src/lib/cowatch/transport.ts:10` (`film/9`), `src/lib/cowatch/room/links.ts:10` (`room/2`), `src/lib/cowatch/transport.spec.ts`, `e2e/cowatch.spec.ts:153`, `e2e/cowatch-calls.spec.ts:61`, `:147`
- Modify: `src/lib/saveas.ts:95-98` (`recallVideo()` takes no name), `:113-114` doc comment
- Modify: `CLAUDE.md` (repo root): cowatch sentence drops "file name"
- Test: `src/lib/cowatch/room/state.spec.ts`, `src/lib/cowatch/room/graph.spec.ts`, protocol/wire specs that build film records or hellos

**Interfaces:**
- Produces: `Kept = { meta: Meta; name: string }`; `Session.keptName(): Promise<string | null>` — the local file name kept for the current film when this peer is its source, else null.

- [ ] **Step 1: Write the failing tests.** In the wire/state spec, a film record round-trips with `{ kind: 'film', id, title, size, type, fp, duration, source, paused, pos, rate }` (no `name`) and `RoomView.film` has no `name`; in the protocol spec, a hello's `video` parses as `{ type }` and one carrying only `type` is accepted. If `session` has a spec harness, `keptName()` returns null when the kept record is gone; otherwise cover it in Step 6's e2e.
- [ ] **Step 2:** Run `npx vitest run src/lib/cowatch` — Expected: FAIL on the new cases.
- [ ] **Step 3:** Remove `name` from the film record (type, writer, reader, `FILE_NAME` in both files), from `RoomView.film`, from the hello `video` (type, check, `same`, `welcome`), and from the report snapshots (`session.svelte.ts:356`, `CowatchView.svelte:84`). `putOn` keeps `{ meta: plain, name: file.name }`; `recall` parses `name` (empty string when absent); `reopen` throws `cowatch.reopen.notSameNamed` with `kept.name`, or `cowatch.reopen.metadataGone` as now; add `keptName()`. In `CowatchView`, `filmName` is state filled from `session.keptName()` while `reopening`, and the handle comes from `recallVideo()`. Bump the channels and every place that names them.
- [ ] **Step 4:** Run `npm run check && npm test` — Expected: pass.
- [ ] **Step 5:** Update `CLAUDE.md`: "may see the film's details (title, file name, fingerprint)" → "(title, fingerprint)".
- [ ] **Step 6:** Ask the user before this step (30 s or more). Run one cowatch test that puts a film on and reopens it as the source: `E2E_SLOW=1 PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/cowatch.spec.ts:<line of the source-reload test>` (find it with `grep -n "reload\|reopen" e2e/cowatch.spec.ts`) — Expected: pass, channels `room/2`/`film/9`.
- [ ] **Step 7:** Commit: `Cowatch: the film's file name stays with its source; room/2, film/9`

### Task 6: End-to-end check of push 1

- [ ] **Step 1:** With the dev server and local Convex backend up, run the make → job page path in `e2e/library-creation.spec.ts` that reaches a job (`grep -n "job/" e2e/library-creation.spec.ts`) and the entry → watch path (`grep -n "entry/" e2e/player.spec.ts e2e/library-fingerprint.spec.ts`), one test each — Expected: pass.
- [ ] **Step 2:** Run `./deploy --status` from the repo root and tell the user web and pipeline are ready to commit and push, that CI's cleanup step strips old names, and that old tabs need a reload.

### Task 7: Delete the fields (push 2, only after the user says push 1 is on prod)

**Files:**
- Modify: `convex/schema.ts` (remove `edition`, `fileName`), `convex/jobs.ts:472` (remove the optional `edition`), `convex/jobs.ts` `create` args (remove the ignored optional `fileName` and its `fileName: _` in the handler), `convex/cleanup.ts` (remove the `entries` table entry and both branches, and the `jobs` branch that cuts a stored `streams.spoken/translation.file` to its extension), `convex/cleanup.spec.ts` (remove the Task 4 case and the subtitle-extension case), `convex/jobs.spec.ts` (the old-pipeline test drops its `edition: 'old.mkv'` send and keeps its `not.toHaveProperty` checks; remove the "accepts the file name an old tab still sends" case)

- [ ] **Step 1:** Make the removals.
- [ ] **Step 2:** Run `npm run check && npm test` — Expected: pass; `grep -rn "edition" convex --include='*.ts' | grep -v _generated` — Expected: no schema or validator hit.
- [ ] **Step 3:** Commit: `Jobs and entries lose their file-name fields` and tell the user it's ready to push.
