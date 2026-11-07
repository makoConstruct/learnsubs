# Chinese Pipeline Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the eight Chinese-pipeline problems found with the Link Click test case: U+FEFF dropping words, silent large subtitle offsets, traditional-script segmentation/pinyin, traditional glyphs, the simplified/traditional default pick and tag mapping, lyric lines and mid-line dashes, number reading, and the smaller items.

**Architecture:** Pipeline fixes in `serve.py`, `timings.py`, new `learnsubs/sync.py`, `langs/zh.py`, `width.py`; web fixes in `track-choice.ts`, `languages.ts`/`languages.json`, a new `render/han-script.ts`, `Subtitles.svelte`/`Player.svelte`/`ass.ts`, `width.ts`. No format, schema or contract changes.

**Tech Stack:** Python 3.12 (unittest), `opencc-python-reimplemented==0.1.7`, TypeScript/Svelte (vitest, svelte-check).

**Spec:** `docs/superpowers/specs/2026-11-07-chinese-fixes-design.md`. **Code-level reference for every task (current code with file:line, exact changes, real test strings, risks):** `/Users/jmz/git/learnsubs/work/chinese-pipeline/fix-design.txt`, sections numbered 1-8 as below. Test material: `/Users/jmz/git/learnsubs/work/linkclick-subs/chosen/` and `/Users/jmz/git/learnsubs/work/chinese-pipeline/` (scripts/, data/, logs/).

## Global Constraints

- No new site (translatable) messages: the repo requires every site message in 77 languages. Pipeline errors are plain English `ValueError`s shown raw, as `serve.py` already does.
- No change to the sealed layer format, `formatVersion`, the Convex schema, the browser-to-pipeline contract, or the shape of `languages.json` (only more `names` entries).
- `text.canon`, `text.load_cues` and the web `canon` (`web/src/lib/subs/parse.ts`) do NOT change (layer checksums; additions rebuild).
- Strip only U+FEFF. Never U+200B/200C/200D/2060 (Persian ZWNJ, Hindi ZWJ, Thai/Khmer/Lao ZWSP are text).
- Synced tracks must be untouched by the coarse sync (bit-identical output to today): shift only when `|lag| >= 2.5 s`, peak `z >= 5.0` and `z - z0 >= 3.0`.
- Gate (all required): `cues_used >= 20` AND `within_0.3s < 0.25` AND mean word score `< 0.30`.
- Simplified Chinese behaviour must not change: OpenCC `t2s` only (never `tw2s`, which maps 么 to 幺); full-width digits and Latin letters folded, full-width punctuation NOT.
- Lyric-line dropping and the mid-line dash rule are Chinese-only (`zh.clean`); other languages unchanged.
- Torch-free: `serve.py` and anything `modal deploy` imports must import with only `modal` + stdlib at top level; `learnsubs/sync.py` imports numpy and soundfile only inside functions or at the top of a module that `serve.py` imports lazily.
- Dependency `opencc-python-reimplemented==0.1.7` appears in `pyproject.toml`, `uv.lock`, `serve.PACKAGES` and `deploy`'s `pipeline_tests()` package list (`tests/test_pins.py` checks lock vs `PACKAGES`). Not in `ctc/remote.py`.
- Pre-economic phase (CLAUDE.md): no compatibility shims. Never push or deploy.
- Test commands. Pipeline (worktree root): `PYTHONPATH=. /Users/jmz/git/learnsubs/.venv/bin/python -m unittest <modules> -v`; the final gate is `./deploy --test`. Web (worktree `web/`; there is no `.env.local`): `PUBLIC_CONVEX_URL=https://example.convex.cloud npx vitest run <spec files>` then `npm run check`. If `web/node_modules` is missing run `npm ci` there first.

## Review Focus

- FEFF removal must not touch fa/hi/th/km/lo text: tests with ZWNJ, ZWJ and ZWSP strings stay intact (Task 1).
- The coarse sync never moves an already-synced track and never fires on an unrelated activity pattern; a shifted file drops cues that end at or before 0 and clamps starts at 0 (Task 2).
- The gate cannot fire on the English-dub job (0.52 / 0.38), the mismatching-subtitles case (0.242 / 0.32), `cues_used < 20`, or the Japanese jobs; it fires before influence is spent (Task 2).
- Simplified text tokenizes, reads and romanises exactly as before (`么`, `着`, `干`, existing tests unchanged), and `opencc` is imported lazily enough that `serve.py` still imports with only `modal` (Tasks 3, 4).
- `width.cols` keeps drawn Arabic format characters (U+0600-0605, U+06DD) at their current width; Python and TypeScript agree (Task 7).

---

### Task 1: U+FEFF (fix 1)

**Files:**
- Modify: `learnsubs/serve.py` (`as_srt`), `learnsubs/timings.py` (line ~69)
- Test: `tests/test_pipeline.py` or `tests/test_typeset_subs.py`, `tests/test_timings.py`

**Interfaces:**
- Produces: `as_srt` output files contain no U+FEFF; `timings` word-vs-text check ignores `text._STRIP` characters.

- [ ] **Step 1: Write the failing tests** from fix-design.txt section 1(c): an SRT with cues `"﻿你只有12个小时"`, `"﻿﻿您要不还是早点回家吧﻿"`, `"她现在﻿过得好不好"` and an ASS Dialogue line with a leading FEFF; assert `as_srt` output has no FEFF and that `load_cues` + `zh.tokenize` + `timings` export give zero missed words (reuse the helper loop from `work/chinese-pipeline/scripts/misses.py`); `en "﻿Hello there"` and `fa "﻿می‌خواهم بروم"` also zero misses, with the ZWNJ still in the Persian text; a direct `tests/test_timings.py` case where a src word's surface is `"﻿您"` in cue text `"您要不…"` finds its runs.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** the two changes in fix-design.txt 1(b) (strip right after `SSAFile.from_string` for source and translation files; tolerant comparison at `timings.py:69`).
- [ ] **Step 4: Run** `tests.test_pipeline tests.test_typeset_subs tests.test_timings tests.test_sdh tests.test_addition`; expect PASS.
- [ ] **Step 5: Commit** — `git add -A learnsubs tests && git commit -m "Subtitles: strip U+FEFF at ingestion so words with a BOM aren't dropped"`.

---

### Task 2: Coarse sync and the alignment gate (fix 2)

**Files:**
- Create: `learnsubs/sync.py`, `tests/test_sync.py`
- Modify: `learnsubs/serve.py` (wiring in `run`, new `check_alignment`), `tests/test_pipeline.py`

**Interfaces:**
- Produces (fix-design.txt 2(b)): `sync.FRAME_S = 0.1`; `sync.activity(wav: Path) -> np.ndarray`; `sync.activity_from_rms(rms) -> np.ndarray` (the testable core); `sync.cue_mask(spans_ms, n) -> np.ndarray`; `sync.coarse_offset(act, mask, max_s=90.0) -> tuple[float, float, float]` (lag in seconds by which the subtitles are late, peak z, z at zero lag); `sync.decide(lag, z, z0) -> float` (the shift to apply, else 0.0); `sync.srt_mask(srt: Path, n) -> np.ndarray` (an SRT's dialogue cue mask); `sync.sync_srt(srt: Path, reference) -> dict | None` (reference: the audio's activity, or the corrected source's `srt_mask` for a translation when there is a source; rewrites the file shifted by `-lag`, returns `{"lag","z","z0"}` when applied); `serve.check_alignment(result: dict) -> None` (raises `ValueError` with the English message in fix-design.txt 2(b) when the gate holds).

- [ ] **Step 1: Write the failing tests** (`tests/test_sync.py`, numpy only; plus `tests/test_pipeline.py`): synthetic activity of 300 s at 10 fps with random 1-4 s speech bursts, mask = bursts shifted +35.2, -20, +4, +60 s: lag recovered within 0.1 s and `decide` returns the shift; unshifted: `decide == 0`; unrelated random mask: `decide == 0`; `sync_srt` on an SRT with cues at 36.0-37.0 s and 0.5-1.0 s and lag 35.2 drops the first and moves the second to 0.8-1.8 s... (use the exact expectation in fix-design.txt 2(c)); `check_alignment`: an E-like result (cues_used 138, within_0.3s 0.18, mean score 0.22) raises; B-like (0.38 / 0.52), the 0.32 / 0.242 case and `cues_used 10` do not; in `test_pipeline` (if `serve.run` is exercised with fakes) a job whose source SRT is 35 s late is shifted (log line) and a gate failure raises before any influence spend is recorded.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** `sync.py` and the `serve.run` wiring exactly as in fix-design.txt 2(b): after the audio is decoded to `src_mono16k.wav` and the minutes check, before transcribe/gloss; `src.srt` against the audio, then `tr.srt` against the corrected source's cue mask (against the audio when there is no source); log `"<side>: subtitles +35.2 s off the audio|source, moved (confidence 8.8)"`-style lines. Add `check_alignment` next to `check_coverage` and call it after `align_section` (only for `src_subs` jobs) and before the pair stage.
- [ ] **Step 4: Validate on real data (not committed):** run `decide` (via `sync.activity` on the audio and `cue_mask` on the cues) for every already-synced track available: `/Users/jmz/git/learnsubs/work/ctc-handler/heldout/` sections, `/Users/jmz/git/learnsubs/work/ctc-handler/prod-e2e/` (jpn.srt, eng.srt), and the aligned kit tracks in `/Users/jmz/git/learnsubs/work/linkclick-subs/chosen/` against `audio_zh_16k_mono.wav`; expect `decide == 0` for all, and +35.2 s for the unshifted `*.bstation-timing.srt`. Record the table in `/Users/jmz/git/learnsubs/work/chinese-pipeline/sync-validation.txt`.
- [ ] **Step 5: Run** `tests.test_sync tests.test_pipeline tests.test_ctc_models tests.test_align_ctc`, then `./deploy --test`; expect PASS.
- [ ] **Step 6: Commit** — `git add -A learnsubs tests && git commit -m "Pipeline: coarse-sync subtitles that are far off the audio, and refuse ones that don't match it"`.

---

### Task 3: The OpenCC dependency (fix 3, part 1)

**Files:**
- Modify: `pyproject.toml`, `uv.lock`, `learnsubs/serve.py` (`PACKAGES`), `deploy` (`pipeline_tests()` list, line ~36)

**Interfaces:**
- Produces: `opencc-python-reimplemented==0.1.7` importable as `opencc` in the project venv and the pinned CI environment.

- [ ] **Step 1:** Add the dependency to `pyproject.toml` (`"opencc-python-reimplemented>=0.1.7"`), update `uv.lock` with `uv lock` (or `uv add opencc-python-reimplemented==0.1.7`; PyPI access is available), add `"opencc-python-reimplemented==0.1.7"` to `serve.PACKAGES`, and add the package to `deploy`'s `pipeline_tests()` list. Install it into the shared dev venv with `uv pip install --python /Users/jmz/git/learnsubs/.venv/bin/python opencc-python-reimplemented==0.1.7` (the venv is shared with the main checkout: say so in the report).
- [ ] **Step 2: Run** `tests.test_pins` and `./deploy --test` (expect PASS), and `python -c "import opencc"` in the venv.
- [ ] **Step 3: Commit** — `git add pyproject.toml uv.lock learnsubs/serve.py deploy && git commit -m "Add opencc-python-reimplemented for traditional Chinese analysis"`.

---

### Task 4: Traditional segmentation and pinyin (fix 3, part 2)

**Files:**
- Modify: `learnsubs/langs/zh.py`
- Test: `tests/test_languages.py`, `tests/test_translation_languages.py`

**Interfaces:**
- Consumes: `opencc` (Task 3).
- Produces (fix-design.txt 3(b)): `zh._analysis(text) -> str` (same length as `text`: full-width digits/Latin folded, `t2s`, 著 -> 着 outside the zhù list); `zh.tokenize` and `zh.roman` analyse through it and map back by position (surfaces unchanged); optional one-entry pypinyin override for 没过多久 (méi guò duō jiǔ).

- [ ] **Step 1: Write the failing tests** from fix-design.txt 3(c) (traditional `你快跟著我兩年了`, `跟著我說`, `我可是在幫你還債`, `乾淨衛生`, `可惡`, `著名`, `顯著`, `土著`, the segmentation-equals-simplified sentence, `這張是EMMA前天晚上十點`; simplified unchanged cases incl. `看你爸还怎么找新租户`; `roman("乾淨衛生") == roman("干净卫生")`; `tokenize_tr(..., "zh")` on a traditional line). Record what jieba gives for the exact segmentation before asserting.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** per fix-design.txt 3(b). Top-level `from opencc import OpenCC` in `zh.py` is fine (imported only via `langs.get` at run time); keep the lead/attach logic as it is, applied to the original pieces.
- [ ] **Step 4: Run** `tests.test_languages tests.test_translation_languages tests.test_pipeline tests.test_timings`, then the whole-kit check: `work/chinese-pipeline/scripts/a1_tokens.py` and `misses.py` (expect 0 misses) and report the s2t-vs-simplified segmentation match count (expect >= 448 of 451); expect PASS.
- [ ] **Step 5: Commit** — `git add -A learnsubs tests && git commit -m "Chinese: segment and read traditional text through its simplified form"`.

---

## Part B: drift-tolerant sync (Tasks 10-13), added at the user's request ("address the concerns about drift right now")

**Execution order: Tasks 1-4, then Tasks 10-13, then Tasks 5-9.** (Numbers 10-13 only avoid renumbering; they run right after Task 4.)
Code-level design with all measurements, thresholds and signatures: `/Users/jmz/git/learnsubs/work/chinese-pipeline/drift/drift-design.txt` (sections 2-4; read it first for every task below). Findings it rests on: frame-rate mismatches (25/23.976, 25/24) are never corrected today (94% of cues more than 1 s off), 0.35 s/min drift leaves 75% of cues off, steps of 8/90 s mid-file leave 40% off, and on the full Ghost in the Shell S01E01 the plain RMS activity does not follow speech (synced z 2.4), so the committed sync finds nothing there at all. Constraints for all four tasks: synced tracks stay untouched (identity map, file not rewritten); false-move check must stay 0 on the 23 synced audio tracks, 13 synced pairs and 147 unrelated tracks of the design's validation (`work/chinese-pipeline/drift/` scripts `validate2.py`, `table.py`, `alntable`); formats unchanged (the corrected file is still an SRT on the audio's timeline); `serve.py` stays importable with only `modal`; numpy/soundfile only.

---

### Task 10: Better activity feature, FFT lag, cue-onset masks (design 4.8 steps 1-3)

**Files:** Modify `learnsubs/sync.py`, `tests/test_sync.py`, `learnsubs/serve.py` (only the tr-vs-src call to use onset masks and `ONSET_MIN_Z`).

**Interfaces:** `activity(wav)` becomes the contrast feature (speech-band 300-3000 Hz log power above its running median over +-5 s; numpy only; same signature and `FRAME_S`; `activity_from_rms` replaced by `activity_from_levels(band_log_energy)`); `coarse_offset(act, mask, max_s=90.0) -> (lag, z, z0)` reimplemented with an FFT with outputs equal to the loop version to 1e-9; `onset_mask(spans_ms, n)` (1 at each cue start frame, 0.5 s box); `decide(lag, z, z0, min_z=MIN_Z)` unchanged for the default; `ONSET_MIN_Z = 6.0`, used for the translation-vs-source check.

- [ ] Step 1: update/extend the tests (ActivityTest: a loud stretch of noise must not make everything active; FFT `coarse_offset` equals the old loop outputs on random and synthetic data; `onset_mask` shape; tr-vs-src late-35.2 found with onsets while a synced pair stays identity).
- [ ] Step 2: run, expect FAIL; implement; run, expect PASS.
- [ ] Step 3: replay the committed validation (`/Users/jmz/git/learnsubs/work/chinese-pipeline/task2/validate.py` and the pairs script used in Task 2's fix round) on the new feature: every synced track and pair still `decide == 0`; BStation-timed tracks still +35.3 s; GITS S01E01 (audio from test_media, native SDH `work/quality-input/ghost-in-the-shell/episode-01/native.srt`) now synced z about 9 and a 35 s late English translation found against the native source (design: z 17.3 with onsets). Record the table in `work/chinese-pipeline/sync-validation.txt`.
- [ ] Step 4: `tests.test_sync tests.test_pipeline`, `./deploy --test`; commit `Sync: a speech-band feature, FFT lags, and cue-onset masks for translations`.

### Task 11: Frame-rate ratio search and the time map (design 4.8 step 4)

**Files:** Modify `learnsubs/sync.py`, `tests/test_sync.py`.

**Interfaces:** `RATIOS = (1.0, 25/23.976, 23.976/25, 25/24, 24/25, 24/23.976, 23.976/24)` (23.976 = 24000/1001), `RATIO_GAIN = 2.0`; `@dataclass Segment(sub_from_ms, sub_to_ms, rate, lag_ms)` (audio = sub / rate - lag over [from, to)); `@dataclass TimeMap(segments, drop)` with `apply(start_ms, end_ms)`; `time_map(ref, spans_ms, onsets=False) -> TimeMap | None` doing the global fit with ratio search only for now (non-identity ratio applied only if `z_r >= MIN_Z` and `z_r - z_1 >= RATIO_GAIN`; else the identity with `decide` exactly as before); `sync_srt(srt, reference, onsets=False) -> dict | None` applies a TimeMap with the existing drop/clamp rule and returns `{"lag","rate","segments","z","z0","dropped", "map"}` (the map object for song windows).

- [ ] Step 1: tests from design 4.6: 25/23.976 file (cues x 1.0427, +12 s) mapped back within 0.2 s with rate reported; 23.976/25 and 25/24 the same; a 24/23.976 file on 1200 s is untouched (max 1.2 s < 2.5 s); a pure constant offset still gives the old result; synced and unrelated cues give None and untouched files (bytes and mtime); TimeMap.apply drop/clamp re-runs the existing drop/clamp test through a one-segment map.
- [ ] Step 2: run, expect FAIL; implement; PASS.
- [ ] Step 3: replay the design's fps rows (`work/chinese-pipeline/drift/` variants on Link Click full, GITS S01E01, GITS excerpt): 0 cues beyond 1 s for fps 4% (and for 0.1% combined with an offset of at least 2.5 s) before the aligner; a 0.1% mismatch alone moves less than the 2.5 s whole-map rule and is left to the aligner, as in the design's C row; false moves 0.
- [ ] Step 4: tests, `./deploy --test`; commit `Sync: correct subtitles made for another frame rate`.

### Task 12: Windowed lags, lines and per-cue assignment (design 4.8 step 5)

**Files:** Modify `learnsubs/sync.py`, `tests/test_sync.py`.

**Interfaces:** `WIN_S = 240.0`, `HOP_S = 60.0`, `WIN_Z = 5.0`, `LINE_TOL = 1.0`, `SWITCH_COST = 3.0`, `MIN_SHIFT_S = 2.5` for the whole map; `window_lags(ref, mask) -> np.ndarray` (centre s, lag s, z; +-100 s); runs of >= 2 consecutive windows with z >= WIN_Z and lag steps <= LINE_TOL become Theil-Sen lines, collinear runs merge; each cue is assigned to one line by dynamic programming in subtitle order with switch cost `SWITCH_COST x sd(evidence)`; overlapping cues without evidence are dropped; `time_map` applies the map only when some cue moves >= `MIN_SHIFT_S`, else None (file untouched); below about 300 s of audio per side of a step (about 8 minutes for a fitted slope) it returns the global fit.

- [ ] Step 1: tests from design 4.6 on 1200 s synthetic fixtures: drift 0.35 s/min one sloped segment every cue within 0.5 s; step +8 s at 600 s two segments with the boundary between the right cues; step -90 s (audio has 90 s the subtitles lack): nothing dropped; step +90 s with 20 unrelated cues in the inserted stretch: real cues within 0.2 s; synced files (5 seeds) and unrelated cues (10 seeds): None and untouched; a translation (merged/dropped lines, 0.5 s jitter) late 35.2 s and stepped +8 s vs its source's onset mask mapped, in step None; a 300 s file falls back to the global fit.
- [ ] Step 2: run, expect FAIL; implement (vectorise the DP over lines so a 2 h film stays about 40-75 ms); PASS.
- [ ] Step 3: replay the design's drift/step rows on the real variants (design table in section 3): drift/step classes at or near 0 cues beyond 1 s before the aligner; false moves 0 on the 23 synced tracks, 13 pairs and 147 unrelated tracks; 2 h runtime report.
- [ ] Step 4: tests, `./deploy --test`; commit `Sync: follow drifting and stepped subtitle timing`.

### Task 13: Wire the time map into serve.run and replay the whole validation (design 4.8 steps 6-7)

**Files:** Modify `learnsubs/serve.py`, `tests/test_pipeline.py`, `tests/test_sync.py`; update `docs/superpowers/specs/2026-11-07-chinese-fixes-design.md` (fix 2 section: drift and steps).

- [ ] Step 1: tests through `serve.run` with fakes: a source subtitle with a frame-rate mismatch and a step is corrected on both sides (log lines of the form `src: subtitles off the audio (x25/23.976, +12.0 s), moved (confidence 7.6)` and `tr: subtitles off the source in 2 parts (...)`); the song windows of a moved side go through `TimeMap.apply`; a case where the translation is too loose against the audio (z < 5) but matches the source is moved (this pins the translation-against-source rule that Task 2's re-review found untested: a mutant that syncs the translation against the audio must now FAIL); unmoved sides keep bytes and `st_mtime_ns`; the quality gate still fires on garbage and not on legitimate jobs.
- [ ] Step 2: run, expect FAIL; implement; PASS.
- [ ] Step 3: scratch replay on the implementation (not committed): design's `validate2.py`, `table.py`, and the aligner table (`alntable`) on Link Click; put the numbers in the commit message; false moves must be 0.
- [ ] Step 4: `tests.test_sync tests.test_pipeline tests.test_timings`, `./deploy --test`, torch-free `uv run --isolated`; commit `Pipeline: apply the sync time map, song windows included`.

---

### Task 5: Chinese numbers (fix 7)

**Files:**
- Modify: `learnsubs/langs/zh.py` (`_numerals` and the number handling in `tokenize`/`roman`)
- Test: `tests/test_languages.py`

- [ ] **Step 1: Write the failing tests** from fix-design.txt 7(c): `tokenize("2023年")` readings `["èrlíngèrsān","nián"]`; `"10%的人"` first word reads `bǎifēnzhīshí`; `"１２個小時"` first word core `１２`, reading `shíèr`; `roman("2023年") == "erlingersannian"`; `roman("3.5元") == "sandianwuyuan"` (unchanged); the existing `tokenize("3")[0].roman == "san"`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** the rules in fix-design.txt 7(b): year digit by digit with 零 before 年 (token look-ahead), percent as 百分之 + `an2cn`, full-width already folded by `_analysis`. Do NOT implement the optional 两 rule, times, or fractions.
- [ ] **Step 4: Run** `tests.test_languages tests.test_translation_languages`; expect PASS.
- [ ] **Step 5: Commit** — `git add -A learnsubs tests && git commit -m "Chinese: read years and percentages properly"`.

---

### Task 6: Lyric lines, mid-line dash, hallucinations (fixes 6 and 8a)

**Files:**
- Modify: `learnsubs/langs/zh.py` (`clean`, `hallucinations`)
- Test: `tests/test_languages.py`, `tests/test_transcribe.py` (hallucination pattern)

- [ ] **Step 1: Write the failing tests** from fix-design.txt 6(c) and 8: `clean("♪I got lost in the history that I'm living in♪") == ""`; `clean("♪無意識看了看我的右手♪") == ""`; the mid-line dash cases (`"昨晚在城郊河內發現一具女屍 - 陸光呢"` -> single space, `"我... -听我的"`, start dash unchanged, `Wi-Fi` kept); a non-lyric line with a note inside keeps its text; `load_cues` on an SRT with a ♪…♪ cue drops that cue; `LANG.hallucinations.search("請不吝點讚 訂閱")` is truthy and the simplified ones still match.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** per fix-design.txt 6(b) and 8 (explicit traditional strings in the pattern). Other language modules are NOT touched.
- [ ] **Step 4: Run** `tests.test_languages tests.test_sdh tests.test_transcribe tests.test_addition`; expect PASS (existing non-zh SDH tests unchanged).
- [ ] **Step 5: Commit** — `git add -A learnsubs tests && git commit -m "Chinese: drop lyric lines and mid-line speaker dashes; traditional filter strings"`.

---

### Task 7: Zero-width characters in column counts (fix 8b)

**Files:**
- Modify: `learnsubs/width.py`, `web/src/lib/render/width.ts`
- Test: `tests/test_render.py` (or a new `tests/test_width.py`), `web/src/lib/render/width.spec.ts`

- [ ] **Step 1: Write the failing tests** (fix-design.txt 8): `cols("﻿你好") == 4`, `cols("می‌خواهم")` equals the length without the ZWNJ, Arabic number signs U+0600-0605 and U+06DD keep their current width; TS spec with the same values (the two implementations must agree).
- [ ] **Step 2: Run; expect FAIL** (Python module; and `PUBLIC_CONVEX_URL=https://example.convex.cloud npx vitest run src/lib/render/width.spec.ts` in `web/`).
- [ ] **Step 3: Implement** the explicit set `U+200B-200F, U+2060-2064, U+FEFF` as zero width in both files.
- [ ] **Step 4: Run** both test sets plus `tests.test_render` and `npm run check`; expect PASS.
- [ ] **Step 5: Commit** — `git add -A learnsubs web/src tests && git commit -m "Line width: invisible format characters take no column"`.

---

### Task 8: Default track for a simplified/traditional pair and tag mapping (fix 5)

**Files:**
- Modify: `web/src/lib/render/track-choice.ts`, `web/src/lib/languages.ts` (`normalizeLanguage`), `learnsubs/langs/languages.json` (zh `names`)
- Test: `web/src/lib/render/track-choice.spec.ts`, `web/src/lib/languages.spec.ts`

**Interfaces:**
- Produces (fix-design.txt 5(b)): `trackScript(t: {language: string; name?: string}): 'Hans' | 'Hant' | undefined`; `defaultSpokenSubtitles` returns the simplified track's number for a two-candidate Chinese Hans+Hant pair; `normalizeLanguage('zh-yue-…') === 'yue'`; zh `names` gains `简中, 簡中, 繁中, 国语, 國語, 普通话, 普通話, 华语, 華語, chs, cht` (not `aliases`).

- [ ] **Step 1: Write the failing tests** (fix-design.txt 5(c)): the pair in both orders, the untagged `zh-Hans`/`zh-Hant` pair, the test-mkv set `[eng Dialogue, chi 简体中文, chi 繁體中文, chi '简体中文 BStation']`, two untitled chi tracks -> null (unchanged), two simplified -> null, `trackLanguage` for `zh-yue`, `CHS`, `CHT`, `简中`, `繁中`, `國語`, `普通话`; the existing ambiguity test (spec line ~72) still holds; `tests/test_languages.py` still passes with the changed `languages.json`.
- [ ] **Step 2: Run; expect FAIL.** (`PUBLIC_CONVEX_URL=https://example.convex.cloud npx vitest run src/lib/render/track-choice.spec.ts src/lib/languages.spec.ts` in `web/`.)
- [ ] **Step 3: Implement** per fix-design.txt 5(b).
- [ ] **Step 4: Run** the two specs, `npm run check`, and `PYTHONPATH=. .venv/bin/python -m unittest tests.test_languages`; expect PASS.
- [ ] **Step 5: Commit** — `git add -A web/src learnsubs/langs/languages.json tests && git commit -m "Track pick: prefer simplified for a simplified/traditional pair; recognise more Chinese track names"`.

---

### Task 9: Traditional glyphs (fix 4)

**Files:**
- Create: `web/src/lib/render/han-script.ts`, `web/src/lib/render/han-script.spec.ts`
- Modify: `web/src/lib/languages.ts` (`scriptFont`, new `langTag`), `web/src/lib/render/Subtitles.svelte`, `web/src/lib/render/Player.svelte` (or wherever fix-design.txt 4(b) places the props), `web/src/lib/render/ass.ts`, `web/src/lib/languages.spec.ts`, `web/src/lib/render/ass.spec.ts`

**Interfaces:**
- Produces (fix-design.txt 4(b)): `hanScript(texts: Iterable<string>): 'Hans' | 'Hant' | null` (traditional if >= 10 traditional-pair hits and >= 4x the simplified hits, and the reverse; else null); `scriptFont(font, code, script?)`; `langTag(code, script) => 'zh-Hant' | code`; `Subtitles.svelte` `side(code, script)` uses both; `ass.ts` style font uses `scriptFont(th.font, lang, script)`.

- [ ] **Step 1: Write the failing tests** (fix-design.txt 4(c)): the Hant/Hans/null/mixed `hanScript` cases with the listed strings; `scriptFont('Noto Sans CJK JP','zh','Hant') === 'Noto Sans CJK TC'`, no script stays SC, `langTag` cases; `toAss` with a traditional script gives the TC font and the existing ja/ko/ar font cases in `ass.spec.ts` are unchanged.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** per fix-design.txt 4(b). Generate the ~100-pair literal from OpenCC `TSCharacters` over the kit's text and commit it as a literal (no runtime dependency in the web).
- [ ] **Step 4: Run** the specs, `npm run check` and `npm test` (the whole web suite, quick per CLAUDE.md); expect PASS. Screenshot the player on a traditional entry if a dev server is already available (prod entry 0039 version D, `qs73w290vbt2jc6hwmr4tcdsan8hry8b`, at 2:10.8; method in `work/chinese-pipeline/scripts/font.cjs`); otherwise state it was not done.
- [ ] **Step 5: Commit** — `git add -A web/src && git commit -m "Player: draw traditional Chinese with traditional glyphs"`.

---

## Handoff to the user (after Task 9)

Say what is ready to commit and push (CLAUDE.md), the held-out sync validation result (`sync-validation.txt`), and what only the user can do: deploy (a push to main), then re-run prod job E (the raw +35 s track) to confirm it is corrected rather than silent, and re-check a traditional entry's glyphs. Note the known side effect (adding a translation to an existing entry whose source has music-note lyric cues fails the rebuild check).
