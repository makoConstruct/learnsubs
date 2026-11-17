# Version Quality Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every version of a learnsub shows a three-level quality mark, a panel offers the versions when a video is
matched, a viewer can always open the best, and a viewer whose file has spoken subtitles the archive lacks is told so.

**Architecture:** The pipeline already measures how well supplied subtitles fit the audio; it now reports that with the
source, and Convex keeps it on the row. One pure function turns a source into its level, and the public queries return
the level (never the numbers) and whether the caller made the version. The browser ranks versions with a second pure
function and decides whether to open one or ask. The mark, the panel and the notice are three small Svelte components.

**Tech Stack:** Python 3.12 (pipeline, `unittest`), Convex (TypeScript, `convex-test`, vitest), SvelteKit 5 (runes),
Playwright e2e against stubbed Convex queries.

**Spec:** `docs/superpowers/specs/2026-11-17-version-quality-design.md`. Read it first. Mockups:
`/Users/jmz/git/learnsubs/work/version-quality-mockups/` (`1-mark.png` 1A, `2-panel.png` 2A, `3-library.png`,
`4-notice.png`).

## Global Constraints

- **Exactly four new messages**, English only (`web/src/lib/i18n/messages/en/*.json`), wording approved as written here.
  No other new or reworded on-screen text, labels and `aria-label`s included. No other catalogue is touched.
  - `make.get.betterVersion`: `Your video has {language} subtitles. A version made from them would be more accurate than the transcribed one.`
  - `make.get.makeFromSubtitles`: `Make a version from the subtitles`
  - `watch.source.alwaysBest`: `Always open the best version`
  - `watch.source.mine`: `Made by you`
- Public Convex queries return `level` and `mine`; never `check`, `engine`, `commit`, `jobId` or `object`.
- The threshold is `0.65` on `fit`, at or above passes. One constant.
- The mark is grey at every level: filled bars in the text colour, unfilled in `--rule`. No colour, no outline, no line
  under 3 px (`web/src/app.css`, its opening comment).
- Nothing here starts a job, changes a balance or touches `ledger`, `users` or `supports`.
- Stored layers and existing rows are not rewritten. A source with no `check` gets its level from its kind.
- No push, no `./deploy`. Commits go on this branch.
- Tests: the narrowest that proves the task. `npm test` and `npm run check` in `web/` are quick; `./deploy --test` runs
  the Python suite (about 80 s). e2e needs a running dev server (`PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx
  playwright test e2e/<file>:<line>`); say how long a run will take and ask before one over 2 minutes. For a layout
  change, a screenshot of the affected state is part of the test.
- In this worktree `npm run check` reports three `./$types` errors and `tsc -p tsconfig.scripts.json` one `harfbuzzjs`
  error that are the worktree's, not the change's.

## Review Focus

1. **No `localStorage`** (a private window): the remembered choice, the preference and the notice's "seen" can't be
   kept. Nothing throws; the panel and the notice simply show again.
2. **A remembered version that is gone** (taken out of the archive): it counts as no choice.
3. **A choice remembered before this change** (a bare id, no time): it reads as chosen at time 0, so a higher version
   asks once.
4. **A signed-out viewer:** `mine` is false on every version and no query throws.
5. **A file whose tracks can't be read** (an unsupported container, a probe that fails): no notice, no error shown.

Each has a test in the task that owns the code (3, 3, 3, 2 and 6).

---

### Task 1: The pipeline reports the check, and Convex keeps it

**Files:**
- Modify: `learnsubs/job.py` (`check_alignment` stays; new `alignment_check`; `publish_source`)
- Modify: `web/convex/jobs.ts` (the `source` event's validator; `addSource`), `web/convex/schema.ts` (`sources`)
- Modify: `tests/test_events.py`, `tests/events.json` (regenerated), `web/convex/events-contract.spec.ts`
- Create: `tests/test_check.py`
- Modify: `docs/superpowers/specs/2026-10-31-learnsub-layers-design.md` (the `sources` line of the schema block)

**Interfaces:**
- Produces: the `source` event's optional `check: {"fit": float, "confidence": float}`; `sources.check` with the same
  shape (`v.optional(v.object({ fit: v.number(), confidence: v.number() }))`).

- [ ] **Step 1: Write the failing test** in `tests/test_check.py`

```python
from learnsubs.job import alignment_check
ALIGNED = {"offset_stats": {"cues_used": 20, "within_0.3s": 0.48},
           "cues": [{"words": [{"score": 0.2}, {"score": 0.6}, {"score": None}]}]}

def test_the_check_is_the_fit_and_the_mean_word_score(self):
    self.assertEqual(alignment_check(ALIGNED), {"fit": 0.48, "confidence": 0.4})

def test_it_does_not_apply_under_twenty_judged_lines_or_without_scores_or_to_a_transcript(self):
    self.assertIsNone(alignment_check({**ALIGNED, "offset_stats": {"cues_used": 19, "within_0.3s": 0.48}}))
    self.assertIsNone(alignment_check({**ALIGNED, "cues": [{"words": [{"score": None}]}]}))
    self.assertIsNone(alignment_check({"cues": ALIGNED["cues"]}))  # a transcript has no offset_stats
```

- [ ] **Step 2: Run it:** `.venv/bin/python -m unittest tests.test_check` fails on the import.

- [ ] **Step 3: Implement `alignment_check(aligned: dict) -> dict | None` in `learnsubs/job.py`,** beside
  `check_alignment`, reading the same fields it does: `fit` is `offset_stats["within_0.3s"]`, `confidence` the mean of
  the non-null word scores rounded to 3 places; `None` where `check_alignment`'s rule wouldn't apply (`cues_used` under
  `ENOUGH_LINES`, no scores, no `within_0.3s`). In `publish_source`, for `kind == "subtitles"`, add `"check": ...` to
  the `source` event when it isn't `None`.

- [ ] **Step 4: Put it in the event contract.** In `tests/test_events.py`'s `made`, patch `learnsubs.job.alignment_check`
  to return `{"fit": 0.9, "confidence": 0.6}` beside the patch of `serve.built`; rewrite the file with
  `EVENTS=write ./deploy --test`. Expected in `tests/events.json`: each `source` event has
  `"check": {"fit": 0.9, "confidence": 0.6}`.

- [ ] **Step 5: Convex takes and keeps it.** Add `check` to the `source` event validator and to `sources` in the
  schema; `addSource` stores `source.check`. In `events-contract.spec.ts`'s first test assert the stored source's
  `check` equals `{ fit: 0.9, confidence: 0.6 }`.

- [ ] **Step 6: Run:** `./deploy --test` ends `OK`; in `web/`, `npx vitest run convex` passes and
  `npx tsc --noEmit -p convex/tsconfig.json` prints nothing.

- [ ] **Step 7: Add `check?` to the `sources` line of the layers spec's schema block, and commit.**

### Task 2: The level, and what the queries say of a version

**Files:**
- Create: `web/src/lib/learnsub/level.ts`, `web/src/lib/learnsub/level.spec.ts`
- Modify: `web/convex/entries.ts` (`layers`), `web/convex/library.ts` (`entrySources` and its caller)
- Test: `web/convex/layers.spec.ts`, `web/convex/library.spec.ts`

**Interfaces:**
- Consumes: `sources.check` (Task 1).
- Produces:
  - `export type Level = 1 | 2 | 3`
  - `export const FIT_THRESHOLD = 0.65`
  - `export function sourceLevel(source: { kind: 'transcript' | 'subtitles'; check?: { fit: number } }): Level`
  - `export function levelGlyphs(level: Level): string` (`▮▮▮`, `▮▮▯`, `▮▯▯`: U+25AE filled, U+25AF empty)
  - `api.entries.layers`: each source also has `level: Level` and `mine: boolean`.
  - `api.library`'s title-page query: each of an entry's `sources` also has `level` and `mine`.

- [ ] **Step 1: Write the failing tests.** `level.spec.ts`:

```ts
expect(sourceLevel({ kind: 'transcript' })).toBe(2);
expect(sourceLevel({ kind: 'transcript', check: { fit: 0.1 } })).toBe(2);
expect(sourceLevel({ kind: 'subtitles' })).toBe(3);               // made before the check was recorded
expect(sourceLevel({ kind: 'subtitles', check: { fit: 0.65 } })).toBe(3);
expect(sourceLevel({ kind: 'subtitles', check: { fit: 0.64 } })).toBe(1);
expect([3, 2, 1].map((l) => levelGlyphs(l as Level))).toEqual(['▮▮▮', '▮▮▯', '▮▯▯']);
```

  `layers.spec.ts`, in `entries.layers`: a subtitles source with `check: { fit: 0.48, confidence: 0.36 }` lists
  `level: 1`, a transcript `level: 2`; a source whose job has the caller's `userId` lists `mine: true` for that caller
  (signed in as `economy.spec.ts` does, `t.withIdentity({ subject: `${userId}|session` })`), `mine: false` for another
  account and for a signed-out caller, and `mine: false` when the source has no job; extend "never gives an object key,
  an engine or a job" to `check` and `commit`. `library.spec.ts`: the title page's sources carry the same `level` and
  `mine`.

- [ ] **Step 2: Run:** `npx vitest run src/lib/learnsub/level.spec.ts convex/layers.spec.ts convex/library.spec.ts` fails.

- [ ] **Step 3: Implement** `level.ts`, then `level` and `mine` in both queries. `mine` is true when the caller is
  signed in (`getAuthUserId`) and the source's job (`sources.jobId`) has that `userId`. `entrySources` takes the
  caller's id from its query.

- [ ] **Step 4: Run** the same command, then `npx tsc --noEmit -p convex/tsconfig.json`: pass, silent.

- [ ] **Step 5: Commit.**

### Task 3: Ranking versions, remembering a choice with its time, deciding to open or ask

**Files:**
- Modify: `web/src/lib/learnsub/source-choice.ts`, `web/src/lib/learnsub/source-choice.spec.ts`
- Modify: `web/src/lib/learnsub/open-entry.ts` (`openForViewer`), `web/src/lib/cowatch/next-film.ts`
- Modify: `web/src/lib/picked.svelte.ts` (the preference)
- Modify: `docs/source-selection.md` (section 8)

**Interfaces:**
- Consumes: `Level` (Task 2).
- Produces, in `source-choice.ts` (`defaultSource` is removed):
  - `export type Version = { _id: string; level: Level; createdAt: number; translations: { language: string }[] }`
  - `export type Remembered = { id: string; at: number }`
  - `export function ranked<V extends Version>(versions: readonly V[], viewer: string): V[]`
  - `export function opening<V extends Version>(versions: readonly V[], viewer: string, remembered: Remembered | null, alwaysBest: boolean): { open: string } | { ask: V[] }`
  - `export const rememberedSource: (entryId: string) => Remembered | null`
  - `export const rememberSource: (entryId: string, sourceId: string, at?: number) => void` (`at` defaults to now)
  - `forgetSource`, `sourceOffset`: unchanged.
- Produces, in `open-entry.ts`: `openForViewer(client, entry, file, fp, viewer, sources, first?: Id<'sources'>)`, where
  `entry` needs only `_id` and `audioTrack`. It opens `first`, or the first of `ranked` when there is none; a `first`
  that won't open gives way once to the first of `ranked` and is forgotten, as today.
- Produces, in `picked.svelte.ts`: `export const bestVersion: { on: boolean }` (off unless kept) and
  `export const keepBestVersion: () => void`, as `signsOn` and `keepSigns` are; kept under `best-version`.

- [ ] **Step 1: Rewrite `source-choice.spec.ts`** (the `sourceOffset` test stays). With
  `v = (_id, level, createdAt, ...languages)`:

```ts
// ranked: a translation in the viewer's language first, then the higher level, then the newer
expect(ranked([v('a', 3, 1, 'fr'), v('b', 2, 2, 'de'), v('c', 1, 3, 'de'), v('d', 2, 4, 'de')], 'de').map((x) => x._id)).toEqual(['d', 'b', 'c', 'a']);
expect(ranked([v('a', 2, 1), v('b', 3, 2), v('c', 3, 3)], 'de').map((x) => x._id)).toEqual(['c', 'b', 'a']);
// opening
const two = [v('t', 2, 10, 'de'), v('s', 3, 20, 'de')];
expect(opening([two[0]], 'de', null, false)).toEqual({ open: 't' });                      // one version: nothing to ask
expect(opening(two, 'de', null, false)).toEqual({ ask: [two[1], two[0]] });               // no choice yet
expect(opening(two, 'de', { id: 't', at: 30 }, false)).toEqual({ open: 't' });            // chosen after the better one was made
expect(opening(two, 'de', { id: 't', at: 15 }, false)).toEqual({ ask: [two[1], two[0]] }); // a higher level made since
expect(opening(two, 'de', { id: 's', at: 5 }, false)).toEqual({ open: 's' });             // a lower one made since doesn't ask
expect(opening(two, 'de', { id: 'gone', at: 30 }, false)).toEqual({ ask: [two[1], two[0]] });
expect(opening(two, 'de', { id: 't', at: 30 }, true)).toEqual({ open: 's' });             // always the best
expect(opening([v('a', 2, 1), v('b', 2, 2)], 'de', { id: 'a', at: 0 }, false)).toEqual({ open: 'a' }); // same level, newer: no
```

  And for the kept choice, with `localStorage` stubbed as the spec's existing storage tests do:
  `rememberSource('e', 's', 7)` then `rememberedSource('e')` is `{ id: 's', at: 7 }`; a value kept before this change
  (`localStorage.setItem('learnsub-source:e', 'old')`) reads as `{ id: 'old', at: 0 }`; with `localStorage` throwing,
  `rememberedSource` is `null` and `rememberSource` doesn't throw.

- [ ] **Step 2: Run:** `npx vitest run src/lib/learnsub/source-choice.spec.ts` fails.

- [ ] **Step 3: Implement** `ranked`, `opening`, the kept choice (JSON `{ id, at }` under the same key), and remove
  `defaultSource`. "A higher level made since" is a version with `level` above the remembered one's and `createdAt`
  above `remembered.at`.

- [ ] **Step 4: Bring the callers over.** `openForViewer` as in Interfaces. `next-film.ts` (a room's next film opens
  with no panel) passes what `opening` says to open, or the first it would ask about; it reads `bestVersion.on`. Add
  `bestVersion` and `keepBestVersion`. `web/src/routes/job/[id]/+page.svelte`'s `rememberSource` call needs no change.

- [ ] **Step 5: Run:** `npm test` and `npm run check` in `web/` pass (the worktree's known errors aside).

- [ ] **Step 6: Rewrite section 8 of `docs/source-selection.md`** ("Which source opens") to the order of preference and
  the three levels, with the threshold and a pointer to the design; then commit.

### Task 4: The mark, wherever a version is listed

**Files:**
- Create: `web/src/lib/learnsub/LevelMark.svelte`
- Modify: `web/src/routes/library/[id]/+page.svelte`, `web/src/routes/entry/[no]/+page.svelte`,
  `web/src/routes/watch/+page.svelte` (the version dropdown only)
- Modify: `web/src/lib/i18n/messages/en/watch.json` (`watch.source.mine`)
- Test: `web/e2e/library-ui.spec.ts`

**Interfaces:**
- Consumes: `Level`, `levelGlyphs` (Task 2); `level` and `mine` on listed sources (Task 2).
- Produces: `<LevelMark level={level} />`, rendering
  `<span class="level-mark" data-level={level} aria-hidden="true">` with three bars 5 px wide, 6, 10 and 15 px tall,
  3 px apart, bottoms aligned; the first `level` bars in `currentColor`, the rest in `var(--rule)`.

- [ ] **Step 1: Write the failing e2e tests** in `library-ui.spec.ts`. Give the fixtures' sources `level` and `mine`.
  In "a title page lists each recording with its sources and translations": each version's line holds a
  `.level-mark` whose `data-level` is the source's level, before its label; a source with `mine: true` shows
  `Made by you` after its label and one with `mine: false` doesn't. In "an entry with several sources lists each…": each
  listed source has its mark.

- [ ] **Step 2: Run those two tests** (`npx playwright test e2e/library-ui.spec.ts:<line>`): they fail.

- [ ] **Step 3: Implement** the component and the message, and place the mark before each version's existing label on
  the title page and the entry page (where the entry page lists versions: with more than one), with
  `t('watch.source.mine')` after the label of a version that is the viewer's. In `/watch`'s dropdown each option's
  text starts with `levelGlyphs(level)` and a space, and ends with ` · ` and `t('watch.source.mine')` when it is the
  viewer's.

- [ ] **Step 4: Run** the two tests, `npm test` and `npm run check`. Screenshot the title page in light and dark and
  compare with `3-library.png`: three bars, grey, no colour.

- [ ] **Step 5: Commit.**

### Task 5: The panel, and "Always open the best version"

**Files:**
- Create: `web/src/lib/learnsub/VersionPanel.svelte`
- Modify: `web/src/routes/watch/+page.svelte`
- Modify: `web/src/lib/i18n/messages/en/watch.json` (`watch.source.alwaysBest`)
- Test: `web/e2e/subtitle-offsets.spec.ts` (its family tests, from `openFamily`, near line 1013)

**Interfaces:**
- Consumes: `opening`, `ranked`, `rememberedSource`, `rememberSource` (Task 3); `openForViewer(..., first)` (Task 3);
  `bestVersion`, `keepBestVersion` (Task 3); `LevelMark` (Task 4).
- Produces: `<VersionPanel title fileName versions onchoose />`, where `versions` are `entries.layers` sources already
  in the order of preference and `onchoose(id: Id<'sources'>)` is called on a row's click.

**Behaviour** (the spec's "The panel"):
- The panel shows in the player's place, as mockup 2A: the entry's title, the file's name, then one `<button>` per
  version holding its mark, its existing label (`watch.source.supplied` / `watch.source.transcribed` with its date,
  then `watch.source.mine` when it is the viewer's) and its translations (`translation.label`, comma-separated). The
  first row is filled (the site's primary button look), the rest plain. Under them, a checkbox labelled
  `watch.source.alwaysBest`, bound to `bestVersion.on` and kept with `keepBestVersion`; ticking it opens the first row.
- In `/watch`'s opening effect (the one that calls `openForViewer`; it already returns early for a guest, so a room's
  version never meets the panel): after the family's sources come, take
  `opening(family, viewer, rememberedSource(e._id), bestVersion.on)`. `{ open }`: open it as today, passing it as
  `first`. `{ ask }`: keep the list in a new state, show the panel, open nothing.
- A row's click remembers the version (`rememberSource`), clears the panel and opens it with `openForViewer(...,
  first)`. `closeEntry` clears the panel.
- The same checkbox also sits beside the version dropdown (shown, as the dropdown is, with more than one version).

- [ ] **Step 1: Write the failing e2e tests** beside the family tests, with a family of a transcript (`level: 2`,
  older) and supplied subtitles (`level: 3`, newer), both with the viewer's language:
  1. Opening the family shows the panel and no player; its rows are, in order, the subtitles version then the
     transcript, each with its mark's `data-level`.
  2. Clicking the transcript's row opens it: the player shows and the dropdown reads the transcript. Reloading opens
     the transcript with no panel.
  3. With a choice of the transcript kept at a time before the subtitles version's `createdAt`
     (`localStorage['learnsub-source:<entry>'] = '{"id":"<transcript>","at":<earlier>}'`), the panel shows.
  4. With `localStorage['best-version'] = 'true'`, no panel shows and the subtitles version opens, even with the
     transcript remembered.
  5. Ticking "Always open the best version" on the panel opens the subtitles version and keeps `best-version` as
     `true`.

- [ ] **Step 2: Run them:** they fail. The existing family tests that open a family of two or more now meet the panel:
  note which.

- [ ] **Step 3: Implement** the component, the message and the page's changes.

- [ ] **Step 4: Bring the existing family tests up to date:** `openFamily` picks its version through the panel (or
  keeps a choice first, where a test is about something else).

- [ ] **Step 5: Run** the family tests of `subtitle-offsets.spec.ts` one at a time or as a group (ask first if the group
  will take over 2 minutes), then `npm test` and `npm run check`. Screenshot the panel in light and dark at 1280 px and
  at phone width, and compare with `2-panel.png`.

- [ ] **Step 6: Commit.**

### Task 6: The notice

**Files:**
- Create: `web/src/lib/learnsub/better-version.ts`, `web/src/lib/learnsub/better-version.spec.ts`,
  `web/src/lib/learnsub/BetterVersionNotice.svelte`
- Modify: `web/src/routes/get/+page.svelte` (the Found view), `web/src/routes/watch/+page.svelte`
- Modify: `web/src/lib/i18n/messages/en/make.json` (`make.get.betterVersion`, `make.get.makeFromSubtitles`)
- Modify: `docs/source-selection.md` (section 7)
- Test: `web/e2e/library-creation.spec.ts` (Found view), `web/e2e/subtitle-offsets.spec.ts` (watch page)

**Interfaces:**
- Consumes: `chooseSubtitles`, `TrackChoice`, `AudioChoice` (`web/src/lib/render/track-choice.ts`); `LevelMark`
  (Task 4); `api.entries.layers`.
- Produces, in `better-version.ts`:
  - `export function betterVersionTrack<L extends string>(family: { lang: L; originals: readonly string[]; versions: readonly { kind: 'transcript' | 'subtitles' }[] }, file: { audio: readonly AudioChoice[]; text: readonly TrackChoice[] }, viewer: { native: string; learning: string | null }, spoken: readonly L[]): number | null`
    — the number of the track `chooseSubtitles` takes as the spoken text (`srcSubs.value`) for the family's language
    and originals; `null` when it takes none, when the family has no version, or when any version is of kind
    `subtitles`.
  - `export const noticeSeen: (entryId: string) => boolean` and `export const markNoticeSeen: (entryId: string) => void`,
    kept under `better-version-seen:<entryId>`.
- Produces: `<BetterVersionNotice language onmake />`: a filled box (`--soft`, no outline) with `<LevelMark level={3} />`,
  `t('make.get.betterVersion', { language: languageName(language) })` and one primary button,
  `t('make.get.makeFromSubtitles')`, calling `onmake`.
- Produces: `/get?make=<entry no>`: on the Found view of that entry, the form for a new version in the family opens at
  once (`makeInFamily(found)`), once per arrival.

- [ ] **Step 1: Write the failing unit tests** in `better-version.spec.ts`, with a Japanese family in its original
  language (`originals: ['ja']`), one `jpn` audio track and a plainly labelled `jpn` text track numbered 3:

```ts
expect(betterVersionTrack({ lang: 'ja', originals: ['ja'], versions: [{ kind: 'transcript' }] }, file, viewer, SPOKEN)).toBe(3);
expect(betterVersionTrack({ ...family, versions: [{ kind: 'transcript' }, { kind: 'subtitles' }] }, file, viewer, SPOKEN)).toBeNull();
expect(betterVersionTrack({ ...family, versions: [] }, file, viewer, SPOKEN)).toBeNull();
expect(betterVersionTrack({ ...family, originals: ['en'] }, { ...file, audio: [jpn, eng] }, viewer, SPOKEN)).toBeNull(); // a likely dub
expect(betterVersionTrack(family, { ...file, text: [] }, viewer, SPOKEN)).toBeNull();
expect(betterVersionTrack(family, { ...file, text: [{ ...track, name: 'Signs', isForced: true }] }, viewer, SPOKEN)).toBeNull();
```

  And: `markNoticeSeen('e')` then `noticeSeen('e')` is `true` and `noticeSeen('other')` is `false`; with `localStorage`
  throwing, `noticeSeen` is `false` and `markNoticeSeen` doesn't throw.

- [ ] **Step 2: Run:** `npx vitest run src/lib/learnsub/better-version.spec.ts` fails.

- [ ] **Step 3: Implement** `better-version.ts` and the component, and add the two messages.

- [ ] **Step 4: Write the failing e2e tests.**
  - `library-creation.spec.ts`, Found view: a file with a plainly labelled spoken-language text track, matched to a
    family whose only version is a transcript, shows the notice above the existing buttons, and under the matched
    entry one line per version (its mark and its existing label, no new label). Its button opens the new-version form
    with that track chosen as the spoken subtitles. A family that already has a subtitles version shows no notice. A
    file with no such track shows none, and neither does one whose tracks can't be read (the probe made to fail): no
    notice and no error on the page.
  - `subtitle-offsets.spec.ts`, watch page: the same file opening a transcript-only family shows the notice with the
    player; reloading doesn't show it again; another family still shows it. Its button goes to `/get?make=<no>` and the
    new-version form is open there. A guest in a room sees none (assert the notice's code path is behind the page's
    `guest` check; no slow cowatch test).

- [ ] **Step 5: Implement the pages.**
  - `/get` Found view: subscribe to `api.entries.layers` for `found.entry`; list its versions under the matched entry;
    show the notice when `betterVersionTrack` gives a track, building `file` as `choiceInput` does and `originals` from
    the entry's native titles; its button is `makeInFamily(found)`; call `markNoticeSeen` when it shows. Handle
    `?make=`.
  - `/watch`: once the entry has opened and the file's subtitle heads are read (`ownHeads`), decide once per opening:
    show the notice when `betterVersionTrack` gives a track and `noticeSeen` is false, then `markNoticeSeen`. It sits
    under the player, above the offers to add translations. Its button goes to `/get?make=<no>`; the file travels in
    `picked`. Any failure to read the tracks shows nothing.

- [ ] **Step 6: Run** the new e2e tests, `npm test` and `npm run check`. Screenshot the Found view and the watch page
  with the notice, light and dark, and compare with `4-notice.png` (the mockup's "Version" label is not used: no new
  text beyond the four messages).

- [ ] **Step 7: Bring section 7 of `docs/source-selection.md` up to date** (a new source: the notice, where it shows and
  when), and commit.

### Task 7: The whole thing together

- [ ] **Step 1:** `./deploy --test`; in `web/`, `npm test`, `npm run check`, `npx tsc --noEmit -p convex/tsconfig.json`.
- [ ] **Step 2:** Run the e2e specs this plan touched (`library-ui`, `library-creation`, `subtitle-offsets`), after
  saying how long they take and asking.
- [ ] **Step 3:** Read the spec once more against the branch: each goal, each "would make this a failure", each
  constraint. `grep` the diff of `web/src/lib/i18n/messages/` for anything but the four messages.
- [ ] **Step 4:** `./deploy --status`; tell the user the change is ready to push, and that it deploys both `web` and
  `pipeline` (Convex first, so the pipeline's new field is accepted when it arrives).
