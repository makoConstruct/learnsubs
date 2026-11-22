# The influence stage asks each word for its counterpart: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new default mode of the influence stage, `ctx_claims`, that asks Jev one choice question for each spoken
translated word and one for each spoken word, and keeps the pairs both answers agree on, written as the same score
matrix in the same files; and an `ask` command in the evaluation package.

**Architecture:** The rule that turns the two answers into a matrix is pure code in a new module,
`learnsubs/claims.py`. The asking sits in `learnsubs/influence.py` beside the pair questions and `score_units`
chooses between them by the mode's `claims` flag. Everything after `score_units` (files, job, export, player) is
untouched.

**Tech Stack:** Python 3 (`uv`), `unittest`, asyncio, the Jev client in `learnsubs/jev.py`.

**Spec:** `docs/superpowers/specs/2026-11-21-influence-claims-design.md`

## Global Constraints

- The question texts are exact; Jev's answers move with the wording of the no-word option, and the acceptance run
  reads cached answers by the request's hash:
  - `In a word-by-word alignment of this translation, which {L} word is the {T} word {w} aligned with?`
  - `none: it aligns with no {L} word (the translator added it, or it is grammar the {L} does not say)`
  - `In a word-by-word alignment of this translation, which {T} word is the {L} word {w} aligned with?`
  - `none: no {T} word translates it (the translation leaves it out, or it is grammar the {T} does not say)`
- Constants: `CLAIM = 0.3`, `TUPLE = 0.8`, `MUTUAL = 0.5`. Matrix cells rounded to 3 places.
- No paid calls. Tests answer Jev's requests themselves. Never run anything with `--env-file`, never run
  `python -m learnsubs.evalsets ask|baseline|make` or `python -m learnsubs.influence` for real.
- Not changed: the stored format, `learnsubs/timings.py`, `layers.py`, `render.py`, `job.py`, `pair.py`, `gloss.py`,
  anything under `web/`, any site message, anything that handles money, the cost estimator.
- The pair modes stay selectable and their requests byte for byte what they are (question texts, keys, criteria).
- `learnsubs/evalsets/glossed.STORED` stays `ctx_srconly_aligned`.
- Commit to the current branch only. Never push, never run `./deploy` except `./deploy --test`.
- Commit messages: one or more plain sentences saying what now happens. No `feat:` style prefix, no attribution or
  co-author lines.
- Write only inside the worktree. Scratch goes under `.superpowers/sdd/2026-11-21-influence-claims/`.
- Tests: `uv run python -m unittest tests.<module> -v`; the whole offline suite is `./deploy --test` (about 65 s).
- Docstrings and comments in the style of the file they sit in: plain sentences saying what is so and why. Lines at
  most 120 characters.

## Review Focus

- A unit whose translated words are all unspoken, or a word with nothing allowed: no question for it, zero cells,
  no request with no questions (Task 2).
- A Jev answer whose `probabilities` lack an option: that option counts 0 (Task 2).
- A word said twice in a unit: its two occurrences are asked apart and offered apart (Task 2).
- Two alike units in a film: the same two requests, paid for once, both units given their matrix (Task 2).
- Existing tests and stubs that answer every non-merge question with a score: they must answer choice questions once
  the default changes, or the offline suite breaks (Task 3).

---

### Task 1: The claims rule

**Files:**
- Create: `learnsubs/claims.py`
- Test: `tests/test_claims.py`

**Interfaces:**
- Produces: `claims.CLAIM`, `claims.TUPLE`, `claims.MUTUAL`, and
  `claims.matrix(a: list[list[float]], b: list[list[float]], offered: list[list[int]]) -> list[list[float]]`.
  All three arguments and the result are `[translated word][spoken word]`. `a[i][k]`: the probability translated
  word `i`'s question gave spoken word `k`. `b[i][k]`: the probability spoken word `k`'s question gave translated
  word `i`. `offered[i][k]`: truthy where the two were offered to each other (a word with no truthy cell was not
  asked). Pure: no I/O, no numpy.

The rule (spec, "Scores" and "Claims"):

1. `S[i][k] = a + b - a*b` where offered, else not a candidate at all (whatever `a` and `b` hold there).
2. Each word lists its claims over the words it was offered: its best-scoring one if that scores at least `CLAIM`,
   and the next best too if it scores at least `CLAIM` and at least `TUPLE` times the best. Never more than two.
   Equal scores: the earlier word first.
3. A pair is mutual when each word lists the other.
4. A word's connection is its mutual pairs if its best claim (the first it lists) is among them; otherwise its best
   claim alone (a one-sided claim); a word with no claim has none.
5. A word shows its connection, unless the connection is mutual pairs and the word's best score is under `MUTUAL`.
6. `m[i][k] = round(S[i][k], 3)` where translated word `i` shows `k` or spoken word `k` shows `i`; `0.0` elsewhere.

- [ ] **Step 1: Write the failing tests** in `tests/test_claims.py`. A helper `shown(S, offered=None)` calls
  `claims.matrix(S, zeros of S's shape, offered or all ones)`, so that `S` is what the rule scores.

```python
def test_two_words_that_choose_each_other_are_connected(self):
    a, b = [[0.9, 0.05], [0.1, 0.8]], [[0.8, 0.0], [0.1, 0.9]]
    self.assertEqual(claims.matrix(a, b, [[1, 1], [1, 1]]), [[0.98, 0.0], [0.0, 0.98]])

def test_a_word_claims_a_second_counterpart_within_TUPLE_of_its_best(self):
    self.assertEqual(shown([[0.95], [0.91]]), [[0.95], [0.91]])                      # one spoken word, two translated
    self.assertEqual(shown([[0.9, 0.5], [0.1, 0.9]]), [[0.9, 0.0], [0.0, 0.9]])      # 0.5 is under 0.8 of 0.9

def test_a_one_sided_claim_is_kept(self):
    self.assertEqual(shown([[0.9], [0.4]]), [[0.9], [0.4]])  # "the" onto its noun's source, which chose the noun

def test_a_weak_mutual_pair_is_dropped(self):
    self.assertEqual(shown([[0.9, 0.0], [0.0, 0.4]]), [[0.9, 0.0], [0.0, 0.0]])  # two leftovers that chose each other
    self.assertEqual(shown([[0.5]]), [[0.5]])
    self.assertEqual(shown([[0.49]]), [[0.0]])

def test_a_pair_is_kept_when_either_of_its_words_shows_it(self):
    self.assertEqual(shown([[0.6], [0.49]]), [[0.6], [0.49]])  # the spoken word's best is 0.6: it shows both

def test_a_claim_needs_CLAIM(self):
    self.assertEqual(shown([[0.9], [0.3]]), [[0.9], [0.3]])
    self.assertEqual(shown([[0.9], [0.29]]), [[0.9], [0.0]])

def test_a_word_claims_two_at_most(self):
    self.assertEqual(shown([[0.9, 0.85, 0.75], [0.0, 0.0, 1.0]]), [[0.9, 0.85, 0.0], [0.0, 0.0, 1.0]])

def test_of_equal_scores_the_earlier_word_is_the_best_claim(self):
    # The first translated word's best claim is the first spoken word, which chose the other: a one-sided claim,
    # kept. Were its best the second spoken word, a mutual pair, the first cell would be dark.
    self.assertEqual(shown([[0.7, 0.7], [1.0, 0.0]]), [[0.7, 0.7], [1.0, 0.0]])

def test_only_words_offered_to_each_other_are_claimed(self):
    self.assertEqual(shown([[0.9, 0.9], [0.9, 0.9]], [[1, 0], [0, 0]]), [[0.9, 0.0], [0.0, 0.0]])

def test_a_unit_without_words_on_a_side_has_an_empty_matrix(self):
    self.assertEqual(claims.matrix([], [], []), [])
    self.assertEqual(claims.matrix([[], []], [[], []], [[], []]), [[], []])
```

- [ ] **Step 2: Run them, expecting failure**: `uv run python -m unittest tests.test_claims -v` (no module `claims`).
- [ ] **Step 3: Implement `learnsubs/claims.py`**: a module docstring saying what the rule is for and where its
  constants were fitted (the evaluation sets, spec above), the three constants each with a one-line comment, and
  `matrix`. Plain lists and loops.
- [ ] **Step 4: Run the tests, expecting all to pass.**
- [ ] **Step 5: Commit** `learnsubs/claims.py` and `tests/test_claims.py`.

---

### Task 2: The two questions, and the mode `ctx_claims`

**Files:**
- Modify: `learnsubs/influence.py` (new constants and `directions` after `_influence`; `score_units`)
- Test: `tests/test_influence.py`

**Interfaces:**
- Consumes: `claims.matrix(a, b, offered)` (Task 1).
- Produces:
  - `influence.WHICH_SRC`, `influence.NO_SRC`, `influence.WHICH_TR`, `influence.NO_TR`: the four texts of Global
    Constraints, with `{L}`, `{T}` and `{w}`.
  - `async influence.directions(jev, unit, lang, mode, masked=True, tr=None) -> (a, b, offered)`, the three
    matrices `claims.matrix` takes, each `len(unit["tr_words"])` rows of `len(unit["src_words"])`.
  - `score_units` with a mode whose flags include `claims` (the mode is `ctx_claims`): each unit's matrix is
    `claims.matrix(*await directions(...))`; a trace note `influence.directions` (`dir`, `unit`, `a`, `b`) is
    written immediately before the unit's `influence.raw` note. Other modes are untouched.
  - `DEFAULT_MODE` is not changed in this task.

How `directions` asks (spec, "The method"). Names and references come from the functions the pair questions use,
over the **whole unit**, unspoken translated words included (unlike `unit_influence`, which takes them out first):

```python
lang, tr = labels(lang, tr); L, T = lang.name, tr.name
src, en = _cores(unit)
src_ref, en_ref = word_refs(src, lang, mode), word_refs(en, tr, mode)
state = {_key(L): unit["src_text"], _key(T): unit["tr_text"]}
said = [i for i, w in enumerate(unit["tr_words"]) if w["core"]]
ok = unit.get("allowed") if masked else None      # no mask: every pair allowed
```

- Translated side, one request: for each `i` in `said` with at least one allowed `k`, question key `en{i}`:
  `{"type": "choice", "instructions": WHICH_SRC.format(L=L, T=T, w=en_ref[i]), "criteria": {"j{k}": src_ref[k] for
  each allowed k, in order, then "none": NO_SRC.format(L=L, T=T)}}`.
- Spoken side, one request: for each `k` with at least one allowed `i` in `said`, key `s{k}`:
  `{"type": "choice", "instructions": WHICH_TR.format(L=L, T=T, w=src_ref[k]), "criteria": {"e{i}": en_ref[i] for
  each allowed i in said, in order, then "none": NO_TR.format(L=L, T=T)}}`.
- The two `jev.ask(state, questions)` calls go out together (the translated side first); a side with no question
  makes no call.
- An answer is `{"type": "choice", "choice": key, "probabilities": {key: p}, "confidence": c}`; only
  `probabilities` is read: `a[i][k] = answers["en{i}"]["probabilities"].get("j{k}", 0.0)`,
  `b[i][k] = answers["s{k}"]["probabilities"].get("e{i}", 0.0)`; `0.0` where not asked. `offered[i][k]` is 1 for
  each pair put in a question.
- Nothing about request size: `Jev.ask` splits a request of more than 200 questions.

- [ ] **Step 1: Make the test's Jev answer choice questions.** In `InfluenceTest.setUp`, add `self.choices = {}`
  (question key: `{option: probability}`), and have `post` answer a question of type `choice` with
  `{"choice": <its likeliest option>, "probabilities": p, "confidence": 1.0}` where `p` is `self.choices[key]` if
  the test gave one, else 1.0 for the question's first option and 0.0 for the others. Other types as now.

- [ ] **Step 2: Write the failing tests** (a helper `score(units, mode="ctx_claims", lang=FR, tr=None)` runs
  `influence.score_units` with a `jev.Jev()` and closes it, as `merge` does):

```python
def spoken(self):
    u = unit(0, 0.0, 1.0, "le chat", "- the cat")
    u["tr_words"][0]["core"] = ""             # a dialogue dash: shown, never asked about or offered
    u["allowed"] = [[1, 1], [1, 0], [1, 1]]   # "the" may only come from "le"
    return u

def test_each_word_is_asked_for_its_counterpart_in_two_requests_sent_together(self):
    self.choices = {"en1": {"j0": 0.9, "none": 0.1}, "en2": {"j0": 0.05, "j1": 0.9, "none": 0.05},
                    "s0": {"e1": 0.8, "e2": 0.1, "none": 0.1}, "s1": {"e2": 0.9, "none": 0.1}}
    from learnsubs import trace
    with trace.recording(self.temp):
        matrix, = self.score([self.spoken()])
    state = {"french": "le chat", "english": "- the cat"}
    le, chat = "«le» (as in «le chat»)", "«chat» (as in «le chat»)"
    the, cat = '"the" (as in "- the cat")', '"cat" (as in "- the cat")'
    which_src = "In a word-by-word alignment of this translation, which French word is the English word {} aligned with?"
    which_tr = "In a word-by-word alignment of this translation, which English word is the French word {} aligned with?"
    no_src = "none: it aligns with no French word (the translator added it, or it is grammar the French does not say)"
    no_tr = "none: no English word translates it (the translation leaves it out, or it is grammar the English does not say)"
    self.assertEqual(self.posted, [
        {"model": "jev-latest", "state": state, "questions": {
            "en1": {"type": "choice", "instructions": which_src.format(the), "criteria": {"j0": le, "none": no_src}},
            "en2": {"type": "choice", "instructions": which_src.format(cat),
                    "criteria": {"j0": le, "j1": chat, "none": no_src}}}},
        {"model": "jev-latest", "state": state, "questions": {
            "s0": {"type": "choice", "instructions": which_tr.format(le),
                   "criteria": {"e1": the, "e2": cat, "none": no_tr}},
            "s1": {"type": "choice", "instructions": which_tr.format(chat), "criteria": {"e2": cat, "none": no_tr}}}}])
    self.assertEqual(list(self.posted[0]["questions"]["en2"]["criteria"]), ["j0", "j1", "none"])  # the no-word option last
    self.assertEqual(self.most_in_flight, 2)
    self.assertEqual(matrix, [[0.0, 0.0], [0.98, 0.0], [0.0, 0.99]])
    notes = [json.loads(l) for l in (self.temp / "trace.jsonl").read_text().splitlines()]
    self.assertEqual([(n["kind"], n["unit"]) for n in notes], [("influence.directions", 0), ("influence.raw", 0)])
    self.assertEqual((notes[0]["a"], notes[0]["b"], notes[1]["scores"]),
                     ([[0.0, 0.0], [0.9, 0.0], [0.05, 0.9]], [[0.0, 0.0], [0.8, 0.0], [0.1, 0.9]], matrix))
```

  And, each a short test of its own:
  - `test_a_word_with_nothing_allowed_is_not_asked`: `allowed = [[1, 1], [1, 0], [1, 0]]`; the posted question keys
    are `[["en1", "en2"], ["s0"]]`.
  - `test_a_unit_without_a_mask_offers_every_pair`: `del u["allowed"]`; `en1`'s criteria keys are
    `["j0", "j1", "none"]` and `s1`'s `["e1", "e2", "none"]`.
  - `test_an_option_jev_gives_no_probability_counts_nothing`: `self.choices = {"en2": {"j1": 1.0}, "s1": {"e2": 1.0},
    "en1": {"none": 1.0}, "s0": {"none": 1.0}}`; the matrix is `[[0.0, 0.0], [0.0, 0.0], [0.0, 1.0]]`.
  - `test_a_unit_with_no_spoken_translated_word_is_never_asked`: every translated core `""`; nothing posted, a
    matrix of zeros of the unit's shape.
  - `test_a_word_said_twice_is_asked_and_offered_apart`: `unit(0, 0.0, 1.0, "le chat le chien", "the cat the dog")`;
    the translated side has keys `en0`..`en3`, `en2`'s instructions contain `the second occurrence of "the"`, and
    every question's criteria hold both `«le»` options, one of them starting `the second occurrence of «le»`.
  - `test_two_alike_units_are_paid_for_once`: two units of the same texts (ids 0 and 1); two requests posted, two
    equal matrices.
  - `test_a_translation_into_the_spoken_language_names_the_two_apart`: `tr=langs.translation("fr")`; the state's keys
    are `{"original_french", "translated_french"}`.
  - `test_a_section_scored_in_claims_mode_writes_its_files_and_counts_word_pairs`: as
    `test_scoring_reports_word_pairs_as_it_goes`, with `modes=("ctx_claims",)`: `influence_jev_ctx_claims.json`
    and `influence_jev_ctx_claims.cost.json` are written, the first holds a matrix of each scored unit's shape, and
    the last progress report is `(total, total)` in word pairs.

- [ ] **Step 3: Run them, expecting failure**: `uv run python -m unittest tests.test_influence -v`.
- [ ] **Step 4: Implement** the constants (with a comment saying the texts are exact and why), `directions`, and the
  branch in `score_units` (`"claims" in flags`; `masked="nomask" not in flags`).
- [ ] **Step 5: Run** `tests.test_influence` and `tests.test_claims`, expecting all to pass, then
  `tests.test_trace tests.test_spend tests.test_translation_languages` (unchanged behaviour: all pass).
- [ ] **Step 6: Commit.**

---

### Task 3: `ctx_claims` becomes the default

**Files:**
- Modify: `learnsubs/influence.py` (`DEFAULT_MODE`, its comment, the module docstring's step 2, `run_section`'s
  docstring of modes), `themes/default.json` (`"method": "jev_ctx_claims"`), `learnsubs/serve.py`
  (`ENGINES["influence"] = "jev-latest ctx_claims merge-3"`, with a comment line saying what `claims` is, as its
  neighbours have), `README.md` (the pipeline table's influence row: what is asked now, in one or two sentences,
  and its output file `influence_jev_ctx_claims.json`), `learnsubs/debug/query.py` (`KNOWN` gains
  `"influence.directions"`), `learnsubs/debug/tracks.py` (`Variant.influence`: a matching's `matrices` gain
  `"tr answers"` and `"src answers"`, the unit's `a` and `b` from its `influence.directions` note, where the run
  noted them).
- Modify tests: `tests/test_trace.py`, `tests/test_spend.py`, `tests/test_translation_languages.py`,
  `tests/test_evaluate_targets.py`, `tests/debug_stubs.py`, `tests/test_debug_bundle.py`.

**Interfaces:**
- Consumes: the mode `ctx_claims` and the `influence.directions` note (Task 2).
- Produces: `influence.DEFAULT_MODE == "ctx_claims"`. The comment above it says what the mode asks, what it costs
  beside the pair questions (46%) and where that was measured (the spec), and that the pair modes stay selectable.

What each test file needs, and why:

- `tests/test_trace.py` `test_influence_records_name_their_translations_directory`: each unit now notes
  `influence.directions` before its `influence.raw`; the expected kinds end
  `("influence.directions", None), ("influence.raw", None), ("influence.directions", None), ("influence.raw", None)`.
- `tests/test_spend.py` `JevTest`: its handler answers a `choice` question (`{"choice", "probabilities",
  "confidence"}`, the first option 1.0); in `test_influence_reports_new_spend_merging_included_and_not_cached_answers`
  two one-word units now make the merge question and two requests a unit: `sorted(spent)` is
  `[0.001, 0.002, 0.002, 0.002, 0.002]` and `len(self.requests)` is 5.
- `tests/test_translation_languages.py` `QuestionsTest`: it pins the pair questions' wording, so it names their
  mode, `"ctx_srconly_aligned"`, instead of `influence.DEFAULT_MODE`, with a line saying so.
- `tests/test_evaluate_targets.py`: its fake Jev answers a choice question (`{"probabilities": {"none": 1.0}}`).
- `tests/debug_stubs.py` `jev_answer`: a `choice` question is answered on the same diagonal as a score question:
  the asked word is the reference between `" word "` and `" aligned with?"` at the end of the instructions, in the
  translation's text for a key starting `en` and in the source's otherwise; of the options whose word's place in
  the other text is within 0.2 of it, the nearest gets probability 1.0, and `none` gets it when there is no such
  option. Update the docstring.
- `tests/test_debug_bundle.py` `test_a_matching_per_merged_unit_with_its_raw_scores`: the matching also holds
  `matrices["tr answers"]` and `["src answers"]`, equal to the `a` and `b` of that unit's `influence.directions`
  note.

- [ ] **Step 1: Change the tests and stubs above**, then run
  `uv run python -m unittest tests.test_trace tests.test_spend tests.test_evaluate_targets tests.test_debug_bundle -v`,
  expecting the changed ones to fail.
- [ ] **Step 2: Make the changes under Files.**
- [ ] **Step 3: Run `./deploy --test`.** Everything passes. A debugger test whose expected values came from the
  stubbed pair scores is re-derived from the stub's choice answers; name each such test and what changed in the
  report. No test is deleted or skipped.
- [ ] **Step 4: Commit.**

---

### Task 4: `evalsets ask`

**Files:**
- Modify: `learnsubs/evalsets/glossed.py` (`asked`), `learnsubs/evalsets/__main__.py` (docstring, `cmd_ask`, its
  parser), `README.md` (the Evaluation section's commands gain `ask`)
- Test: `tests/test_evalsets_draw.py` (beside `test_asking_jev_scores_each_unit_...`, and a CLI test set up as
  `tests/test_evalsets_score.py`'s are, with `EVAL` patched to a temporary folder)

**Interfaces:**
- Consumes: `influence.score_units`, `influence.DEFAULT_MODE`.
- Produces:
  - `glossed.asked(name, units, spend=lambda usd: None, mode=STORED) -> dict`: as now, in `mode`; the file's
    `"method"` is `f"jev {mode}"`. `cmd_baseline` calls it as before.
  - `python -m learnsubs.evalsets ask SET... [--mode=MODE]` (default `influence.DEFAULT_MODE`): for each set, in
    order, writes `eval/<set>/<MODE>.json` with `save`, and prints
    `<set>: <n> units, cost $<cost, 4 places>, $<newly spent, 4 places> newly spent -> <path>`. A mode whose first
    part is not `ctx`, `num` or `prefix` is refused with a `SystemExit` naming it before anything is asked (so no
    mode can be written over `jev.json`, `units.json` or `links.json`). An `OSError` or `ValueError` from a set
    exits as `cmd_baseline`'s do.

- [ ] **Step 1: Write the failing tests:**
  - `asked("x", units, mode="ctx_claims")` passes `"ctx_claims"` to `score_units` and returns
    `"method": "jev ctx_claims"`; without `mode` it is `ctx_srconly_aligned` as now (the existing test).
  - `cli.main(["ask", "x", "--mode=ctx_claims"])` with `asked` patched: `eval/x/ctx_claims.json` holds what `asked`
    returned, `jev.json` is not written, and the printed line is as above with the spend the patched `asked`
    reported through `spend`.
  - `cli.main(["ask", "x"])` asks in `influence.DEFAULT_MODE`.
  - `cli.main(["ask", "x", "--mode=jev"])` exits naming `jev`, and `asked` was not called.
- [ ] **Step 2: Run them, expecting failure**: `uv run python -m unittest tests.test_evalsets_draw -v`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `tests.test_evalsets_draw` and `./deploy --test`, expecting all to pass.**
- [ ] **Step 5: Commit.**

---

### Task 5: Acceptance (the controller's, not a subagent's)

- [ ] `ask` on the twelve sets with `learnsubs.jev.CACHE` pointed at
  `/Users/jmz/git/learnsubs/work/eval-sets/research/cache/jev`: nothing newly spent. If anything would be, stop:
  the requests differ from the investigation's.
- [ ] Each `eval/<set>/ctx_claims.json` matrix against
  `/Users/jmz/git/learnsubs/work/eval-sets/research/out/<set>.claims.json`, cell by cell: equal but for ties and a
  last digit of rounding.
- [ ] `python -m learnsubs.evalsets score` on the eight main and harder sets with the new files: the spec's table.
- [ ] Commit the twelve `eval/<set>/ctx_claims.json`; add the new default's rows to the README's Evaluation table.
- [ ] `./deploy --test`, and `npm test` in `web/` (the site imports `themes/default.json`).
- [ ] Whole-branch review, then tell the owner it is ready to commit and push, and that one film end to end needs
  their go-ahead for the spend.
