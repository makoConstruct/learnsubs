# Qwen3-ForcedAligner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Time supplied subtitles in `zh ru en es ko pt ja fr de` with Qwen3-ForcedAligner-0.6B (Apache-2.0), keeping MMS for the other languages and as an override.

**Architecture:** A torch-free module `learnsubs/qwen_align.py` holds the routing, windowing, unit-to-word mapping, the driver (`QwenAligner`) and the Modal app. `align.py` gets a factory and a branch in `align_section`; `serve.py`, `source_timing.py` and `__main__.py` use the factory. `src_aligned.json` keeps its shape.

**Tech Stack:** Python 3.12, Modal (L4, bf16), `qwen-asr==0.0.6` (pins `transformers==4.57.6`, so it lives only in the Qwen image), unittest.

**Spec:** `docs/superpowers/specs/2026-11-07-qwen-aligner-design.md`

## Global Constraints

- Languages routed to Qwen: zh Chinese, ru Russian, en English, es Spanish, ko Korean, pt Portuguese, ja Japanese, fr French, de German. All other spoken languages stay on MMS.
- Modal app `learnsubs-qwen-aligner`; GPU `L4`; dtype `bfloat16`; model `Qwen/Qwen3-ForcedAligner-0.6B`; at most 5 minutes of speech per call.
- Windows: `margin_s=4.0`, `max_s=240.0`. Window text is the cues' cleaned text joined by one space.
- `LEARNSUBS_ALIGNER=mms` and `--mms` force MMS for every language. `--local` with a Qwen language uses MMS and says so.
- A Qwen job never imports `learnsubs.mms` or downloads MMS weights.
- Output: word `score` is `None`; cue `offset` = aligned start − subtitle start (unsmoothed); no `emissions_*.pt` is written; no separation retry on the Qwen path.
- Qwen image pins are `==` pins listed in `qwen_align.PACKAGES`, outside `uv.lock`; torch-free modules import only `modal`, `numpy` and the standard library at top level (`soundfile`, `torch`, `qwen_asr` only inside functions), because `./deploy --test` and `modal deploy -m` do not install them.
- Pre-economic rules (CLAUDE.md): no compatibility shims. Never push or deploy; the user does.
- Narrow test command (project venv; worktree code via `PYTHONPATH`): `PYTHONPATH=. /Users/jmz/git/learnsubs/.venv/bin/python -m unittest tests.test_qwen_align -v`. The final gate is `./deploy --test`, which has no torch or soundfile.

## Review Focus

- A cue whose text cleans to nothing, or that Qwen drops entirely: keeps the subtitle's times, offset 0, no crash (Task 3).
- A cue starting after the audio ends, or audio shorter than the subtitles: no empty window is sent (Task 1).
- One cue longer than the window cap, and cues that overlap or share a start: still one window each, no cue lost or in two windows (Task 1).
- Units that split, merge, drop or add punctuation compared with our words, and repeated words: no cross-cue matching (Task 3).
- One window failing inside a batch loses only that window; every window failing raises (Task 3).
- `--local` or `LEARNSUBS_ALIGNER=mms` with a Qwen language, and a Qwen job never touching `mms` (Task 4).

---

### Task 1: Routing and windows

**Files:**
- Create: `learnsubs/qwen_align.py` (top part only; Modal parts come in Task 3)
- Create: `tests/test_qwen_align.py`

**Interfaces:**
- Produces: `qwen_align.QWEN_LANGUAGES: dict[str, str]` (code → Qwen name); `qwen_align.MODEL_ID`, `APP_NAME`, `MAX_WINDOW_S`, `MARGIN_S`; `qwen_align.backend(lang) -> str` (`"qwen"` or `"mms"`, honouring `os.environ["LEARNSUBS_ALIGNER"] == "mms"`, read at call time; `lang` is anything with `.code`); `qwen_align.windows(spans: list[tuple[float, float]], audio_s: float, margin_s: float = MARGIN_S, max_s: float = MAX_WINDOW_S) -> list[tuple[float, float, list[int]]]` giving `(a, b, cue indices)` in seconds.

- [ ] **Step 1: Write the failing tests** in `tests/test_qwen_align.py` (`WindowsTest`, `BackendTest`):
  - `test_backend_routes_nine_languages_to_qwen_and_the_rest_to_mms`: each of `zh ru en es ko pt ja fr de` → `"qwen"`; each of `ar hi ur fa tr he uk id sw mi` → `"mms"`, using `SimpleNamespace(code=...)`.
  - `test_environment_forces_mms`: with `patch.dict(os.environ, {"LEARNSUBS_ALIGNER": "mms"})`, `backend(SimpleNamespace(code="fr")) == "mms"`.
  - `test_cues_group_into_windows_of_at_most_240_seconds_including_margins`: 100 cues of 5 s at 10 s spacing, audio 1100 s → every window `b - a <= 240`, every index appears exactly once, windows are in order, first `a == max(0, start - 4)`.
  - `test_a_cue_longer_than_the_cap_gets_its_own_window_clamped_to_the_audio`: spans `[(0, 5), (10, 400), (405, 410)]`, audio 408 → three windows; the middle one is `(6.0, 408.0, [1])`.
  - `test_cues_starting_after_the_audio_get_no_window`: spans `[(0, 5), (500, 505)]`, audio 100 → one window, indices `[0]`.
  - `test_overlapping_cues_stay_together_and_nothing_is_lost`: spans `[(0, 5), (0, 5), (3, 8)]` → one window with `[0, 1, 2]`.

- [ ] **Step 2: Run the tests; expect an import failure** (`ModuleNotFoundError: learnsubs.qwen_align`).

- [ ] **Step 3: Implement** the constants, `backend` and `windows` in `learnsubs/qwen_align.py`. `windows` extends a window while `min(audio_s, end + margin) - max(0, first_start - margin) <= max_s`, assumes spans are in cue order, drops cues with `start >= audio_s`, and clamps to `[0, audio_s]`. The module docstring says what the module is and that its top level imports only `modal` (later) and the standard library.

- [ ] **Step 4: Run the tests; expect all PASS.**

- [ ] **Step 5: Commit** — `git add learnsubs/qwen_align.py tests/test_qwen_align.py && git commit -m "Qwen aligner: routing by language and audio windows"`.

---

### Task 2: Probe the real model and compare it with MMS (throwaway, then fixtures)

**Files:**
- Create (not committed): `/Users/jmz/git/learnsubs/work/qwen-aligner/probe.py`, `compare.py`, `compare.md`, `venv/`, `clips/`
- Create: `tests/fixtures/qwen_units.json`

**Interfaces:**
- Produces: `tests/fixtures/qwen_units.json`: `{"en": {"text": str, "units": [[text, start, end], ...]}, "ja": {...}, "zh": {...}}`, the real unit lists the model returned for the clips; and written findings (time unit, how zh/ja are split, whether punctuation appears as units, the batch call syntax, extra apt packages, which torch works), and the real-audio comparison with MMS (`compare.md`) which Task 3 must follow.

- [ ] **Step 1: Tell the user the expected time** (environment install plus a ~2 GB model download, about a minute of CPU alignment per synthetic clip, and for the 5-minute real excerpt roughly 2-3 minutes of MMS on the CPU plus Qwen's CPU time, measured on the synthetic clips first) and wait for a yes before continuing. Stop here if they decline.

- [ ] **Step 2: Create the environment** — `uv venv --python 3.12 /Users/jmz/git/learnsubs/work/qwen-aligner/venv` and `uv pip install --python <venv> qwen-asr==0.0.6`. Record the torch and transformers versions it resolved.

- [ ] **Step 3: Make three clips** with macOS `say` (en: "Hello there, how are you today? I am fine."; ja: "こんにちは、お元気ですか。私は元気です。"; zh: "你好，你今天怎么样？我很好。"), converted to 16 kHz mono wav with ffmpeg, into the `clips/` folder. Pick installed voices with `say -v '?'`.

- [ ] **Step 4: Write and run `probe.py`**: load `Qwen3ForcedAligner.from_pretrained("Qwen/Qwen3-ForcedAligner-0.6B", dtype=torch.float32, device_map="cpu")`, call `align(audio=(np_array, 16000), text=..., language=...)` for each clip, print every unit with its times, and also call it once with a list of two clips to learn the batch syntax. Expected: units with `.text`, `.start_time`, `.end_time` that fall inside each clip's duration.

- [ ] **Step 4b: Compare with MMS on real audio** (the synthetic clips only show the format). Media is in `/Volumes/aux/test_media`; cut a dialogue-heavy excerpt of about 5 minutes per language to 16 kHz mono wav, with the cues that fall inside it:
  - **ja:** `THE.GHOST.IN.THE.SHELL.S01E01…mkv`, audio stream 1 (jpn), subtitles `work/quality-input/ghost-in-the-shell/episode-01/native.srt` (stream 15, Japanese SDH).
  - **en:** the same file, audio stream 2 (the English dub), subtitles stream 3 (eng). First check that stream 3 is the dub's own text and not a translation of the Japanese: align a 2-minute slice with MMS and look at the mean character probability and at a few cues against the dub. If it is a translation, use the MAI transcript of the dub as the text instead (as for zh).
  - **zh:** `Link Click - S01E01 - Emma.mkv`, audio stream 2 (chi). It has no Chinese subtitles (only English "Dialogue" and "Signs & Songs"), so the text is the MAI transcript of the excerpt from `transcribe.py` (about $0.01 for 5 minutes; ask the user before spending). Both aligners align that same text, so its errors affect both alike, and its word timestamps are a free third reference.
  - Align the same cues with (a) MMS on the CPU (the existing `Aligner(remote=False)` from the project venv, about 2x realtime) and (b) Qwen on the CPU in the throwaway environment, using the window and text rules of Global Constraints. Then repeat (b) with every subtitle time shifted by +1.5 s, to see whether Qwen recovers the shift as MMS's offset estimator does (ja and en; zh text comes with ASR times, so shift those too).
  - Report, per language and run: the share of words timed; median, 90th and 99th percentile of |start difference| between MMS and Qwen; the share within 100 ms and within 300 ms; and the 20 largest disagreements (text, both times) for a look at the audio around them (ffmpeg clip and waveform/spectrogram, since I cannot listen). Save the numbers and the cases in `work/qwen-aligner/compare.md`.
  - **Stop conditions** (one run per language and variant, no repeats over small differences): if more than 5% of words are untimed, or the median difference exceeds 150 ms, or the +1.5 s shift is not recovered to within 300 ms, stop and report to the user before Task 3. Disagreement with MMS is not an error by itself, since MMS is not ground truth: say which of the two the spectrogram supports in the largest cases.
  - Not compared (no test media or text): ru, es, ko, pt, fr, de. Say so in the README and do not claim quality for them; offer to add them if the user has media.

- [ ] **Step 5: Write `tests/fixtures/qwen_units.json`** from the printed units, and add a short "Findings" paragraph to the end of this plan file (time unit, splitting, punctuation, batch syntax, packages). If a finding contradicts the spec (for example, units are not seconds), stop and tell the user before Task 3.

- [ ] **Step 6: Commit** — `git add tests/fixtures/qwen_units.json docs/superpowers/plans/2026-11-07-qwen-aligner.md && git commit -m "Qwen aligner: real model output as fixtures"`.

---

### Task 3: Unit mapping, the driver and the Modal app

**Files:**
- Modify: `learnsubs/qwen_align.py`
- Modify: `tests/test_qwen_align.py`
- Modify: `tests/test_pins.py`

**Interfaces:**
- Consumes: `windows`, `MODEL_ID`, `QWEN_LANGUAGES`, constants from Task 1; `source_timing._key(text) -> str` (importable without torch; it needs `pysubs2` via `text`, which the test env has); `learnsubs.text.Word` (fields `surface`, `start`, `end`, `score`).
- Produces:
  - `qwen_align.assign(units: list[tuple[str, float, float]], words: list[list[Word]], t0: float) -> tuple[int, int]`: sets `start`, `end` (seconds, `t0` added, rounded to 3 places) and `score = None` on each matched word of `words` (one list per cue); returns `(timed, untimed)` word counts.
  - `qwen_align.QwenAligner(language: str, call=None)`, with `.gpu_seconds: float`, `.usd_per_s: float` (= `USD_PER_S`), and `.time_cues(audio: np.ndarray, texts: list[str], cues_words: list[tuple[tuple[float, float], list[Word]]]) -> tuple[list[tuple[float, float]], list[float], dict]` returning `(spans, offsets, stats)`. `call(batch: list[tuple[bytes, str]]) -> list[list[tuple[str, float, float]]]` defaults to the deployed Modal method. `stats` has `cues_used`, `median`, `range`, `timed_words`, `untimed_words`, `failed_windows`. Raises `ValueError` when there are words and none got a time.
  - The Modal app `app` with class `Qwen` and method `align(batch, language)`; constants `PACKAGES`, `GPU = "L4"`, `USD_PER_S`.

- [ ] **Step 1: Write the failing tests** (`AssignTest`, `QwenAlignerTest`, plus `QwenImageTest` in `tests/test_pins.py`):
  - `AssignTest`: `test_identical_text_takes_each_units_interval`; `test_punctuation_and_case_differences_still_match`; `test_a_unit_split_into_two_words_gives_both_the_whole_unit`; `test_two_units_merged_into_one_word_take_the_union`; `test_a_word_the_model_dropped_stays_untimed_and_is_counted`; `test_repeated_words_across_cues_are_not_crossed` ("no no" then "no": the third word gets the third unit's time); `test_japanese_without_spaces`; `test_real_fixture_units_map_back_to_their_text` (for each language in `tests/fixtures/qwen_units.json`, tokenise the fixture's text with `langs.get(code).tokenize` where the language module imports in the test environment, and check every word is timed and times are non-decreasing; skip `ja` if `fugashi` is missing).
  - `QwenAlignerTest` (fake `call` that returns units computed from the batch text, and `qwen_align._flac` patched to return `b"flac"`): `test_offsets_are_aligned_start_minus_subtitle_start` (subtitle 10 s late → offset −10 and the span moved); `test_spans_hold_first_start_and_last_end_of_each_cue`; `test_scores_are_none`; `test_a_cue_with_no_words_keeps_subtitle_times_and_zero_offset`; `test_a_cue_past_the_end_of_the_audio_is_untouched_and_no_window_is_sent`; `test_one_failed_window_loses_only_that_window` (fake call returns `[]` for the second window; `failed_windows == 1`, the other cues timed); `test_all_windows_failing_raises`; `test_windows_are_sent_in_batches_and_gpu_seconds_accumulates`.
  - `QwenImageTest` in `tests/test_pins.py`: every entry of `qwen_align.PACKAGES` matches `name==version` (regex as in the existing test), with a comment saying why these are outside `uv.lock`.

- [ ] **Step 2: Run the tests; expect FAIL** (`assign`/`QwenAligner` not defined).

- [ ] **Step 3: Implement `assign`**: build `_key` strings for the units and for the words (kept per word with its cue), match with `difflib.SequenceMatcher(None, units_text, words_text, autojunk=False)`, map each matched character in the word string to its unit's interval, and take min start / max end per word. Follow the findings from Task 2 where they differ from the assumptions in the tests.

- [ ] **Step 4: Implement `QwenAligner.time_cues`**: `windows` over the cues' `(s, e)`; for each window cut `audio[a*SR : b*SR]`, encode with `_flac` (copy of `mms._flac`, `soundfile` imported inside), send in batches of `BATCH = 3` through `call`, add `gpu_seconds` for the wall-clock time of the calls, `assign` each window's units to its cues' words with `t0 = a`; then spans, offsets and stats as in the Interfaces block. A window whose result is `[]` counts in `failed_windows`.

- [ ] **Step 5: Implement the Modal app**: `image` (`debian_slim(python_version="3.12")` plus the apt packages Task 2 found, `pip_install(*PACKAGES)` with `PACKAGES = ("qwen-asr==0.0.6", <torch pin Task 2 found>, "soundfile==...", "numpy==...")`, `run_function(_download)` to bake the weights, `add_local_python_source("learnsubs")`); `@app.cls(image=image, gpu=GPU, scaledown_window=10, timeout=900, max_containers=4)` class `Qwen` loading `Qwen3ForcedAligner.from_pretrained(MODEL_ID, dtype=torch.bfloat16, device_map="cuda:0")` in `@modal.enter()`, and `@modal.method() align(self, batch, language)` which decodes each FLAC, calls the model one window at a time inside `try/except` (printing the traceback and returning `[]` for that window), and returns `(text, start_time, end_time)` tuples. `_remote_fn()` is `modal.Cls.from_name(APP_NAME, "Qwen")().align` with the same shape as `mms._remote_fn`. `torch` and `qwen_asr` are imported inside the methods only.

- [ ] **Step 6: Run the tests; expect all PASS**, then `PYTHONPATH=. /Users/jmz/git/learnsubs/.venv/bin/python -c "import learnsubs.qwen_align"` to confirm the module imports with only `modal` needed.

- [ ] **Step 7: Commit** — `git add learnsubs/qwen_align.py tests/test_qwen_align.py tests/test_pins.py && git commit -m "Qwen aligner: unit mapping, driver and Modal app"`.

---

### Task 4: Wire it in

**Files:**
- Modify: `learnsubs/align.py` (docstring; `Aligner.usd_per_s`; `make_aligner`; branch in `align_section`; the `main` section runner)
- Modify: `learnsubs/mms.py` (add `USD_PER_S = 0.59 / 3600`, moved from serve)
- Modify: `learnsubs/serve.py` (`ENGINES`, `align_engine`, `source_engine`, the align stage, drop `T4_USD_PER_S`, docstring)
- Modify: `learnsubs/source_timing.py` (`main`), `learnsubs/__main__.py` (docstring, `--mms` flag passed through)
- Modify: `tests/test_pipeline.py`, `tests/test_source_timing.py`
- Create: `tests/test_align_qwen.py`

**Interfaces:**
- Consumes: `qwen_align.backend`, `QwenAligner`, `QWEN_LANGUAGES`, `MODEL_ID`, `USD_PER_S` (Task 3).
- Produces:
  - `align.make_aligner(lang, remote: bool = True)` → `Aligner` (MMS) or `QwenAligner(QWEN_LANGUAGES[lang.code])`; with `remote=False` and a Qwen language it prints that Qwen is remote-only and returns the MMS `Aligner(remote=False)`. Both result types have `.gpu_seconds` and `.usd_per_s`.
  - `serve.ENGINES["align-mms"] = "mms-300m-1130-forced-aligner"` and `ENGINES["align-qwen"] = "qwen3-forced-aligner-0.6b"` (replacing `ENGINES["align"]`); `serve.align_engine(lang) -> str`; `serve.source_engine(lang, transcribed)` uses it.
  - `align_section(aligner, d, lang, separate=False, spend=...)` unchanged in signature; with a `QwenAligner` it skips the emission cache, `estimate_offsets`, the per-cue MMS alignment and the separated retry, and writes `offset_stats` plus `"timing": {"method": "qwen", "model": MODEL_ID, timed_words, untimed_words, failed_windows}`.

- [ ] **Step 1: Write the failing tests.**
  - `tests/test_align_qwen.py` (skipped unless `torch` is importable, as `align.py` imports it): `test_a_qwen_section_writes_the_aligned_contract` — a temp section directory with `src.srt` (two French cues), a 16 kHz wav, a `QwenAligner` with a fake `call`, `readings.annotate` patched; assert `src_aligned.json` has `cues[*].words[*].score is None`, `offset` values, `timing.method == "qwen"`, no `emissions_*.pt` file, and that `learnsubs.mms` was never imported (`"learnsubs.mms" not in sys.modules` before/after). `test_separate_without_vocals_does_not_trigger_the_retry`.
  - `tests/test_pipeline.py`: `align` stub module becomes `SimpleNamespace(make_aligner=lambda lang, remote=True: SimpleNamespace(gpu_seconds=gpu_seconds, usd_per_s=0.59 / 3600), align_section=align)`; `test_done_names_each_layer...` expects `serve.align_engine(LANG)`; add `test_a_qwen_language_is_named_qwen_in_the_source_engine` (`fr` → `"qwen3-forced-aligner-0.6b"`) and `test_the_environment_switch_names_mms` (`LEARNSUBS_ALIGNER=mms` → the MMS name); `test_reading_aids_and_gpu_time_are_separate_kinds` still expects `("align", 0.59, False)` for 3600 s.
  - `tests/test_source_timing.py`: the stub `Aligner=lambda **kwargs: "mms"` becomes `make_aligner=lambda lang, remote=True: "mms"`; add `test_mms_flag_forces_the_mms_backend` (`--mms` in argv sets `LEARNSUBS_ALIGNER=mms` for the run).

- [ ] **Step 2: Run these tests; expect FAIL.** `tests/test_align_qwen.py` runs with the project venv command from Global Constraints (swap the module name); the others with `tests.test_pipeline` and `tests.test_source_timing`.

- [ ] **Step 3: Implement** the interfaces above. `align_section` dispatches on `isinstance(aligner, qwen_align.QwenAligner)`: it reads the wav, calls `aligner.time_cues(audio, [c.text for c in cues], cues_words)`, builds `spans` and `offsets` from the result, and then shares the existing `finish` loop and output writing; `hybrid` is `False` for Qwen. `serve.py` keeps `align_engine` importable without torch by importing only `qwen_align.backend`. The align stage computes spend as `aligner.gpu_seconds * aligner.usd_per_s`. `source_timing.main` and `align.main` create one aligner per backend (Qwen: per language code) as sections need them, and `__main__` passes `--mms` through to them, which set the environment variable. Update the docstrings that say "MMS" (`align.py`, `serve.py` Deploy line, `__main__.py`).

- [ ] **Step 4: Run the three test modules; expect all PASS.** Then grep for any remaining `ENGINES["align"]`, `T4_USD_PER_S` and `Aligner(` outside `align.py`/`quality/` and fix the stragglers.

- [ ] **Step 5: Commit** — `git add learnsubs tests && git commit -m "Qwen aligner: routed by language, MMS kept as the override"`.

---

### Task 5: Deploy wiring and docs

**Files:**
- Modify: `web/scripts/deploy-release.ts:94` (apps list), `deploy` (header comment, line 8), `README.md` (lines 31-33, 53), `CLAUDE.md` (Shipping to prod: the `pipeline` target's apps), `docs/superpowers/specs/2026-11-07-qwen-aligner-design.md` (`backend` lives in `qwen_align`, because `serve.py` must call it without torch; `windows` takes `(start, end)` spans in seconds; `Qwen.align(batch, language)` signature)

**Interfaces:**
- Consumes: the module name `learnsubs.qwen_align` and app name `learnsubs-qwen-aligner` (Task 3).

- [ ] **Step 1:** In `web/scripts/deploy-release.ts` change the list to `['learnsubs.mms', 'learnsubs.qwen_align', 'learnsubs.serve']` and extend the comment ("The GPU apps first: the pipeline's alignment calls them by name"). Check whether a spec in `web/scripts/` asserts the list (`grep -rn "learnsubs.mms" web`) and update it.

- [ ] **Step 2:** Update the `deploy` header, `README.md` (Qwen for the nine languages and MMS for the rest, its licence status, `--mms`, `LEARNSUBS_ALIGNER`, Qwen is remote-only, cost per film left as "measure after the first run"), and `CLAUDE.md`'s shipping section to list the third app.

- [ ] **Step 3:** In `README.md` state plainly that MMS weights are CC-BY-NC-4.0 and still align the ten other languages.

- [ ] **Step 4: Run** `cd web && npm run check && npm test` (quick, per CLAUDE.md) and `./deploy --test` (the full offline suite with `uv.lock`'s versions; expect all PASS, no torch or soundfile needed).

- [ ] **Step 5: Commit** — `git add -A web/scripts deploy README.md CLAUDE.md docs && git commit -m "Qwen aligner: deployed with the pipeline, documented"`.

---

## Handoff to the user (after Task 5)

Say it is ready to commit and push once the user is happy (CLAUDE.md), and list what only they can do: deploy (CI or `./deploy pipeline`) which creates `learnsubs-qwen-aligner` and needs the L4 GPU available on the Modal account; check the first real job per language; to switch back to MMS in prod, add `LEARNSUBS_ALIGNER=mms` to the Modal secret `learnsubs` (`modal secret create` replaces a secret, so list its existing keys first). Say plainly that Qwen on Modal and the L4's price per film are unmeasured until then.
