# Alignment evaluation sets: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eight hand-annotated word-link sets in `eval/`, a scorer that prints any method's row beside Jev's and beside
the annotators' agreement, and a page the owner can check a sample on.

**Architecture:** A small package `learnsubs/evalsets/` draws units at random from the stored debugger runs and freezes
them, validates and merges annotation passes, scores `{unit id: matrix}` files against the links, and renders a page.
The annotating itself is done by Claude in two blind passes (tasks 6 to 9); the code only moves, checks and scores it.

**Tech Stack:** Python 3.12, numpy (already a dependency), unittest, the existing `learnsubs` modules (`evaluate`,
`influence`, `gloss`, `pair`, `langs`, `jev`). No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-21-alignment-eval-sets-design.md`

## Global Constraints

- Blindness: whoever annotates never opens a file named `influence_jev_*.json`, an `eval/<set>/jev.json`, or the other
  pass. Sheets hold no Jev scores and no `allowed` mask. Annotating subagents are given `eval/GUIDELINES.md` and their
  sheet chunk only, and told to read nothing else under `eval/` or `work/`.
- Units are drawn at random with the recorded seed, never chosen by eye; a gloss is never regenerated for a set that
  has a stored run.
- Nothing a job does changes: no edits to `influence.py`, `job.py`, `gloss.py`, `pair.py`, `evaluate.py`.
- No machinery beyond the spec: no database, no review history beyond the two passes and the settled links.
- Scratch (sheets, pass chunks, disagreement lists, the page, gloss work folders) goes under
  `/Users/jmz/git/learnsubs/work/eval-sets/`, never the worktree's own `work/` or `/tmp`. The pipeline's caches are
  relative (`work/cache/jev`): once, in the worktree root, `ln -s /Users/jmz/git/learnsubs/work work` (the worktree
  has no `work/`; it is gitignored).
- Stored runs are read from `/Users/jmz/git/learnsubs/work/debug/` (`RUNS` below), read-only.
- Paid calls: `uv run --env-file /Users/jmz/git/learnsubs/.env ...`. The owner's budget for the whole task is $5
  (2026-11-21); report what was spent. Expected: under $0.10 (three glosses and Jev on about 90 units).
- Tests: `uv run python -m unittest tests.<module> -v` (a few seconds). The whole offline suite is `./deploy --test`;
  run it once at the end.
- Never push and never run `./deploy web|pipeline|all`. Commit to this branch; the owner pushes. Adding files under
  `learnsubs/` and `tests/` makes the next push redeploy the pipeline: expected, say so at the end.
- Commit messages: one plain sentence or more saying what now happens, as in `git log` (no `feat:` prefixes, no
  attribution lines).
- Subagents are dispatched with model `opus`. Pass a is made by the session's own model (in the session or a fork).
- The owner reads only English: anything shown to them in another language carries an English gloss.
- Annotators say where their command of a language is weak and flag such units `unsure` instead of guessing.

## Review Focus

- A translated word with two sure sources where the method's brightest cells tie exactly (a pass scored as a method
  always ties): top-1 counts a hit when any tied brightest cell is sure. Test in task 4.
- A unit with unspoken translated words (empty `core`: "-", "[door slams]"): their rows are skipped by every count
  and a pass that links them is refused. Tests in tasks 2 and 4.
- A score file missing some of a set's units (a method that failed on a unit): the scorer reports `missing` and counts
  those words as wrong rather than leaving them out. Test in task 4.
- A film whose two sources cover the same line: the draw never takes two units of one film that overlap in time.
  Test in task 1.
- A part asking for more units than its films have (Hanamaru has 19): the draw takes what there is, says how many it
  got, and does not fail. Test in task 1.

## File Structure

```
learnsubs/evalsets/
  __init__.py   SETS, paths, load/save of a set's files
  draw.py       draw units from stored runs; sheets
  links.py      the links format: check, compare two passes, settle
  score.py      the scorer and its table
  page.py       the owner's HTML page
  glossed.py    gloss and pair a stored source into a new target; Jev on a set's units
  __main__.py   python -m learnsubs.evalsets draw|sheet|import|compare|settle|baseline|score|page
tests/test_evalsets_draw.py  test_evalsets_links.py  test_evalsets_score.py  test_evalsets_page.py
eval/GUIDELINES.md
eval/<set>/units.json  links.json  passes/a.json  passes/b.json  jev.json
```

---

### Task 1: Sets, the draw and the sheets

**Files:**
- Create: `learnsubs/evalsets/__init__.py`, `learnsubs/evalsets/draw.py`, `learnsubs/evalsets/__main__.py`
- Modify: `.gitignore` (remove the `eval/` line)
- Test: `tests/test_evalsets_draw.py`
- Also commit: `docs/superpowers/specs/2026-11-21-alignment-eval-sets-design.md`, this plan

**Interfaces:**
- Produces, in `learnsubs/evalsets/__init__.py`:
  - `EVAL = Path("eval")`, `RUNS = Path("/Users/jmz/git/learnsubs/work/debug")`, `SCRATCH = Path("/Users/jmz/git/learnsubs/work/eval-sets")`, `SEED = 20261121`
  - `SETS: dict[str, dict]`, exactly:

    | name | lang | tr | kind | parts: runs, n |
    |---|---|---|---|---|
    | `ja-en-gloss` | ja | en | gloss | tune: `gits-s01e01-ja-fixed`, `gits-s01e02-ja`, `hanamaru-e01-ja`, 60; unseen: `chainsmoker-s01e01-ja`, 40 |
    | `ja-en-supplied` | ja | en | subtitles | the same runs and numbers |
    | `zh-en-gloss` | zh | en | gloss | tune: `linkclick-s01e01-zh`, `linkclick-s01e02-zh`, 60; unseen: `linkclick-s01e03-zh`, 40 |
    | `zh-en-supplied` | zh | en | subtitles | the same |
    | `en-zh-gloss` | en | zh | gloss | check: `alicesteve-s01e01-en`, `alicesteve-s01e02-en`, 30 |
    | `ja-de-gloss` | ja | de | gloss | check: `gits-s01e02-ja`, 30; `"made": True` |
    | `ja-es-gloss` | ja | es | gloss | check: `gits-s01e02-ja`, 30; `"made": True` |
    | `ja-ko-gloss` | ja | ko | gloss | check: `gits-s01e02-ja`, 30; `"made": True` |

    Shape: `{"lang": "ja", "tr": "en", "kind": "gloss", "parts": {"tune": {"runs": [...], "n": 60}, ...}}`.
    `"made"` sets take their units from `SCRATCH/<set>/<source>/units.json`, not from a stored run: task 5 makes
    those and teaches `draw` to read them; in this task `draw` refuses a `"made"` set by name.
  - `load(name: str, file: str) -> dict` and `save(name: str, file: str, data: dict) -> None` for `eval/<name>/<file>`
    (JSON, `ensure_ascii=False, indent=1`, parents made).
  - `spoken(unit: dict) -> list[int]`: indices of `tr_words` with a non-empty `core`.
- Produces, in `draw.py`:
  - `stored(run: str, source: str, kind: str, tr: str, runs: Path = RUNS) -> tuple[int, list[dict]]`: the newest job
    number (highest `n` of `job.<n>`) and its `<source>/translations/<kind>-<tr>/units_merged.json`.
  - `eligible(unit) -> bool`: has `src_words` and at least one spoken translated word.
  - `draw(name: str, runs: Path = RUNS, seed: int = SEED) -> dict`: the set's `units.json` content,
    `{"set", "seed", "units": [{"id": int, "part": str, "run": str, "job": int, "source": "subtitles"|"transcript", "unit_id": int, "unit": {...as stored...}}]}`,
    `id` counting from 0 in drawn order.
  - `sheet(units: dict, part: str | None = None) -> list[dict]`: for annotators,
    `[{"id", "src_text", "tr_text", "src": ["0: いい", "1: から"], "tr": ["0: It's", ...]}]`: each word's `core`
    (its `surface` where `core` is empty, marked `"3: - (not spoken)"`), and nothing else of the unit.
- CLI: `python -m learnsubs.evalsets draw SET...` writes `eval/<set>/units.json` (refusing to overwrite one that
  exists without `--again`) and prints units per part, run and source; `sheet SET [--part=P] [--chunk=20]` writes
  `SCRATCH/sheets/<set>.<part>.<k>.json` and prints the paths.

The draw's rule, which the signature does not determine. For each part: a `random.Random(f"{seed}:{name}:{part}")`;
the part's `n` is shared among its runs in proportion to their eligible units (subtitles source), largest remainder;
within a run, half its share (rounded up) is sampled from the `subtitles` source, then the rest from the `transcript`
source among units that overlap in time no unit already drawn from that run (`start < other.end and other.start <
end`); a source with too few gives what it has and the shortfall is offered to the run's other source, then dropped.
Units are listed by run, then by `start`.

- [ ] **Step 1: Write the failing tests** in `tests/test_evalsets_draw.py`, on a fake runs tree built in a
  `tempfile.TemporaryDirectory` (a helper `tree(tmp, {run: {source: [units]}}, kind, tr)` writing
  `job.1/...` and `job.2/...` with different units, so "newest" is checked):

```python
class DrawTest(unittest.TestCase):
    def test_it_draws_from_the_newest_job_the_numbers_asked_split_between_sources(self):
        # two runs of 100 and 50 eligible units a source, n=30 → 20 and 10; 10+10 and 5+5 by source; all job 2
    def test_no_two_units_of_a_run_overlap_in_time(self):
    def test_units_without_words_on_both_sides_or_with_only_unspoken_words_are_never_drawn(self):
    def test_a_run_with_too_few_units_gives_what_it_has(self):
        # a run of 19 units a source (all overlapping pairwise across sources), share 25 → 19 drawn, no error
    def test_the_same_seed_draws_the_same_units_and_another_seed_others(self):
    def test_ids_count_from_zero_and_each_unit_keeps_its_run_job_source_and_unit_id(self):

class SheetTest(unittest.TestCase):
    def test_a_sheet_has_the_texts_and_numbered_words_and_nothing_else(self):
        # keys exactly {"id","src_text","tr_text","src","tr"}; "allowed" and times absent from its JSON
    def test_an_unspoken_word_is_numbered_and_marked(self):
        # tr_words [{"surface":"-","core":""},{"surface":"Go!","core":"Go"}] → ["0: - (not spoken)", "1: Go"]

class SetsTest(unittest.TestCase):
    def test_every_set_names_languages_the_pipeline_knows(self):
        # langs.get(s["lang"]) and langs.translation(s["tr"]) succeed for each of the eight
    def test_main_sets_have_tune_60_and_unseen_40_and_small_sets_check_30(self):
```

- [ ] **Step 2: Run** `uv run python -m unittest tests.test_evalsets_draw -v`. Expected: import error.
- [ ] **Step 3: Implement** `__init__.py`, `draw.py` and the `draw` and `sheet` commands as specified.
- [ ] **Step 4: Run the tests.** Expected: all pass.
- [ ] **Step 5: Remove `eval/` from `.gitignore`, make the worktree's `work` symlink, and draw the five stored sets:**

Run: `uv run python -m learnsubs.evalsets draw ja-en-gloss ja-en-supplied zh-en-gloss zh-en-supplied en-zh-gloss`
Expected: five `eval/<set>/units.json`; main sets 100 units or a stated shortfall, `en-zh-gloss` 30; every printed
count by source non-zero. `git status` shows `eval/` untracked, not ignored.

- [ ] **Step 6: Commit** the package, test, `.gitignore`, the five `units.json`, the spec and this plan.

### Task 2: The links format

**Files:**
- Create: `learnsubs/evalsets/links.py`
- Modify: `learnsubs/evalsets/__main__.py`
- Test: `tests/test_evalsets_links.py`

**Interfaces:**
- Consumes: `load`, `save`, `spoken`, `SETS` (task 1).
- Produces the format of a pass and of `links.json`:

```json
{"annotator": "a",
 "units": {"12": {"unsure": null,
                  "src_gloss": ["I", "yesterday", "not", "go", "school"],
                  "tr_gloss": null,
                  "links": [{"sure": [0], "possible": []}, {"sure": [2, 3], "possible": []}]}}}
```

  `links` has one entry per translated word, in order (unspoken words: both lists empty). `unsure` is null or the
  reason. `tr_gloss` is null when the set's `tr` is `en`, else one string per translated word. `annotator` is `"a"`,
  `"b"` or `"settled"`.
- `check(units: dict, links: dict, tr: str, ids: set[int] | None = None) -> list[str]`: problems, empty when sound.
  `ids`: the units that must be present (default: all of the set's).
- `differences(a: dict, b: dict) -> list[dict]`: `[{"id", "word", "a": {"sure", "possible"}, "b": {...}}]` for every
  translated word whose two entries differ as sets, and `{"id", "unsure": {"a": ..., "b": ...}}` for every unit one
  or both flagged.
- `settle(a: dict, b: dict, decisions: dict) -> dict`: `links.json` content: where the passes agree, that; where they
  differ, `decisions[str(id)]["links"][str(word)]` (`{"sure", "possible"}`) and `decisions[str(id)]["unsure"]`;
  glosses from pass a. Raises `ValueError` naming every difference without a decision.
- CLI: `import SET a|b FILE...` merges chunk files into `eval/<set>/passes/<a|b>.json` (a unit present twice with
  different content is refused), printing `check`'s problems and how many of the set's units are still missing;
  `compare SET` writes `SCRATCH/<set>.differences.json` (each difference with the unit's sheet entry beside it) and
  prints counts; `settle SET DECISIONS.json` writes `eval/<set>/links.json`.

- [ ] **Step 1: Write the failing tests**

```python
class CheckTest(unittest.TestCase):
    def test_a_sound_pass_has_no_problems(self):
    def test_it_names_a_missing_unit_a_wrong_number_of_words_and_an_index_out_of_range(self):
    def test_a_word_cannot_be_sure_and_possible_to_the_same_source(self):
    def test_an_unspoken_word_may_not_be_linked(self):
    def test_glosses_are_required_one_a_spoken_word_and_one_a_translated_word_when_the_translation_is_not_english(self):
    def test_an_unsure_unit_needs_a_reason_and_may_leave_its_links_empty(self):

class DifferencesTest(unittest.TestCase):
    def test_same_links_in_another_order_are_no_difference(self):
    def test_sure_against_possible_and_link_against_none_are_differences(self):
    def test_a_unit_either_pass_flags_unsure_is_listed_once(self):

class SettleTest(unittest.TestCase):
    def test_agreement_is_kept_and_a_decision_fills_each_difference(self):
    def test_a_difference_without_a_decision_is_refused_by_name(self):
    def test_the_result_passes_check_and_is_marked_settled(self):
```

- [ ] **Step 2: Run** `uv run python -m unittest tests.test_evalsets_links -v`. Expected: import error.
- [ ] **Step 3: Implement** `links.py` and the three commands.
- [ ] **Step 4: Run the tests.** Expected: all pass.
- [ ] **Step 5: Commit.**

### Task 3: The guidelines

**Files:**
- Create: `eval/GUIDELINES.md`

No code. The document both annotators are given whole. It must stand alone: an annotator reads nothing else.

- [ ] **Step 1: Write `eval/GUIDELINES.md`** with these parts, in this order:
  1. The task in three sentences, and the worked example from the spec (我 昨天 没 去 学校 → "I skipped school
     yesterday.") in the pass format of task 2, including its glosses.
  2. Sure, possible, no source, and `unsure` (a whole unit; give the reason; kept, not scored), as the spec defines
     them.
  3. The seven conventions of the spec's "The guidelines" section, each with one example in Japanese and one in
     Chinese with English glosses (dropped subject; articles and dummy words; particles and endings; idioms; repeated
     words; names; one word from several).
  4. What is not shown and not to be sought: Jev's scores, the other pass, which word pairs the pipeline asks about.
     Links may join any translated word to any spoken word of the unit.
  5. Glosses: one short literal English gloss a spoken word (`src_gloss`), and a translated word when the translation
     is not English (`tr_gloss`); a particle is glossed by its function ("[topic]", "[object]").
  6. Output: the pass JSON for the chunk, nothing else; unspoken words get empty lists; say at the end of the reply,
     outside the JSON, which units were hard and why.
- [ ] **Step 2: Read it as an annotator would** against five units of `ja-en-gloss`'s sheet and five of
  `zh-en-supplied`'s: every word of them must be decidable from the text. Add a convention for what isn't (and note
  it for the owner's page in task 7), or flag it as a case for `unsure`.
- [ ] **Step 3: Commit.**

### Task 4: The scorer

**Files:**
- Create: `learnsubs/evalsets/score.py`
- Modify: `learnsubs/evalsets/__main__.py`
- Test: `tests/test_evalsets_score.py`

**Interfaces:**
- Consumes: `load`, `spoken`, the links format (task 2); `learnsubs.evaluate.sharpen` and `ease`; the theme's
  `min_influence` and `competition` read from `themes/default.json` (not copied as numbers).
- A score file, Jev's and any method's: `{"method": str, "cost": float | null, "scores": {"<id>": matrix[tr][src]}}`,
  values 0..1.
- Produces:
  - `rendered(m) -> np.ndarray`: `ease(sharpen(m, competition), floor)`.
  - `as_scores(units: dict, links: dict) -> dict`: a pass as a method: `{"<id>": matrix}` (each the shape of its
    unit) with 1.0 on sure links, 0.1 on possible
    (under the floor: never lit, but the brightest of a word with no sure link), 0 elsewhere.
  - `count(units: dict, links: dict, scores: dict, part: str | None = None, render: bool = True) -> dict` with integer
    keys `units`, `unsure`, `missing`, `words` (translated words with a sure link), `top1_sure`, `top1_possible`,
    `sure_links`, `sure_found`, `sure_masked` (sure links on pairs whose `allowed` is 0), `nosource_words`,
    `nosource_lit`, `lit_cells`, `lit_false`, `pairs` (cells of scored units).
  - `rates(c: dict) -> dict`: `top1`, `top1_possible`, `found`, `nosource_lit`, `lit_false`, each a share or `None`
    when its denominator is 0.
  - `table(name: str, files: list[Path]) -> list[dict]`: rows `{"set", "part", "method", "against", ...rates, "cost", "cost_per_1000_pairs"}`.
- CLI: `score SET... [--scores=FILE,...]` prints the table; without `--scores`, Jev's (`eval/<set>/jev.json`) where
  it exists. Sets without `links.json` are skipped with a line saying so.

Rules the signatures do not determine:
- Unsure units (in the reference) are left out of every count but `unsure`. A unit absent from `scores` counts in
  `missing`, and as an all-zero matrix otherwise.
- Only spoken translated words are counted; "lit" is at or over the floor, after `rendered` when `render`, else on the
  raw score.
- Top-1 for a word with a sure link: the brightest cells are those within 1e-9 of the row's maximum; all zero is
  wrong; a hit (`top1_sure`) when any brightest cell is a sure link, else `top1_possible` when any is possible.
- `lit_false`: lit cells that are neither sure nor possible, over spoken words. `nosource_lit`: words with no sure
  and no possible link that have a lit cell.
- Rows of `table` for each part of the set, and all parts together where there is more than one:
  1. each method against `links.json`, rendered (`against: "settled"`);
  2. each method against `links.json`, raw (`against: "settled, raw"`);
  3. each method against pass a and against pass b, rendered, the two `rates` averaged (`against: "one annotator"`);
  4. `method: "annotators"`, `against: "one annotator"`: `as_scores(units, a)` counted against b and
     `as_scores(units, b)` against a,
     `render=False`, averaged. This is the ceiling.
  Cost is the file's `cost` scaled to the part by its share of the file's `pairs`.

- [ ] **Step 1: Write the failing tests.** A helper builds a one-unit set: spoken words `我 昨天 没 去 学校`,
  translated `I skipped school yesterday`, links `I:[0] skipped:[2,3] school:[4] yesterday:[1]`, all sure.

```python
class CountTest(unittest.TestCase):
    def test_a_perfect_method(self):
        # 1.0 on every sure link → words 4, top1_sure 4, sure_links 5, sure_found 5, lit_false 0
    def test_a_method_that_lights_everything(self):
        # all 0.9 → top1_sure 4 (ties include a sure cell), sure_found 5, lit_cells 20, lit_false 15
    def test_a_method_that_lights_nothing(self):
        # zeros → top1_sure 0, sure_found 0, lit_cells 0
    def test_a_word_with_two_sure_sources_is_a_hit_on_either_and_found_counts_both(self):
        # skipped: 0.9 on 没, 0.0 on 去 → top1 hit; sure_found for that word 1 of 2
    def test_the_brightest_being_only_possible_counts_apart(self):
    def test_a_word_with_no_source_that_is_lit_is_false_light(self):
        # add "really" with no links, lit 0.9 on 没 → nosource_words 1, nosource_lit 1, lit_false 1
    def test_possible_links_lit_are_neither_found_nor_false(self):
    def test_an_unsure_unit_is_left_out_and_counted_as_unsure(self):
    def test_a_unit_the_method_lacks_is_missing_and_its_words_wrong(self):
    def test_unspoken_words_are_not_counted_however_the_method_scores_them(self):
    def test_sure_links_on_pairs_the_mask_forbids_are_counted(self):
    def test_a_score_under_the_floor_is_not_lit_and_competition_dims_a_runner_up(self):
        # row [0.9, 0.5] in a column where 0.5 is not the best → rendered second cell under the floor
    def test_part_keeps_only_that_part(self):

class CeilingTest(unittest.TestCase):
    def test_a_pass_against_itself_is_perfect(self):
    def test_a_pass_with_two_sure_links_ties_and_hits(self):
    def test_a_pass_whose_only_link_is_possible_has_it_brightest_but_not_lit(self):

class TableTest(unittest.TestCase):
    def test_rows_are_settled_raw_one_annotator_and_the_annotators_for_each_part_and_all(self):
    def test_cost_is_shared_by_pairs(self):
        # cost 1.0, tune part holds 3/4 of the pairs → 0.75
    def test_the_floor_and_competition_are_the_themes(self):
        # equal to json.load(themes/default.json)["min_influence"], ["competition"]
```

- [ ] **Step 2: Run** `uv run python -m unittest tests.test_evalsets_score -v`. Expected: import error.
- [ ] **Step 3: Implement** `score.py` and the `score` command.
- [ ] **Step 4: Run the tests.** Expected: all pass.
- [ ] **Step 5: Commit.**

### Task 5: Jev's baseline and the three made glosses

**Files:**
- Create: `learnsubs/evalsets/glossed.py`
- Modify: `learnsubs/evalsets/__main__.py`, `learnsubs/evalsets/draw.py` (`draw` reads a `"made"` set's units)
- Test: `tests/test_evalsets_draw.py` (add `BaselineTest`, `MadeTest`)

**Interfaces:**
- Consumes: `stored`, `draw` (task 1); `learnsubs.gloss.gloss_srt`, `learnsubs.pair.pair_section`,
  `learnsubs.influence.score_units` and `DEFAULT_MODE`, `learnsubs.jev.Jev`, `learnsubs.langs`.
- Produces:
  - `copied(name: str, units: dict, runs: Path = RUNS) -> dict`: a score file (task 4's format, `method:
    "jev ctx_srconly_aligned"`) for a stored set: each drawn unit's matrix from its job's
    `influence_jev_ctx_srconly_aligned.json` (keyed by `unit_id`), and `cost`: for each job folder drawn from, its
    `.cost.json` cost times the drawn units' pairs over all its units' pairs (pairs: `len(src_words) * len(tr_words)`).
  - `make(name: str, runs: Path = RUNS, scratch: Path = SCRATCH) -> float`: for a `"made"` set and each source: copies
    `src.srt` and `src_aligned.json` from the run's newest `job.<n>/<source>/translations/` into
    `scratch/<name>/<source>/`, glosses it into the set's `tr` (`gloss_srt`, its `gloss.srt` copied to `tr.srt`), pairs
    it (`pair_section(..., gloss=True)`), and gives each unit of `units.json` an `id` if it has none. Returns the spend.
    `draw` then reads a made set's units from there (job number 0).
  - `asked(name: str, units: dict) -> dict`: a score file from asking Jev afresh about the set's units
    (`score_units`, `DEFAULT_MODE`, the set's `tr`), `cost` what Jev's client says they cost, cached answers included.
- CLI: `baseline SET...` writes `eval/<set>/jev.json` (`copied` for stored sets, `asked` for made ones) and prints the
  cost; `make SET...` runs `make` and prints the spend.

- [ ] **Step 1: Write the failing tests** (offline: `copied` on the fake tree of task 1 with influence and cost files
  beside the units; `make`'s gloss and pairing replaced by stubs through `unittest.mock.patch`):

```python
class BaselineTest(unittest.TestCase):
    def test_each_unit_gets_the_matrix_stored_under_its_unit_id_in_its_own_job_and_source(self):
    def test_cost_is_each_jobs_cost_by_the_share_of_its_pairs_drawn(self):
        # a job of cost 0.30 whose units hold 300 pairs, 100 of them drawn → 0.10
    def test_a_matrix_whose_shape_is_not_the_units_is_refused(self):

class MadeTest(unittest.TestCase):
    def test_a_made_set_is_glossed_into_its_language_and_paired_as_a_gloss_for_each_source(self):
        # gloss_srt called with target "de"; pair_section with gloss=True and tr.code "de"
    def test_draw_reads_a_made_sets_units_from_the_scratch_folder(self):
```

- [ ] **Step 2: Run** `uv run python -m unittest tests.test_evalsets_draw -v`. Expected: the new tests fail.
- [ ] **Step 3: Implement** `glossed.py` and the two commands.
- [ ] **Step 4: Run the tests.** Expected: all pass.
- [ ] **Step 5: Write the stored sets' baselines** (free): `uv run python -m learnsubs.evalsets baseline ja-en-gloss
  ja-en-supplied zh-en-gloss zh-en-supplied en-zh-gloss`. Expected: five `jev.json`, each cost a few cents. Do not
  open them.
- [ ] **Step 6: Make and draw the three glossed sets** (paid, a cent or so):
  `uv run --env-file /Users/jmz/git/learnsubs/.env python -m learnsubs.evalsets make ja-de-gloss ja-es-gloss ja-ko-gloss`,
  then `uv run python -m learnsubs.evalsets draw ja-de-gloss ja-es-gloss ja-ko-gloss`. Expected: 30 units each, from
  both sources. Read ten lines of each `gloss.srt`: they must be in the target language and script, a line a source
  line.
- [ ] **Step 7: Ask Jev about them** (paid, cents):
  `uv run --env-file /Users/jmz/git/learnsubs/.env python -m learnsubs.evalsets baseline ja-de-gloss ja-es-gloss ja-ko-gloss`.
  Note the spend of steps 6 and 7 for the final report.
- [ ] **Step 8: Commit** the code, the three `units.json` and the eight `jev.json`.

### Task 6: Annotate `ja-en-gloss`, tune part

No code. Sixty units, two blind passes, settled.

- [ ] **Step 1: Sheets.** `uv run python -m learnsubs.evalsets sheet ja-en-gloss --part=tune --chunk=20`.
- [ ] **Step 2: Pass a**, by the session's model (in the session, or a fork a chunk): for each chunk, read
  `eval/GUIDELINES.md` and the chunk, write the pass JSON to `SCRATCH/passes/ja-en-gloss.tune.<k>.a.json`. Then
  `uv run python -m learnsubs.evalsets import ja-en-gloss a SCRATCH/passes/ja-en-gloss.tune.*.a.json`. Expected: no
  problems; only unseen-part units missing.
- [ ] **Step 3: Pass b**, by fresh `opus` subagents, one a chunk, in parallel. Each prompt: "You are annotating word
  alignments. Read /…/eval/GUIDELINES.md and /…/sheets/ja-en-gloss.tune.<k>.json. Read no other file under eval/ or
  work/. Write the pass JSON (annotator "b") to /…/passes/ja-en-gloss.tune.<k>.b.json and reply with the units you
  found hard and why." Then `import ja-en-gloss b ...`. Expected: no problems. A chunk with problems goes back to the
  same subagent with `check`'s lines.
- [ ] **Step 4: Compare.** `uv run python -m learnsubs.evalsets compare ja-en-gloss`. Note the counts: words that
  differ, of how many; units flagged unsure.
- [ ] **Step 5: Settle.** Read every difference in `SCRATCH/ja-en-gloss.differences.json` against the guidelines and
  write `SCRATCH/ja-en-gloss.decisions.json`. A difference that shows a convention the guidelines lack is noted (for
  task 7), decided the same way every time, and not yet written into the guidelines. Then
  `uv run python -m learnsubs.evalsets settle ja-en-gloss SCRATCH/ja-en-gloss.decisions.json`.
- [ ] **Step 6: Score.** `uv run python -m learnsubs.evalsets score ja-en-gloss`. Expected: Jev's three rows and the
  annotators' row for the tune part. This is the first time anyone looks at Jev's scores for these units.
- [ ] **Step 7: Commit** the two passes and `links.json`.

### Task 7: The owner's page, and the owner's corrections

**Files:**
- Create: `learnsubs/evalsets/page.py`
- Modify: `learnsubs/evalsets/__main__.py`
- Test: `tests/test_evalsets_page.py`

**Interfaces:**
- Consumes: `load` (task 1), `differences` (task 2), `count`, `rendered` (task 4).
- Produces:
  - `order(units, links, a, b, jev) -> list[int]`: unit ids: first those where the passes differed (most differing
    words first), then by how far Jev is from the settled links (wrong top-1 words plus false-lit cells, most first),
    then the rest by id.
  - `page(name: str, limit: int | None = None) -> str`: one self-contained HTML document (inline CSS and script, no
    network): the set's score table on top; then each unit in `order`, up to `limit`: its run, source and start time
    (m:ss), the spoken line as word boxes with the literal gloss under each, the translation as word boxes (gloss
    under each when not English), and an inline SVG drawing a line from each translated word to each linked spoken
    word (sure solid, possible dashed); no-source words outlined; unspoken words greyed; an `unsure` unit shows its
    reason and no lines; where the passes differed, the words concerned are marked and a details block gives both
    passes' links in words ("a: skipped ← 没, 去; b: skipped ← 去, possibly 没"). All text from the sets is
    HTML-escaped.
- CLI: `page SET [--limit=N]` writes `SCRATCH/<set>.html` and prints the path.

- [ ] **Step 1: Write the failing tests**

```python
class OrderTest(unittest.TestCase):
    def test_units_the_passes_differed_on_come_first_then_those_jev_is_furthest_from_then_the_rest(self):

class PageTest(unittest.TestCase):
    def test_every_spoken_word_has_its_gloss_and_a_non_english_translation_has_its_own(self):
    def test_text_from_the_set_is_escaped(self):
        # a tr word "<i>x</i>" appears as &lt;i&gt;
    def test_sure_and_possible_links_are_marked_apart_and_a_no_source_word_is_marked(self):
        # data attributes or classes: link-sure, link-possible, no-source
    def test_an_unsure_unit_shows_its_reason_and_draws_nothing(self):
    def test_a_unit_the_passes_differed_on_says_what_each_said(self):
    def test_limit_keeps_the_first_units_of_the_order(self):
    def test_the_page_asks_for_nothing_from_the_network(self):
        # no "http://" or "https://" in the document
```

- [ ] **Step 2: Run** `uv run python -m unittest tests.test_evalsets_page -v`. Expected: import error.
- [ ] **Step 3: Implement** `page.py` and the command. The lines are placed by a small inline script from the word
  boxes' positions, on load and on resize; units stack in one column no wider than 1200 px.
- [ ] **Step 4: Run the tests.** Expected: all pass.
- [ ] **Step 5: Render and look.** `uv run python -m learnsubs.evalsets page ja-en-gloss --limit=25`; screenshot it
  in a 1280 px wide browser, light and dark: every line readable, no line crossing a word it does not join, nothing
  wider than the window. The screenshot is the test for the layout.
- [ ] **Step 6: Commit** the code.
- [ ] **Step 7: Give the owner the page** (the file, by SendUserFile) with: the score table in words, the
  conventions the first set forced beyond the spec's seven, and the lines the annotators found hard. **Stop here for
  the owner's corrections.** Apply what they correct: a link, in `links.json` (through a decisions file and `settle`,
  so the passes stay as they were); a convention, in `eval/GUIDELINES.md`, then re-settle every decided difference it
  touches. If a convention changes what a pass should have said, the passes of task 6 are redone for the units it
  touches only. Commit.

### Task 8: Annotate the remaining tune parts

No code. As task 6, steps 1 to 7, for the tune part of `ja-en-supplied`, `zh-en-gloss`, `zh-en-supplied` (60 units
each), one set at a time, with the guidelines as corrected in task 7.

- [ ] **Step 1: `ja-en-supplied`**, tune: sheets, pass a, pass b, compare, settle, score, commit.
- [ ] **Step 2: `zh-en-gloss`**, tune: the same.
- [ ] **Step 3: `zh-en-supplied`**, tune: the same.
- [ ] **Step 4:** If the supplied sets show more than a fifth of translated words differing between passes, stop and
  tell the owner with ten examples before going on: the guidelines are not deciding non-literal lines, and annotating
  five more sets by them would waste the work.

### Task 9: Annotate the unseen parts and the check-only sets

No code. As task 6, steps 1 to 7.

- [ ] **Step 1:** The unseen part (40 units) of each of the four main sets.
- [ ] **Step 2:** `en-zh-gloss`, `ja-de-gloss`, `ja-es-gloss`, `ja-ko-gloss` (30 units each, `tr_gloss` required).
  For `ja-ko-gloss` both annotators are told to flag `unsure` freely; say in the report how many were.
- [ ] **Step 3:** `uv run python -m learnsubs.evalsets score` over all eight sets; every set has `links.json`, two
  passes and `jev.json`; `check` reports no problems for any pass or settled file. Commit.

### Task 10: Close

**Files:**
- Modify: `README.md` (the "Evaluation" section and the "Experiments" line under Stages)

- [ ] **Step 1: README.** Under "Evaluation": keep the old table, marked as measured on the old set (`eval/A`,
  `eval/B_kaworu`, not kept); add what the new sets are, the command (`python -m learnsubs.evalsets score`), what the
  columns mean in one line each, and the table it printed for Jev and the annotators, per set and part. Point to
  `eval/GUIDELINES.md`.
- [ ] **Step 2: The whole offline suite.** Say it takes a minute or two, then `./deploy --test`. Expected: OK.
- [ ] **Step 3: Pages for the owner:** `page SET --limit=25` for one supplied set and one non-English set, sent with
  the report.
- [ ] **Step 4: Commit, and report:** the table; what was spent; where the annotators were least sure, by set; how
  many sure links sit on masked pairs; that the work is ready to push and that a push redeploys the pipeline (new
  files under `learnsubs/` and `tests/`), which changes nothing a job does.
