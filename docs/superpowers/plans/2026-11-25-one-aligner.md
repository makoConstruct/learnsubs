# One Forced Aligner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every spoken language is aligned by Omnilingual ASR's 300M CTC model, loaded from its official safetensors into `Wav2Vec2ForCTC`; MMS, `reazon-ja` and the parked Qwen aligner are removed.

**Architecture:** The new model is a second registry entry first, reachable only by `force`, so every gate is measured on committed code beside the old aligners. Words carry the text the model would write (`Word.written`), a new stream turns it into token ids with an any-letter token for what the vocabulary lacks, and the engine renormalises the table, adds the any-letter columns and a tail to word ends. Thresholds and the shift estimate are then set by measurement, the 13 unmeasured languages are checked, and only then are the languages routed and the old models deleted.

**Tech Stack:** Python 3.12, torch 2.14.1, torchaudio, transformers 5.18.0 (`Wav2Vec2ForCTC`), safetensors, huggingface-hub, Modal; `unittest` run by `./deploy --test`.

**Spec:** `docs/superpowers/specs/2026-11-25-one-aligner-design.md`. Spike record: `/Users/jmz/git/learnsubs/work/aligner-replace/results.md` (its `harness/port.py` holds the tensor rename).

## Global Constraints

- Spec key `omniasr-300m-v2`; `hf_id` `hf-audio/omniasr-ctc-300m-v2`; `revision` `fb9c4942543c9f3dbfa09df7d448618dd47cd1b5`; licence `apache-2.0`; blank id 0; 10,288 outputs; 30 s pieces, 2 s context, no padding; T4.
- Weights from safetensors only, at the pinned commit; no pickle, no `trust_remote_code`, no new dependency. `uv.lock` and `ctc/remote.PACKAGES` do not change.
- `learnsubs/serve.py`, `learnsubs/ctc/models.py` and `learnsubs/ctc/remote.py` import without torch.
- Synthetic columns (the two any-letter columns, the `<star>`) are made by the client after the model's columns arrive; the app and the relay never see their ids.
- Nothing is pushed or deployed. Nothing paid is run by a task except Task 7, capped at $0.25.
- Comments and docstrings in the repository's style: what the code does and what it was set on, with figures; no model's name where a spec field says it.
- Commit messages in the repository's style: one sentence saying what is now true and why.
- Site text: only `web/src/lib/i18n/messages/en/site.json`'s `site.ai.built` changes, to the exact words in Task 10.
- Scratch (harness, emission tables, logs) goes in this worktree's `work/aligner-gates/` (git-ignored). Read-only inputs: `/Users/jmz/git/learnsubs/work/debug/<run>/` and `/Users/jmz/git/learnsubs/work/aligner-replace/`.
- Tests: `./deploy --test` (the offline suite; torch tests skip without torch) and, with torch, `/Users/jmz/git/learnsubs/.venv/bin/python -m unittest tests.<module> -v` run from the worktree with `PYTHONPATH=.`.

## Review Focus

1. A word with no character the vocabulary has (an emoji, a rare Han character, a Hindi number) inside an otherwise ordinary line: it is timed by any-letter tokens, scores 0.0, and the line's other words keep their times (Task 4's `test_a_word_of_only_any_letter_tokens_is_timed_and_scores_nothing`).
2. A line of nothing but such words: it is aligned, not skipped as untargeted, and is never "heard" (Task 4's `test_a_line_of_only_any_letter_tokens_is_never_heard`).
3. Subtitles for another film: the fit check still refuses them on the new score (Task 5's gate 6 and `test_check_alignment_refuses_low_fit_and_low_confidence` at the new floor).
4. Pointed Hebrew or vowelled Arabic in a subtitle file: the points are dropped for the aligner and the shown text keeps them (Task 3's `test_points_are_dropped_for_the_aligner_only`).
5. A stale emissions cache made by an older table layout: it is not reused (Task 4's `test_cache_is_not_reused_for_another_table_layout`).

---

### Task 1: Gate harness and production's figures (controller, scratch only)

**Files:**
- Create (git-ignored): `work/aligner-gates/gate.py`, `work/aligner-gates/production.json`

**Interfaces:**
- Produces: `python work/aligner-gates/gate.py RUN ...` (runs named as in the spike's `common.RUNS`: `as1 as2 ru1 ru2 ko1 ko2 he1 he2 zh1 zh2 zh3 ja1 ja2 ja3`; no argument: all 14). It builds the aligner with `align.make_aligner(lang, remote=False, force=KEY)` (after Task 9, without `force`), makes or reuses the run's emissions under `work/aligner-gates/em/`, runs the spike's `common.align_all`, and prints for each film, beside production's figure and the gate's bar, PASS or FAIL: word starts, line starts, stored word ends and last words of lines within 100 ms (gate 2); the median of shift minus the model-free shift and the before-cue share (gate 3); the share of judged lines heard (gate 5). `gate.py hidden RUN` is gate 4; `gate.py swapped RUN` aligns each line with the text of the line 7 places on and prints the share of words scoring `HEARD` or more (gate 5); `gate.py parity` is gate 1.
- `production.json`: the same measures from the spike's stored production results (`work/aligner-replace/out/<run>/mms.json` or `reazon-ja.json`).

- [ ] **Step 1:** Write `gate.py` from the spike's `common.py`, `summary.py`, `shifts.py`, `ends2.py`, `masked.py` and `port.py`, importing the project's stream and loader in place of `cand.py`.
- [ ] **Step 2:** Write `production.json`; check it reproduces results.md's table (English S01E01 word starts 90.3, line starts 81.6).

### Task 2: The model's spec and loader

**Files:**
- Create: `learnsubs/ctc/omniasr.py`
- Modify: `learnsubs/ctc/models.py` (new fields, new entry), `learnsubs/ctc/engine.py` (`load_model`), `learnsubs/ctc/streams/__init__.py` (`load_vocab` unchanged in behaviour; see step 4)
- Test: `tests/test_ctc_omniasr.py`, `tests/test_ctc_models.py`

**Interfaces:**
- Produces:
  - `ModelSpec` fields `layout: str = "wav2vec2"` (how the repository names its tensors; `"omniasr"` for this one), `renorm: bool = False`, `tail_s: float = 0.0`, `wide: float = 1.0` (Task 4 reads the last three).
  - `REGISTRY["omniasr-300m-v2"]` with the Global Constraints' values, `stream="written"`, `layout="omniasr"`, `renorm=True`, `tail_s=0.08`, `wide=3.0`, `min_tokens=8`, `low_conf=0.15`, `commercial=True`. No language routes to it yet: `for_language(code, force="omniasr-300m-v2")` returns it.
  - `omniasr.renamed(names: Iterable[str]) -> dict[str, str]`: each of the repository's tensor names to its `Wav2Vec2ForCTC` name; the position convolution's `...encode_positions.conv.weight` maps to `wav2vec2.encoder.pos_conv_embed.conv.parametrizations.weight.original1`. Raises `KeyError` naming a tensor it has no place for. Standard library only.
  - `omniasr.shape(shapes: Mapping[str, tuple[int, ...]]) -> dict`: the `Wav2Vec2Config` keyword arguments read off the tensors' shapes (as `config()` in the spike's `port.py`: stable layer norm, layer-normed feature extractor with bias, seven convolutions, no dropout or masking, `pad_token_id=0`).
  - `omniasr.load(path: Path) -> Wav2Vec2ForCTC`: reads a `model.safetensors`, renames, adds `...weight.original0` as the weight's norm over dimensions 0 and 1 (kept), loads; raises `ValueError` if a tensor is unexpected or any name but `wav2vec2.masked_spec_embed` is missing.
  - `engine.load_model(spec, device="cpu")`: for `layout == "omniasr"`, `omniasr.load(hf_hub_download(spec.hf_id, "model.safetensors", revision=spec.revision))`; otherwise as today.

- [ ] **Step 1: Write the failing tests** in `tests/test_ctc_omniasr.py`:
  - `test_every_tensor_has_a_place`: `renamed` over the 422 names listed in the test (generate them: 7 `subsampling.conv_layers.N.{conv,layer_norm}.{weight,bias}`, `subsampling.{layer_norm,projection}.{weight,bias}`, `encode_positions.conv.{weight,bias}`, 24 layers of 16 tensors, `layer_norm.{weight,bias}`, `ctc_head.{weight,bias}`, all under `model.audio_tower.` but the head) returns 422 distinct names, none starting `model.`.
  - `test_an_unknown_tensor_is_an_error`: `renamed(["model.audio_tower.new_thing.weight"])` raises `KeyError`.
  - `test_the_shape_is_read_off_the_tensors`: `shape` of a two-layer, hidden-64 set of shapes gives `num_hidden_layers == 2`, `hidden_size == 64`, `vocab_size` the head's rows, `num_conv_pos_embedding_groups == 64 // pos.shape[1]`.
  - `test_a_model_loaded_from_the_ports_names_gives_the_same_output` (skipped without torch and transformers): build a small `Wav2Vec2ForCTC` from `shape(...)`-style arguments with a seeded init, write its state dict under the port's names (the inverse of `renamed`, the position weight written whole via `model.wav2vec2.encoder.pos_conv_embed.conv.weight`) to a temporary safetensors file, `omniasr.load` it, and assert `torch.allclose(a(x).logits, b(x).logits, atol=1e-5)` on one second of seeded noise.
  - `test_a_missing_tensor_is_an_error` (same skip): the file without `ctc_head.bias` raises `ValueError`.
  - In `tests/test_ctc_models.py`: `test_the_new_spec_is_registered_and_pinned` asserting the Global Constraints' values and that no language's default is it.
- [ ] **Step 2:** Run `./deploy --test` and the torch tests; expect the new tests to fail on the missing module.
- [ ] **Step 3:** Implement `omniasr.py`, the spec fields and entry, and `load_model`'s branch.
- [ ] **Step 4:** `tests/test_ctc_models.py`'s `test_outputs_are_the_models_vocab_size` reads a cached `config.json`'s `vocab_size`; make it hold for the new repository too (its `config.json` has `vocab_size: 10288`).
- [ ] **Step 5:** Run both suites; expect green.
- [ ] **Step 6:** Commit.
- [ ] **Step 7 (controller): gate 1.** `gate.py parity`: best column the same in at least 99.9% of frames, no difference over 0.01 among log-probs over -10, on four pieces of `as1`.

### Task 3: What the model would write, and the stream

**Files:**
- Modify: `learnsubs/text.py` (`Word.written`), `learnsubs/langs/spaced.py`, `learnsubs/langs/zh.py`, `learnsubs/langs/yue.py`, `learnsubs/langs/ja.py`, `learnsubs/langs/ko.py` (wherever a `Word`'s `roman` is set), `learnsubs/ctc/streams/__init__.py`
- Create: `learnsubs/ctc/streams/written.py`
- Test: `tests/test_ctc_streams.py`, `tests/test_languages.py` (or the language's own test file where `roman` is tested today)

**Interfaces:**
- Produces:
  - `Word.written: str = ""` (last field): the word as the aligner's model writes it, set wherever `roman` is set, from the same text `roman` is made from (so a number is already spelled out as said, a Cantonese word is what it says): NFC, lowercased; letters, marks and an apostrophe inside the word only; Hebrew points (U+0591 to U+05C7) and Arabic marks (U+064B to U+065F, U+0670) removed. Japanese: the word's core, NFKC.
  - `spaced.as_written(text: str) -> str`: that normalisation, for any tokenizer to call.
  - `streams.ANY = -1`: in `Targets.ids`, a character with no token (the engine gives it an any-letter column, Task 4). `Targets.ids` docstring: never the blank id; `ANY` for a character the vocabulary lacks.
  - `streams.written.targets(words, vocab, blank) -> Targets` (`STREAMS["written"]`): each character of `w.written` (of `w.core`, lowercased, where `written` is empty) to its id; a Han character the vocabulary lacks is tried in the other script's form (`han_scripts`' tables, as the layers convert); a character still without an id is `ANY`. A space is never a target.
  - `streams.written.targets_ja(words, vocab, blank) -> Targets` (`STREAMS["written_ja"]`): `ja_reazon`'s rules over this vocabulary (NFKC and lowercase, longest match, `DROP`, `w.said or w.core`, the whole word from `w.above` where a character is missing, inline readings and `borrow`); a word still missing a character after the kana fallback gets `ANY` for it.
  - `models.for_language("ja", force="omniasr-300m-v2")` returns the spec with `stream="written_ja"` (`dataclasses.replace`); every other language gets `"written"`.
- Consumes: `REGISTRY["omniasr-300m-v2"]` (Task 2).

- [ ] **Step 1: Write the failing tests** (`tests/test_ctc_streams.py`, new classes `WrittenTest`, `WrittenJaTest`; the vocabulary helper is the file's `char_vocab`):
  - `test_a_word_is_its_written_characters`: `word("Don't", written="don't")` over a vocabulary of `d o n ' t` gives those five ids.
  - `test_a_character_the_vocabulary_lacks_is_any`: `written="añb"` with no `ñ` gives `[a, ANY, b]`.
  - `test_a_han_character_is_tried_in_the_other_script`: `written="學"` over a vocabulary with only `学` gives `学`'s id; with neither, `[ANY]`.
  - `test_a_word_without_written_falls_back_to_its_core_lowercased`.
  - `test_punctuation_and_spaces_are_never_targets`: `written` is trusted to hold none; a stray `" "` or `"-"` in it gives no id and no `ANY`.
  - `WrittenJaTest`: the existing `JaReazonTest` and `InlineReadingsTest` cases run against `written.targets_ja` (move them), plus `test_a_character_missing_even_from_the_kana_is_any`.
  - Language tests: `test_points_are_dropped_for_the_aligner_only` (Hebrew `שָׁלוֹם` tokenizes to a word whose `surface` keeps its points and whose `written` is `שלום`; Arabic `كِتَاب` to `كتاب`); `test_numbers_are_written_out_in_the_language` (`spaced` Russian `15` has `written == "пятнадцать"`; Chinese `3点` has `written` beginning `三`); `test_hindi_keeps_its_vowel_signs` (`पता` keeps `ा`); `test_english_keeps_its_apostrophe_and_loses_its_hyphen` (`well-known` -> `wellknown`, `don't` -> `don't`); `test_a_cantonese_word_is_written_as_it_is_said` (a digit read as Hong Kong speech says it, the same text `roman` is made from).
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Implement. `mms_roman` and `ja_reazon` stay registered until Task 9.
- [ ] **Step 4:** Check what reads a `Word` back from `src_aligned.json` or compares word dicts exactly (`grep -rn "asdict\|Word(\*\*" learnsubs tests`): the new field must not break a reader or a fixture; regenerate a generated fixture the way its header says (`tests/events.json`: `EVENTS=write`).
- [ ] **Step 5:** Run both suites; expect green.
- [ ] **Step 6:** Commit.

### Task 4: The engine: any-letter columns, the renormalised table, the tail, wide characters

**Files:**
- Modify: `learnsubs/ctc/engine.py`, `learnsubs/align.py` (`emissions`' cache check)
- Test: `tests/test_ctc_engine.py`, `tests/test_align_ctc.py`

**Interfaces:**
- Consumes: `streams.ANY`, the spec fields `renorm`, `tail_s`, `wide` (Tasks 2, 3).
- Produces (for every spec; the old ones never emit `ANY` and have `renorm=False`, `tail_s=0`, `wide=1`):
  - The emission table is `T x (C + 3)`: the kept columns, two any-letter columns, the `<star>` last. `CtcAligner.any = (C, C + 1)`, `CtcAligner.star = C + 2`, set by `set_columns`.
  - `engine.renormalised(lp: Tensor, blank: int) -> Tensor` (columns as kept, `blank` its column index): `lp - logsumexp(lp, 1)`, then every column but the blank's less `log(1 - p_blank)` (clamped to at most 0), the blank's column as it was after the first step.
  - `_table(parts, ps, spec, blank)`: fills the kept columns; where `spec.renorm`, replaces them by `renormalised`; sets both any-letter columns to `log(1 - p_blank)` of the table as it then is (`p_blank` clamped below 1); the `<star>` to `spec.star_lp`.
  - `targets()`: an `ANY` becomes `self.any[n % 2]`, `n` counting the cue's `ANY`s in order; returns, as a fourth value, which tokens are any-letter ones.
  - `plan_columns`: ignores `ANY`.
  - `align_cue`, `best_word`, `own_shift`: a word's score is the mean over its tokens that are not any-letter ones; a word with only any-letter tokens scores 0.0. A word's end is its path end plus `spec.tail_s`, no later than the next targeted word's start in the cue (and never before its own path end).
  - A line is judged by `own_shift` when the weight of its tokens is at least `spec.min_tokens`: 1 a token, `spec.wide` for a token whose character is beyond U+2E7F (Han, kana, Hangul), 1 for an any-letter token, the two `<star>`s counted as today.
  - `align.emissions`: the cache also records the table's layout (a version string, `"any-1"`, and `spec.renorm`) and is not reused when they differ.

- [ ] **Step 1: Write the failing tests** (`tests/test_ctc_engine.py`; `with_star` becomes `with_synthetic(em)` adding the three columns as `_table` does, and the tests' `SPEC` stays the old one until Task 9):
  - `test_renormalised_takes_each_letter_among_the_letters`: one frame with `p = (blank 0.90, a 0.08, b 0.02)` gives `a = log(0.8)`, `b = log(0.2)`, blank `log(0.90)`; a frame over kept columns that sum to 0.5 is first scaled to sum to 1.
  - `test_the_any_letter_columns_are_one_minus_the_blank`: both equal `log(1 - p_blank)` on every frame of a `film(...)`.
  - `test_a_word_of_only_any_letter_tokens_is_timed_and_scores_nothing`: a cue `bad ??? cog` whose middle word's stream ids are `[ANY, ANY, ANY]`, on a film with peaks for `b a d x y z c o g`: the middle word starts at `x`'s frame, ends at `z`'s, scores `0.0`; `bad` and `cog` are where they are without it.
  - `test_two_any_letter_tokens_in_a_row_need_no_blank_between`: adjacent peaks, both taken.
  - `test_a_line_of_only_any_letter_tokens_is_never_heard`: `estimate_offsets` lists it in `left_out` as `"unheard"`.
  - `test_a_words_end_runs_a_tail_past_its_last_letter`: with `replace(SPEC, tail_s=0.08)`, a word's end is its last peak's frame end plus 0.08 where the next word starts later than that, and the next word's start where it starts sooner.
  - `test_a_wide_character_counts_for_more_when_a_line_is_judged`: with `replace(SPEC, wide=3.0)` and a vocabulary holding `你` and `好`, a two-character cue is judged by `own_shift` (not `None`); with `wide=1.0` it is not.
  - `test_plan_columns_leaves_any_out`.
  - `tests/test_align_ctc.py`: `test_cache_is_not_reused_for_another_table_layout`.
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run both suites; every existing engine and align test passes unchanged in meaning (only the helper that builds a table changes).
- [ ] **Step 5:** Commit.
- [ ] **Step 6 (controller): gates 2 and 4** with `force`: `gate.py` on all 14 films and `gate.py hidden as1 zh1 ko2`. Word starts must already meet gate 2; the other measures feed Tasks 5 and 6. If word starts miss on any film, or hidden words miss gate 4, stop and report before Task 5: the fallbacks are the path on the unrenormalised table with scores from the renormalised one, and any-letter columns from the unrenormalised blank.

### Task 5: The thresholds, set on the new score (measure first)

**Files:**
- Modify: `learnsubs/ctc/engine.py` (`HEARD` and its comment), `learnsubs/ctc/models.py` (`low_conf`, `min_tokens`, `wide`, `tail_s`), `learnsubs/job.py` (`check_alignment`'s `min_confidence`, `UNWRITTEN`, their comments)
- Test: `tests/test_ctc_engine.py`, `tests/test_pipeline.py` or wherever `check_alignment` is tested (`grep -rn check_alignment tests`)

**Interfaces:**
- Consumes: `work/aligner-gates/gate.py` (Task 1), the engine of Task 4.
- Produces: constants that pass gates 2, 5 and 6 with the new spec, each comment saying what it was set on (films, figures, date). If a constant must differ between the old specs and the new one before Task 9, it becomes a spec field; after Task 9 there is one value.

- [ ] **Step 1: Measure** with `gate.py` and `gate.py swapped` on all 14 films, as the code stands. Record in `work/aligner-gates/task5.md`: per film, lines judged and heard, the share of swapped-text words at or over each candidate `HEARD` (0.05, 0.1, 0.2, 0.3, 0.5), the mean word score (the fit check's confidence) of the film as it is and of `zh2`'s subtitles on `zh1`'s audio, stored word ends and last-word ends at `tail_s` 0.06 and 0.08.
- [ ] **Step 2: Choose**, by these rules: `HEARD` is the lowest candidate at which at most 10% of swapped-text words score it or more on every film, provided the heard share of judged lines stays within 5 points under production's (`production.json`) on every film; the fit check's `min_confidence` is midway between the lowest film's mean score and the wrong-episode run's, provided the gap is at least 0.1; `UNWRITTEN` equals `HEARD`; `tail_s` is whichever of 0.06 and 0.08 passes gate 2's two end measures on more films; `wide` is the least of 2, 2.5, 3 at which each film's judged lines are at least production's.
- [ ] **Step 3: Stop conditions.** If no candidate satisfies a rule, write what was measured and stop: do not invent a new rule. At most three full 14-film runs.
- [ ] **Step 4:** Write the tests that pin the choices: `test_check_alignment_refuses_low_fit_and_low_confidence` at the new floor (a result with `within_0.3s` 0.2 and mean score just under it is refused; just over, not), and an engine test that a word scoring just under `HEARD` is unheard.
- [ ] **Step 5:** Implement; run both suites; run `gate.py` (gates 2, 5) and gate 6 (`gate.py late RUN`: a quarter of the film's lines moved 5 s late must put `within_0.3s_least` under `job.MIN_LOCAL_FIT`; `gate.py wrong zh1 zh2` must be refused by `check_alignment`). Add those two subcommands to `gate.py` if Task 1 left them out.
- [ ] **Step 6:** Commit, the message carrying the figures.

### Task 6: The file's shift on short cues (measure first)

**Files:**
- Modify: `learnsubs/ctc/engine.py` (`own_shift`, `plateau_middle` or `estimate_offsets`)
- Test: `tests/test_ctc_engine.py`

**Interfaces:**
- Consumes: `gate.py` (the shift columns), the engine after Task 5.
- Produces: an estimate that passes gate 3 on all 14 films with the new spec: the median of (a line's shift minus the shift that centres the transcriber's words in its cue) within 0.05 s, and the before-cue share no more than 5 points over production's.

- [ ] **Step 1: Find why.** On `he1`, `ru1`, `ru2` (late by +0.146, +0.095, +0.056 s in the spike) and on `as2`, `zh2` (right), for 20 lines each print the candidate shifts' path log-probs around the best, the plateau's two edges, and where the line's first and last letters sit in the window at each edge. Write the cause in `work/aligner-gates/task6.md` in three sentences with one worked line.
- [ ] **Step 2: Fix the cause** if it is in how the plateau's edges are found for one-frame spikes (for instance the `PLATEAU` margin against a spike's cost, or the 0.15 s the search window adds each side). Otherwise take a line's own shift from its found words at the best-scoring shift: the middle of its span (first word's start to last word's end, tail included) less the middle of its cue, smoothed and voted as today.
- [ ] **Step 3: Stop conditions.** Two attempts. If neither reaches gate 3 on all 14 films, keep the better, record each film's figure, and stop for the controller to put to the owner.
- [ ] **Step 4:** Tests: `test_a_line_as_long_as_its_cue_is_not_shifted_late` (a cue exactly as long as its speech, peaky film: the estimate is within 0.05 s of 0), and the existing `estimate_offsets` tests unchanged.
- [ ] **Step 5:** Run both suites and `gate.py` (gates 2 and 3: word starts must not have moved by more than half a point on any film).
- [ ] **Step 6:** Commit, the message carrying the three films' before and after.

### Task 7: The other 13 languages (controller; the only paid step, cap $0.25)

**Files:**
- Create (git-ignored): `work/aligner-gates/fleurs.py`, `work/aligner-gates/fleurs/`

- [ ] **Step 1:** Fetch the first eight test-split clips over 6 s of each of ar, hi, ur, fa, es, tr, uk, id, pt, fr, de, sw, mi from `google/fleurs` (with each clip's transcription), as 16 kHz mono WAV.
- [ ] **Step 2:** Reference: the transcriber's word times for each clip (`transcribe.transcribe_clip`, the language's own transcriber). Print the spend after the first language; stop if it is over $0.02, or if the total would pass $0.25.
- [ ] **Step 3:** Align each clip's FLEURS text (tokenized by the language) with MMS and with the new spec, the cue being the whole clip; score word starts against the reference as `gate.py` does.
- [ ] **Step 4: Gate 9** for each language: median error at most 40 ms, at least 93% of word starts within 100 ms, at most 3 points under MMS, no word untimed. A Latin-script language that misses as written is run once more with its accents removed; if that passes, its record gains `"unaccented": true` and `spaced` honours it in `as_written`.
- [ ] **Step 5:** Write `work/aligner-gates/fleurs.md` (the table, the spend). A language that misses is put to the owner before Task 9.

### Task 8: Cantonese and Japanese on their own paths

**Files:**
- Modify: `learnsubs/align.py` (`chunk_words` and its comments), `learnsubs/langs/yue.py` (`_unread` and the letters it gave, if nothing but the aligner read them)
- Test: `tests/test_align_ctc.py`, `tests/test_yue.py`

**Interfaces:**
- Consumes: the engine after Task 6; the two 300 s excerpts and their record in `/Users/jmz/git/learnsubs/work/chinese-varieties-4a/` (how Task 8 of that plan timed them offline: its `sdd/` reports say the command); the three Japanese runs.
- Produces: gate 8: through `align.chunk_words` with the new spec, word starts within 100 ms of the reference that record used at least 98.0% (Another World) and 92.0% (The Last Dance), untimed words at most 0.7% and 3.3%; Japanese through `align_said` (`gate.py` with `--said`, which calls `align.align_said` for words with a reading as `align_section` does) under gate 2.

- [ ] **Step 1:** Rerun the two excerpts with `make_aligner(lang, remote=False, force="omniasr-300m-v2")`, no paid call (the transcript is cached there); record both figures and the longest line.
- [ ] **Step 2:** If gate 8 is missed, look at the words that moved and fix in `chunk_words` (bounds, caps, `spread`), with a test for each fix. Two attempts, then stop and report.
- [ ] **Step 3:** `chunk_words` raises today when no chunk has a word the model has letters for; with any-letter tokens every word has targets. Keep the refusal for a transcript with no words at all, and test it.
- [ ] **Step 4:** Remove what only MMS needed (`yue._unread`, the letters given to unread characters) if `grep` shows nothing else reads them; otherwise leave them and say so in the commit.
- [ ] **Step 5:** Run both suites; commit.

### Task 9: Route every language, remove the old models

**Files:**
- Modify: `learnsubs/ctc/models.py`, `learnsubs/ctc/engine.py`, `learnsubs/ctc/streams/__init__.py`, `learnsubs/align.py`, `learnsubs/source_timing.py`, `learnsubs/transcribe.py`, `learnsubs/__main__.py`, `learnsubs/serve.py`, `learnsubs/quality/timing_cli.py`, `learnsubs/quality/context.py`, `learnsubs/langs/__main__.py`, `learnsubs/langs/languages.json`, `learnsubs/langs/spaced.py` (comments), `learnsubs/langs/yue.py` (comments), `learnsubs/debug/relay_client.py` if it names a key
- Delete: `learnsubs/ctc/streams/mms_roman.py`, `learnsubs/ctc/streams/ja_reazon.py`, `learnsubs/qwen_align.py`, `tests/test_qwen_align.py`
- Test: every test file that names `mms`, `reazon` or `qwen_align` (`grep -rln -i "mms\|reazon\|qwen_align" tests`)

**Interfaces:**
- Produces:
  - `REGISTRY` has one entry. `for_language(code) -> ModelSpec` (no `force`, no environment): the entry, with `stream="written_ja"` for `ja`. `ModelSpec` loses `commercial`. Gone: `ENV`, `default_key`, `non_commercial_languages`, `engine.FULL_TABLE` (a `None` column list is refused for every spec; `set_columns` in `__init__` goes), `make_aligner`'s `force`, the runner's `--model`, the `align` key of a language's record, `layout`'s `"wav2vec2"` branch if nothing uses it.
  - `align.main` and `source_timing.main` keep one aligner a language (`aligners[lang.code]`).
  - `serve.ENGINES`: each of `align-chunks` and `align-subtitles` gains a marker for this change (`any-1`), with a comment in the file's manner; `align_engine` names the new key.
  - `langs/__main__.py`'s table: the aligner column is the registry's key, "aligner reads" says "the word as written" (Japanese: "as written, or its kana"); regenerate the table in `docs/language-support.md` (`python -m learnsubs.langs`) so its test passes.
  - `quality/timing_cli.py` uses `make_aligner(SimpleNamespace(code='ja'), remote=False)`; `quality/context.py`'s label `'mms'` becomes `'aligner'` wherever it is written and read.
- Consumes: Task 7's outcome (a language put to the owner is routed as the owner said).

- [ ] **Step 1:** Rewrite the tests first: `tests/test_ctc_models.py` (routing: every spoken language gets the one spec, Japanese its stream; the pin; the estimator tie), `tests/test_ctc_streams.py` (the old classes go), `tests/test_ctc_engine.py` (`SPEC = REGISTRY["omniasr-300m-v2"]`; fixtures use `written`), `tests/test_ctc_remote.py` (one class), `tests/test_align_ctc.py`, `tests/test_relay.py`, `tests/test_relay_client.py`, `tests/test_spend.py`, `tests/test_source_timing.py`, `tests/test_pipeline.py`, and the others the grep names; `tests/events.json` regenerated as its header says.
- [ ] **Step 2:** Run; expect failures. Implement the removals.
- [ ] **Step 3:** `grep -rn -i "\bmms\b\|reazon\|qwen_align\|LEARNSUBS_ALIGNER" learnsubs tests deploy .github web/convex web/src --include='*.py' --include='*.ts' --include='*.yml' --include='*.json'` finds nothing but `uv.lock` and the i18n catalogues (Task 10).
- [ ] **Step 4:** `./deploy --test` and the torch tests green; `python -c "import learnsubs.serve, learnsubs.ctc.remote"` in an environment without torch (the offline suite's `test_importing_remote_needs_only_modal` covers it).
- [ ] **Step 5:** Commit.
- [ ] **Step 6 (controller):** `gate.py` (no `force`) on all 14 films, `gate.py hidden`, gate 8's reruns: every gate as before the removal.

### Task 10: Documents and the site sentence

**Files:**
- Modify: `README.md`, `DESIGN.md`, `docs/language-support.md`, `docs/source-selection.md`, `ATTRIBUTIONS.md`, `web/src/lib/i18n/messages/en/site.json`, `learnsubs/align.py`'s module docstring

- [ ] **Step 1:** `site.ai.built`: replace exactly `a forced audio timing aligner (Meta's MMS, or ReazonSpeech's wav2vec2 for Japanese)` with `a forced audio timing aligner (Meta's Omnilingual ASR)`. No other catalogue, no `sources` file. Run `node --import tsx scripts/check-catalogue.ts en` in `web/` if it accepts `en`, and `npm run check`, `npm test`.
- [ ] **Step 2:** README's alignment paragraph and stage table; DESIGN.md's alignment sections (what the score is, the any-letter token, the tail, the shift as fixed, each with its figures from `work/aligner-gates/`); `docs/language-support.md` (a dated section with the 14 films' and the 13 languages' figures, the `checked.align` levels unchanged unless Task 7 raised one; older sections stay as history); `docs/source-selection.md` line 229.
- [ ] **Step 3:** ATTRIBUTIONS.md: Omnilingual ASR (the model `hf-audio/omniasr-ctc-300m-v2`, Apache-2.0, Copyright Meta Platforms, Inc.; the paper's title), in the file's existing form.
- [ ] **Step 4:** Commit.

### Task 11: The gates on the finished branch (controller)

- [ ] **Step 1:** Gates 1 to 6 and 8 once more on the head; gate 7: `python -m learnsubs.debug FILM --run=NAME --offline` for each of the 14 films (the film from `/Volumes/aux/test_media`), comparing the new job's failed invariants with the run's last job's; a stage that stops for a missing paid answer after alignment is expected and noted.
- [ ] **Step 2:** `./deploy --test`; `npm run check` and `npm test` in `web/`.
- [ ] **Step 3:** A whole-branch review by a fresh reviewer against the spec.
- [ ] **Step 4:** Report to the owner: each gate's figures, what was left, and the steps after the push (one debugger job a language through the relay with the GPU's emissions set beside the CPU's, the GPU seconds and cost of a film beside the estimator, the Modal apps to delete by hand).
