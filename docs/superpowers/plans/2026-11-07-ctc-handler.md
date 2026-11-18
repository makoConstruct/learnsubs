# CTC Alignment Handler Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the MMS-only aligner with a generic CTC aligner driven by per-model specs and per-language target streams, with MMS kept as a registered spec and Japanese moving to `reazon-research/japanese-wav2vec2-large-rs35kh`.

**Architecture:** `learnsubs/ctc/` holds a stdlib-only registry (`models.py`), per-language streams (`streams/`), shared audio-piece helpers (`pieces.py`, lazy torch), the torch engine (`engine.py`) and the Modal app `learnsubs-ctc` (`remote.py`, one class per spec). `align.py` keeps the section orchestration on top of the engine; `serve.py`, `source_timing.py`, `__main__.py` and `quality/timing_cli.py` use `make_aligner`. Japanese becomes the default for `ja` only after two validation gates.

**Tech Stack:** Python 3.12, torch/torchaudio/transformers (pins from `uv.lock`), Modal (T4), unittest.

**Spec:** `docs/superpowers/specs/2026-11-07-ctc-handler-design.md`. Reference implementation of the engine, model specs and Japanese stream (to port, not to import): `/Users/jmz/git/learnsubs/work/ctc-ja/harness/` (`ctc.py`, `specs.py`, `streams.py`); results and facts: `/Users/jmz/git/learnsubs/work/ctc-ja/spike.md`.

## Global Constraints

- Safety: models load only via `Wav2Vec2ForCTC.from_pretrained(hf_id, revision=<40-char commit>, use_safetensors=True)`; never `trust_remote_code`, never a pickle checkpoint. Revisions are full commit SHAs resolved from the Hub.
- Model keys: `mms` (`MahmoudAshraf/mms-300m-1130-forced-aligner`, `cc-by-nc-4.0`, `commercial=False`, blank 0, stream `mms_roman`) and `reazon-ja` (`reazon-research/japanese-wav2vec2-large-rs35kh`, `apache-2.0`, `commercial=True`, blank 0, stream `ja_reazon`). Both: `star_lp=-2.0`, `chunk_s=30.0`, `context_s=2.0`, `gpu="T4"`, `usd_per_s=0.59/3600`. `mms`: `min_tokens=8`, `low_conf=0.15`. `reazon-ja`: `min_tokens=8`, `low_conf=0.07` (0.15 scaled by B's mean token probability 0.20 against MMS's 0.43; to be calibrated in Task 8).
- Routing: `LEARNSUBS_ALIGNER=<key>` (environment, read at call time) and `--model KEY` override the default; the default is `mms` for every language until Task 8 sets `ja` to `reazon-ja`. An unknown key raises `ValueError` naming the known keys.
- Environment variable name: `LEARNSUBS_ALIGNER`. Modal app: `learnsubs-ctc`; classes are named `Ctc_<key with - replaced by _>` and found by `modal.Cls.from_name("learnsubs-ctc", name)`.
- Hard cutover for code: `learnsubs/mms.py` and the `learnsubs-mms` app are removed; MMS support stays as the `mms` spec (exception to the hard-cutover rule, by the user's decision).
- Torch-free modules (`ctc/models.py`, `ctc/streams/*`, `ctc/pieces.py`, `ctc/remote.py`, `serve.py`) import only the standard library and `modal` at top level; `torch`, `transformers`, `numpy`, `soundfile`, `huggingface_hub` only inside functions. `./deploy --test` and `modal deploy -m` run without them.
- The Qwen commit `c39959d` and `learnsubs/qwen_align.py` stay untouched.
- Never push or deploy. No translatable site messages are added (print/log text only).
- Narrow test command (project venv, worktree code): `PYTHONPATH=. /Users/jmz/git/learnsubs/.venv/bin/python -m unittest tests.<module> -v`. Final gate: `./deploy --test` (no torch, no soundfile).

## Review Focus

- A target id equal to the blank (B's blank is the vocab's `<unk>`, id 0) must never reach `forced_align`; a word with no representable character is untargeted, not crashing (Tasks 2, 3).
- Column pruning: every target id is inside the kept columns, a mismatch fails loudly, and the pruned table gives the same alignment as the full one (Tasks 3, 5).
- A cue whose words all have no targets, or only two tokens (the stars), is skipped and interpolated by `finish`, never an assertion (Task 3).
- A stale emissions cache from another model or another column set is never reused (Task 5).
- Inline readings at cue edges, unmatched `(` or `)`, and several groups in one cue (Task 2).

---

### Task 1: Registry and routing

**Files:**
- Create: `learnsubs/ctc/__init__.py`, `learnsubs/ctc/models.py`, `tests/test_ctc_models.py`

**Interfaces:**
- Produces: `models.ENV = "LEARNSUBS_ALIGNER"`; `models.ModelSpec` (frozen dataclass: `key, hf_id, revision, license, commercial, blank, stream, min_tokens, low_conf; star_lp=-2.0, chunk_s=30.0, context_s=2.0, gpu="T4", usd_per_s=0.59/3600`); `models.REGISTRY: dict[str, ModelSpec]`; `models.DEFAULT: dict[str, str]` (language code -> key; empty now); `models.for_language(code: str, force: str | None = None) -> ModelSpec` (precedence: `force`, then the environment variable, then `DEFAULT.get(code, "mms")`); `models.non_commercial_languages(spoken: list[str]) -> list[str]`.

- [ ] **Step 1: Write the failing tests** in `tests/test_ctc_models.py`: `test_every_spoken_language_routes_to_a_registered_spec` (iterate `langs.SPOKEN`); `test_default_is_mms_for_every_language_for_now`; `test_force_beats_environment_beats_default` (use `patch.dict(os.environ, ...)`); `test_unknown_key_names_the_known_keys` (`assertRaisesRegex(ValueError, "mms")`); `test_non_commercial_languages_lists_languages_whose_spec_is_not_commercial`; `test_specs_are_pinned_to_full_commit_shas` (`re.fullmatch(r"[0-9a-f]{40}", spec.revision)`); `test_registry_values_match_the_spec` (blank, star_lp, min_tokens, low_conf, licenses, `commercial` flags from Global Constraints).
- [ ] **Step 2: Run; expect ImportError** (`learnsubs.ctc` missing).
- [ ] **Step 3: Implement** `models.py`. Resolve both revisions with `huggingface_hub.HfApi().model_info(hf_id).sha` (record the `reazon-ja` one, which the spike saw as `2162c9e`; for `mms`, the commit now on `main`), and put the 40-char SHAs in the file with a one-line comment saying when they were resolved. Imports: standard library only.
- [ ] **Step 4: Run the tests; expect PASS.**
- [ ] **Step 5: Commit** — `git add learnsubs/ctc tests/test_ctc_models.py && git commit -m "CTC handler: model registry and routing"`.

---

### Task 2: Target streams

**Files:**
- Create: `learnsubs/ctc/streams/__init__.py`, `learnsubs/ctc/streams/mms_roman.py`, `learnsubs/ctc/streams/ja_reazon.py`, `tests/test_ctc_streams.py`

**Interfaces:**
- Consumes: `models.ModelSpec` (Task 1); `learnsubs.text.Word`.
- Produces: `streams.Targets` (dataclass: `ids: list[list[int]]`, one id list per word, empty when the word is not targeted; `borrow: dict[int, int]`, word index -> index of the word whose span it takes after alignment); `streams.STREAMS: dict[str, Callable[[list[Word], dict[str, int], int], Targets]]` called as `STREAMS[spec.stream](words, vocab, spec.blank)`; `streams.load_vocab(spec: ModelSpec) -> dict[str, int]` (reads `vocab.json` with `huggingface_hub.hf_hub_download(spec.hf_id, "vocab.json", revision=spec.revision)`, imported inside the function). No stream ever returns the `blank` id as a target.

- [ ] **Step 1: Write the failing tests** (`MmsRomanTest`, `JaReazonTest`) with a small synthetic vocab dict containing the characters and multi-character tokens each test needs, plus `Word` objects built by a helper:
  - `mms_roman`: characters of `Word.roman` map to ids; characters not in the vocab are skipped; `borrow` is empty.
  - `ja_reazon`: NFKC (`３２７` and `ＡＩ` encode as digits / lowercase `ai`); greedy longest match picks `ということです` over its parts; `。 、 ? ! ▁` are dropped; a word with a character outside the vocab is encoded from `Word.kana` instead; a word where even that fails gets `[]`; **no id equals the blank id** (put `<unk>` at id 0 in the synthetic vocab and include an unknown character); a cue whose every word is untargetable returns all-empty ids without raising.
  - Inline readings, using the six real examples from the spike's Findings (words as `lang.tokenize` produces them for `切れ者(もん)`, `南新浜(みなみにいはま)４区`, `水仙(すいせん)と`, `脳潜入(ブレインダイビング)`, `洗脳装置(ゴーストコントローラー)`, `ライン４(フォー)に`; build them with `langs.get("ja").tokenize(langs.get("ja").clean(text))` and skip these tests when `fugashi` is not importable): the reading words (after the word containing `(` up to and including the word containing `)`) are targeted; the word containing `(` and the contiguous words before it that are not entirely kana are untargeted and `borrow` points each at the first reading word; a pure-kana word before `(` is not borrowed unless it is the `(` word itself. Also: an unmatched `(` (no `)` in the cue) leaves everything targeted as written; two groups in one cue are handled independently; a `(` at the very start borrows nothing.
- [ ] **Step 2: Run; expect FAIL** (modules missing).
- [ ] **Step 3: Implement** the streams per the spec's "Japanese stream" section and the harness (`/Users/jmz/git/learnsubs/work/ctc-ja/harness/specs.py`, class `Reazon`, stream `surface_fb`, and `streams.py`). `ja_reazon`: NFKC of `Word.core`, lowercase Latin, longest-match over `vocab` (longest key length computed once per vocab), skip ids equal to `blank` and the dropped punctuation tokens. The reading-group handling is a separate function `inline_readings(words) -> (reading_idx: set[int], borrow: dict[int, int])` in the same module.
- [ ] **Step 4: Run the tests; expect PASS.**
- [ ] **Step 5: Commit** — `git add learnsubs/ctc/streams tests/test_ctc_streams.py && git commit -m "CTC handler: target streams for MMS and Japanese"`.

---

### Task 3: Pieces and the engine

**Files:**
- Create: `learnsubs/ctc/pieces.py`, `learnsubs/ctc/engine.py`, `tests/test_ctc_engine.py`

**Interfaces:**
- Consumes: `models.ModelSpec`, `streams.Targets`, `streams.STREAMS`.
- Produces:
  - `pieces.pieces(n: int, chunk_s: float, context_s: float) -> list[tuple[int, int, int, int]]` (as `mms.pieces`); `pieces.piece_logprobs(model, x, pre: int, keep: int, columns: list[int] | None, device: str = "cpu")` (as `mms.piece_logprobs`: normalise, `log_softmax` over the full vocabulary, trim to the piece, then keep only `columns`); `pieces.flac(x) -> bytes`; `pieces.decode(res: bytes)`. Torch, numpy and soundfile are imported inside the functions.
  - `engine.load_model(spec, device="cpu")`; `engine.CtcAligner(spec: ModelSpec, vocab: dict[str, int], remote: bool = True, model=None)` with attributes `gpu_seconds: float`, `usd_per_s: float`; methods `plan_columns(cues_words) -> list[int]` (sorted, the blank first, then the union of all target ids), `emissions(audio, columns) -> tuple[Tensor, float]` (T x (len(columns)+1) with the `<star>` column last; `frame_s`; the remote call is `_remote_fn(spec)(batch, columns)` from Task 4, imported lazily), `targets(words) -> tuple[list[int], list[int], dict[int, int]]` (tokens as local column indices with the star at both ends, owner list as in `align.py`, and `borrow`), `path_logprob`, `estimate_offsets(em, frame_s, cues_words)`, `align_cue(em, frame_s, start_s, end_s, words)` (also applies `borrow`: each borrowing word copies `start`, `end`, `score` from the word it points to), and static `finish(words, start_s, end_s)`. Algorithms move from `learnsubs/align.py` and `work/ctc-ja/harness/ctc.py` unchanged except: the blank is `spec.blank` mapped to its local column, `star_lp`, `min_tokens`, `PAD_S` stay module constants/`spec` fields as in the spec.

- [ ] **Step 1: Write the failing tests** in `tests/test_ctc_engine.py` (skipped with `unittest.skipUnless(importlib.util.find_spec("torch"), ...)`; tokenise nothing: build `Word`s by hand and a toy spec/vocab/stream): `test_align_cue_places_words_at_the_frames_their_tokens_peak` (synthetic peaky log-prob table with known token frames; expected word starts to the frame); `test_estimate_offsets_recovers_a_one_second_shift` (cues listed 1.0 s early); `test_pruned_columns_give_the_same_alignment_as_the_full_table` (compute on full columns and on `plan_columns`; identical word times); `test_a_target_outside_the_kept_columns_raises`; `test_words_with_no_targets_are_skipped_and_interpolated_by_finish`; `test_borrow_copies_the_readings_span`; `test_a_cue_too_short_for_its_tokens_is_left_unaligned` (frames fewer than tokens: no assertion error). Pure-Python tests that need no torch: `pieces.pieces` on a few lengths, and `plan_columns` (put these in a separate class not skipped).
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** `pieces.py` and `engine.py`; port from `learnsubs/align.py` and `learnsubs/mms.py` (read both) and the harness. Keep behaviour identical for the `mms` spec: that is checked in Task 7.
- [ ] **Step 4: Run the tests; expect PASS** (with the project venv, which has torch).
- [ ] **Step 5: Commit** — `git add learnsubs/ctc tests/test_ctc_engine.py && git commit -m "CTC handler: audio pieces and the generic engine"`.

---

### Task 4: The Modal app

**Files:**
- Create: `learnsubs/ctc/remote.py`, `tests/test_ctc_remote.py`
- Modify: `tests/test_pins.py`

**Interfaces:**
- Consumes: `models.REGISTRY`, `pieces.piece_logprobs`, `pieces.decode`.
- Produces: Modal app `learnsubs-ctc` (`remote.APP_NAME`); `remote.PACKAGES` (`==` pins matching `uv.lock`: `torch`, `transformers`, `soundfile`, `numpy`, `certifi`, `huggingface-hub`); one class per spec named `Ctc_<key with - replaced by _>` (`Ctc_mms`, `Ctc_reazon_ja`), each with method `logprobs(batch: list[tuple[bytes, int, int]], columns: list[int]) -> list[bytes]`; `remote.class_name(spec) -> str`; `remote._remote_fn(spec)` -> `modal.Cls.from_name(APP_NAME, class_name(spec))().logprobs`.

- [ ] **Step 1: Write the failing tests**: in `tests/test_pins.py` replace the `mms` import with `from learnsubs.ctc import remote` and check `remote.PACKAGES` against the lockfile exactly as it did for `mms.PACKAGES`; in `tests/test_ctc_remote.py`: `test_one_class_per_registered_spec` (module attributes `Ctc_mms` and `Ctc_reazon_ja` exist and every registry key has one), `test_class_names_follow_the_rule`, `test_importing_remote_needs_only_modal` (import in a subprocess with `-I -c` and a `sys.modules` guard that makes `torch`, `numpy`, `transformers` and `soundfile` unimportable).
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** `remote.py` following `learnsubs/mms.py` (image: debian_slim 3.12, `pip_install(*PACKAGES)`, weights baked with `run_function`, `add_local_python_source("learnsubs")`, `@app.cls(gpu=spec.gpu, scaledown_window=10, timeout=900, max_containers=4)` with `@modal.enter()` loading via `engine.load_model(spec, device)` (import `engine` inside the method: it imports torch at top level) and `@modal.method() logprobs`, which for each `(flac, pre, keep)` decodes the audio, calls `piece_logprobs(..., columns, device)` and returns `np.save`d fp16 bytes). Build the classes with a factory called once per registry entry and assign each result to a module global with `__qualname__` set to its name. Modal only discovers classes that are module attributes; check `remote.app.registered_classes` lists both after import, and say in the report that the first real proof is the user's deploy.
- [ ] **Step 4: Run the tests; expect PASS.**
- [ ] **Step 5: Commit** — `git add learnsubs/ctc/remote.py tests && git commit -m "CTC handler: learnsubs-ctc Modal app, one class per model"`.

---

### Task 5: Integrate with align.py and the callers; remove mms.py

**Files:**
- Modify: `learnsubs/align.py`, `learnsubs/serve.py`, `learnsubs/source_timing.py`, `learnsubs/__main__.py`, `learnsubs/quality/timing_cli.py`, `tests/test_pipeline.py`, `tests/test_source_timing.py`
- Delete: `learnsubs/mms.py`
- Create: `tests/test_align_ctc.py`

**Interfaces:**
- Consumes: everything from Tasks 1-4.
- Produces: `align.make_aligner(lang, remote: bool = True, force: str | None = None) -> engine.CtcAligner` (resolves `models.for_language(lang.code, force)`, loads the vocab with `streams.load_vocab`); `align_section(aligner, d, lang, separate=False, spend=...)` unchanged in signature, now: builds targets for every cue, `columns = aligner.plan_columns(cues_words)`, emissions cache file `emissions_<audio stem>_<spec.key>.pt` holding `(em, frame_s, columns)` and reused only if the stored `columns` equal the current ones and the cache is newer than the audio; `realign_separated` uses `spec.context_s`, `spec.low_conf`; `serve.align_engine(lang) -> str` (the routed spec's `key`; imports only `ctc.models`); `serve.ENGINES` loses `"align"` and gains nothing else; `source_engine` uses `align_engine`; the align stage's spend is `aligner.gpu_seconds * aligner.usd_per_s` and `T4_USD_PER_S` is deleted; `--local` keeps meaning "in-process on the CPU"; `__main__` passes `--model=KEY` (the existing `opt` parsing handles `--model=KEY`) to the align stage via `LEARNSUBS_ALIGNER`; `quality/timing_cli.acoustic_inputs` uses `make_aligner(lang_stub, remote=False, force="mms")` and records `spec.hf_id` / `spec.revision` as provenance.

- [ ] **Step 1: Write the failing tests.** `tests/test_align_ctc.py` (skipped without torch): `test_a_section_writes_the_aligned_contract_for_the_mms_stream` (temp section directory, French `src.srt`, a wav, an aligner whose `emissions` is replaced with a synthetic table; assert the `src_aligned.json` shape unchanged: cues, words with `start`/`end`/`score`, `offset_stats`); `test_cache_is_not_reused_with_different_columns` and `test_cache_is_not_reused_for_another_model_key`. `tests/test_pipeline.py`: the stub `learnsubs.align` module becomes `SimpleNamespace(make_aligner=lambda lang, remote=True, force=None: SimpleNamespace(gpu_seconds=gpu_seconds, usd_per_s=0.59 / 3600), align_section=align)`; `test_done_names_each_layer_with_its_engine_and_counts` expects `serve.align_engine(LANG)`; add `test_the_environment_switch_names_the_forced_model` (`LEARNSUBS_ALIGNER=reazon-ja` -> `"reazon-ja"` in `source_engine`); `test_reading_aids_and_gpu_time_are_separate_kinds` still sees `("align", 0.59, False)` for 3600 s. `tests/test_source_timing.py`: stub `Aligner=...` becomes `make_aligner=...`; add `test_model_flag_sets_the_environment_switch`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** Port the orchestration, keeping `cue_conf`, `realign_separated`, `main`; delete `Aligner` from `align.py` (its methods now live in the engine) and delete `learnsubs/mms.py`; move `SR` to `pieces.SR` and fix all imports (`grep -rn "mms" learnsubs tests`). `source_timing.main` creates one aligner per spec key as sections need them.
- [ ] **Step 4: Run** `tests.test_align_ctc`, `tests.test_pipeline`, `tests.test_source_timing`, `tests.test_ctc_models`, `tests.test_ctc_streams`, `tests.test_ctc_engine`, `tests.test_pins`, then `./deploy --test`; expect all PASS and no remaining reference to the deleted module (`grep -rn "learnsubs.mms\|from . import mms\|from .. import mms" learnsubs tests` empty).
- [ ] **Step 5: Commit** — `git add -A learnsubs tests && git commit -m "CTC handler: align.py and callers on the engine; mms.py replaced by the mms spec"`.

---

### Task 6: Deploy wiring and docs

**Files:**
- Modify: `web/scripts/deploy-release.ts:94` (apps list), `deploy` (header line 8), `CLAUDE.md` (Shipping to prod), `README.md` (lines 31-33 and 53), `learnsubs/serve.py` (Deploy docstring line), `learnsubs/__main__.py` (docstring)

**Interfaces:**
- Consumes: module `learnsubs.ctc.remote`, app `learnsubs-ctc`, `models.non_commercial_languages`.

- [ ] **Step 1:** In `deploy-release.ts` set the list to `['learnsubs.ctc.remote', 'learnsubs.serve']` and the comment to "The CTC GPU app first: the pipeline's alignment calls it by name." Check `grep -rn "learnsubs.mms" web` for any spec asserting the old list and update it.
- [ ] **Step 2:** Update `deploy`, `CLAUDE.md`, `README.md`, and the docstrings: the apps are `learnsubs-ctc` and `learnsubs-pipeline`; list the aligner models and which languages still use non-commercial MMS (derived from `models.non_commercial_languages(langs.SPOKEN)`, written in the README as a sentence, not a table); document `--model KEY`, `LEARNSUBS_ALIGNER` and that MMS stays registered for testing and development; state plainly that MMS weights are CC-BY-NC-4.0.
- [ ] **Step 3: Run** `cd web && npm run check && npm test` and `./deploy --test`; expect PASS.
- [ ] **Step 4: Commit** — `git add -A web/scripts deploy CLAUDE.md README.md learnsubs && git commit -m "CTC handler: deployed with the pipeline, documented"`.

---

### Task 7: Gate 1, equivalence with the old MMS pipeline (verification, not committed)

**Files:**
- Create (not committed): `/Users/jmz/git/learnsubs/work/ctc-handler/equivalence.py`, `equivalence.md`

- [ ] **Step 1:** Create a second worktree of the commit before Task 5 under `/Users/jmz/git/learnsubs/work/ctc-handler/old` (`git worktree add --detach <path> <base commit>`; remove it afterwards). Run the OLD `Aligner(remote=False)` pipeline pieces (emissions, `estimate_offsets`, `align_cue`, `finish`) and the NEW engine with the `mms` spec on the same 5-minute Japanese excerpt used in the spike (as_srt-processed subtitles; data in `/Users/jmz/git/learnsubs/work/qwen-aligner/` and `/Users/jmz/git/learnsubs/work/ctc-ja/`) on base, +1.5 s, -1.5 s and drift variants.
- [ ] **Step 2:** Report the number of words whose start or end differs and the number of cues whose offset differs, per variant. Expected: 0 differences everywhere (fp16 rounding is applied identically before and after column pruning). Any difference is a Task 3 or 5 defect: report it with the first example and stop.

---

### Task 8: Gate 2, held-out Japanese, then the default

**Files:**
- Modify (only if the gate passes): `learnsubs/ctc/models.py` (`DEFAULT`), `tests/test_ctc_models.py`, `README.md`

- [ ] **Step 1 (needs the user's yes first: about $0.01 of MAI):** Cut a ~5-minute dialogue-heavy excerpt of Ghost in the Shell episode 2 (`/Volumes/aux/test_media`, Japanese audio stream 1; native SDH stream 14; held-out set per `/Users/jmz/git/learnsubs/work/quality-input/ghost-in-the-shell/README.txt`), pass the subtitles through `serve.as_srt`, and make a MAI word-timestamp transcript with `learnsubs/transcribe.py` (key: `OPENROUTER_API_KEY` in `/Users/jmz/git/learnsubs/.env`; never print it).
- [ ] **Step 2:** Run the `mms` and `reazon-ja` specs through the committed code (`make_aligner(lang, remote=False, force=key)`) on the base, +1.5 s, -1.5 s and drift variants; report, as in `work/ctc-ja/spike.md`, the words timed, median |Δ| to MAI, share within 300 ms of MAI (loose and strict), shift recovery, CPU seconds, and the share of cues below each model's `low_conf` (to calibrate B's value).
- [ ] **Step 3 (gate):** If `reazon-ja` is within about 3 points of MMS's agreement with MAI and recovers shifts on at least 90% of cues: set `DEFAULT = {"ja": "reazon-ja"}`, update `test_default_is_mms_for_every_language_for_now` to `test_japanese_defaults_to_reazon_and_the_rest_to_mms`, adjust `reazon-ja`'s `low_conf` if the calibration says so, update the README's non-commercial list, and commit — `git commit -m "CTC handler: Japanese defaults to the ReazonSpeech model"`. If it fails: change nothing, write the numbers in `/Users/jmz/git/learnsubs/work/ctc-handler/heldout.md` and report to the user.

---

## Handoff to the user (after Task 8)

Say what is ready to commit and push (CLAUDE.md), and list what only the user can do: deploy (CI or `./deploy pipeline`) which creates `learnsubs-ctc` (`Ctc_mms`, `Ctc_reazon_ja`); the first real Modal run of both classes (the dynamically created classes and the baked weights are unproven until then); optionally delete the unused `learnsubs-mms` app; `LEARNSUBS_ALIGNER=mms` in the Modal secret `learnsubs` as the switch back (`modal secret create` replaces a secret, so list its existing keys first). Say plainly which languages still use non-commercial MMS.
