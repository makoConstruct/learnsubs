# Title Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A title's page takes the viewer's copy of the video, finds which recording it fits and stays, offering Watch
and what the file can add under that recording; `/entry/<no>` for a titled recording leads there.

**Architecture:** The title page (`/library/[id]`, non-series) reads the file as `/get` does, looks it up with
`entries.byFile`, compares an unknown copy with `MatchCandidates`, and decides what to show with two pure functions
(`copyState`, `compareTracks`) plus yesterday's `versionRows` and `betterVersionTrack`. A choice made there travels to
`/get` in the `picked` store (`picked.making`), where the existing form opens on it. `/get`'s Found view is not changed.

**Tech Stack:** SvelteKit 5 (runes), TypeScript, Convex (one read-only query field, already written), vitest,
Playwright. All paths below are under `web/`.

**Spec:** `docs/superpowers/specs/2026-11-18-title-page-design.md` (binding; read it first).

## Global Constraints

- No new translatable message and no reworded one. If a step seems to need text the site lacks, stop and ask.
- `make()`, the offer and everything touching balances are not changed. `/get`'s Found view behaves as before.
- Nothing is read from a file until one is chosen on the page, except a file already in `picked` (with its
  fingerprint) that `entries.byFile` says is known for one of this title's recordings.
- One set of rules: `versionRows` and `betterVersionTrack` (`src/lib/learnsub/better-version.ts`) decide what a file
  can add, as on Found.
- File-reading modules are imported on pages by their `#lib/...` names exactly (`#lib/extract/audio.ts`,
  `#lib/subs/mkv.ts`), which the e2e harnesses alias.
- Site style (`src/app.css`): no colour without a special meaning, no outlines, lines at least 3 px.
- Commit on this worktree's branch after each task; never push or deploy without the user's word.
- e2e specs start their own server: `npx playwright test e2e/<file> -g "<name>" --trace off`. Never run the slow
  cowatch suites. Screenshots and scratch go in `/Users/jmz/git/learnsubs/work/title-page/`.
- Two tests in `e2e/library-ui.spec.ts` fail before this work and are not its concern: "the home page lists what was
  added last…" and "the home page filters what was added…".

## Review Focus

1. A dual-audio file known for two recordings of the title: each recording shows its own Watch and rows, from its own
   audio track. (Task 5 spec, Task 6 test.)
2. A file known only for another title: pointed to that recording, with nothing offered here; a file known for
   nothing: the "Get a learnsub" link, comparison running or not. (Task 6 tests.)
3. Arriving with a file held in `picked` that is not known for this title: the drop zone, and no file read. (Task 6.)
4. `picked.making` left over from a visit that never reached `/get`'s Found for that recording: it must not open a
   form for another file or another recording later. (Task 3 test.)
5. `/entry/<no>` for a recording with no title: its page exactly as before. (Task 2 test.)

---

### Task 1: The series page's level column (carried along, already written)

**Files:** `convex/library.ts`, `convex/library.spec.ts`, `src/routes/library/[id]/+page.svelte`, `e2e/library-ui.spec.ts` (all modified in the working tree).

- [ ] **Step 1: Run its tests.** `npm test -- convex/library.spec` → 38 passed;
  `npx playwright test e2e/library-ui.spec.ts -g "series pages show" --trace off` → 1 passed.
- [ ] **Step 2: Commit.** `git commit -m "The series page shows each episode's best level, as its mark alone"`

---

### Task 2: `/entry/<no>` leads to the title page

**Files:**
- Modify: `src/routes/entry/[no]/+page.svelte`, `src/routes/library/[id]/+page.svelte`
- Test: `e2e/library-ui.spec.ts` (its router fixture's `goto` gains `{ replaceState }`: `history.replaceState` then)

**Interfaces:**
- Produces: a recording's first table row on the title page has `id="entry-<no>"`; `/entry/<no>` for an entry with
  `workId` calls `goto('/library/<workId>[?gloss=…]#entry-<no>', { replaceState: true })` and renders nothing else.

- [ ] **Step 1: Failing tests.** (The `entries:byNo` fixture returns `workId: window.entryWork` when set.)
  - "an entry with a title goes to its title page, at its recording": `entryWork = 'episode-1'`, visit
    `/entry/99?gloss=ko` → the address becomes `/library/episode-1?gloss=ko#entry-99`, the episode's heading shows, and
    `history.length` is what it was before the visit plus nothing (the entry page replaced itself).
  - "a title page brings the recording named in its address into view": `/library/episode-1#entry-43` →
    `#entry-43` exists and is in the viewport.
  - "a recording's number on a title page is not a link": no link named `0042`.
  - Keep, unchanged and passing: "an entry page dates its entry…" and "an entry page counts from its first source…"
    (no `entryWork`: Review Focus 5). In "a language that can be added leads through the title and entry pages to
    /watch", drop the `0042` link's assertion (Task 6 carries `gloss` on Watch).
- [ ] **Step 2: Run, expecting the three new ones to fail.**
- [ ] **Step 3: Implement.** Entry page: an effect on `e?.workId`; while it holds, the page shows its loading line.
  Title page: the id, the number as text, and one effect that, once `work` has loaded and `location.hash` names a
  row, calls `scrollIntoView()` on it, once.
- [ ] **Step 4: Run the file's entry and title tests, expecting a pass.**
- [ ] **Step 5: Commit.** `git commit -m "/entry/N for a recording with a title leads to the title page, at that recording"`

---

### Task 3: A choice carried to `/get`

**Files:**
- Modify: `src/lib/picked.svelte.ts`, `src/routes/get/+page.svelte`
- Test: `e2e/library-creation.spec.ts` (its `mount.js` fixture sets `picked.making = window.makingIntent?.() ?? null`
  before mounting)

**Interfaces:**
- Produces, on `picked`: `making: { no: number; spoken?: { track: number } | { file: File } } | null` (initially
  `null`): the recording a version is to be made in, and the spoken text chosen for it (none: the form's defaults).
- `/get` on mount takes `picked.making` and sets it to `null`. It then acts as `?entry=<no>` does (`familyAsked`), and
  when Found is reached for a file whose `found.entry.no === no`, once its versions have loaded, opens the form:
  `makeFrom(found, spoken)` or `makeInFamily(found)`. It acts once; a file that reaches no such Found opens nothing.

- [ ] **Step 1: Failing tests,** in the describe `a found file whose subtitles would make a better version` (entry 7):
  - "a choice carried from a title page opens the form on it": `makingIntent = () => ({ no: 7, spoken: { track: 4 } })`
    with tracks `[JAPANESE, SDH]` → the form, `spokenSubtitles` value `t4`; `picked.making` is `null` afterwards.
  - "…a subtitle file": `spoken: { file: new File(['1\n00:00:01,000 --> 00:00:02,000\nこんにちは\n'], 'Film.ja.srt') }`
    → the form names `Film.ja.srt`.
  - "…the plain button": `{ no: 7 }` with tracks `[]` → the form, selector on `none`.
  - "a choice for another recording opens nothing, and is not kept" (Review Focus 4): `{ no: 8, spoken: { track: 3 } }`
    → Found for 7, no form after 150 ms, `picked.making` is `null`; then "Choose another file" and choosing a file
    again opens no form.
- [ ] **Step 2: Run, expecting failure.**
- [ ] **Step 3: Implement** beside `makeAsked` (the effect that opens the form for `?make=`), reusing `familyAsked`.
- [ ] **Step 4: Run the describe and `-g "a dual-audio file known for one track"`, expecting a pass.**
- [ ] **Step 5: Commit.** `git commit -m "A recording and spoken text chosen elsewhere open /get's form on them"`

---

### Task 4: `/get?work=<id>` starts on a title already chosen

**Files:**
- Modify: `src/routes/get/+page.svelte` (beside `seriesId`; the `IdentityPicker`'s initial values)
- Test: `e2e/library-creation.spec.ts`

**Interfaces:**
- Produces: `/get?work=<id>` for a title of kind `movie` or `other`: `library.work` is read for it and the picker
  starts with `initialKind`, `initialTitle`, `initialYear` and `initialExistingId` from it, as `?series=` gives a
  series. A series or episode id, or one that doesn't load, is ignored (an episode's title page links
  `/get?series=<its series>` instead). The view waits for the query as it does for a series.

- [ ] **Step 1: Failing test:** "a title chosen in the archive starts the form on it": `window.series` (what the
  fixture's `library:work` returns) `= { id: 'film-1', kind: 'movie', title: 'Moon', languages: ['ja'], metadata: { titles: [], years: [2001] } }`,
  visit `creation-test?work=film-1` → the picker shows Moon as the existing title without a search having been asked
  for (`metadata:request` not among `window.calls`), and Start sends `jobs:create` with `identity.existingId === 'film-1'`.
  Follow "series entry point waits for file checks then selects the library series…" (line ~469) for the fixture.
- [ ] **Step 2: Run, expecting failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run it and `-g "series"`, expecting a pass.**
- [ ] **Step 5: Commit.** `git commit -m "/get?work=N starts a new recording on a title chosen in the archive"`

---

### Task 5: What a title page makes of a file's rows

**Files:**
- Create: `src/lib/library/your-copy.ts`
- Test: `src/lib/library/your-copy.spec.ts`

**Interfaces:**
- Consumes: `isSecondaryTrack`, `trackLanguage`, `AudioChoice` from `src/lib/render/track-choice.ts`.
- Produces:

```ts
/** A row of entries.byFile, as far as a title page reads it. */
export type FileRow<E extends { _id: string; workId?: string }> = { entry: E; audioTrack: number | null; compatible: boolean };
/** What a title's page makes of the archive's rows for a file: the row for each of the title's recordings it is known
 * for (by recording id); else the first row for another title's recording (`elsewhere`); `unknown`: no row at all. */
export function copyState<E extends { _id: string; workId?: string }>(rows: readonly FileRow<E>[], workId: string):
	{ matched: Map<string, FileRow<E>>; elsewhere: FileRow<E> | null; unknown: boolean };
/** The file's audio track to compare with each recording it isn't known for, by recording id: its first track tagged
 * with the recording's language that isn't commentary or description; a file whose one track is untagged is compared
 * with each. Recordings with no such track are left out. */
export function compareTracks(recordings: readonly { _id: string; lang: string }[], matched: ReadonlySet<string>,
	audio: readonly AudioChoice[]): Map<string, number>;
```

- [ ] **Step 1: Failing tests** (`ja` = recording `a` lang ja, `en` = recording `b` lang en, both `workId: 'w'`):
  - `copyState([row(a,1), row(b,2)], 'w')` → `matched` has `a` and `b` with tracks 1 and 2, `elsewhere` null,
    `unknown` false (Review Focus 1).
  - rows only for an entry with `workId: 'x'` → `matched` empty, `elsewhere` that row, `unknown` false.
  - rows for `w` and `x` → `elsewhere` null (a match here is what the page shows).
  - `[]` → `unknown` true.
  - `compareTracks([ja, en], new Set(['a']), [jpn#1, eng#2, eng#3 named 'Commentary'])` → `Map{ b → 2 }`.
  - `compareTracks([ja, en], new Set(), [{ number: 1, language: 'und' }])` → `Map{ a → 1, b → 1 }`.
  - `compareTracks([ja], new Set(), [eng#1, fra#2])` → empty.
- [ ] **Step 2: Run, expecting failure.** `npm test -- your-copy`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expecting a pass;** `npm run check`.
- [ ] **Step 5: Commit.** `git commit -m "What a title page makes of the archive's rows for a file"`

---

### Task 6: The title page takes your copy

**Files:**
- Modify: `src/routes/library/[id]/+page.svelte`, `src/lib/media/MatchCandidates.svelte`
- Test: `e2e/library-ui.spec.ts` (the harness gains aliases for `#lib/extract/audio.ts` and `#lib/subs/mkv.ts` reading
  `window.audioTracks` / `window.subtitleTracks` as `library-creation.spec.ts`'s do, and fixtures for
  `entries:byFile` (`window.fileRows ?? []`) and `compatibility:candidates` (`window.matchCandidates ?? []`))

**Interfaces:**
- Consumes: `copyState`, `compareTracks` (Task 5); `picked.making` (Task 3); `/get?work=` (Task 4); `versionRows`,
  `betterVersionTrack`, `markNoticeSeen`; `BetterVersionNotice` with `children`; `madeFromTrack`, `readsTextTracks`.
- `MatchCandidates` gains, all optional and unused elsewhere: `lang` may be omitted (every recording of the title);
  `tracks?: ReadonlyMap<Id<'entries'>, number>` (the track for each candidate, which then replaces `track`, and
  candidates not in it are not compared); `list = true` (false: no heading and no list of the candidates, only what
  it is doing and what it found, and its report button).
- The matched recording's row: `tr.yours[data-entry="<no>"]`, holding the Watch link, `.version-rows` (as on Found:
  `data-row="t<n>"`, `data-row="file"`) and the plain button.

- [ ] **Step 1: Failing tests** (title `episode-1`: recording 42 is Japanese with one transcript; 43 is French with
  supplied subtitles of level 3; a file is given with `setInputFiles` on the page's drop zone, named `Film.mkv`):
  - "a title page asks for your copy, and reads nothing until it has one": the heading "Put your copy of this video
    here" and the drop zone are above the table; no `entries:byFile` query was made.
  - "a file known for a recording shows Watch and what it can add, under that recording": `fileRows` for 42 on track
    1, audio `jpn`, a plain Japanese text track 3 → "Your file Film.mkv" with "change"; `tr.yours[data-entry="42"]`
    has "Watch it" → `/watch?entry=42`, drawn outlined, the notice's sentence, rows `['t3', 'file']` with `t3`
    filled, no "Make another version"; recording 43 has no such row; `better-version-seen:<42's id>` is set.
    With `?gloss=ko` in the address, Watch goes to `/watch?entry=42&gloss=ko`. Screenshots at 1280 and 375 px, both themes.
  - "a row goes to Get a learnsub with the choice": click `t3` → `picked.making` equals `{ no: 42, spoken: { track: 3 } }`
    and the address is `/get`; the plain button of a recording with nothing to add (file known for 43) gives `{ no: 43 }`.
  - "a dual-audio file shows each recording its own" (Review Focus 1): rows for 42 on track 1 and 43 on track 2 → two
    `tr.yours`, each with Watch to its own entry.
  - "a file known only for another title is pointed to it" (Review Focus 2): a row whose entry has
    `workId: 'other'`, `no: 7` → "Matched entry" with a link to `/entry/7`; no `tr.yours`, no "Get a learnsub".
  - "a file known for nothing is offered a new recording for this title": no rows → a link "Get a learnsub"; for an
    episode it goes to `/get?series=series-1`, for the film fixture to `/get?work=<its id>`.
  - "a file held from elsewhere is taken up only when it is known here" (Review Focus 3): with `picked.file` and
    `picked.fp` set before mount (the harness's `routes.js` takes `window.heldFile`) and rows for 42 → the page shows
    "Your file" without a drop; with no rows for this title → the drop zone, and `window.audioReads` (counted by the
    audio fixture) is 0.
  - "change gives the drop zone back": click "change" → the drop zone, no `tr.yours`.
- [ ] **Step 2: Run, expecting failure.**
- [ ] **Step 3: `MatchCandidates`.** The three properties; `/get` and `/watch` pass none of them.
- [ ] **Step 4: The page.** Reading on choose: `fingerprint`, `fileKey` → `keyId`, `audioTracks`, and
  `mkvSubtitleTracks` where `readsTextTracks(file)`; the file goes in `picked` (`file`, `handle`, `fp`), with
  `rememberVideo(handle)`, as the entry page did. `entries.byFile({ fp, keyId })` only while a file is held (or being
  considered on arrival). `copyState` → the matched rows, `elsewhere`, `unknown`. For each matched recording:
  `versionRows` and `betterVersionTrack` with its language, the title's originals, its `sources`, the file's audio and
  its text tracks `/get` can make from (`madeFromTrack`, each `supported: true`), only where the row's audio track is
  among the file's. `MatchCandidates` (`list={false}`, `workId`, `tracks={compareTracks(…)}`) while any recording is
  unmatched and has a track to compare, kept until its answer arrives (`bind:assessing`). The input's section sits
  between the description and the table.
- [ ] **Step 5: Run the title page's tests and the whole of `e2e/library-ui.spec.ts`,** expecting a pass but for the
  two named in Global Constraints; `npm run check`; `npm test`.
- [ ] **Step 6: Look at the screenshots** (no file; matched with the notice; matched with nothing to add; pointed
  elsewhere; known for nothing), 1280 and 375 px.
- [ ] **Step 7: Commit.** `git commit -m "A title's page takes your copy of the video: Watch and what it can add, under the recording it fits"`

---

### Task 7: The rules' document

**Files:** `docs/source-selection.md` (section 7)

- [ ] **Step 1:** Add to section 7 what the title page does with a file (taking it, the four outcomes, the matched
  recording's row, the carried choice, `?work=`), that `/entry/<no>` leads there for a recording with a title, and
  that the entry page's "Make another version" link now only exists for recordings with no title.
- [ ] **Step 2:** `npm run check` and `npm test` → pass.
- [ ] **Step 3: Commit.** `git commit -m "source-selection: the title page takes a file"`
