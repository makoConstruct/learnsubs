# Cowatch change film Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a controller in a cowatch session put another film on, by dropping it on the video area or choosing it,
as a plain video or with a learnsub found in the archive.

**Architecture:** A matcher (`archive-match.ts`) runs an ordered list of strategies (exact copy, then same title and
same audio) and returns an archive entry or null. `openEntry` (moved out of `/watch`) opens a matched entry's
learnsub; `next-film.ts` turns a file into the `Meta` the session sends. `NextFilm.svelte` wraps the video area in
`CowatchView` and drives pick → [Play the file | Search the archive | Cancel] → `Session.putOn`.

**Tech Stack:** SvelteKit 5 (runes), Convex (`convex-test`), vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-10-28-cowatch-change-film-design.md`

Work on a branch `feat/cowatch-change-film` (not `main`). All commands run in `web/`.

## Global Constraints

- Only a controller changes the film; for anyone else no button, and a drop does nothing.
- The new film starts at `{ paused: true, pos: 0, rate: 1 }`. Picking the film already on (same `fp`, this peer its
  source) does nothing.
- The film that's on keeps playing for everyone until the new one is put on.
- The matcher never calls `metadata.request`. At most `MAX_AUDIO_CHECKS = 3` audio checks per search.
- No learnsub creation, no subtitle-file drops, no chat line on a change.
- Text: reuse `cowatch.view.choose`, `cowatch.view.drop`, `site.listings.searchLabel`, `site.picker.cancel`,
  `site.match.checking`, `watch.fail.putOn`, `watch.error.noDecodableAudio`, `site.series.noVideo`. New, exactly:
  `cowatch.view.playFile`: "Play the file"; `cowatch.view.noMatch`: "No learnsub in the archive matches this file."
- Translations follow CLAUDE.md "Translating the site": written by Claude, `messages/sources/<code>.json` equal to the
  English, `node --import tsx scripts/check-catalogue.ts <code>` at 0 problems for every language.
- Never push to `main` or run `./deploy`. One e2e run per e2e step, not repeated.

## Review Focus

1. A non-video file (an .srt, a .json) dropped on the video area: ignored, no prompt (Task 4 test
   `isVideoFile accepts video types and extensions only`).
2. Cancel, or a second pick, while a search runs: the first search puts nothing on (Task 3 test
   `stops at an aborted signal without running later strategies`; Task 6 aborts on cancel and re-pick).
3. A file whose audio this browser can't decode: an error under the video area, the room unchanged (Task 4 test
   `plainFilm rejects a file with no decodable audio`).
4. A guest without control: no Choose button, and a drop on their video area does nothing (Task 8 assertion).
5. The film that's on, picked again by its source: nothing happens (Task 4 test `sameFilm`).

---

### Task 1: `compatibility.candidates` without a spoken language

**Files:**
- Modify: `convex/compatibility.ts:83-91`
- Test: `convex/compatibility.spec.ts`

**Interfaces:**
- Produces: `api.compatibility.candidates({ workId?, entryId?, lang? })` returning, per entry,
  `{ entryId, no, title, edition, lang, registered, profile?, windows? }`. Without `lang` every entry of the work is a
  candidate. `MatchCandidates.svelte` keeps passing `lang`.

- [ ] **Step 1: Write the failing test** in `convex/compatibility.spec.ts`, `it('lists every language\'s entries when no language is given')`:
  make an entry the way the first test does (`jobs.create` with `lang: 'ja'`, `registerJob`, `jobs.report` done); then
  `candidates({ entryId })` has length 1 with `lang: 'ja'`, `candidates({ entryId, lang: 'ja' })` length 1,
  `candidates({ entryId, lang: 'fr' })` equals `[]`.
- [ ] **Step 2: Run** `npx vitest run convex/compatibility.spec.ts` — FAIL (validator rejects a missing `lang`).
- [ ] **Step 3: Implement**: `lang: v.optional(lang)`, filter `!a.lang || e.lang === a.lang`, add `lang: entry.lang` to
  each result.
- [ ] **Step 4: Run** `npx vitest run convex/compatibility.spec.ts` — PASS; `npm run check` — 0 errors.
- [ ] **Step 5: Commit** `Compatibility candidates: any spoken language when none is given`

### Task 2: `openEntry`, shared by `/watch`

**Files:**
- Create: `src/lib/learnsub/open-entry.ts`
- Modify: `src/routes/watch/+page.svelte:111-141` (the `timingsSource` effect calls it)
- Test: `src/lib/learnsub/open-entry.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export type OpenedEntry = { timings: Timings; matchedAudioTrack?: number; fileMatch: 'exact' | 'compatible' | null; key: string | null };
  export async function openEntry(client: ConvexClient,
    entry: Pick<Doc<'entries'>, '_id' | 'sealed' | 'generated' | 'audioTrack'>,
    file: File | null, fp: string | null): Promise<OpenedEntry>
  ```
  Exactly the effect's current steps: `fileKey` when sealed, `compatibility.fileAccess` with `keyId`, `unwrapKey` with
  context `file:${entry._id}:${fp}` for a wrapped key, `entries.timingsUrl` at `CURRENT_VERSION` then `1` (throws
  `Error(t('watch.error.noTimings'))` with neither), `loadLearnsub`; `timings` carries the access's `audioTrack` when
  it has one and `subtitleOffsetSeconds: access?.subtitleOffsetSeconds ?? 0`. `/watch` keeps its own cancellation and
  error message (`watch.fail.openLearnsub`).

- [ ] **Step 1: Write the failing tests** with a fake client (dispatch on `getFunctionName(ref)` from `convex/server`)
  and `vi.mock('../sealed')` for `loadLearnsub`:
  - `opens an unsealed entry without a key`: `sealed: false`, file null → `key: null`, `fileMatch: null`,
    `loadLearnsub` called with `(url, null, { generated, audioTrack })`.
  - `unwraps a compatible copy's key`: `sealed: true`, access `{ wrappedKey, audioTrack: 2, subtitleOffsetSeconds: 1.5, status: 'compatible' }`
    (wrap a key with `wrapKey` from `key-envelope.ts` so `unwrapKey` really runs) → `key` is the original key,
    `matchedAudioTrack: 2`, `timings.subtitleOffsetSeconds: 1.5`, `fileMatch: 'compatible'`.
  - `falls back to version 1 timings`: `timingsUrl` null at 3, a URL at 1 → that URL loaded.
  - `throws with no timings`: both null → rejects with the `watch.error.noTimings` text.
- [ ] **Step 2: Run** `npx vitest run src/lib/learnsub/open-entry.spec.ts` — FAIL (module missing).
- [ ] **Step 3: Implement** `openEntry`, then replace the effect's body in `/watch` with a call to it, assigning
  `timings`, `matchedAudioTrack`, `fileMatch`, `entryKey` from the result when not cancelled.
- [ ] **Step 4: Run** the spec — PASS; `npm test` and `npm run check` — clean.
- [ ] **Step 5: Commit** `Watch: open an archive entry through one shared function`

### Task 3: The archive matcher

**Files:**
- Create: `src/lib/media/archive-match.ts`
- Test: `src/lib/media/archive-match.spec.ts`

**Interfaces:**
- Consumes: Task 1's `candidates` (no `lang`, `lang` in each result).
- Produces:
  ```ts
  export type ArchiveMatch = { entryId: Id<'entries'>; no: number };
  export type MatchContext = { client: ConvexClient; file: File; fp: string; key: string; keyId: string;
    signal: AbortSignal; onProgress: (percent: number) => void };
  export type Strategy = (ctx: MatchContext) => Promise<ArchiveMatch | null>;
  export const MAX_AUDIO_CHECKS = 3, MAX_WORKS = 5;
  export const exactCopy: Strategy;
  export const sameTitleSameAudio: Strategy;
  export const STRATEGIES: readonly Strategy[] = [exactCopy, sameTitleSameAudio];
  export async function findArchiveMatch(client: ConvexClient, file: File, fp: string,
    o: { signal: AbortSignal; onProgress: (percent: number) => void }, strategies = STRATEGIES): Promise<ArchiveMatch | null>
  ```
  - `findArchiveMatch` derives `key = fileKey(file)` and `keyId(key)` once, then tries strategies in order; before
    each, and after each, `signal.throwIfAborted()`.
  - `exactCopy`: `entries.byFile({ fp, keyId })` → `{ entryId: e._id, no: e.no }` or null.
  - `sameTitleSameAudio`:
    - titles: `guessTitle(file.name)` when `found`, plus `mediaTitles(file)` cleaned with `guessTitleText(...).title`,
      deduplicated, empty ones dropped.
    - kind `'series'` when the guess has `seasonNumber` and `episodeNumber`; otherwise `'movie'`, and `'other'` only
      when `'movie'` found nothing for that title.
    - `identity.suggest({ title, kind })` per title; works deduplicated by `id`, first `MAX_WORKS`. For a series,
      `identity.playable({ rootId, seasonNumber, episodeNumber })`; a null result drops the work.
    - `compatibility.candidates({ workId })` per work; keep those with `windows?.length`; sort by
      `|profile.video.end - profile.video.start - videoDuration(file)|` (unsorted when the duration is unknown); take
      `MAX_AUDIO_CHECKS`.
    - per candidate: `track = defaultAudio(await embeddedAudio(file), c.lang) ?? 0`, `probeMedia(file, track)`,
      `fingerprintAudio(file, track, c.windows, p => onProgress(...), signal)`, `compatibility.assess({ entryId, fp,
      size: file.size, key, profile, reference })`; the first `status: 'compatible'` returns
      `{ entryId: c.entryId, no: outcome.entryNo ?? c.no }`. Progress is overall: `round(((i + p) / n) * 100)`.

- [ ] **Step 1: Write the failing tests** with a fake client and `vi.mock` of `../fingerprint`, `./probe`,
  `./fingerprint-audio`, `../render/embedded-audio`:
  - `tries exact copy first`: `byFile` returns an entry → that match; `identity.suggest` never queried.
  - `stops at the first compatible candidate`: 4 candidates, the 2nd compatible → `assess` called twice, the 2nd's match.
  - `checks at most three candidates`: 5 candidates, none compatible → `assess` called 3 times, result null.
  - `orders candidates by runtime`: file 600 s, candidates 900 s, 601 s, 300 s → assessed in order 601, 300, 900.
  - `searches series episodes`: file `Show.S01E02.mkv` → `suggest` with `kind: 'series'`, `playable` with
    `seasonNumber: 1, episodeNumber: 2`, candidates for the episode's work.
  - `skips candidates with no reference audio`: a candidate without `windows` is never assessed.
  - `stops at an aborted signal without running later strategies`: a first strategy that aborts the controller →
    rejects with `AbortError`; a second strategy spy never called.
- [ ] **Step 2: Run** `npx vitest run src/lib/media/archive-match.spec.ts` — FAIL (module missing).
- [ ] **Step 3: Implement** the module as in Interfaces.
- [ ] **Step 4: Run** the spec — PASS; `npm run check` — clean.
- [ ] **Step 5: Commit** `Archive matcher: exact copy, then same title and same audio`

### Task 4: The next film's meta

**Files:**
- Create: `src/lib/cowatch/next-film.ts`
- Test: `src/lib/cowatch/next-film.spec.ts`

**Interfaces:**
- Consumes: `openEntry` (Task 2), `ArchiveMatch` (Task 3).
- Produces:
  ```ts
  export type NextFilm = { meta: Meta; duration: number };
  export function isVideoFile(f: File): boolean;
  export function sameFilm(film: { fp?: string; source: string } | null, fp: string, me: string): boolean;
  export async function plainFilm(file: File): Promise<NextFilm>;
  export async function learnsubFilm(client: ConvexClient, file: File, fp: string, match: ArchiveMatch, native: string): Promise<NextFilm>;
  ```
  - `isVideoFile`: `type` starts with `video/`, or the name ends in an extension from `VIDEO_TYPES` (`saveas.ts`).
  - `duration`: `videoDuration(file)`; undefined throws `Error(t('site.series.noVideo'))`.
  - `plainFilm`: `embeddedAudio(file)`; tracks present and none supported throws
    `Error(t('watch.error.noDecodableAudio'))`; meta `{ kind: 'plain', title: file.name, audioTrack:
    defaultAudio(choices, learningLanguage.code) (omitted when null), subtitles: await embeddedSubtitles(file) (or [] if it throws) }`.
  - `learnsubFilm`: `entries.byNo({ no })`, `openEntry(client, entry, file, fp)`, `rebuild(timings, [],
    defaultTranslation(timings, native))`; meta `{ learnsub: { ...built.learnsub, audioTrack, subtitleOffsetSeconds:
    timings.subtitleOffsetSeconds ?? 0 }, lang: timings.lang, title: entry.title }` where `audioTrack =
    matchedAudioTrack ?? timings.audioTrack ?? defaultAudio(choices, timings.lang)` (omitted when null).

- [ ] **Step 1: Write the failing tests** (mock `../media/probe`, `../render/embedded-audio`, `../subs/embedded`,
  `../learnsub/open-entry`):
  - `isVideoFile accepts video types and extensions only`: `video/mp4` yes; `''` type named `a.mkv` yes; `a.srt`,
    `a.timings.json` no.
  - `sameFilm`: true only for the same `fp` and `source === me`; false for null film, another fp, another source.
  - `plainFilm rejects a file with no decodable audio`: two tracks, none supported → rejects with that message.
  - `plainFilm rejects a file with no video`: `videoDuration` undefined → rejects with `site.series.noVideo` text.
  - `plainFilm` meta round-trips: `parseMeta(JSON.parse(JSON.stringify(meta)))` equals it, `kind: 'plain'`, title the
    file name.
  - `learnsubFilm picks the viewer's translation`: a minimal v3 timings with texts and translations `en` and `fr`
    (shape: `learnsubs/timings.py` `export`), native `'fr'` → `meta.learnsub` selected translation `fr`; matched audio
    track 2 and offset 1.5 carried; round-trips through `parseMeta`.
- [ ] **Step 2: Run** `npx vitest run src/lib/cowatch/next-film.spec.ts` — FAIL.
- [ ] **Step 3: Implement** the module.
- [ ] **Step 4: Run** the spec — PASS; `npm run check` — clean.
- [ ] **Step 5: Commit** `Cowatch: the next film's meta, plain or from an archive match`

### Task 5: The session keeps the film on until the next one is

**Files:**
- Modify: `src/lib/cowatch/session.svelte.ts` (`putOn` at `:424`, `changeFilm` at `:365`)
- Test: `src/lib/cowatch/backend.spec.ts`

`putOn` sets `this.local` before its mutation, so a source changing its own film loses its player (the
`s.local?.id === s.film.id` condition in `CowatchView`) while the index is read, and keeps the wrong `local` if
the mutation fails.

**Interfaces:**
- Produces: `Session.putOn` unchanged in signature. A private `next: { id; file; meta } | null` holds the film until the
  room shows it: `changeFilm`, when `f.source === this.me` and `this.next?.id === f.id`, moves it to `this.local`.
  A failed mutation clears `next` (if still that id) and rethrows.

- [ ] **Step 1: Write the failing test** in `backend.spec.ts`, `it('a second putOn replaces the film and clears the old one\'s tree fields')`:
  tree room, `me` the old film's source with `have: 1, seed: true`, `source` another peer; `putOn` with
  `film: { ...film, id: 'next-film-1234567890' }` → room film id is the new one with `source: 'me'`;
  `get('me')` has `film` the new id, `have: 1`, `seed: true`, `persistent: false`, no `parent`;
  `get('source').film` is still the old id (it follows when its client sees the room).
- [ ] **Step 2: Run** `npx vitest run src/lib/cowatch/backend.spec.ts` — it may already pass (server behaviour exists);
  if so keep it as the regression test and say so in the commit.
- [ ] **Step 3: Implement** `next` in the session as in Interfaces; `reopen` is unchanged.
- [ ] **Step 4: Run** `npm test` and `npm run check` — clean.
- [ ] **Step 5: Commit** `Cowatch session: the film stays on until the next one is`

### Task 6: `NextFilm.svelte` in the session view

**Files:**
- Create: `src/lib/cowatch/NextFilm.svelte`
- Modify: `src/lib/cowatch/CowatchView.svelte:145-162` (wrap the player and the lone chat)
- Modify: `src/lib/i18n/messages/en/cowatch.json` (the two new messages)

**Interfaces:**
- Consumes: `findArchiveMatch` (Task 3), `isVideoFile`, `sameFilm`, `plainFilm`, `learnsubFilm` (Task 4),
  `Session.putOn` (Task 5), `nativeLanguage.code`.
- Produces: `<NextFilm session={s}>{children}</NextFilm>`.
  - For `!session.canControl`: renders `children` only (no handlers, no button). Losing control aborts a search and
    closes the prompt.
  - Otherwise a wrapper with `dragover`/`dragleave`/`drop` (highlight class while dragging; first file only, ignored
    unless `isVideoFile`), and under it `<DropZone inline accept="video/*,.mkv,.mp4,.webm" picker={VIDEO_TYPES}>` with
    `cowatch.view.choose`.
  - On a pick: abort any search, `fp = await fingerprint(file)`; `sameFilm(session.film, fp, session.me)` → nothing.
    Else an overlay over the video area: **Play the file** (`cowatch.view.playFile`), **Search the archive**
    (`site.listings.searchLabel`), **Cancel** (`site.picker.cancel`).
  - Search: `findArchiveMatch` with an `AbortController`; progress line `site.match.checking`; a match →
    `learnsubFilm` then `putOn`; null → `cowatch.view.noMatch`, Search hidden.
  - Put on: `session.putOn(file, fp, next.meta, { duration: next.duration, paused: true, pos: 0, rate: 1 })`, then
    close. Any error → `t('watch.fail.putOn', { reason: errorText(e) })` under the video area; the prompt stays.
  - A room with no film: the wrapper goes round the lone chat, and the "Nothing's on yet." line stays.

- [ ] **Step 1: Add** the two messages to `messages/en/cowatch.json`, exactly as in Global Constraints.
- [ ] **Step 2: Implement** `NextFilm.svelte` and wire it into `CowatchView`, matching the view's existing classes
  (`btn`, `linkbtn`, `notice`) and the player's overlay layering.
- [ ] **Step 3: Run** `npm test` (catalogue spec: every used key present, none unused) and `npm run check` — clean.
- [ ] **Step 4: Look at it**: with the local backend and `npm run dev`, start a session and check by eye that a drag
  highlights the video area, the prompt sits over the player, and the button sits under it at phone width.
- [ ] **Step 5: Commit** `Cowatch: a controller puts another film on, from the video area`

### Task 7: The two messages in every language

**Files:**
- Modify: `src/lib/i18n/messages/<code>.json` and `src/lib/i18n/messages/sources/<code>.json` for every language
  except `en`

- [ ] **Step 1: Write** `cowatch.view.playFile` and `cowatch.view.noMatch` in each catalogue, by hand, reading each
  against the English and the language's existing terms for "file", "archive" and "learnsub" in that catalogue (e.g.
  how `site.listings.searchLabel` and `cowatch.view.choose` are already put). Sources get the English exactly.
- [ ] **Step 2: Run** `for c in $(ls src/lib/i18n/messages/*.json | xargs -n1 basename | sed 's/.json//'); do node --import tsx scripts/check-catalogue.ts $c; done`
  — 0 problems for each.
- [ ] **Step 3: Commit** `Cowatch: "Play the file" and the no-match line in every language`, noting in the
  hand-off which languages' wording is least certain.

### Task 8: One browser run of a change of film

**Files:**
- Test: `e2e/cowatch.spec.ts`

- [ ] **Step 1: Write** `test('a controller puts another film on mid-session, and a guest without control can\'t')`
  using `start` (Ana, mesh, `films[0]`) and `joinAs` (Bo):
  - Bo, without control, sees no `Choose the video` button under the player.
  - Ana chooses `films[1]` through it; the prompt shows `Play the file` and `Search the archive`.
  - `Search the archive` → `No learnsub in the archive matches this file.` (the test film is in no archive).
  - `Play the file` → Ana's and Bo's `<h1>` read `second.mp4`, Bo's video reaches `readyState >= 2`, both paused at 0.
- [ ] **Step 2: Run once** `npx playwright test e2e/cowatch.spec.ts -g "puts another film on"` against the dev server and
  local backend, as the file's header says — PASS. On a failure, diagnose before rerunning.
- [ ] **Step 3: Commit** `Cowatch e2e: changing the film mid-session`

The spec's plain-to-learnsub browser run isn't here: it needs an archive entry for a test file, and the seeded entries
(`convex/seed.ts`) are real films. That path is covered by Tasks 2–4's unit tests.
