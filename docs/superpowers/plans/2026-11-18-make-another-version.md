# Making Another Version Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/get`'s Found view lists the spoken-language subtitles a file can add a version from, one row each, and
`/watch` and the entry page each get a standing link to it.

**Architecture:** One pure function (`versionRows`) decides the rows from the family's versions and the file's
tracks. Found renders them; each row opens the existing form through `makeInFamily` with the spoken text set. Two
links carry a family's number to `/get` as `?entry=<no>`, which starts Found on that family's audio track. Nothing in
`convex/` or the pipeline changes.

**Tech Stack:** SvelteKit 5 (runes), TypeScript, vitest, Playwright. All paths below are under `web/`.

**Spec:** `docs/superpowers/specs/2026-11-18-make-another-version-design.md` (read it first; `docs/source-selection.md`
sections 3, 7 and 8 give the terms).

## Global Constraints

- No new translatable message, and no reworded one. Only these are used: `make.get.makeAnother`, `make.get.subsIn`,
  `make.get.track`, `make.get.addFile`, `make.get.betterVersion`. If a step seems to need other text, stop and ask.
- No change under `web/convex/`, `learnsubs/`, or to `make()`, the offer, or anything that touches balances.
- No mark (`LevelMark`) on a row. The notice keeps the mark it has.
- Site style (`web/src/app.css`): no colour without a special meaning, no outlines, lines at least 3 px.
- Commit on this worktree's branch after each task. Never push, never run `./deploy`.
- A worktree has no `web/.env.local`: take `PUBLIC_CONVEX_URL` from the base checkout's
  (`/Users/jmz/git/learnsubs/web/.env.local`) for vitest and the dev server.
- e2e runs against a dev server: `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/<file> -g "<name>"`.
  Run only the tests a task names. Never run `cowatch.spec` or `peer-relay.spec`.
- Screenshots and scratch go in `/Users/jmz/git/learnsubs/work/make-another-version/` (not the worktree, not `/tmp`).

## Review Focus

1. A track row whose track has no dialogue once its text is read: the form must refuse Start as it does for such a
   track chosen in its selector, not start a job. (Task 2 test.)
2. A likely dub (an English family of a Japanese work): no row of either kind, and the plain button still opens the
   form on transcribing. (Task 1 and Task 2 tests.)
3. `?entry=<no>` naming a family this file isn't known for, or whose track can't be read: `/get` goes on exactly as
   with no parameter. (Task 3 test.)
4. Cancel on a form opened from a row: back to Found, the rows still there, and a second row opens the form on its
   own track, not the first's. (Task 2 test.)
5. `/watch`'s link while the viewer hosts a room, and for a guest: absent. (Task 4 test.)

---

### Task 1: The row rules

**Files:**
- Modify: `src/lib/learnsub/better-version.ts`
- Test: `src/lib/learnsub/better-version.spec.ts`

**Interfaces:**
- Consumes: `chooseSubtitles`, `isPartialSubtitle`, `trackLanguage`, `AudioChoice`, `TrackChoice` from
  `src/lib/render/track-choice.ts`; `Level` from `src/lib/learnsub/level.ts`.
- Produces:

```ts
/** What a file can add a version from, in the order Found lists it. */
export type VersionRow = { kind: 'track'; number: number; filled: boolean } | { kind: 'file' };
export function versionRows<L extends string>(
	family: { lang: L; originals: readonly string[]; versions: readonly { kind: 'transcript' | 'subtitles'; level: Level }[] },
	file: { audio: readonly AudioChoice[]; text: readonly TrackChoice[] }, // text: the tracks /get can make a version from
	viewer: { native: string; learning: string | null },
	spoken: readonly L[]
): VersionRow[];
```

- [ ] **Step 1: Write the failing tests** in a new `describe('versionRows')`, reusing the spec's `family`, `file`,
  `viewer`, `SPOKEN`, `jpn`, `eng`, `track` (give `family.versions` a `level`: the transcript is `level: 2`). With
  `sdh = { ...track, number: 4, name: 'Japanese SDH' }`, `odd = { ...track, number: 5, name: 'Japanese 2' }`:

```ts
it('lists the default track first and filled, the other full tracks by number, then a file', () => {
	expect(versionRows(family, { ...file, text: [odd, sdh, track] }, viewer, SPOKEN)).toEqual([
		{ kind: 'track', number: 3, filled: true }, { kind: 'track', number: 4, filled: false }, { kind: 'track', number: 5, filled: false }, { kind: 'file' }]);
});
it('fills none where a new job would take none: two plain candidates', () => {
	expect(versionRows(family, { ...file, text: [track, { ...track, number: 6 }] }, viewer, SPOKEN)).toEqual([
		{ kind: 'track', number: 3, filled: false }, { kind: 'track', number: 6, filled: false }, { kind: 'file' }]);
});
it('leaves out partial tracks, tracks in another language and unsupported ones', () => {
	const text = [{ ...track, name: 'Signs', isForced: true }, { ...track, number: 7, language: 'eng', name: 'English' }, { ...track, number: 8, supported: false }];
	expect(versionRows(family, { ...file, text }, viewer, SPOKEN)).toEqual([{ kind: 'file' }]);
});
it('lists no track once the family has a version from supplied subtitles, and a file only while none is level 3', () => {
	const low = [{ kind: 'transcript', level: 2 }, { kind: 'subtitles', level: 1 }] as const;
	expect(versionRows({ ...family, versions: low }, file, viewer, SPOKEN)).toEqual([{ kind: 'file' }]);
	expect(versionRows({ ...family, versions: [{ kind: 'subtitles', level: 3 }] }, file, viewer, SPOKEN)).toEqual([]);
});
it('lists nothing on a likely dub, or for a family with no version', () => {
	expect(versionRows({ ...family, originals: ['en'] }, { ...file, audio: [jpn, eng] }, viewer, SPOKEN)).toEqual([]);
	expect(versionRows({ ...family, versions: [] }, file, viewer, SPOKEN)).toEqual([]);
});
it('fills a row exactly when the notice would show', () => {
	for (const text of [[track], [sdh], [track, { ...track, number: 6 }], []])
		expect(versionRows(family, { ...file, text }, viewer, SPOKEN).some((r) => r.kind === 'track' && r.filled))
			.toBe(betterVersionTrack(family, { ...file, text }, viewer, SPOKEN) !== null);
});
```

- [ ] **Step 2: Run them, expecting failure.** `npm test -- better-version` → FAIL, `versionRows` is not exported.
- [ ] **Step 3: Implement `versionRows`** in `better-version.ts`, beside `betterVersionTrack` (which stays as it is).
  One call to `chooseSubtitles({ ...file, spoken, ...viewer, originals: family.originals, lang: family.lang })` gives
  both `dub` and the default (`srcSubs.value`). A track row is a `file.text` track that is `supported`, has
  `trackLanguage(t) === family.lang` and isn't `isPartialSubtitle(t)`.
- [ ] **Step 4: Run them, expecting a pass.** `npm test -- better-version` → PASS. Then `npm run check` → no new errors.
- [ ] **Step 5: Commit.** `git add src/lib/learnsub/better-version.ts src/lib/learnsub/better-version.spec.ts && git commit -m "The rows a file can add a version from: full tracks in the family's language, then a file"`

---

### Task 2: Found lists the rows

**Files:**
- Modify: `src/routes/get/+page.svelte` (the `betterTrack` block near line 277; the Found markup near lines 590 to 608)
- Modify: `src/lib/learnsub/BetterVersionNotice.svelte`
- Test: `e2e/library-creation.spec.ts` (the describe `a found file whose subtitles would make a better version`)

**Interfaces:**
- Consumes: `versionRows`, `VersionRow` (Task 1); on the page, `makeInFamily`, `setSub`, `setSubFile`, `trackLabel`,
  `textTracks`, `choiceInput`, `foundVersions`, `betterTrack`.
- Produces: `BetterVersionNotice` takes `{ language: string; onmake?: () => void; children?: Snippet }`: with
  `children` it renders them in place of its button; `/watch` keeps passing `onmake` and is unchanged. On Found, the
  rows' container has class `version-rows`, a track row `data-row="t<number>"`, the file row `data-row="file"`.

- [ ] **Step 1: Change the existing tests and add new ones** in that describe (its `arrive` helper sets the family's
  `sources` and the file's `tracks`). With `SDH = { ...JAPANESE, number: 4, name: 'Japanese SDH' }` and
  `rows = (page) => page.locator('.version-rows [data-row]')`:
  - In "a family with only a transcript…": the notice's sentence is still visible, with its level-3 mark, inside
    `.better-version`; `makeFromSubtitles(page)` now has count 0; `rows(page)` has `data-row` values `['t3', 'file']`;
    `[data-row=t3]` is a button without class `alt`; `makeAnother(page)` has count 0; clicking `[data-row=t3]` shows
    the form with `spokenSubtitles(page)` value `t3`. Keep the `SHOT_DIR` screenshot block.
  - New, "every full track has a row, the default filled": tracks `[JAPANESE, SDH]` → rows `['t3', 't4', 'file']`,
    `t4` has class `alt`; click `t4` → form value `t4`; press the form's Cancel (`site.picker.cancel`, "Cancel") →
    Found again with the three rows; click `t3` → form value `t3`. (Review Focus 4.)
  - New, "a file with no track to make from still offers a file, and the plain button": tracks `[]` → rows
    `['file']`, no notice, the label "Japanese subtitles" is a `dt`, `makeAnother(page)` is visible, "Watch it" does
    not have class `alt`. Setting a `.srt` on the file row's input (`setInputFiles` with a buffer of two SRT cues)
    shows the form with the file's name where the selector was.
  - In "a family that already has a version from supplied subtitles shows no notice" (`[TRANSCRIPT, SUPPLIED]`): add
    that `rows(page)` has count 0 and no `.version-rows` exists.
  - New, "supplied subtitles that don't fit leave a file to be offered": sources
    `[TRANSCRIPT, { ...SUPPLIED, level: 1 }]` → rows `['file']`, `makeAnother(page)` visible.
  - New, "a likely dub lists nothing" (Review Focus 2): the family `lang: 'en'`, the entry's
    `media: { titles: [{ language: 'ja', native: true, text: 'フィルム' }] }` (the shape `found.entry.media.titles` is
    read in, near line 280), audio `[{ number: 1, language: 'eng', … }]`, a plain English text track → no rows,
    `makeAnother(page)` visible, and clicking it shows the form with the spoken selector on "None: transcribe the audio".
  - New, "a row for a track with no dialogue can't start a job" (Review Focus 1): follow the test at line 429 ("a
    track with no dialogue once signs and furigana are out can't be chosen") for how a track's text is given; click
    its row, then the form's "Make the learnsub": no `jobs:create` call is made.
- [ ] **Step 2: Run the describe, expecting the new assertions to fail.**
  `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/library-creation.spec.ts -g "a found file whose subtitles"`
- [ ] **Step 3: `BetterVersionNotice.svelte`:** `onmake` optional, `children?: Snippet`; `{#if children}{@render children()}{:else}<button …>`.
- [ ] **Step 4: The page's script.** After `betterTrack`:

```ts
const rows = $derived(found && foundLayers.data && audio.some((a) => a.number === audioTrack)
	? versionRows({ lang: found.entry.lang as SpokenLanguage, originals: /* as betterTrack's */, versions: foundVersions },
		{ audio, text: choiceInput().text }, { native: nativeLanguage.code, learning: learningLanguage.code }, SPOKEN) : []);
/** A new source in the family, from a row: its track or file is the viewer's own choice of spoken text. */
function makeFrom(row: NonNullable<typeof found>, spoken: { track: number } | { file: File }): void
```

  `makeFrom` calls `makeInFamily(row)` first, then `setSubFile('src', file)` or `setSub('src', 't' + track)`.
- [ ] **Step 5: The page's markup.** One snippet renders the rows: a track row is
  `<button class="btn" class:alt={!row.filled} type="button" data-row="t{n}">` labelled `trackLabel(track)`; the file
  row is the form's own `<DropZone inline accept=".srt,.ass,.ssa,.vtt" …>{t('make.get.addFile')}</DropZone>` with
  `data-row="file"`. Where it goes:
  - `betterTrack !== null`: inside `<BetterVersionNotice language={found.entry.lang}>` as its children, where the
    notice sits today.
  - else, with any row: a last pair in the facts list, `dt` = `t('make.get.subsIn', { language: languageName(found.entry.lang) })`.
  - The plain "Make another version" button's condition becomes: the audio track readable and no row of kind
    `track`. Update the comment above the actions to say so.
- [ ] **Step 6: Run the describe, expecting a pass,** and the neighbouring describe that uses `makeAnother`
  (`-g "a dual-audio file known for one track"`), which must still pass unchanged.
- [ ] **Step 7: Screenshots.** Run the first test with
  `SHOT_DIR=/Users/jmz/git/learnsubs/work/make-another-version/shots`, and add the same `SHOT_DIR` block to the
  "no track to make from" test (names `found-file-only-…`). Look at each of the eight images: nothing overflows at
  375 px, the filled row is the only filled control when the notice shows, both themes legible.
- [ ] **Step 8: Commit.** `git commit -m "Found lists the subtitles a file can add a version from, each row opening the form on it"`

---

### Task 3: `/get?entry=<no>` starts on the family's track

**Files:**
- Modify: `src/routes/get/+page.svelte` (the `makeAsked` block near line 143; the effect "A known file starts on a
  track it's known for" near line 222)
- Test: `e2e/library-creation.spec.ts`

**Interfaces:**
- Produces: `/get?entry=<no>` and `/get?make=<no>`: once the file's rows are known, if a row's `entry.no` equals the
  number and its `audioTrack` is null or one of the file's readable tracks, the view starts on that track (then
  `followTrack()`), in place of the effect's own choice. Both parameters are taken off the address on mount.
  `?make` then opens the form as today.

- [ ] **Step 1: Write the failing tests.** In `a dual-audio file known for one track` (its file is known for both
  tracks in the test at line 818, "a file known for both tracks shows each track's own entry": reuse that setup):
  - "`?entry=` opens Found on that family": arriving with `?entry=<the second track's entry no>` shows Found with
    that entry's number in "Matched entry", and `page.url()` has no `entry` parameter.
  - "`?entry=` for a family the file isn't known for changes nothing" (Review Focus 3): `?entry=9999` shows the same
    Found as with no parameter.
  - In the better-version describe, extend the existing `?make=` test (search `query: '?make=`) with a dual-audio
    variant: known for both tracks, the default track's family isn't 7, `?make=7` → the form opens on track `t3`.
- [ ] **Step 2: Run them, expecting failure.**
- [ ] **Step 3: Implement.** Read the number once at init
  (`page.url.searchParams.get('entry') ?? page.url.searchParams.get('make')`); in the effect, before its early return
  for a file already on a known track, take the asked family's row if there is one; delete both parameters in the
  existing `onMount` that deletes `make`.
- [ ] **Step 4: Run them, expecting a pass,** then the whole of `-g "a dual-audio file known for one track"` and
  `-g "a found file whose subtitles"`.
- [ ] **Step 5: Commit.** `git commit -m "/get?entry=N opens Found on that family's track, and ?make=N starts there too"`

---

### Task 4: The doors

**Files:**
- Modify: `src/routes/watch/+page.svelte` (the Player's `foot` snippet near line 622)
- Modify: `src/routes/entry/[no]/+page.svelte` (after the facts list)
- Test: `e2e/subtitle-offsets.spec.ts` (beside the notice's tests near line 1418), `e2e/library-ui.spec.ts` (the test
  at line 188, "an entry page dates its entry…")

**Interfaces:**
- Consumes: `/get?entry=<no>` (Task 3).

- [ ] **Step 1: Write the failing tests.**
  - `/watch`, in the notice tests' setup (entry 42): with one version and the notice already seen
    (`better-version-seen:<id>` set), a link named "Make another version" is in `.player-foot` with href
    `/get?entry=42`. For a guest (`?cowatch=`), none. After pressing "Watch together" and starting a room, none
    (Review Focus 5; if starting a room can't be faked in that harness, assert the condition in a comment and cover
    it by reading `cowatch.session` in the page test's mock, as the file's other together tests do).
  - Entry page: a link "Make another version" with href `/get?entry=99`.
- [ ] **Step 2: Run them, expecting failure.**
- [ ] **Step 3: `/watch`.** In `foot`, after the report buttons:
  `{#if ready && entry.data && !cowatch.session}<a class="small" href="/get?entry={entry.data.no}">{t('make.get.makeAnother')}</a>{/if}`.
  The `picked` store keeps the file across the navigation, as the notice's `goto` relies on. Check that
  `cowatch.session` is cleared when a host leaves (`SessionBar.svelte` `leave`); if it isn't, use what that file uses
  to tell a live session.
- [ ] **Step 4: The entry page.** Under `</dl>`:
  `<p class="small"><a href="/get?entry={e.no}" onclick={() => Object.assign(picked, { file: null, handle: null, fp: null, subs: [] })}>{t('make.get.makeAnother')}</a></p>`
  (the series page's link clears the store the same way).
- [ ] **Step 5: Run them, expecting a pass.** Then a screenshot of each (the entry page, and `/watch`'s foot) at
  1280 and 375 px into `work/make-another-version/shots`, and look at them.
- [ ] **Step 6: Commit.** `git commit -m "Make another version: a standing link under the player and on the entry page"`

---

### Task 5: The rules' document

**Files:**
- Modify: `docs/source-selection.md` (section 7, from "A new source is suggested…" to the end of the section)

- [ ] **Step 1: Rewrite that part** to say what the code now does: the rows and when each is listed (`versionRows`),
  the notice's sentence heading them on Found with the filled row as its button, the plain button's condition, the
  two links and `?entry=`, and that `?make=` also starts on the family's track. Keep the document's present tense
  and its "as of" date at the top (2026-11-18). Change nothing else in the file.
- [ ] **Step 2: Run the quick checks once more:** `npm run check` and `npm test` in `web/` → both pass.
- [ ] **Step 3: Commit.** `git commit -m "source-selection: what Found offers and how the other pages lead to it"`
