# Word groups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New jobs' translation units carry groups of spoken and translated words that go together, and the player, the browser's `.ass` export and the pipeline's renderer draw a group in a second colour while it is spoken.

**Architecture:** The claims mode of the influence stage gives each word that shows no cell a host (a language's rule, or one Jev choice question a word), keeps the hosts it is confident of, and joins words into groups by a pure rule (`learnsubs/groups.py`). Groups travel as an optional unit field, `groups`, through `timings.export`, the layers and the web's loaders, with format 5 unchanged. Each renderer gives a word its group's activation beside its own and mixes the colour from both.

**Tech Stack:** Python 3.12 (`uv run`), unittest; SvelteKit, TypeScript, vitest in `web/`.

**Spec:** `docs/superpowers/specs/2026-11-22-influence-groups-design.md` (builds on `docs/superpowers/specs/2026-11-21-influence-claims-design.md`).

## Global Constraints

- Work in the worktree `/Users/jmz/git/learnsubs/.claude/worktrees/elated-heisenberg-ce7788`, on branch `claude/elated-heisenberg-ce7788`. Never push, never open a pull request, never run `./deploy` with `web`, `pipeline` or `all`.
- Commit messages: one or more plain sentences saying what now happens. No `feat:` prefixes, no attribution or co-author lines, no model names.
- No paid or network calls in Tasks 1 to 7: tests use fakes. Only Task 8 asks Jev, and the controller does it.
- No new site text: no translatable message is added or reworded. A fault is a code (`web/src/lib/fault.ts`).
- Format stays 5: `layers.VERSION`, `job.FORMAT_VERSION`, `LAYERS_VERSION` and the in-memory version 3 are not changed.
- A unit without groups is stored, loaded and drawn exactly as before: the same bytes, the same `.ass` text.
- The claims rule, its constants and the matrix are not changed (`claims.matrix` returns what it returns today).
- Constants, exactly: `HOST = 0.7`, `ANSWER = 0.7`, `HOPS = 4`; `group_color` `"#FFC857"`.
- Python tests: `uv run python -m unittest tests.<module> -v` (debugger tests by module need `PYTHONPATH=tests`); the whole offline suite is `./deploy --test` (about 80 s; 1,506 pass and 32 are skipped before this plan). Web: in `web/`, `npm run check` and `npm test`, with `PUBLIC_CONVEX_URL` taken from `/Users/jmz/git/learnsubs/web/.env.local` (`web/node_modules` in the worktree is a symlink to the base checkout's, which gives two false `$types` errors in `npm run check`).
- Scratch goes under `.superpowers/sdd/` in the worktree, never in `/tmp` and never under `/Users/jmz/git/learnsubs/work`.
- Docstrings and comments say what the code does now, in the repository's style (full sentences, no history).

## Review Focus

- A group names a translated word that takes no part in influence (empty `core`), or a spoken word with no times: the first must never be in a group, and a group's timing must ignore untimed words (a group with no timed spoken word is never active). Tasks 1, 5, 6.
- The web drops words that have no text: a group's indices must follow the kept words, and a group that loses a side or falls under three words must go. Task 4.
- A unit drawn over several pages: every page colours the group's words it shows, timed by all the group's spoken words, including those on other pages. Task 6.
- A translation in the spoken language itself, or of unknown language (`und`): the host questions must name each side as the directions do, and `und` asks nothing about its translated words. Task 2.
- A learnsub without groups: byte-identical layers, an identical `B_kaworu.ref.ass`, and no `groups` key written anywhere. Tasks 3, 5.

---

### Task 1: The groups rule

**Files:**
- Modify: `learnsubs/claims.py`
- Create: `learnsubs/groups.py`
- Test: `tests/test_groups.py`, `tests/test_claims.py`

**Interfaces:**
- Produces: `claims.scores(a, b, offered) -> list[list[float]]`: `a[i][k] + b[i][k] - a[i][k] * b[i][k]` where `offered[i][k]` is truthy, else `0.0`, unrounded. `claims.matrix` computes its `S` with it and returns exactly what it returns today.
- Produces, in `learnsubs/groups.py`:
  - `HOST = 0.7`, `ANSWER = 0.7`, `HOPS = 4`.
  - `joined(m, s, hosts) -> dict[tuple[str, int], tuple[int | None, bool]]`. `m`: the stored matrix `[translated][spoken]`. `s`: `claims.scores` of the same unit. `hosts`: `{"tr": {i: (host, p)}, "src": {k: (host, p)}}`, one entry for every word of the side that shows no cell in `m`; `host` an index of the same side or `None`; `p` the answer's probability, or `None` when the host came by rule or there is no host. Returns, for every entry, `(side, word) -> (reached, kept)`.
  - `groups(m, joins) -> list[list[list[int]]]`. `joins`: `(side, word, reached)` for the kept words. Returns groups `[spoken indices, translated indices]`, each list ascending, ordered by first spoken index.
- A word **shows a cell**: translated `i` when any `m[i][k] > 0`; spoken `k` when any `m[i][k] > 0`.
- `reached`: from the word, take its host, then that word's host while that word shows no cell: the first word that shows a cell. `None` when a host is `None`, a word comes twice, or more than `HOPS` hosts would be followed (the word, at most three words that show no cell, then the reached word).
- `kept`: `reached` is not `None`, the reached word's largest `s` (over its row for a translated word, its column for a spoken word) is at least `HOST`, and the word's own `p` is `None` (a rule) or at least `ANSWER`. Words between are not tested.
- `groups`: join the two words of every `m[i][k] > 0` and each `(side, word)` to its `reached`; a connected set with at least one word a side and at least three words is a group.

- [ ] **Step 1: Write the failing tests** in `tests/test_groups.py`, hand-worked (`T` = translated, `S` = spoken):
  - `claims.scores([[.5]], [[.5]], [[1]]) == [[.75]]`; not offered gives `0.0`; `claims.matrix` of the cases in `tests/test_claims.py` unchanged (that file still passes).
  - a single pair, `m = [[.9]]`: `groups(m, []) == []`.
  - one translated word with two spoken cells, `m = [[.9, .8]]`: `[[[0, 1], [0]]]`.
  - a rule host kept: `m = [[.9, 0]]`, `s = [[.9, 0]]`, `hosts = {"tr": {}, "src": {1: (0, None)}}`: `joined == {("src", 1): (0, True)}`, and `groups(m, [("src", 1, 0)]) == [[[0, 1], [0]]]`.
  - the reached word's score at `0.7` is kept, at `0.69` not (`m` and `s` both `[[.69, 0]]`); a question's `p` of `0.7` kept, `0.69` not.
  - the best score is read from `s`, not `m` (a cell the claims rule dropped still counts): a translated word hosted to translated word 0, with `m = [[.5, 0], [0, 0]]`, `s = [[.5, .8], [0, 0]]`, `hosts = {"tr": {1: (0, .9)}, "src": {1: (None, None)}}`, is kept (word 0's row holds `.8`); a spoken word hosted to spoken word 0, with `m = [[.5, 0]]`, `s = [[.5, .8]]`, `hosts = {"tr": {}, "src": {1: (0, None)}}`, is not (word 0's column holds only `.5`).
  - a chain: `hosts["src"] = {1: (0, .2), 2: (1, .9)}` with spoken 0 showing `.9`: word 2 reaches 0 and is kept, word 1 reaches 0 and is not; `groups` with only word 2's join gives `[[[0, 2], [0]]]`.
  - a loop (`{1: (2, None), 2: (1, None)}`): both `(None, False)`. A host of `None`: `(None, False)`.
  - four hosts followed reaches; five does not.
  - two groups come ordered by first spoken index, and a word in neither is in neither.
- [ ] **Step 2: Run them, expect failure** (`uv run python -m unittest tests.test_groups -v`: `ModuleNotFoundError`).
- [ ] **Step 3: Implement** `claims.scores` and `learnsubs/groups.py` (pure, no numpy, a module docstring that states the rule).
- [ ] **Step 4: Run** `tests.test_groups` and `tests.test_claims`: pass.
- [ ] **Step 5: Commit.**

### Task 2: Hosts in the influence stage

**Files:**
- Modify: `learnsubs/langs/__init__.py`, `learnsubs/langs/ja.py`, `learnsubs/langs/zh.py`, `learnsubs/influence.py`, `learnsubs/debug/query.py`, `learnsubs/debug/tracks.py`
- Test: `tests/test_influence.py`, `tests/test_trace.py` or the debugger tests that cover `Variant.influence`, a test of the two languages' rules beside their other tests

**Interfaces:**
- Consumes: `claims.scores`, `groups.joined`, `groups.groups` (Task 1); `directions`, `labels`, `word_refs`, `_key`, `_cores`, `together` in `influence.py`.
- Produces, in `learnsubs/langs/__init__.py`: `ASK = "ask"`; `Lang.host: Callable[[list[str], int], int | None | str] | None = None`, taken from the language's module as its other rules are (`getattr(module, "host", None)`). `host(cores, k)` returns the index of word `k`'s host, `None` for no host, or `ASK`.
  - `langs/ja.py`: `host(cores, k)` is `k - 1`, or `None` for `k == 0`.
  - `langs/zh.py`: for `cores[k]` in `的 了 着 过 吧 吗 呢 啊 得 地 啦 嘛 呀 哦 哈 呗 的话 而已`: `k - 1`, or `None` for the first word; in `把 被 在 给 从 对 跟 向 让 都 也 就 还 才 又 再 很 太 不 没 别`: `k + 1`, or `None` for the last word; otherwise `ASK`.
- Produces, in `learnsubs/influence.py`:
  - `WHICH_HOST = "In this {L} line, the {L} word {w} belongs to a phrase. Which word is the head of that phrase: the content word it serves? (For a particle, preposition or article: the noun it marks. For an auxiliary, copula or subject pronoun: the main verb or predicate word. For a conjunction: the main word of what it introduces.)"` and `NO_HOST = "none: it stands alone (an interjection, a filler, or a word that serves no other word of the line)"`.
  - `async hosts(jev, unit, lang, mode, m, tr=None) -> dict`: the `hosts` argument of `groups.joined` for the unit's matrix `m`. For each side, the words that show no cell (translated: spoken translated words only). Spoken side: `lang.host` where the language has one, and a question for `ASK` or where it has none. Translated side: a question, except that a translation of unknown language (`tr.code == langs.UNDETERMINED`) gives every such word `(None, None)`. A side with fewer than two words to offer (spoken: its words; translated: its spoken translated words) asks nothing: `(None, None)`. One request a side, the two sent with `together`, spoken side first: state `{_key(name): text}` with the side's name from `labels(lang, tr)` and its line (`unit["src_text"]`, `unit["tr_text"]`); questions keyed `w<index>`, `{"type": "choice", "instructions": WHICH_HOST.format(L=name, w=ref), "criteria": {"j<index>": ref of each other offered word of the side, in order, "none": NO_HOST}}`, references by `word_refs` in the mode's reference mode, as `directions`. An answer gives `(None, p)` for `none`, else `(index, p)`, `p = answer["probabilities"].get(answer["choice"], 0.0)`.
  - `async score_units_grouped(jev, units, lang, mode, tr=None, scored=..., trace_dir=None) -> tuple[list, dict]`: the matrices `score_units` returns, and `{unit id: groups}` for the units that have any (always empty for a mode without `claims`). `score_units` keeps its signature and returns the matrices.
  - In a claims mode, for each unit, after `influence.raw`: the trace note `influence.hosts` with `dir`, `unit`, `words` (a list of `{"side", "word", "how": "rule" | "question" | "none", "host", "p", "reached", "kept"}`, spoken side first, by index) and `groups`.
  - `run_section` writes, for a mode with `claims`, `groups_jev_<mode>.json` (`{unit id: groups}`, `{}` when no unit has any) beside the matrix file; the host requests' cost is in the mode's `.cost.json` as the directions' is. The question limit and the progress counts are untouched.
- `learnsubs/debug/query.py`: `KNOWN` gains `"influence.hosts"`. `learnsubs/debug/tracks.py` (`Variant.influence`): a matching's `attrs` gains `groups` from the unit's `influence.hosts` note, where it has one.

- [ ] **Step 1: Write the failing tests.** With the file's fake Jev (it answers `choice` from `self.choices`, first option by default):
  - the exact bodies of the two host requests of a Japanese-free unit (a spoken language with no rule, e.g. the file's usual test language) whose matrix leaves one spoken and two translated words unclaimed: state keys, question keys, instructions, criteria keys and texts, `none` last;
  - Japanese: no spoken-side request; the hosts are the words before; the first word has none;
  - Chinese: `的` after a noun is hosted to it by rule, `把` to the word after, a word in neither list is asked, and only it;
  - a side with one word asks nothing; an `und` translation sends no translated-side request and its words get `(None, None)`;
  - a translation in the spoken language itself: the two requests' state keys are the two names `labels` gives;
  - `p` is the chosen option's probability, and a missing probability reads `0.0`;
  - `score_units_grouped` in `ctx_claims`: a unit where a kept rule host makes a group returns it under its id; the same unit in a pair mode returns `{}`; `score_units` returns the same matrices as before for both;
  - the trace: `influence.hosts` comes after the unit's `influence.raw`, with one entry a word and the groups;
  - `run_section` writes `groups_jev_ctx_claims.json`, and nothing named `groups_jev_*` in a pair mode; the progress totals are what they were;
  - the debugger: a matching of a unit with a group carries it in `attrs["groups"]`; the bundle still validates.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.** In `score_units_grouped`'s claims branch: `a, b, offered = await directions(...)`; `m = claims.matrix(a, b, offered)`; `s = claims.scores(a, b, offered)`; `h = await hosts(...)`; `j = groups.joined(m, s, h)`; `g = groups.groups(m, [(side, w, r) for (side, w), (r, kept) in j.items() if kept])`. Update the module's and `run_section`'s docstrings.
- [ ] **Step 4: Run** `tests.test_influence`, `tests.test_trace`, `tests.test_spend`, the language tests and the debugger tests (`PYTHONPATH=tests`): pass.
- [ ] **Step 5: Commit.**

### Task 3: The stored field, pipeline side

**Files:**
- Modify: `learnsubs/timings.py`, `learnsubs/job.py`, `learnsubs/render.py` (`render_section` only), `DESIGN.md`
- Test: `tests/test_layers.py`, the tests of `timings.export` and `validate_v3`, `tests/test_pipeline.py` or `tests/test_addition.py` where a job's layers are checked

**Interfaces:**
- Consumes: `groups_jev_<mode>.json` (Task 2).
- Produces: `timings.export(d, lang, units, infl, with_text=False, *, audio_track=None, kind="subtitles", language="en", groups=None)`: `groups` is `{unit id as str: groups}`; a unit whose id is in it and whose list is not empty gets `"groups"`. `validate_v3` refuses, with `require(..., "groups")`: a value that is not a non-empty list of two-element lists of lists of `int` (not `bool`); an index out of range of its side (`src` against the unit's `src` count, `tr` against its `tr` count); a list not strictly ascending; a word in two groups; a group with an empty side or fewer than three words; `groups` on a unit whose `influence` is `None`.
- `layers.translation_layer` needs no change (it copies unit keys other than `src` and `read`); a test pins that a unit's `groups` is in the layer and that a learnsub without groups gives the same layer as before, byte for byte (`json.dumps` equal).
- `job.py`, where it reads `influence_jev_{DEFAULT_MODE}.json` for `export`: reads `groups_jev_{DEFAULT_MODE}.json` beside it when the file exists and passes it as `groups`. `render.render_section` does the same with the theme's method (`groups_<method>.json` for `influence_<method>.json`).
- `DESIGN.md`, "One current format": one sentence naming a unit's `groups` as an optional field (which words go together: lists of the unit's spoken and translated words), beside the sentence on `scripts`.

- [ ] **Step 1: Write the failing tests:** export with and without `groups`; each refused shape, one case each; the layer carries the field; a job's translation layer has groups when the stage wrote them (the test's stubbed stage files gain a `groups_jev_*` file) and none when it didn't.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the touched test modules, then `./deploy --test`: pass.
- [ ] **Step 5: Commit.**

### Task 4: The stored field, web side

**Files:**
- Modify: `web/src/lib/learnsub/v3.ts`, `web/src/lib/render/learnsub.ts`, `web/src/lib/render/rebuild.ts`, `web/src/lib/fault.ts` (if fault codes are listed there)
- Test: the specs beside them (`versions.spec.ts` or the spec that tests `validateV3`, `learnsub.spec.ts`, `current-timings.spec.ts` or the spec that tests `keptUnits`/`rebuild`, `layers.spec.ts`)

**Interfaces:**
- Produces: `TimingUnit.groups?: [number[], number[]][]` (`v3.ts`); `validateUnits` refuses with `invalid('groups')` exactly the shapes Task 3's `validate_v3` refuses (the two are one contract; `groups` absent is fine, `influence: null` with `groups` is refused).
- Produces: `Unit.groups?: [number[], number[]][]` (`render/learnsub.ts`), indices into the unit's `src_words` and `tr_words`. `parseLearnsub` keeps a unit's `groups` and refuses a malformed one with `new Fault('learnsub.groups')`, by the same rules against the unit's word counts.
- `keptUnits` (`rebuild.ts`): a unit's groups with each index replaced by the word's place among the kept words; a dropped word leaves its group; a group left with an empty side or fewer than three words is dropped; no `groups` key when none is left.
- `assembleTimings` (`layers.ts`) already passes unit keys through: a spec pins that a layer's `groups` reaches the assembled unit.

- [ ] **Step 1: Write the failing specs:** valid groups accepted; each refused shape; `parseLearnsub` round trip and fault; `keptUnits` with a dropped spoken word in a group (indices shift), a group losing its only translated word (dropped), a group falling to two words (dropped); a learnsub without groups gives units without the key.
- [ ] **Step 2: Run, expect failure** (`npm test -- <spec>` in `web/`).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run check` and `npm test`: pass (the two known `$types` errors aside).
- [ ] **Step 5: Commit.**

### Task 5: The pipeline's renderer and the fixtures

**Files:**
- Modify: `themes/default.json`, `learnsubs/render.py`
- Create: `web/src/lib/render/fixtures/B_kaworu.groups.json`, and by running `reference`: `web/src/lib/render/fixtures/B_kaworu.groups.ref.json`, `B_kaworu.groups.ref.ass`
- Modify by running `reference`: `web/src/lib/render/fixtures/B_kaworu.ref.json` (its theme gains the key, its blocks the group activations); `B_kaworu.ref.ass` must not change
- Test: the tests of `render.py` (find them by `grep -l "render" tests/test_*.py`)

**Interfaces:**
- `themes/default.json`: `"group_color": "#FFC857"` after `active_color`.
- `plan_unit(u, infl, th, tr_code="en", groups=None)`: `groups` is the unit's list or `None`. The plan gains `src_group(j)` and `tr_group(i)`, each returning a function of `t`: for a word in a group, `ease(activity(t, start, end, th), th)` with `start` the least `start` and `end` the greatest `end` of the group's spoken words that have times; the constant `0.0` for a word in no group, for a group with no timed spoken word, and for every word when the unit is drawn plainly (`infl` is `None` or it has no spoken words). `keys` gains `start - attack`, `start`, `end`, `end + release` of each group that has times.
- `Look.fill_tags(a, g=0.0)`: the colour is `lerp(lerp(idle, group, g), active, a)` with `group = _rgb(th["group_color"])`; opacity and `\bord` from `a` alone. `fill_tags(a)` and `fill_tags(a, 0.0)` return what `fill_tags(a)` returns today. `outline_tags(a)` is unchanged.
- `animated`: an override is written at a keytime when the word's `a` **or** its `g` changed by more than `0.01` since the keytime before; the outline layer follows `a` alone, as today. Name the changed signature in its docstring; `block_events` passes each word's two functions.
- `ass_text(units, infl, th, lang, tr_code, groups=None)` and `render_section` pass `{unit id: groups}` through.
- `reference(learnsub_path, out_dir, groups_path=None)`: without `groups_path`, as today, and each block gains `"src_group"` and `"tr_group"` (lists a word of 25 values, as `"src"` and `"tr"`; all `0.0`). With it (`B_kaworu.groups.json`, `{unit id: groups}`), writes `B_kaworu.groups.ref.json` and `B_kaworu.groups.ref.ass` instead.
- `B_kaworu.groups.json`: hand-written groups for at least four units of `B_kaworu.learnsub.json`, valid by Task 3's rules against those units' words, among them: a group of two spoken words and one translated word; one of one spoken and two translated words; a group whose spoken words are not adjacent; a unit with two groups.

- [ ] **Step 1: Write the failing tests:** a word in a group and not being said has the group colour's `\1c` at the group's middle; a word being said in a group is the active colour; `fill_tags(a) == fill_tags(a, 0.0)` for `a` in `0, .3, 1`; a unit with `groups=None` gives the same events as before (compare with the current `B_kaworu.ref.ass` text); the group's keytimes are in `keys`; an untimed spoken word is ignored and an all-untimed group is never active.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement,** write `B_kaworu.groups.json`, and run `reference` both ways.
- [ ] **Step 4: Check** `git diff --stat web/src/lib/render/fixtures/B_kaworu.ref.ass` is empty; run the render tests and `./deploy --test`: pass. (The web's specs still pass: they read the keys they know.)
- [ ] **Step 5: Commit.**

### Task 6: The web's renderers

**Files:**
- Modify: `web/src/lib/render/plan.ts`, `web/src/lib/render/pagination.ts` (if it lists a block's fields), `web/src/lib/render/Subtitles.svelte`, `web/src/lib/render/ass.ts`
- Test: `web/src/lib/render/plan.spec.ts`, `ass.spec.ts`, `pagination.spec.ts`, and the spec that covers `Subtitles.svelte`'s look or readings (`reading-aids.spec.ts`)

**Interfaces:**
- Consumes: `Unit.groups` (Task 4); the fixtures of Task 5; `Theme` gains `group_color` by inference from `themes/default.json`.
- Produces: `Block.srcGroup: Act[]` and `Block.trGroup: Act[]`, one a word, by Task 5's rule (`() => 0` for a word in no group, an untimed group, or a unit shown plainly). Pages of a unit carry the whole unit's functions, as they carry `srcAct` and `trAct`.
- `Subtitles.svelte`: `look(a, g, plain)`: colour `lerp(lerp(idle, group, g), active, a)`; opacity and strokes from `a` alone. Every form of a spoken word (the word, the reading over it, the reading in its place, the romanised line) uses the word's `g`; translated words theirs.
- `ass.ts`: `look(th).fill(a, g)`, `animated` and the keytimes exactly as Task 5's, so that `toAss` of the grouped fixture equals `B_kaworu.groups.ref.ass` and of the plain one `B_kaworu.ref.ass`, byte for byte. The readings' events use the word's `g`.

- [ ] **Step 1: Write the failing specs:** parity of `srcGroup` and `trGroup` with `B_kaworu.ref.json` (all 0) and `B_kaworu.groups.ref.json` at the fixture's 25 times, to the tolerance the file uses for `src` and `tr`; `.ass` parity with both `.ref.ass` files; a paginated unit whose group spans two pages gives both pages' words the same group function; a ruby reading and the romanised word take the group colour with their word.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run check` and `npm test`: pass.
- [ ] **Step 5: Commit.**

### Task 7: The evaluation's groups

**Files:**
- Modify: `learnsubs/evalsets/glossed.py`, `learnsubs/evalsets/__main__.py`, `learnsubs/evalsets/score.py` (only if a score file's unknown key is refused), `README.md` (the Evaluation commands)
- Create: `learnsubs/evalsets/grouped.py`
- Test: `tests/test_evalsets_draw.py` (for `asked`), `tests/test_evalsets_grouped.py`

**Interfaces:**
- Consumes: `influence.score_units_grouped` (Task 2); `connections.accepted(unit, settled, side, w) -> (sure, acceptable, alone)`; `evalsets.spoken`.
- `glossed.asked`: in a mode with the `claims` flag the returned file also has `"groups": {unit id as str: groups}` for the units that have any (the key present, `{}` if none); other modes' files are as today. `cost` includes the host questions.
- `learnsubs/evalsets/grouped.py`:
  - `shown(unit, m, groups) -> dict`: `{"tr": {i: set of spoken indices}, "src": {k: set of translated indices}}` for spoken translated words and every spoken word: the other side's words of the word's group, or, for a word in no group, of its cells with `m > 0` (spoken translated rows only).
  - `loose(unit, settled) -> callable`: `same(side, w, y)`: whether word `w` of `side` and word `y` of the other side are in one set when words are joined by sure links and each word with a host entry (`src_host`, `tr_host`) to every word of its `host` and `host_alt`.
  - `count(units, links, file, part=None) -> Counter` over units the reference holds and doesn't flag unsure, by side `tr` and `src`: `<side>_with` (words with a sure counterpart), `<side>_found` (a sure counterpart among those shown), `<side>_only` (found, and every shown counterpart is acceptable), `<side>_without`, `<side>_shown` (shown any), `<side>_right` (shown, and every one acceptable). **Acceptable** for word `w`: in `accepted(...)`'s acceptable set, or `same(side, w, y)`, or a possible link between the two words.
  - `rows(name, files) -> list[dict]` and the printing, in the shape of `connections.connection_table`: a row for each part and file with the six counts and the four rates (`found / with`, `only / with`, `shown / without`, `right / shown`).
- `python -m learnsubs.evalsets groups SET... [--scores=FILE,...]`: `--scores` defaults to `eval/<set>/ctx_claims.json`; a file without `"groups"` is refused with a message naming it.
- `README.md`: the command's line among the Evaluation commands. (Figures are Task 8's.)

- [ ] **Step 1: Write the failing tests** on a toy set of three units with settled links and hosts: a particle joined to its noun's group counts found, only and right on both sides; a group that takes in a word the annotators link elsewhere loses `only` for the linked words and `right` for the unlinked; a word in no group is judged by its cells; a unit flagged unsure is skipped; `asked` in `ctx_claims` (fake Jev) writes `groups`, in a pair mode does not; the command refuses a file without groups.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `tests.test_evalsets_grouped`, `tests.test_evalsets_draw`, `./deploy --test`: pass.
- [ ] **Step 5: Commit.**

### Task 8: Labels, the sets' groups, acceptance and the end-to-end check (the controller's, with paid calls)

**Files:**
- Modify: `learnsubs/serve.py` (`ENGINES["influence"]` gains `hosts`: `"jev-latest ctx_claims hosts merge-3"`, with a line in its comment), `tests/events.json` (written again), `eval/<set>/ctx_claims.json` for the twelve sets, `README.md`, the comment above `influence.DEFAULT_MODE` (cost, and that going back also means the groups)

- [ ] **Step 1:** Change `ENGINES["influence"]`; run `EVENTS=write uv run python -m unittest discover -s tests -p test_events.py`; check that only the engine strings changed in `tests/events.json`; `./deploy --test` passes. Commit.
- [ ] **Step 2:** `uv run --env-file /Users/jmz/git/learnsubs/.env python -m learnsubs.evalsets ask <the twelve sets>` (directions cached, host questions new: a few cents; report what was spent). Check each set's matrices are unchanged (`git diff` shows only `cost` and `groups`).
- [ ] **Step 3:** `python -m learnsubs.evalsets groups` on the eight English sets; pool the unseen counts by language and side and compare with the spec's reference table. Accepted when each rate is within two points; otherwise find why before going on.
- [ ] **Step 4:** README: the groups' unseen figures, and the claims mode's cost rows written again with the host questions in them. Commit the sets and the README.
- [ ] **Step 5:** End to end on chainsmoker-s01e01-ja (the pipeline-round skill's commands, budget $0.50): the job finishes, the bundle is valid, the invariants pass, units and matrices equal the last run's, layers carry groups; record the influence cost beside job 8's. Open a line with a group in the player (the debugger's page or the site's dev server against the run) and take a screenshot mid-group.
- [ ] **Step 6:** `./deploy --test`, `npm run check`, `npm test`; `./deploy --status`.
