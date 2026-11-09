# Source-first jobs implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A job stores its source first and then makes each translation from the stored source, with the per-line shift kept in a format 5 source layer.

**Architecture:** `learnsubs/job.py` runs two steps: `make_source` writes, uploads and reports the source layer; `add_translations` rebuilds the timed source from that layer and makes each translation, which is what an added translation already does. Convex publishes each layer as its event arrives, and a job's kind is explicit. One release rewrites the archive to format 5.

**Tech stack:** Python 3.12 (unittest, pysubs2, numpy), Modal, Convex (convex-test, vitest), SvelteKit, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-10-source-first-jobs-design.md`. Read it first.

## Global constraints

- Never push, and never run `./deploy web|pipeline|all`. Commit on the working branch only. The user pushes.
- Hard cutover: when the last task is done nothing reads or writes format 4, and there are no compatibility flags.
- No new translatable message. If one seems needed, stop and show the user the exact English.
- `serve.py`, `ingest.py`, `report.py` and `ctc/models.py` import only the standard library and `modal` at module level: `modal deploy` loads `serve.py` without the pipeline's packages (`test_serve_can_be_loaded_without_the_pipelines_packages`).
- Admin functions are internal-only (`internalQuery`, `internalMutation`, `internalAction`).
- Pre-economic: no ledgers, audit rows or settlement states. `settle`'s rule doesn't change.
- Values: format version `5`; upload roles `source`, `subtitles`, `gloss`; job kinds `entry`, `source`, `gloss`, `subtitles`; `MIN_SOURCE_OVERLAP = 0.5` and `sync.MIN_SHIFT_S = 2.5` unchanged.
- The path lists in `.github/workflows/deploy.yml` and in `deploy`'s `sources()` must stay equal.
- Run the narrowest check. Ask before anything over about 2 minutes. Don't run `cowatch.spec` or `peer-relay.spec`.
- Scratch files go in `/Users/jmz/git/learnsubs/work/source-first/`.
- Python tests, one module: `uv run --no-project --python 3.12 --with pysubs2 --with cryptography --with httpx --with numpy --with modal python -m unittest tests.<module> -v`. All of them, as CI does: `./deploy --test`.
- Web tests in a worktree: `PUBLIC_CONVEX_URL=http://127.0.0.1:3210 npx vitest run <file>` in `web/`; then `npm run check`.

## Review focus

1. A viewer opens the entry while its job is still making the gloss and presses "Add a gloss": refused with the existing `make.glossInProgress`. (Task 9)
2. Modal reruns a preempted job after its source was published: no second source; only the missing translations are made. (Tasks 7, 10)
3. One of a job's two translations fails before or during scoring, either one: the other is still published, the job is done and charged, and the page never says "Nothing was charged". (Tasks 5, 9, 12)
4. A source-only entry is opened on `/watch`, on a job page, in listings and as a cowatch film: nothing throws. (Task 12)
5. The cutover is interrupted and run again: layers already format 5 are left, the rest finished, and no format 4 object is deleted before every entry opens. (Task 14)

## What changes against today's output

Task 2 records what a job makes today; Task 5 holds the new path to it. These differences are intended, and the tests name each:

- Layers say version 5; a source has `shifts`, sometimes `core`; a translation has no `provenance`.
- Source words are stored in line order, all of them.
- Where the chooser keeps supplied subtitles "as is" (Task 6).
- A new job's supplied subtitles covering under half the source's dialogue are skipped.
- A new job's supplied subtitles are cleaned with the rebuilt source's line starts as `other`, not the raw source file's. They differ only when the source was coarse-moved.
- A transcript's line is no longer widened to words outside it.

---

### Task 1: Move the subtitle heuristics and the reporter out of `serve.py`

**Files:**
- Create: `learnsubs/ingest.py`, `learnsubs/report.py`
- Modify: `learnsubs/serve.py`

**Interfaces:**
- Produces: `report.py`: `Refused`, `error_text`, `retrying`, `Reporter`, `LogLines`, `ATTEMPTS`, `URL`. `ingest.py`: `as_srt`, `ruby_styles`, `line_height`, `song_styles`, `song_windows`, `sign_styles`, `join_fragments`, `coarse_sync`, `moved_note`, `moved_windows`, `subtitle_overlap`, `MAX_STYLES`. Same signatures as today.

- [ ] **Step 1: Move the code, unchanged.** Cut each function, class and constant listed above from `serve.py` into its new module with its imports (third-party ones stay inside the functions). `ingest.py` imports `Refused` from `report.py`. `serve.py` imports every moved name back (`from .report import ...`, `from .ingest import ...`), so `serve.as_srt` and the rest still resolve and existing tests need no edit.
- [ ] **Step 2: Verify.** Run `./deploy --test`. Expected: the same count of tests as before, all passing. `git diff --stat` shows only the three files.
- [ ] **Step 3: Commit** `Subtitle reading and the reporter move out of serve.py, unchanged`.

### Task 2: Format 5 in the pipeline, and what a job makes today on record

**Files:**
- Modify: `learnsubs/layers.py`, `learnsubs/addition.py`, `learnsubs/serve.py` (`FORMAT_VERSION = 5`), `tests/test_layers.py`, `tests/test_addition.py`, `tests/test_pipeline.py`
- Create: `tests/fixtures/units-before-source-first.json`

**Interfaces:**
- Produces:
  - `layers.VERSION = 5`
  - `layers.source_layer(d: Path, lang, aligned: dict) -> dict`: from `d/src.srt` and the aligned source (the value of `src_aligned.json`). `{"format": "learnsub-source", "version": 5, "lang", "cues", "shifts", "texts", "words"}`. `shifts[i] = round(aligned["cues"][i]["offset"], 3)`. A word is `{"cue", "runs", "start", "end"}`, plus `"read": [kana, romaji]` when either is set, plus `"core"` when `(_core(s) or s.strip()) != word["core"]` for `s = timings.rebuild(text, runs)`. Raises `ValueError` when the file's lines and the aligned lines differ in count or text.
  - `layers.translation_layer(source: dict, exported: dict) -> dict`: as today, `"version": 5`, no `"provenance"`.
  - `addition.rebuild_source(source: dict, lang, d: Path) -> None`: refuses any `version` but 5; each rebuilt line is `{"start": own_start + shift, "end": own_end + shift, "offset": shift, "text", "words"}` in seconds rounded to 3 places, not widened; a word's core is its stored `core`, else derived as today.
  - `layers.split` is removed.

- [ ] **Step 1: Record today's units before changing anything.** In `tests/test_pipeline.py` give `produce` an `offsets=None` parameter: the fake `align` then writes each line with `offset` from it and `start`/`end` moved by it. Add `resolved(uploaded) -> dict`: for each translation layer, by `kind`, its units as `{"start", "end", "src": [[cue, runs, start, end, read]], "tr", "influence"}` with source words looked up in the source layer. Add `test_a_job_makes_the_units_it_made_before_source_first`: three source lines and three English lines one second apart, `offsets=[0.2, 0.2, -0.3]`, `english=True`; asserts `resolved(uploaded)` equals the fixture. Write the fixture once from the current code (`GOLDEN=write` in the environment), then run the test: PASS.
- [ ] **Step 2: Write the failing tests** in `tests/test_layers.py` (replacing `SplitTest`) and `tests/test_addition.py`:

```python
def test_a_source_layer_keeps_each_lines_shift_and_every_word_in_line_order(self):
    layer = source_layer(d, LANG, aligned(offsets=[0.2, -1.5]))
    self.assertEqual((layer["version"], layer["shifts"]), (5, [0.2, -1.5]))
    self.assertEqual([w["cue"] for w in layer["words"]], [0, 0, 1])

def test_a_core_is_stored_only_where_the_rebuild_would_get_it_wrong(self):
    # "５０％、" has the core "５０％": stripping punctuation would give "５０"
    self.assertEqual([w.get("core") for w in layer["words"]], [None, "５０％"])

def test_rebuilding_an_aligned_source_gives_back_what_alignment_wrote(self):
    # offsets [0.2, -1.5], with a word 0.4 s outside its line's span
    for key in ("start", "end", "offset", "text"):
        self.assertEqual([c[key] for c in rebuilt["cues"]], [c[key] for c in aligned["cues"]])
    # and each word's surface, core, start, end, kana, romaji

def test_a_translation_layer_has_no_provenance(self): ...
def test_a_format_4_source_is_refused(self):  # ValueError
```

- [ ] **Step 3: Run them.** Expected: FAIL (`source_layer` not defined).
- [ ] **Step 4: Implement** the three functions above. `serve.run` keeps working for now: where it called `split(timings)`, build the source with `source_layer(d, lang, result)` and each translation with `translation_layer(source, exported)`.
- [ ] **Step 5: Run** `tests.test_layers`, `tests.test_addition`, `tests.test_pipeline`. Expected: PASS, including Step 1's test. Update the existing tests that assert `version`, `provenance` or `test_only_format_4_is_made` to 5.
- [ ] **Step 6: Commit** `The pipeline writes format 5: a source keeps each line's shift`.

### Task 3: Format 5 in the browser

**Files:**
- Modify: `web/src/lib/learnsub/layers.ts`, `v3.ts`, `versions.ts` (`LAYERS_VERSION = 5`), `layers.spec.ts`, `web/src/lib/render/fixtures/layers-*.json`, `web/e2e/fake-entry.ts`, `web/convex/settings.ts`
- Create: `web/src/lib/learnsub/format5.ts`, `format5.spec.ts`

**Interfaces:**
- Produces:
  - `SourceLayer = { format: 'learnsub-source'; version: 5; lang; cues; shifts: number[]; texts; words: SourceWord[] }`, `SourceWord` gains `core?: string`. `TranslationLayer` loses `provenance`, `version: 5`. `Translation` loses `provenance`.
  - `splitTimings` (test tooling) writes `shifts` of 0 and version 5. `assembleTimings` ignores `shifts` and `core`.
  - `deriveShifts(source: { cues: Cue[]; words: SourceWord[] }): number[]`: per line, the median over its nine nearest lines that have timed words of (middle of the line's words, s) minus (middle of the line, s), rounded to 3 places; all 0 when no line has timed words.
  - `toFormat5Source(layer: unknown, kind: 'transcript' | 'subtitles'): SourceLayer` and `toFormat5Translation(layer: unknown): TranslationLayer`: a version 5 layer is returned as it is; a version 4 one is converted (`shifts`: 0 for a transcript, `deriveShifts` for subtitles; `provenance` dropped); anything else throws.
  - `pipelineFormatVersion(): number` returns `LAYERS_VERSION` when the variable says so, else 0.

- [ ] **Step 1: Failing tests** in `format5.spec.ts`:

```ts
it('gives a transcript shifts of 0', ...)                       // every shift 0
it('finds a shift the lines share', ...)                        // 12 lines, words 1.5 s after their lines: every shift 1.5
it('gives a line without timed words its neighbours’ shift', ...)
it('takes the median, so one odd line does not move the rest', ...) // one line 4 s off among 1.5 s: still 1.5
it('leaves a format 5 layer alone and refuses any other version', ...)
it('drops provenance from a translation', ...)
```

- [ ] **Step 2: Run.** `npx vitest run src/lib/learnsub/format5.spec.ts`: FAIL.
- [ ] **Step 3: Implement** the types, `format5.ts`, and the validator changes. Regenerate the shared `layers-*.json` fixtures at version 5 and point `tests/test_layers.py`'s shared-fixture tests at them (`translation_layer` and `rebuild_source` against the same files).
- [ ] **Step 4: Run** `npx vitest run src/lib/learnsub src/lib/render convex`, `npm run check`, and `tests.test_layers`. Expected: PASS.
- [ ] **Step 5: Commit** `The site reads format 5 layers`.

### Task 4: `job.py`, step 1: the source

**Files:**
- Create: `learnsubs/job.py`
- Modify: `learnsubs/serve.py`, `learnsubs/local_runner.py`, `tests/test_pipeline.py`

**Interfaces:**
- Consumes: Task 1's `ingest` and `report`; Task 2's `layers.source_layer`.
- Produces:
  - `job.make_source(job: dict, rep, d: Path, lang) -> dict`: fetches the inputs, reads the supplied subtitles, runs the checks, coarse sync, transcription or alignment, and `check_alignment`, as `serve.run` does today up to and including the align stage. Then it uploads the source layer under role `"source"` and sends, alone, `{"type": "source", "formatVersion": 5, "key", "kind": "transcript" | "subtitles", "engine", "cues", "words"}`. Returns the layer. Leaves `d/src.srt` in place.
  - The limits and checks move to `job.py` with it: `fetch`, `dialogue_chars`, `check_chars`, `check_coverage`, `check_alignment`, `question_limit`, `open_base`, `upload_layers`, `job_languages`, `check_format`, `job_caches`, the `MAX_*`, `FREE_*`, `QUESTIONS_PER_CHAR`, `MIN_QUESTIONS`, `MIN_SOURCE_OVERLAP` constants. `serve.py` keeps `ENGINES`, `source_engine`, `translation_engine`, `align_engine`, the image and the endpoint.
  - Supplied translation subtitles in step 1 are evidence only: read with `as_srt` for their song windows and line starts inside a `try`; any exception leaves no hint and is logged as a warning.

- [ ] **Step 1: Failing tests.** Point the harness's patches at `job` (`job.fetch`, `job.subprocess`, `job.tempfile`, `job.as_srt`). Add:

```python
def test_the_source_is_uploaded_and_reported_before_any_translation_is_made(self):
    uploaded, events = self.produce(english=True)
    types = [e["type"] for e in events]
    self.assertLess(types.index("source"), types.index("translation"))
    self.assertEqual(events[types.index("source")]["key"], "stored/source")

def test_translation_subtitles_that_cannot_be_read_do_not_stop_the_source(self):
    uploaded, events = self.produce(english=True, translation="not a subtitle file")
    self.assertIn("source", uploaded)
```

- [ ] **Step 2: Run.** FAIL (`job` has no `make_source`).
- [ ] **Step 3: Implement** `make_source`, and a temporary `job.run` that calls it and then today's translation code, so the suite stays green until Task 5.
- [ ] **Step 4: Run** `tests.test_pipeline`, `tests.test_addition`, `tests.test_typeset_subs`, `tests.test_sdh`, `tests.test_reporter`. PASS.
- [ ] **Step 5: Commit** `A job stores and reports its source before it makes a translation`.

### Task 5: `job.py`, step 2: translations from the stored source

**Files:**
- Modify: `learnsubs/job.py`, `learnsubs/serve.py` (`run_job` calls `job.report_job`; `run`, `run_addition`, `report_done`, `translations_done` go), `learnsubs/local_runner.py`, `tests/test_pipeline.py`, `tests/test_addition.py`

**Interfaces:**
- Consumes: `addition.rebuild_source`, `layers.translation_layer`, `gloss.gloss_srt`, `pair.pair_section`, `influence.run_section`, `timings.export`.
- Produces:
  - `job.add_translations(job: dict, rep, d: Path, lang, source: dict, wanted: list[str]) -> None`. `wanted` is in `["subtitles", "gloss"]` order. It rebuilds the source into `d/"translations"`, prepares each wanted translation in turn, scores them together with `asyncio.gather(..., return_exceptions=True)`, then for each in order uploads its layer under role `kind` and sends, alone, `{"type": "translation", "key", "kind", "language", "engine", "cues", "units"}`.
  - An exception in one translation (preparing or scoring) sends, alone, `{"type": "skipped", "kind": "subtitles" | "gloss", "language", "error": error_text(e)}` with `"code"` for a `Refused`, logs a warning, and goes on with the others. When none of the wanted translations was published, the last exception is raised, so the job fails with its error and code.
  - `job.run(job: dict, rep) -> None`, by `job["kind"]`: `entry` and `source` call `make_source` then `add_translations(..., ["subtitles", "gloss"] if tr_subs else ["gloss"])`; `gloss` and `subtitles` call `open_base` then `add_translations(..., [kind])`. It ends with `{"type": "done"}` sent alone, raising `RuntimeError` if that isn't delivered. A missing or unknown `kind` is a `ValueError`.
  - `job.report_job(job)`: as `serve.report_job` today.
  - The `generated` event keeps its sides `"src"` and `"gloss"`.

- [ ] **Step 1: Failing tests** (the harness now passes `kind`):

```python
# in tests/test_addition.py, with that module's job harness: an `entry` job, then a `gloss` job on its sealed source
def test_a_new_job_and_an_added_gloss_make_the_same_translation_from_the_same_source(self):
    self.assertEqual(added_layers["gloss"], new_job_layers["gloss"])

def test_subtitles_that_fail_are_skipped_and_the_gloss_is_still_made(self):
    uploaded, events = self.produce(english=True, translation=SRT.format("[door slams]"))  # no dialogue
    self.assertEqual([e["type"] for e in events if e["type"] in ("skipped", "translation", "done")],
                     ["skipped", "translation", "done"])
    self.assertEqual(next(e for e in events if e["type"] == "skipped")["code"], "noDialogue")

def test_subtitles_that_fail_while_scoring_are_skipped_too(self): ...   # influences raises for the subtitles' directory only
def test_a_gloss_that_fails_is_skipped_when_the_subtitles_were_made(self): ...  # events end skipped (gloss), translation (subtitles), done
def test_a_job_whose_only_translation_fails_fails_after_the_source_was_reported(self): ...  # english=False, the gloss raises: "source" in events, no "done", the error raised
def test_added_subtitles_that_fail_fail_their_job(self): ...
def test_translations_are_reported_subtitles_first(self): ...
def test_a_job_without_a_kind_is_refused(self): ...
```

`test_a_job_makes_the_units_it_made_before_source_first` (Task 2) must still pass with roles `subtitles` and `gloss` in place of `translation-0` and `translation-1`.

- [ ] **Step 2: Run.** FAIL.
- [ ] **Step 3: Implement.** Stage reports stay `gloss`, `pair`, `influence`, each covering all of the job's translations. `check_coverage` runs for supplied subtitles in every kind.
- [ ] **Step 4: Run** `./deploy --test`. PASS. Rewrite the tests of `run_addition` and of the old `done` (`test_done_names_each_layer...`, `test_uploads_the_learnsub_split_once...`) against the new events.
- [ ] **Step 5: Commit** `Every translation is made from the stored source, in one step for new jobs and additions`.

### Task 6: Supplied subtitles on the source's timeline, and the chooser

**Files:**
- Modify: `learnsubs/ingest.py`, `learnsubs/pair.py`, `learnsubs/job.py`, `tests/test_pipeline.py`, `tests/test_addition.py`
- Create: `tests/test_placement.py`

**Interfaces:**
- Produces:
  - `ingest.sync_translation(tr_srt: Path, src_srt: Path) -> None`: `sync.sync_srt(tr_srt, sync.srt_mask(src_srt, n, onsets=True), onsets=True)` with `n` frames covering the later of the two files' last line plus 5 s; prints `moved_note(moved, "source")` when it moved.
  - `pair.place(aligned_cues: list[dict], tr_cues: list[dict], moved: bool) -> list[dict]`: `tr_cues` (`start`, `end` in s, `text`) with each line moved by its nearest source line's `offset` (today's rule), or unchanged.
  - `pair.choose_placement(aligned_cues, tr_cues) -> tuple[bool, float, float]`: `(moved, z_moved, z_as_is)`, each z being `sync.coarse_offset(sync.onset_mask(source spans), sync.onset_mask(placed spans))[2]`. `moved` is `z_moved >= z_as_is`. `(True, 0.0, 0.0)` without scoring when every `offset` is 0.
  - `pair.pair_section(d, lang, aligned_name="src_aligned.json", tr=None, choose=False)`: with `choose`, it uses `choose_placement` and prints `placement: moved with the source (z 13.3, as is 4.9)` or `placement: left as it is (z 4.9, moved -0.3)`. A gloss is paired with `choose=False`.
  - In `add_translations`, supplied subtitles go: `as_srt(..., other=src.srt)`, `check_chars`, `sync_translation`, `check_coverage`, `pair_section(..., choose=True)`.

- [ ] **Step 1: Failing tests** in `tests/test_placement.py`, on 60 synthetic lines 4 s apart with uneven lengths:

```python
def test_subtitles_sharing_the_sources_timing_are_moved_with_it(self):     # source and translation both 1.5 s early, offsets +1.5
    self.assertTrue(choose_placement(aligned, tr)[0])
def test_subtitles_already_on_the_audio_are_left(self):                    # source 1.5 s early, translation on the audio
    self.assertFalse(choose_placement(aligned, tr)[0])
def test_a_drifting_source_with_subtitles_on_the_audio_leaves_them(self):  # offsets from +0.25 to -1.5
def test_no_shift_means_no_choice(self):                                   # (True, 0.0, 0.0)
def test_placed_lines_pair_with_their_own_source_lines(self):              # build_units on the chosen placement: line i with line i
```

and in `tests/test_addition.py`: `test_added_subtitles_35_s_late_are_moved_onto_their_source` (the lines of `test_a_late_translation_is_found_by_its_line_starts_against_the_sources`, through `add_translations`).

- [ ] **Step 2: Run.** FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `tests.test_placement`, `tests.test_addition`, `tests.test_pipeline`, `tests.test_sync`. PASS.
- [ ] **Step 5: Check on the real clip.** Copy `work/project-eval/chooser/run.py` to `work/source-first/chooser.py`, have it call `pair.choose_placement` and `pair.place`, and run it. Expected: the same nine rows as `work/project-eval/chooser/results.json`, with the picks unchanged.
- [ ] **Step 6: Commit** `Supplied subtitles are synced to their source wherever they are added, and placed by which way fits`.

### Task 7: A rerun resumes from its published source

**Files:**
- Modify: `learnsubs/report.py`, `learnsubs/job.py`, `tests/test_reporter.py`, `tests/test_pipeline.py`

**Interfaces:**
- Produces: `Reporter.published() -> dict`: POSTs `{"job_id"}` to the callback + `"/resume"` and returns its JSON, `{"source": <signed URL> | None, "translations": ["subtitles", ...]}`. `job.run`, for `entry` and `source`: when `source` is set, it fetches and opens that layer with the job's key and skips `make_source`; it makes only the wanted translations not in `translations`. A layer the key doesn't open is `Refused("keyMismatch", ...)`.

- [ ] **Step 1: Failing tests:** `test_a_rerun_makes_no_second_source` (the fake `rep.published` returns the first run's sealed source: no transcription, no alignment, no `source` event, one `translation`, `done`); `test_a_rerun_makes_only_the_translations_still_missing`; in `test_reporter.py`, `test_published_asks_the_resume_endpoint`.
- [ ] **Step 2: Run.** FAIL. **Step 3: Implement.** **Step 4: Run** both modules. PASS.
- [ ] **Step 5: Commit** `A rerun builds on the source its job already published`.

### Task 8: A job's kind is explicit

**Files:**
- Modify: `web/convex/schema.ts`, `jobs.ts`, `economy.ts`, `entries.ts`, `reports.ts`, `jobs.fixture.ts`, their specs, `web/src/routes/job/[id]/+page.svelte`, `web/src/routes/get/+page.svelte`

**Interfaces:**
- Produces: `jobKind = v.union(v.literal('entry'), v.literal('source'), v.literal('gloss'), v.literal('subtitles'))`; `jobs.kind: v.optional(jobKind)`, written by `create` (`entryId ? 'source' : 'entry'`) and `addTranslation` (its `kind` argument). `kindOf(job): 'entry' | 'source' | 'gloss' | 'subtitles'` in `economy.ts`, throwing on a job without one. `isAddition` and `addsSubtitles` read `kindOf`. `jobs.get` returns `kind` in place of `addition`, `addsSubtitles` and `inFamily`. `create` loses its `generateGloss` argument. `dispatch` sends `kind`. `generateGloss`, `baseEntry` and `baseKey` stay in the schema as optional, never written (Task 14 unsets them).

- [ ] **Step 1: Failing tests** in `jobs.spec.ts`: `a new job is an entry job`, `a job in a family is a source job`, `an added gloss and added subtitles say so`, `the pipeline is sent the job's kind`. **Step 2: Run.** FAIL.
- [ ] **Step 3: Implement,** replacing every inference from `sourceId`, `generateGloss`, `anchorOffsetSeconds` and `baseEntry` (`grep -n "isAddition\|addsSubtitles\|generateGloss\|baseEntry\|inFamily" convex src -r`).
- [ ] **Step 4: Run** `npx vitest run convex`, `npm run check`. PASS.
- [ ] **Step 5: Commit** `A job says what kind it is`.

### Task 9: Convex publishes each layer as it arrives

**Files:**
- Modify: `web/convex/jobs.ts`, `schema.ts`, `jobs.fixture.ts`, `jobs.spec.ts`, `jobs-lifecycle.spec.ts`, `economy.spec.ts`

**Interfaces:**
- Consumes: Task 5's events; Task 8's `kindOf`.
- Produces:
  - `event` is the union of `stage`, `log`, `spend`, `generated` (sides `'src' | 'gloss'`), `failed`, and:
    - `{ type: 'source', formatVersion: number, key, kind: 'transcript' | 'subtitles', engine, cues, words }`
    - `{ type: 'translation', key, kind: 'gloss' | 'subtitles', language, engine, cues, units }`
    - `{ type: 'skipped', kind: 'subtitles' | 'gloss', language, error, code?: string }`
    - `{ type: 'done' }`
  - `OUTPUT_KEYS` has roles `source`, `subtitles`, `gloss`: `learnsubs/jobs/<id>/<role>.lse`.
  - `source`: refused (job fails) for a wrong format version, a wrong key name, a kind that makes no source, or a job that already published one. Else `addEntry` or `addSource`, `entryId` patched on the job, and the job's protected key and media registration moved to the entry now.
  - `translation`: refused for a wrong key name, a kind or language the job didn't ask for, a missing source, or before the job's source. Else inserted as today, replacing the current one of its kind and language.
  - `skipped`: `jobs.skipped = { kind, error, code? }` (the last one, if both were).
  - `done`: the job is done when `entry`/`source` jobs have a source and at least one translation from this job, and `gloss`/`subtitles` jobs their translation. Else it fails with `The pipeline ended without <what is missing>.`
  - `finish`, either way: deletes every `OUTPUT_KEYS` object of the job that no `sources` or `translations` row points at, and nothing a row points at.
  - `refuseAddition` also throws `userError('make.glossInProgress')` while the job that made the source (`sources.jobId`) is queued or running.
  - `STAGES` order: `extract`, `transcribe`, `align`, `gloss`, `pair`, `influence`.
  - `jobs.get` returns `skippedCode?: string`, only for skipped subtitles.

- [ ] **Step 1: Failing tests:**

```ts
it('publishes the entry when the source arrives, before any translation', ...)
it('keeps the source when the job then fails, and charges nothing', ...)        // entry and source rows stay; source.lse not deleted
it('is done and charged with a source and a gloss though its subtitles were skipped', ...)
it('is done and charged with a source and its subtitles though its gloss was skipped', ...)
it('fails a job that says done without any translation', ...)
it('never publishes a second source for a job', ...)
it('refuses a translation in a language the job did not ask for', ...)
it('deletes an uploaded layer no row points at when the job ends', ...)
it('refuses a gloss added to a source whose job is still running', ...)          // make.glossInProgress
it('lists translations subtitles first', ...)
```

- [ ] **Step 2: Run.** FAIL. **Step 3: Implement.** **Step 4: Run** `npx vitest run convex`, `npm run check`. PASS.
- [ ] **Step 5: Commit** `Convex publishes a job's source and each translation as they arrive`.

### Task 10: The resume endpoint and stage times

**Files:**
- Modify: `web/convex/jobs.ts`, `http.ts`, `schema.ts`, `jobs.spec.ts`

**Interfaces:**
- Produces: `internal.jobs.published({ jobId }): { source: string | null; translations: ('subtitles' | 'gloss')[] }` (an internal query, signing as `entries.layerUrls` does: the signed GET URL of the source this job published, and the kinds of translation it published; `null` and `[]` for a job that isn't queued or running). `POST /pipeline/resume` `{job_id}` behind `fromPipeline`. `stage` gains `startedAt?: number` and `finishedAt?: number` (ms), set by `report` when a stage first becomes `active` and when it becomes `done`, and never changed after.

- [ ] **Step 1: Failing tests:** `tells a rerun what its job has published`, `tells a fresh job nothing is published`, `stamps a stage when it starts and when it is done, once`. **Step 2–4:** run, implement, run. PASS.
- [ ] **Step 5: Commit** `The pipeline can ask what a job has published; stages keep their times`.

### Task 11: The events are checked on both sides

**Files:**
- Create: `tests/test_events.py`, `tests/events.json`, `web/convex/events-contract.spec.ts`
- Modify: `.github/workflows/deploy.yml`, `deploy`

**Interfaces:**
- Produces: `tests/events.json`: `{"entry with subtitles": [...], "entry with skipped subtitles": [...], "added gloss": [...], "failed after the source": [...]}`, each the events a fake job reports (the harness of `tests/test_pipeline.py`), with costs and keys as the harness gives them.

- [ ] **Step 1:** `tests/test_events.py` builds the four lists and asserts they equal the file; `EVENTS=write` rewrites it. Write the file and run: PASS.
- [ ] **Step 2:** `events-contract.spec.ts` feeds each list through `internal.jobs.report` on a matching fixture job and expects no validation error and the end states `done`, `done` with `skipped`, `done`, `failed` with a source row.
- [ ] **Step 3:** Add `tests/events.json` to the `web` path filter in `deploy.yml` and to `sources()` in `deploy`.
- [ ] **Step 4: Run** `tests.test_events` and `npx vitest run convex/events-contract.spec.ts`. PASS.
- [ ] **Step 5: Commit** `The events the pipeline reports are a file both sides are tested against`.

### Task 12: The site with a source and no translation

**Files:**
- Modify: `web/src/lib/learnsub/v3.ts`, `web/src/lib/render/timings.ts`, `learnsub.ts`, `web/src/routes/watch/+page.svelte`, `web/src/routes/job/[id]/+page.svelte`, `web/src/lib/cowatch/next-film.ts`, `web/e2e/fake-entry.ts`, `web/src/lib/job-labels.ts`
- Create: `web/e2e/source-only.spec.ts`

**Interfaces:**
- Produces: `validateV3` accepts `translations: []`. `hasTranslation(t: Timings): boolean` in `versions.ts`; every caller of `rebuild` checks it first and treats a learnsub without one as no learnsub (the plain player). `skippedReason(code?: string): string | null` in `job-labels.ts`: the code when it is one of `subsCoverage`, `subsTooLong`, `noDialogue`, `freeLimit`, else `null`. `fakeEntry(..., { translations: false })` serves a source with none.

- [ ] **Step 1: Failing tests.** `job-labels.spec.ts`: `a skipped reason is shown only for a code that has its own words`. `source-only.spec.ts`: `/watch?entry=1` with a source-only fake entry plays the video, shows the text of `watch.gloss.missing` and the `watch.gloss.add` button, and logs no error; `/entry/1` and `/listings` render it with no error either. A unit test that `next-film.ts` gives a plain film for a learnsub without a translation.
- [ ] **Step 2: Run.** FAIL. **Step 3: Implement.** On the job page a done job with `skippedReason(j.skippedCode)` shows `t('job.fail.' + reason)` under its ready line.
- [ ] **Step 4: Run** `npx vitest run src`, `npm run check`, and `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/source-only.spec.ts e2e/job-page.spec.ts`. PASS. Screenshot the watch page and the job page into `work/source-first/`.
- [ ] **Step 5: Commit** `An entry with a source and no translation opens as its video, with the gloss on offer`.

### Task 13: Merge questions at once, and progress while scoring

**Files:**
- Modify: `learnsubs/influence.py`, `learnsubs/job.py`, `tests/test_influence.py` (create if there is none)

**Interfaces:**
- Produces: `merge_crossed` first gathers `crossed(a, b)` for every adjacent pair of the original units that passes its `bilingual`, `max_gap` and `max_len` tests, discarding the answers (they are in Jev's cache), then runs its loop unchanged. `run_section(..., progress=lambda done, total: None)`: `total` is the word pairs of the units to score, and `done` grows as each unit's scores come back. `add_translations` sums the translations' progress into `rep.stage("influence", done=, total=)`.

- [ ] **Step 1: Failing tests:** `test_merge_questions_are_asked_at_once` (a fake `Jev.ask` that records how many calls are in flight: more than one, and the merged units equal the sequential result on units where one merge happens); `test_scoring_reports_word_pairs_as_it_goes` (`done` never falls, ends equal to `total`).
- [ ] **Step 2–4:** run, implement, run. PASS.
- [ ] **Step 5: Commit** `Merge questions go out together and the influence stage shows its progress`.

### Task 14: The cutover

**Files:**
- Modify: `web/convex/upgrades.ts`, `upgrades.spec.ts`, `web/src/lib/learnsub/release.ts`, `release.spec.ts`, `web/scripts/deploy-release.ts`
- Create: `web/scripts/library-format5.ts`

**Interfaces:**
- Consumes: Task 3's `toFormat5Source`, `toFormat5Translation`.
- Produces:
  - `internal.upgrades.format5Entries({ cursor? })`: a page of entry ids. `internal.upgrades.format5Layers({ entryId })` (action): the entry's key, and for every `sources` and `translations` row (current or not) `{ table, id, kind, object, get, put, next }`, where `next` is `object` with `.lse` replaced by `.5.lse`, `get` and `put` signed URLs. Rows whose `object` already ends `.5.lse` are left out.
  - `internal.upgrades.format5Repoint({ rows: { table, id, object }[] })`.
  - `internal.upgrades.format5Cleanup({ cursor? })` (action): for each row whose `object` ends `.5.lse`, deletes the name without `.5`.
  - `internal.upgrades.labelJobs({ cursor? })`: sets `kind` on jobs without one (`sourceId` or `baseEntry` set: `subtitles` if `generateGloss === false`, else `gloss`; `anchorOffsetSeconds` set: `source`; else `entry`) and unsets `generateGloss`, `baseEntry`, `baseKey`.
  - `ReleaseSteps.migrate()`, run after `functions` and before `preflight`. `library-format5.ts` is that step: for each entry, fetch, unseal, convert, seal with the same key, PUT, repoint; then `labelJobs`. `cleanup` also runs `format5Cleanup`.

- [ ] **Step 1: Failing tests:** `release.spec.ts`: `migrates after the functions and before any entry is opened`. `upgrades.spec.ts`: `leaves out layers already rewritten`, `deletes a format 4 object only for a row that points at its format 5 one`, `labels each old job's kind` (a table of the four cases). A script-level test with a fake store: `a second run after an interruption finishes the rest and rewrites nothing twice`.
- [ ] **Step 2–4:** run, implement, run `npx vitest run convex/upgrades.spec.ts src/lib/learnsub/release.spec.ts scripts`, `npm run check`. PASS.
- [ ] **Step 5: Rehearse on the local backend.** `web/scripts/convex-local up`; seed a format 4 entry from the layer fixtures as they were before Task 3 (`git show <the commit before Task 3>:web/src/lib/render/fixtures/layers-mixed.json`), sealed with a test key and with its `entryKeys` row; run `library-format5.ts` against it; open `/watch?entry=1`. Expected: it opens, and the source's `shifts` are non-zero for a subtitles source.
- [ ] **Step 6: Commit** `The release rewrites the archive to format 5`.

### Task 15: Documents, one real job, and the release notes for the user

**Files:**
- Modify: `DESIGN.md`, `README.md`, `web/README.md`, `docs/source-selection.md`, `learnsubs/align.py` and `learnsubs/timings.py` (their stale docstrings)

- [ ] **Step 1: Documents.** `DESIGN.md`: "One current format" says format 5 and the shift; "Making an entry" and "Languages" describe source first, skipped subtitles and the source-only entry; the "Not built yet" item about source-first jobs goes. `web/README.md`: the events and roles. `docs/source-selection.md`: where supplied subtitles are placed.
- [ ] **Step 2: One real job on the local backend** (`web/scripts/local-generation`, a clip of two minutes or less with spoken-language and translation subtitles). Expected: the entry appears when the source is stored; both translations follow; the log has a `placement:` line; `/watch` plays it. Note the spend: a few cents.
- [ ] **Step 3: A transcribed job the same way** (no spoken-language subtitles), to count how many transcript lines have a word outside them now that lines aren't widened. Report the count.
- [ ] **Step 4: Run everything:** `./deploy --test`; in `web/`, `npm test` and `npm run check`.
- [ ] **Step 5: Commit** `Source-first jobs are described where the design and the site's notes say how jobs work`.
- [ ] **Step 6: Tell the user the release steps.** Nothing here is run by the implementer:
  1. `npm run library:release -- --begin-release <name>` then `-- --wait-idle`.
  2. Push. CI deploys functions, rewrites the archive, opens every entry, deletes the format 4 objects, then deploys the pipeline and the site.
  3. `npx convex env set PIPELINE_FORMAT_VERSION 5 --prod`.
  4. `npm run library:release -- --end-release <name>`.
