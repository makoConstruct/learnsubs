# Film Signs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the signs (text in the picture: signs, captions, screens, titles) of every text subtitle track read when a learnsub is made, as text and timing, one set per language, and show them in the bar above the film or a top-left card, with a "Signs" chip.

**Architecture:** One TypeScript extractor reduces an ASS track to `[startMs, endMs, text]` signs; the browser uploads a new job input `signs` (`{lang: {from, signs}}`). The pipeline maps each set onto its layer's timeline (the `coarse_sync` or `sync_translation` time map) and stores it as an optional `signs` field on the source layer or the supplied translation's layer. The web assembles one set per language into `Timings.signs`, carries it through the render learnsub (and cowatch meta), and the player shows the set in the shown translation's language.

**Tech Stack:** SvelteKit 5 (runes) + vitest + Playwright in `web/`; Convex (`convex-test`) in `web/convex/`; Python 3.12 unittest in `tests/`, pysubs2.

**Spec:** `docs/superpowers/specs/2026-11-17-film-signs-design.md` (read it first; this plan argues from it).

## Global Constraints

- Money: no balance, ledger, price or estimate changes. Signs never count toward `srcChars`/`trChars`/`dialogue_chars`.
- One new message only: `"watch.player.signs": "Signs"` in `web/src/lib/i18n/messages/en/watch.json`. English only; touch no other catalogue or `sources` file. No other new text anywhere (no progress text, hints, errors). A code comment beside the chip carries the translator context: "text in the picture translated (signs, captions, screens, titles), as subtitlers call it; not road signs, signatures or sign language".
- Stored layers stay format 5 (`VERSION = 5`); a layer without `signs` must read exactly as today. No version bump of layers, Timings or the cowatch protocol.
- A signs input that can't be read or placed never fails a job: it is left out with a `rep.log(..., "warn")`.
- Language keys: `^[a-z]{2,3}$`, the same codes translations use (`normalizeLanguage` in the web, `langs.translation` codes in Python).
- Values: merge gap 100 ms; caps 2,000 signs and 200 KB of JSON text per language (over → that language's set dropped whole); dialogue guard: more than half the reference's lines, or more than a third of the reference's dialogue time; upload bound 2 MB (`2 * 2 ** 20`); display hold 1.5 s.
- Commits: no attribution lines. Never push or run `./deploy`.
- Worktree web env: see memory "worktree-web-env" — take `PUBLIC_CONVEX_URL` from the base checkout's `web/.env.local` for vitest/build/dev.
- Temporary work (fixture extraction scripts, screenshots) goes under `/Users/jmz/git/learnsubs/work/film-signs/`, written via the shell.
- Before any test run expected to take more than ~2 minutes, stop and ask the user.

## Review Focus

1. **Language keys that don't meet.** A track tagged `eng`/`en-US` must store signs under `en`, the code the translation shown uses, or the chip never appears. Pinned in Task 1 (`chooseSigns` normalises) and Task 7 (player shows `en` signs for an `en` translation).
2. **A group too tall for anything.** Twelve signs at once, or one long screen of text: the bar must hand over to the card, and the card must stop at the picture's bottom (clipped, never past the picture). Pinned in Task 7's e2e.
3. **Resizing while a group is up.** Leaving fullscreen or turning Tight on removes the bar; the group must move to the card without waiting for the next group. Pinned in Task 7's e2e.
4. **Seeking backwards and forwards.** The group shown is a pure lookup by time, never incremental state. Pinned in Task 6's `groupAt` tests.
5. **A resumed or added job.** Step 1 doesn't run on resume or for an addition; the translation's signs must still be stored (fetched again in step 2), and an addition's signs from anything other than its own subtitles are refused. Pinned in Task 3.

Also: sign text in right-to-left scripts gets `dir="auto"` (Task 6 markup).

---

### Task 1: Sign extractor and per-language choice (TypeScript)

**Files:**
- Modify: `web/src/lib/subs/analyse.ts` (export what the extractor needs; split captions out of `songStyles`)
- Create: `web/src/lib/subs/signs.ts`
- Create: `web/src/lib/subs/signs.spec.ts`
- Create: `web/src/lib/subs/fixtures/signs-*.ass` (trimmed excerpts)
- Create: `tests/sign_style_cases.json`; Modify: `learnsubs/ingest.py` (add `sign_only_styles`); Create: `tests/test_sign_styles.py`

**Interfaces:**
- Produces (`web/src/lib/subs/signs.ts`):
  - `export type Sign = [number, number, string]` (ms, ms, text; same shape as `Cue` in `v3.ts`)
  - `export type SignsFrom = 'audio' | 'src_subs' | 'tr_subs'`
  - `export type SignsInput = Record<string, { from: SignsFrom; signs: Sign[] }>`
  - `export function signStylesOf(text: string, otherStarts: number[]): Set<string>`: sign styles less songs, captions included
  - `export function signsOf(text: string, reference?: readonly { start: number; end: number }[]): Sign[]`
  - `export function chooseSigns(candidates: readonly { language: string; from: SignsFrom; signs: Sign[] }[]): SignsInput`
  - `export const SIGNS_BYTES = 2 * 2 ** 20`
- Produces (Python): `ingest.sign_only_styles(subs, other_starts=()) -> set[str]` = `sign_styles(subs, other_starts)[0] - song_styles(subs)`.

- [ ] **Step 1: Make fixtures.** With `ffmpeg -i "<file>" -map 0:<index> out.ass` (or the `.ass` files directly), cut trimmed excerpts (header and styles kept, at most ~80 Dialogue lines each) into `web/src/lib/subs/fixtures/`:
  - `signs-link-click.ass`: from `/Volumes/aux/test_media/Link Click - S01E01 - Emma.mkv`, the English track that has the "Signs" and "News" styles (streams 4 "Signs & Songs" and 5 "Dialogue"; check which). Keep the phone messages ("Mom" and her messages, all at one start) and the newscast ("FEMALE BODY FOUND IN RIVER" with its "Breaking News"), some motion-tracked frames of one sign, a `\p1` drawing, and a stretch of dialogue.
  - `signs-evangelion.ass`: from `/Users/jmz/git/learnsubs/work/pipeline-rounds/2026-11-16/reader/extra/Evangelion_1_0_You_Are_3_eng_R1Unamericanized_NoKaraoke_Styled.ass`: one sign written in pieces at the same start with different `\pos`, plus dialogue.
  - `signs-apothecary.ass`: from `.../extra/The_Apothecary_Diaries_S_4_eng_Dialogue.ass`: a few OP and ED karaoke lines, the episode title and the "Next Time" sign, plus dialogue.
  Write the extraction script under `/Users/jmz/git/learnsubs/work/film-signs/`.

- [ ] **Step 2: Write the style-parity cases.** `tests/sign_style_cases.json`: `[{ "name", "fixture": "<file in web/src/lib/subs/fixtures>", "other"?: "<fixture>", "styles": [sorted style names] }]`, one per fixture plus the "only signs" and "scattered signs and plain dialogue" cases of `tests/subtitle_cases.json` (by inlining their `subs` as `"subs"` instead of `"fixture"`). `styles` is what `sign_only_styles` gives (generate it with Python once, then read every entry and check it by eye: Link Click's must include "News"; Apothecary's must not include the OP/ED styles).

- [ ] **Step 3: Write failing tests.** `tests/test_sign_styles.py`: each case's `sign_only_styles(pysubs2.SSAFile.from_string(...), other_starts)` equals `set(styles)`. `signs.spec.ts`:

```ts
it('agrees with ingest.sign_only_styles', ...)  // every sign_style_cases.json entry: [...signStylesOf(text, otherStarts)].sort() equals styles
it('reduces Link Click to its signs: no drawings, motion frames merged, phone group in reading order', () => {
	const s = signsOf(read('signs-link-click.ass'));
	expect(s.some(([, , t]) => t === '')).toBe(false);
	// one entry for the motion-tracked sign; 'Mom' directly before her messages, all with one start
	// 'FEMALE BODY FOUND IN RIVER' present (a caption, not a song)
});
it('orders pieces of one sign by position, top to bottom then left to right', ...)   // Evangelion
it('keeps no karaoke but keeps the title and Next Time', ...)                         // Apothecary
it('gives no signs for a plain dialogue track or an SRT', ...)                        // [] for subtitle_cases 'plain SRT'
it('treats a track whose signs would be most of its lines as dialogue', ...)          // synthetic: 10 placed lines vs reference of 12 lines → []
it('drops a language over 2,000 signs or 200 KB', ...)                                // synthetic 2,001 distinct signs → []
it('merges the same text when it touches within 100 ms, not 101', ...)                // [0,1000,'A'],[1100,2000,'A'] → one; gap 101 → two
it('chooses the supplied translation, else the most signs, per language', () => {
	expect(chooseSigns([{ language: 'en', from: 'audio', signs: three }, { language: 'en', from: 'tr_subs', signs: one }]))
		.toEqual({ en: { from: 'tr_subs', signs: one } });
	expect(chooseSigns([{ language: 'eng', from: 'audio', signs: one }])).toEqual({ en: { from: 'audio', signs: one } });
	expect(chooseSigns([{ language: 'und', from: 'audio', signs: one }, { language: 'fr', from: 'audio', signs: [] }])).toEqual({});
});
```

- [ ] **Step 4: Run them; expect failures** (`cd web && npx vitest run src/lib/subs/signs.spec.ts`; `uv run --no-project --with pysubs2 python -m unittest tests.test_sign_styles`).

- [ ] **Step 5: Implement.**
  - `analyse.ts`: port `text.on_screen` (with `_core`) as a local helper and make `songStyles` return `{ songs, captions }` exactly as `ingest.song_styles` splits them (captions = twinned, not named, with more than half their non-empty rows on screen). `signStyles` keeps treating `songs ∪ captions` as signs, so `analyseSubtitles` output is unchanged (its spec must still pass). Export `readAss`-level access the extractor needs (e.g. a `readAssEvents(text)` returning lines with style, layer fields, margins, and the styles' alignment and margins; SSA's `V4 Styles` alignment numbering converted to `\an` numbering).
  - `signs.ts` `signsOf`: the spec's steps 1–7, "Reducing them". `otherStarts` are `reference`'s starts. Reading-order key per event: `\pos(x,y)` or `\move(x,y,...)` start point; else from `\an` (in the text, else the style's alignment) and margins against PlayResX/PlayResY: top row before middle before bottom, then left before centre before right. Guard reference: `reference` when given and non-empty, else the track's own `analyseSubtitles(text).times`; "dialogue time" is the union of the reference's intervals; the signs' time is the union of their intervals.
  - `chooseSigns`: `normalizeLanguage` from wherever the player gets it, then keep only `^[a-z]{2,3}$`; empty sets ignored; per language a `tr_subs` candidate wins, else the most signs, first on ties.
  - `ingest.sign_only_styles`: one line, with a docstring pointing at `signs.ts`.

- [ ] **Step 6: Run both test files and `analyse.spec.ts`; expect PASS.** Then `cd web && npm run check`.

- [ ] **Step 7: Commit** (`web/src/lib/subs/`, `learnsubs/ingest.py`, `tests/sign_style_cases.json`, `tests/test_sign_styles.py`).

---

### Task 2: Pipeline pieces: signs input, layer field, time maps

**Files:**
- Create: `learnsubs/signs.py`; Create: `tests/test_signs.py`
- Modify: `learnsubs/layers.py`, `learnsubs/timings.py` (`validate_v3`), `learnsubs/ingest.py` (`coarse_sync`, `sync_translation` return maps)
- Modify: `tests/test_layers.py`, `tests/test_timings.py`, `tests/test_pipeline.py` (`MovedSubtitlesTest` area)

**Interfaces:**
- Produces (`learnsubs/signs.py`):
  - `MAX_SIGNS_BYTES = 2 << 20`
  - `FROMS = ("audio", "src_subs", "tr_subs")`
  - `def read_signs(path: Path) -> dict[str, tuple[str, list[list]]]`: `{lang: (origin, cues)}`; raises `ValueError` on anything malformed (not an object; a key not `[a-z]{2,3}`; `from` not in `FROMS`; a cue not `[finite, finite >= start, non-empty str]`)
  - `def placed(cues: list[list], time_map) -> tuple[list[list], int]`: each cue through `time_map.apply(start, end)` (`None` map: unchanged); dropped cues counted; result sorted by start
- Produces (`learnsubs/layers.py`): `def with_signs(layer: dict, signs: dict[str, list[list]]) -> dict`: validates (keys `[a-z]{2,3}`, cues as above, sorted by start) and returns `{**layer, "signs": {k: v for k, v in signs.items() if v}}`, or `layer` unchanged when nothing is left.
- Produces (`learnsubs/ingest.py`): `coarse_sync(d, sides) -> dict[str, sync.TimeMap]` (the sides that moved); `sync_translation(tr_srt, src_srt) -> sync.TimeMap | None`.
- `timings.validate_v3` accepts an optional top-level `signs` with the same rules (parity with `validateV3`, Task 5).

- [ ] **Step 1: Write failing tests.** `tests/test_signs.py`: `read_signs` round-trips a good file and raises on each malformed case above; `placed` with `sync.TimeMap([sync.Segment(-INF, INF, 1.0, 2_000)], set(), 0, 0)` moves `[3000, 4000, "A"]` to `[1000, 2000, "A"]`, drops `[0, 1000, "B"]` (its middle before 0) and clamps `[1000, 5000, "C"]` to `[0, 3000, "C"]` (follow `MovedSubtitlesTest`'s TimeMap construction at `tests/test_pipeline.py:1215`). `tests/test_layers.py`: `with_signs` adds the field, drops empty languages, returns the layer unchanged for `{}`, and raises `ValueError` for `{"EN": ...}`, an unsorted list, and an empty text. `tests/test_timings.py`: `validate_v3` accepts `signs` and refuses a bad one. A `MovedSubtitlesTest` case: `sync_translation` returns the map it applied, and `None` under `ENOUGH_LINES`.
- [ ] **Step 2: Run** (`uv run --no-project --with pysubs2 --with cryptography --with httpx --with numpy --with modal python -m unittest tests.test_signs tests.test_layers tests.test_timings tests.test_pipeline.MovedSubtitlesTest`); expect failures.
- [ ] **Step 3: Implement** the interfaces above. `coarse_sync` keeps its side effects and also collects `moved["map"]` per side; existing callers ignore the return.
- [ ] **Step 4: Run again; expect PASS.**
- [ ] **Step 5: Commit.**

---

### Task 3: Pipeline: store signs on the layers

**Files:**
- Modify: `learnsubs/job.py` (`make_source`, `publish_source`, `add_translations`), `learnsubs/serve.py` (job body docstring: `signs?`)
- Modify: `tests/test_pipeline.py` (`PipelineTranslationsTest`)

**Interfaces:**
- Consumes: Task 2's `read_signs`, `placed`, `with_signs`, `MAX_SIGNS_BYTES`, the returned maps.
- Produces: stored layers with `signs` as the spec's Storage section says. `publish_source(..., signs: dict | None = None)`.

- [ ] **Step 1: Write failing tests** in `PipelineTranslationsTest` (extend `produce` so `signs=` puts a JSON body under `inputs["signs"]` in its fetch map):
  - `test_signs_from_the_file_and_source_go_on_the_source_layer`: `{"ja": {"from": "src_subs", ...}, "fr": {"from": "audio", ...}}` → `uploaded["source"]["signs"]` has both; with an `activity` that makes `coarse_sync` move the source, the `src_subs` set moves with it and the `audio` set doesn't.
  - `test_supplied_translation_signs_go_on_its_layer`: `{"en": {"from": "tr_subs", ...}}` → on the subtitles translation layer, through the `sync_translation` map; not on the source or gloss layer.
  - `test_unreadable_signs_leave_the_job_whole`: `signs="not json"` → job completes, layers have no `signs`, one `warn` log naming signs.
  - `test_an_addition_takes_only_its_own_subtitles_signs` (kind `"subtitles"`): `tr_subs` set stored on the new layer; an `audio` set refused with a warn.
  - `test_a_resumed_job_keeps_the_translation_signs`: follow how existing tests drive `resume()`; the subtitles layer still gets its signs.
  - `test_no_signs_input_changes_nothing`: layers equal to today's (no `signs` key).
- [ ] **Step 2: Run them; expect failures.**
- [ ] **Step 3: Implement.**
  - A helper `job_signs(job, rep, d) -> dict[str, tuple[str, list]]`: fetches `inputs["signs"]` to `d / "signs.json"` (limit `MAX_SIGNS_BYTES`) when present and not already there, then `read_signs`; on any exception `rep.log(stage, f"signs left out: {error_text(e)}", "warn")` and `{}`.
  - `make_source`: after `coarse_sync`, place `audio` sets unchanged and `src_subs` sets through the `"src"` map (none: unchanged); pass to `publish_source`, which wraps `source_layer(...)` in `with_signs`.
  - `add_translations`, subtitles branch: keep `sync_translation`'s map; in `write("subtitles")`, `with_signs(translation_layer(...), {lang: placed(cues, map)})` for `tr_subs` sets. For an addition (`kind` in the ADDED kinds) warn and skip any set whose `from` isn't `tr_subs`.
  - Wrap each placement in try/except with the same warn; `trace.note("signs", language=..., origin=..., received=n, stored=k, dropped=d)` per set.
- [ ] **Step 4: Run `PipelineTranslationsTest` and the Task 2 tests; expect PASS.** Then the full offline suite: `./deploy --test` (say how long it takes before running if over ~2 min).
- [ ] **Step 5: Commit.**

---

### Task 4: Convex: the `signs` input role

**Files:**
- Modify: `web/convex/jobs.ts` (`ROLES` :32, `UPLOAD_BYTES` :51, `uploadUrl` :284, `start` :330), `web/convex/schema.ts:218` (comment), `web/src/routes/get/+page.svelte:459` (role cast), `README.md:50` (roles list)
- Test: `web/convex/jobs.spec.ts`, `web/convex/jobs-lifecycle.spec.ts`

- [ ] **Step 1: Failing tests.** In `jobs.spec.ts`: a source job uploads `signs` and the dispatch body's `inputs` includes `signs` (next to the assertion at :227); an addition may upload `signs` and `tr_subs` but still not `audio` (beside :592-620); the extract stage after `start` counts files without `signs` (`done: 2, total: 2` for audio + src_subs + signs). In `jobs-lifecycle.spec.ts` (beside :537): `signs` over `2 * 2 ** 20` bytes → `make.fileTooLarge`.
- [ ] **Step 2: Run** `cd web && npx vitest run convex/jobs.spec.ts convex/jobs-lifecycle.spec.ts`; expect failures.
- [ ] **Step 3: Implement.** `ROLES` gains `'signs'`; `UPLOAD_BYTES.signs = 2 * 2 ** 20`; the addition check allows `tr_subs` or `signs`; `start`'s `n` counts inputs other than `signs`. No schema change (`role` is a string).
- [ ] **Step 4: Run again; expect PASS.**
- [ ] **Step 5: Commit.**

---

### Task 5: Web format: `Timings.signs` through to the render learnsub

**Files:**
- Modify: `web/src/lib/learnsub/v3.ts` (`Timings`, `validateV3`), `web/src/lib/learnsub/layers.ts` (types, `splitTimings`, `assembleTimings`), `web/src/lib/render/rebuild.ts`, `web/src/lib/render/learnsub.ts` (`Learnsub`, `parseLearnsub`)
- Test: `web/src/lib/learnsub/versions.spec.ts`, `web/src/lib/learnsub/layers.spec.ts`, `web/src/lib/render/learnsub.spec.ts`, `web/src/lib/cowatch/meta.spec.ts`

**Interfaces:**
- Produces: `Timings.signs?: Record<string, Cue[]>`; `SourceLayer.signs?` and `TranslationLayer.signs?` of the same type; `Learnsub.signs?: Record<string, Cue[]>` (render).

- [ ] **Step 1: Failing tests.**
  - `versions.spec.ts`: valid `signs` passes; `{ EN: [...] }`, a reversed cue, a non-string text, an unsorted list each fail (same rules as `with_signs`).
  - `layers.spec.ts`: `assembleTimings` takes the source layer's `en` over a translation's `en`, takes a translation's `fr` when the source has none, and gives no `signs` key when no layer has any; `roundTrips` with `signs` (split puts them on the source layer). Existing fixtures without signs assemble unchanged.
  - `learnsub.spec.ts`: `rebuild` carries `signs`; `parseLearnsub` keeps valid `signs` and drops an invalid `signs` field without throwing.
  - `meta.spec.ts`: a peer's meta with `learnsub.signs` keeps them.
- [ ] **Step 2: Run** (`npx vitest run src/lib/learnsub src/lib/render/learnsub.spec.ts src/lib/cowatch/meta.spec.ts`); expect failures.
- [ ] **Step 3: Implement.** One validator for a signs map shared by `validateV3` and `parseLearnsub` (in `v3.ts`, exported). `splitTimings`' `known` lists gain `'signs'` at the top level.
- [ ] **Step 4: Run again; expect PASS.** Also `tests/test_layers.py`'s `SharedFixtureTest` if any fixture changed.
- [ ] **Step 5: Commit.**

---

### Task 6: Showing signs in the player

**Files:**
- Create: `web/src/lib/render/signs.ts` (groups, lookup), `web/src/lib/render/signs.spec.ts`, `web/src/lib/render/Signs.svelte`
- Modify: `web/src/lib/render/Player.svelte` (place `<Signs>` inside `.viewport` after `.picture`), `web/src/lib/render/Subtitles.svelte` (bindable `reach`)

**Interfaces:**
- Produces (`signs.ts`):
  - `export interface SignGroup { start: number; end: number; texts: string[] }` (ms; texts in stored order)
  - `export const HOLD_MS = 1500`
  - `export function signGroups(signs: readonly Cue[]): SignGroup[]`: consecutive signs whose raw times overlap (`start < running end`) form a group; then each group's end becomes `min(max(end, start + HOLD_MS), next group's start)`
  - `export function groupAt(groups: readonly SignGroup[], ms: number): SignGroup | null`: binary search, `start <= ms < end`
- Produces (`Signs.svelte`): props `{ signs: Cue[]; time: number /* s, as Player's time */; top?: number /* px from the picture's top the card must start below */ }`.
- Produces (`Subtitles.svelte`): `reach = $bindable(0)`: for `position="top"`, the px from the layer's top to the bottom of its lowest shown block (0 when none), re-measured when the shown blocks or the layer's size change.

- [ ] **Step 1: Failing tests** (`signs.spec.ts`): two overlapping signs make one group; a 300 ms sign is held to 1,500 ms; a held sign's group ends where the next group starts; `groupAt` finds the right group after seeking backwards and forwards, `null` in gaps and before the first.
- [ ] **Step 2: Run; expect failures. Step 3: implement `signs.ts`; run; expect PASS.**
- [ ] **Step 4: Build `Signs.svelte`.** It sits in `.viewport` (a size container) and computes the picture's box from `var(--ar)`: picture height `min(100cqh, 100cqw / var(--ar))`, bar height `(100cqh - picture height) / 2`, sign unit `picture height / 720`. Bar: absolute at the viewport's top, the bar's height, texts side by side in columns with thin dividers. Card: absolute at the picture's top-left (+ `top` px), at most a third of the picture's width, one row per text with thin dividers, `max-height` to the picture's bottom, overflow hidden. Each text element `dir="auto"`. Fit: after a group changes and on the viewport's resize (`ResizeObserver`), render into the bar and measure; if the bar is under one line or the content overflows it, show the card instead for that group. Look, colours and sizes: match the "Chosen" tab of `/Users/jmz/git/learnsubs/work/sign-mockups/index.html` (warm text, a little smaller than dialogue, translucent dark card with an accent edge). `pointer-events: none`.
- [ ] **Step 5: Wire into `Player.svelte`.** `const signs = $derived(learnsub?.signs?.[trLang] ?? [])`; render `<Signs {signs} {time} top={dual ? topReach : 0} />` when not `plain` and signs are on (Task 7 adds the switch; until then always on); bind `reach` of the dual `<Subtitles position="top">` to `topReach`.
- [ ] **Step 6: Run** `npm run check` and `npx vitest run src/lib/render`. Expect PASS.
- [ ] **Step 7: Commit.**

---

### Task 7: The Signs chip, and the player e2e

**Files:**
- Modify: `web/src/lib/render/LineIcon.svelte` (name `'signs'`), `web/src/lib/picked.svelte.ts` (`signsOn`, `keepSigns`), `web/src/lib/render/Player.svelte` (chip), `web/src/lib/i18n/messages/en/watch.json`
- Test: `web/e2e/player.spec.ts`

**Interfaces:**
- Produces (`picked.svelte.ts`): `export const signsOn: { on: boolean } = $state(...)` read from `localStorage` key `'signs'` (absent or unreadable → `true`), and `export const keepSigns = () => ...` writing it, in `readings`' try/catch pattern.

- [ ] **Step 1: Failing e2e** in `player.spec.ts`, with a `Timings` literal whose `signs.en` holds a two-sign group, a twelve-sign group with long texts, and a one-sign group, and an `en` subtitles translation:
  - `signs show in the bar when the film leaves one`: Tight off, 16:9 film in a taller window → the group is inside the bar's element, side by side; screenshot `signs-bar.png`.
  - `a group that doesn't fit the bar shows in the card`: seek to the twelve-sign group → card shown, its bottom not below the picture's; screenshot `signs-card-tall.png`.
  - `with Tight on, signs show in the card, and move there when the bar goes`: start Tight off with a group up, turn Tight on → same group now in the card without seeking; screenshot `signs-card.png`.
  - `in dual mode the card is below the top translation`: card's top ≥ the top subtitles block's bottom; screenshot `signs-dual.png`.
  - `the Signs chip hides them, is remembered, and is absent without signs`: uncheck → none shown; reload → still off; a learnsub with signs only in `fr` and an `en` translation → no chip.
  Screenshots to `testInfo.outputPath(...)`.
- [ ] **Step 2: Run** `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/player.spec.ts -g signs` against a dev server; expect failures.
- [ ] **Step 3: Implement.** `LineIcon` `'signs'` (icon E): outline `<rect x="0.75" y="0.75" width="16.5" height="14.5" rx="2" fill="none" stroke-width="1.5">` stroked at the dim 30% colour, and two lit bars `<rect class="lit" x="3" y="3" width="7.5" height="2" rx="1">`, `<rect class="lit" x="3" y="6.2" width="5" height="2" rx="1">`. The chip, after the reading chips, shown only when `signs.length`: `<LineChip><label><input type="checkbox" bind:checked={signsOn.on} onchange={keepSigns} /><LineIcon name="signs" />{t('watch.player.signs')}</label></LineChip>`, with the translator-context comment from Global Constraints beside it. Add `"watch.player.signs": "Signs"` to `en/watch.json`. `<Signs>` renders only when `signsOn.on`.
- [ ] **Step 4: Run the e2e again; expect PASS. Look at every screenshot** against the mockups; fix what doesn't match. Run `npx vitest run src/lib/i18n` (catalogue spec) and `node --import tsx scripts/check-catalogue.ts en`.
- [ ] **Step 5: Commit.**

---

### Task 8: The browser uploads signs when a learnsub or subtitles are made

**Files:**
- Modify: `web/src/routes/get/+page.svelte` (`make()`, :340-466), `web/src/routes/watch/+page.svelte` (`addSubtitles()`, :331)
- Test: `web/e2e/library-creation.spec.ts` (:258 area), `web/e2e/subtitle-offsets.spec.ts` (:607 area)

**Interfaces:**
- Consumes: Task 1's `signsOf`, `chooseSigns`, `SIGNS_BYTES`; Task 4's role.

- [ ] **Step 1: Failing e2e.** `library-creation.spec.ts`: with fake tracks (`window.subtitleTexts`) of a source ASS, an `eng` translation ASS with a sign style, and a `fre` ASS with signs, the recorded `jobs:uploadUrl` calls include `role: 'signs'`, and the uploaded body (capture it the way the spec captures uploads) parses to `{ en: { from: 'tr_subs', ... }, fr: { from: 'audio', ... } }`; with only plain SRT tracks there is no `signs` upload. `subtitle-offsets.spec.ts`: adding an ASS track with signs uploads `signs` as `{ <language>: { from: 'tr_subs', ... } }`.
- [ ] **Step 2: Run them; expect failures.**
- [ ] **Step 3: Implement.**
  - `/get` `make()`: candidates from every text track text in hand (`tracksRead.texts`, else the ones `make()` read) and any user file: `from` is `src_subs` for the chosen source, `tr_subs` for the chosen translation, else `audio`; `language` is `lang` for the source, `trLanguage` for the translation, else `trackLanguage(t)` (skip when it gives nothing). `reference` = `analyseSubtitles(subs.src.text).times` when there are source subtitles. `chooseSigns`; when non-empty and its JSON is at most `SIGNS_BYTES`, append `['signs', new Blob([json], { type: 'application/json' })]` to `uploads`. A failure here is caught and skipped (no new text).
  - `/watch` `addSubtitles()`: `signsOf(option.text, sourceTimes)` where `sourceTimes` are the learnsub's source cues as `{ start, end }`; upload `{ [target]: { from: 'tr_subs', signs } }` as `signs` before `start` when non-empty.
- [ ] **Step 4: Run again; expect PASS.** `npm run check`.
- [ ] **Step 5: Commit.**

---

### Task 9: End to end on the dev backend

- [ ] **Step 1:** Tell the user the time this will take and ask before starting. Then, on the local Convex backend (memory "local-convex-backend") with the dev pipeline, make a learnsub from `/Volumes/aux/test_media/Link Click - S01E01 - Emma.mkv` with the English translation.
- [ ] **Step 2:** Watch it: signs shown with the English translation (phone group, newscast) in the bar with Tight off and the card with Tight on; no chip with the gloss alone in a language the file has no signs in; an older learnsub (made before this branch) unchanged. Screenshots to `/Users/jmz/git/learnsubs/work/film-signs/`; send them to the user.
- [ ] **Step 3:** Report results with numbers (signs stored per language, from which tracks), and that the branch is ready to commit and push (web and pipeline deploy together).
