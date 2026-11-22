# Paused view and word glosses Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Paused, or always with the player's Advanced view on, each line shows its sets of words that go together in colours and a short gloss under each spoken word; otherwise no group is coloured; new jobs write the glosses.

**Architecture:** The drawing of groups while playing is taken out of the three renderers. A pure function in the web divides a unit into sets (its groups, then pairs by brightest cell); `Subtitles.svelte` draws a study look from them, and the player turns it on when paused or when Advanced view is on. Glosses are made by the gloss model inside the influence stage, travel as an optional unit field `glosses` beside `groups`, and reach the player as `Word.gloss`.

**Tech Stack:** Python 3.12 (`uv run`), unittest; SvelteKit, TypeScript, vitest in `web/`.

**Spec:** `docs/superpowers/specs/2026-11-22-paused-view-design.md` (builds on `2026-11-22-influence-groups-design.md`, built on this branch).

## Global Constraints

- Work in the worktree `/Users/jmz/git/learnsubs/.claude/worktrees/elated-heisenberg-ce7788`, on branch `claude/elated-heisenberg-ce7788`. Never push, never open a pull request, never run `./deploy` with `web`, `pipeline` or `all`, never start a dev server (Task 8 is the controller's and may).
- Commit messages: one or more plain sentences saying what now happens. No `feat:` prefixes, no attribution or co-author lines, no model names.
- No paid or network calls in Tasks 1 to 7: tests use fakes.
- Site text: exactly one new message, `watch.player.advanced` = `Advanced view`, in English only (`web/src/lib/i18n/messages/en/watch.json` and whatever bookkeeping a new English message needs; no other language's catalogue is touched). No other message is added or reworded.
- Format stays 5 and the in-memory version 3: no version constant changes. `glosses` is optional and never written empty.
- Playing or repeating with Advanced view off, the player draws exactly as before the groups build; the `.ass` export and `learnsubs/render.py` always do. `web/src/lib/render/fixtures/B_kaworu.ref.ass` never changes.
- What the groups build added to making, storing, loading and judging groups stays (`learnsubs/groups.py`, hosts, `groups` on a unit and its validation, `keptUnits`, `parseLearnsub`, `learnsubs/evalsets/grouped.py`).
- Glosses are best effort: nothing about them may fail a job or skip a translation.
- `pause_colors`, exactly: `["#FFC857", "#6FD3FF", "#8EE38E", "#FF9EC4", "#B9A2FF", "#FF8A5B", "#F2E86D", "#7BE0C3"]`.
- Python tests: `uv run python -m unittest tests.<module> -v` (debugger tests by module need `PYTHONPATH=tests`); whole offline suite `./deploy --test` (about 80 s; 1,572 pass before this plan). Web: in `web/`, `env $(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local) npm test` and `npm run check` (three `$types` errors from the symlinked `node_modules` are known and make it exit non-zero: run the `tsc` passes its script chains by hand).
- Scratch goes under `.superpowers/sdd/` in the worktree.
- Docstrings and comments say what the code does now, in the repository's style (full sentences, no history).

## Review Focus

- Pausing must not change which words are on screen, for a unit drawn over several pages too, although the paused block needs more room. Task 7.
- A learnsub made before groups (no `groups`), and one with dense scores: sets by brightest cell must not chain, and a tie goes to the earlier spoken word. Task 5.
- A unit shown plainly (no links), and the still upper translation: they keep their look when paused; their glosses still show under a spoken line. Tasks 6, 7.
- A gloss request that fails, is refused, is offline, or answers in the wrong shape or script: the job goes on. Task 3.
- Glosses of words the web drops (no text), and of a translation stored in two scripts. Tasks 2, 4.

---

### Task 1: No group is drawn while playing

**Files:**
- Modify (by reverting the drawing the groups build added): `learnsubs/render.py`, `tests/test_render.py`, `themes/default.json`, `web/src/lib/render/plan.ts`, `pagination.ts`, `Subtitles.svelte`, `ass.ts`, and their specs
- Delete: `web/src/lib/render/fixtures/B_kaworu.groups.json`, `B_kaworu.groups.ref.json`, `B_kaworu.groups.ref.ass`
- Restore: `web/src/lib/render/fixtures/B_kaworu.ref.json` to its content before commit `50feffb9`

**Interfaces:**
- Produces: the three renderers as they were at commit `e9cfdbe5` (before `50feffb9` and `df4dadd4`): no `group_color` in the theme, no group activation in `plan_unit` / `planUnit`, `Look.fill_tags(a)` and the web's `look(a, plain)` of one activation, no `groups` argument to `ass_text` or `reference`. `render_section` still reads the groups file and passes it to `timings.export` (that came with commit `31fe2102` and stays), but passes nothing about groups to `ass_text`.
- A unit that has `groups` is planned and drawn exactly as one without.

- [ ] **Step 1:** Take the drawing out. `git revert --no-commit df4dadd4 50feffb9` is the expected way; if it conflicts, undo it and take the changes out by hand, with `git diff e9cfdbe5 -- <the files above>` empty for the renderers, theme and fixtures at the end.
- [ ] **Step 2: Add tests that pin it:** in `tests/test_render.py`, a unit's events are the same text with and without a groups file beside the scores; in `plan.spec.ts` or `ass.spec.ts`, `toAss` of the fixture's units is `B_kaworu.ref.ass` whether or not the units carry `groups`, and a block of a unit with groups has the same activations as without.
- [ ] **Step 3: Run** `./deploy --test`, `npm run check`, `npm test`: pass. `git diff e9cfdbe5 --stat -- web/src/lib/render/fixtures themes` is empty.
- [ ] **Step 4: Commit.**

### Task 2: Glosses stored, pipeline side

**Files:**
- Modify: `learnsubs/timings.py`, `learnsubs/layers.py`, `learnsubs/job.py`, `learnsubs/render.py` (`render_section` only), `DESIGN.md`
- Test: `tests/test_timings.py`, `tests/test_layers.py`, `tests/test_addition.py` or `tests/test_pipeline.py`, `tests/test_render.py`

**Interfaces:**
- `timings.export(..., groups=None, glosses=None)`: `glosses` is `{unit id as str: [gloss a spoken word]}`; a unit whose list has a non-empty string gets `"glosses"` (the whole list, `""` kept for words with none).
- `validate_v3` refuses, with `require(..., "glosses")`: a value that is not a list of `str` exactly as long as the unit's `src`; a list whose strings are all empty. A unit may have glosses with `influence` `None`.
- `layers._second_script`: where the translation has a second script and some unit has glosses, the script's entry gains `"glosses"`: one item a unit in order, the unit's glosses each converted as its lines are (`scripts.convert`'s text), or `None` for a unit with none. `translation_layer` copies a unit's `glosses` as it does `groups`; a test pins both and that a learnsub without glosses gives the same layer bytes as before.
- `job.py`, where it reads the groups file for `export`: reads `glosses.json` in the translation's folder when it exists and passes it as `glosses`. `render.render_section` does the same.
- `DESIGN.md`, "One current format": one sentence naming a unit's `glosses` (a short gloss of each spoken word, in the translation's language) as an optional field, and that a second script keeps them too.

- [ ] **Step 1: Write the failing tests:** export with and without glosses; each refused shape; glosses on a unit without a matrix accepted; the layer carries them; the second script's converted glosses with a `None` for a unit without; a job's layer has glosses when the file is there and none when it isn't.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the touched modules, then `./deploy --test`: pass.
- [ ] **Step 5: Commit.**

### Task 3: Glosses made

**Files:**
- Create: `learnsubs/wordgloss.py`
- Modify: `learnsubs/job.py`, `learnsubs/debug/query.py` (the trace kind), anything the debugger's offline stubs need (`tests/debug_stubs.py`)
- Test: `tests/test_wordgloss.py`, the job tests that cover the influence stage, the debugger tests

**Interfaces:**
- Consumes: `gloss.MODEL`, `gloss.EXTRA`, `gloss.post`, `gloss.Tally`, how `gloss.py` names a script in its prompt and checks an answer (`langs.wrong_script`), `credentials.sending` / `is_offline`, `readings.py`'s batch pattern (cache, seeds, halving).
- Produces, in `learnsubs/wordgloss.py`: `BATCH = 20`; `CACHE = Path("work/cache/wordgloss")`; `PROMPT` (the spec's text, verbatim, with `{L}`, `{T}`, `{n}`, `{lines}`); `async gloss_units(units, lang, tr, spend=lambda usd: None) -> tuple[dict, float, int]`: `{unit id as str: [gloss a spoken word]}` for the units that got glosses, what the requests cost, and how many units with spoken words got none. `units` are merged units (`src_words` with `core`, `src_text`, `tr_text`, `id`); every unit with spoken words is asked about, in batches of `BATCH`, each line as the spec's `<for each line>` block.
  - Where `gloss.py`'s prompt names the script for the translation's language, the same sentence follows the prompt's first sentence, and an answer is refused if `langs.wrong_script` says so.
  - An answer is taken when it has as many lists as lines and each list has one string for each word of its line. One that is not is asked again with seeds 1 and 2, then the batch is halved, down to one unit, which then gets none.
  - A request that raises (transport failure after retries, a refusal, `Offline`) gives its units none; `gloss_units` never raises for those.
  - `tr` of unknown language (`langs.UNDETERMINED`) or of the spoken language itself: `({}, 0.0, 0)` without asking.
- `job.py`: for each translation, after its scores are made and inside the influence stage, `gloss_units` is run on its merged units, its result written to `glosses.json` in the translation's folder (always, `{}` if none), its cost reported with `rep.spend("influence", usd)`, and a warning logged (`rep.log("influence", ..., "warn")`) when units got none. A failure here never fails the translation. The stage's progress and question limit are untouched.
- The trace gets one note a translation, kind `wordgloss.written`: `dir`, `units`, `words`, `glossed`, `cost`; `query.KNOWN` gains it.

- [ ] **Step 1: Write the failing tests** with a fake HTTP client (as the readings' and gloss's tests fake theirs): the exact prompt of a two-line batch; glosses returned under unit ids; a miscounted answer asked again then halved; a unit that never answers well gets none and is counted; a transport failure, a 4xx and `Offline` each give none without raising; `und` and same-language ask nothing; a language whose script the line gloss names gets the sentence and a wrong-script answer is refused; the job writes `glosses.json`, reports the spend as influence, logs the warning, and still publishes the translation when every request fails.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `tests.test_wordgloss`, the job and debugger tests, `./deploy --test`: pass.
- [ ] **Step 5: Commit.**

### Task 4: Glosses stored, web side

**Files:**
- Modify: `web/src/lib/learnsub/v3.ts`, `web/src/lib/render/learnsub.ts`, `web/src/lib/render/rebuild.ts`
- Test: the specs beside them (`versions.spec.ts`, `learnsub.spec.ts`, `layers.spec.ts`, the spec of `keptUnits`)

**Interfaces:**
- `TimingUnit.glosses?: string[]`; `validateUnits` refuses with `invalid('glosses')` exactly what Task 2's `validate_v3` refuses. The validator of `scripts` accepts and checks a script's `glosses` (as many items as units; each `null` or as many strings as that unit's `src`).
- `Word.gloss?: string` in `web/src/lib/render/learnsub.ts`, beside `above` and `below`.
- `keptUnits`: each kept spoken word gets its `gloss` when its unit has glosses and the word's is not empty; a dropped word's is dropped. With a second script selected for the translation (see how `inScript` and the unit's `scripts` forms pick the script's words), the word's gloss is the script's.
- `parseLearnsub` keeps a word's `gloss` (words are kept whole) and refuses one that is not a string with `new Fault('learnsub.words')`.

- [ ] **Step 1: Write the failing specs:** valid glosses accepted; each refused shape; glosses on a unit with null influence accepted; `keptUnits` puts glosses on words and drops a dropped word's; the second script's glosses used when that script is selected; a learnsub without glosses gives words without the key; `parseLearnsub` round trip.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run check` and `npm test`: pass.
- [ ] **Step 5: Commit.**

### Task 5: Sets

**Files:**
- Create: `web/src/lib/render/sets.ts`
- Modify: `themes/default.json`, `web/src/lib/render/plan.ts`, `web/src/lib/render/pagination.ts` (if it lists a block's fields)
- Test: `web/src/lib/render/sets.spec.ts`, `plan.spec.ts`, `pagination.spec.ts`

**Interfaces:**
- `themes/default.json` gains `"pause_colors"` (the eight colours, after `active_color`).
- `sets(unit: Unit, sharp: number[][] | null): { src: number[]; tr: number[] }`: for each spoken and each translated word the number of its set, or `-1`. With `sharp` null (a unit shown plainly): all `-1`. Otherwise: each of `unit.groups` is a set; then, among words in no group, each translated word with a lit cell (`sharp[i][j] > 0` with a spoken word `j` in no group) goes with the spoken word of its brightest such cell, a tie to the earlier spoken word, and each spoken word so chosen makes a set with the translated words that chose it. Sets are numbered from 0 by their first spoken word.
- `Block` gains `srcSet: number[]` and `trSet: number[]` (from `sets(u, sharp)` in `planUnit`); pages of a unit carry the whole unit's, as they carry its activations. No activation or `.ass` output changes.

- [ ] **Step 1: Write the failing specs:** a unit's groups are sets; pairs among the rest; a translated word with two lit cells goes to the brighter, a tie to the earlier; a translated word whose only lit cell is with a grouped spoken word is in no set; a word with no lit cell is `-1`; a unit without `groups` is coloured by pairs alone and a dense row does not join two spoken words into one set; a plain unit is all `-1`; numbering by first spoken word with a group and pairs interleaved; a paginated unit's pages share the unit's numbers.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run check` and `npm test`: pass.
- [ ] **Step 5: Commit.**

### Task 6: The study look

**Files:**
- Modify: `web/src/lib/render/Subtitles.svelte`, `web/src/lib/render/plan.ts`, `web/src/lib/render/pagination.ts`, `web/src/lib/render/learnsub.ts` (the `Theme` type, if it needs an optional key)
- Test: the specs of `Subtitles.svelte` (`reading-aids.spec.ts` or a new spec beside it), `plan.spec.ts`

**Interfaces:**
- Consumes: `Block.srcSet` / `trSet` (Task 5), `Word.gloss` (Task 4), `theme.pause_colors`.
- `Subtitles.svelte` gains two props: `study = false` (draw the sets' colours and the glosses) and `stilled = false` (with `study`: draw no activation). With `study` false it draws exactly as today.
  - With `study`, a word of a unit that draws its links has the base colour `pause_colors[set mod 8]`, or the idle colour for set `-1`; its colour is `lerp(base, active_color, a)` and its strokes and opacity follow `a`, where `a` is its activation, or 0 when `stilled`. Every form of a spoken word takes it: the word, the reading over it, the reading in its place, the romanised word in the line under.
  - A unit shown plainly, and a block made still (`still()`), are drawn as today whatever the props.
  - With `study`, under each spoken word that has a `gloss`: the gloss, in the idle colour, at the readings' size (`above_size`), outlined as the readings are; only where the spoken line shows.
- A theme key the player derives, `show_gloss` (optional, as `reading_inline` is): with it, `planUnit` counts each spoken word's gloss in its width for line breaking and the glosses' row in the block's height, when any word of the unit has a gloss; without it the plan is exactly as today. `Block` gains `gloss: boolean` (the unit shows glosses).

- [ ] **Step 1: Write the failing specs:** `study` off: the styles of a unit with sets and glosses are the same strings as today; `study` on and not `stilled`: a set's word at rest has its set's colour, the word being said is the active colour with today's strokes, a word in no set is idle; `stilled`: no word is active-coloured or thickened at a time when one is being said; the reading over, the reading in place and the romanised word take the colour; the ninth set takes the first colour; a plain unit and a still block are unchanged; glosses appear only with `study`, only under words that have one; `planUnit` with `show_gloss` gives a wider or taller block for a unit with glosses and the same block for one without.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run check` and `npm test`: pass.
- [ ] **Step 5: Commit.**

### Task 7: Paused, and Advanced view

**Files:**
- Modify: `web/src/lib/render/Player.svelte`, `web/src/lib/render/PlayerIcon.svelte`, `web/src/lib/i18n/messages/en/watch.json` (and the bookkeeping a new English message needs), `web/src/lib/render/pagination.ts` or `plan.ts` if the paused layout needs it
- Test: the player's specs (find those that cover `Player.svelte`'s controls and plan), a spec of the paused layout

**Interfaces:**
- Consumes: `Subtitles`' `study` and `stilled`, the theme's `show_gloss` (Task 6).
- The player's state: `advanced`, a boolean kept on the device as `tight` is (`localStorage` key `player-advanced`, `'1'` or `'0'`, off when unset or unreadable). A toggle button beside the tight-display button, made as it is: `aria-label` and `title` `t('watch.player.advanced')`, `aria-pressed={advanced}`, a new `PlayerIcon` (`advanced`). Unlike the tight-display button it is not hidden in fullscreen or when narrow.
- The message: `"watch.player.advanced": "Advanced view"`, English only.
- Every `Subtitles` of the player gets `study = paused || advanced` and `stilled = paused`.
- Layout:
  - `advanced` on: the blocks are planned with `show_gloss` the whole time, so nothing moves on pause.
  - `advanced` off: playing, the plan is exactly today's. Paused, the blocks on screen show the same words as before the pause (the same page of a unit drawn over several pages) laid out with room for their glosses: their lines may break differently, they may grow, each keeps its edge of the picture, and blocks stacked on screen are laid out again with their paused heights so none overlap. The `reach` the subtitles report (which places the signs) follows the paused layout.
- The upper translation, where it is drawn plainly and still, keeps that look; where it is a full block it takes its own sets and glosses.
- The `.ass` download is unaffected by `advanced` and by pausing.

- [ ] **Step 1: Write the failing specs:** the button toggles `advanced`, is pressed while on, and the choice is read back from `localStorage`; paused and `advanced` off: `study` and `stilled` are passed, and the words shown are those shown before the pause, for a unit over several pages too; playing and `advanced` off: `study` false and the plan equals today's; `advanced` on and playing: `study` true, `stilled` false, and the blocks' layout is the same paused; two stacked blocks paused do not overlap; the English catalogue has the message and `node --import tsx scripts/check-catalogue.ts en` reports 0 problems.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run check`, `npm test`, the catalogue checker: pass.
- [ ] **Step 5: Commit.**

### Task 8: Labels, documents and the end-to-end check (the controller's, with paid calls)

**Files:**
- Modify: `learnsubs/serve.py` (`ENGINES` gains `"glosses": "words-1"`, named in `translation_engine` with the model as the line gloss is, for every kind), `tests/events.json` (written again), `README.md`, `DESIGN.md` if the player's section describes the subtitles' look

- [ ] **Step 1:** `ENGINES` and `translation_engine`; `EVENTS=write uv run python -m unittest discover -s tests -p test_events.py`; check only the engine records changed; `./deploy --test`. Commit.
- [ ] **Step 2:** README: the pipeline table's influence row and the Evaluation text say groups are shown when paused or in Advanced view, not while playing; the gloss step, its cost and its known fault. Commit.
- [ ] **Step 3:** End to end on chainsmoker-s01e01-ja (budget $0.50): the job finishes, the bundle is valid, the invariants pass, units, matrices and groups equal the last run's, layers carry glosses; record what the glosses cost; read forty lines' glosses against the film.
- [ ] **Step 4:** Screenshots from the site's own component (the home page's demo with groups and glosses put on a unit for the moment, then reverted): paused; playing with Advanced view on; playing with it off.
- [ ] **Step 5:** `./deploy --test`, `npm run check`, `npm test`, `./deploy --status`.
