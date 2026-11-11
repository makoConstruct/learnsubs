# One record per language: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A language's facts are written once, in its record in `learnsubs/langs/languages.json`, and Python, the site and Convex read it; the two reading aids are named `above` and `below` everywhere; each role a language plays records its evidence.

**Architecture:** `languages.json` `languages.<code>` gains `spoken` (the pipeline's facts), `gloss` and `site`. `langs.get(code)` builds a `Lang` from the record, taking `clean`, `tokenize` and `compare_key` from `langs/<code>.py` where one exists (ja, zh) and from `spaced.py` otherwise. `web/src/lib/languages.ts` derives its tables from the same file. A fixture per spoken language, written from today's behaviour before anything else changes, holds the refactor to it.

**Tech Stack:** Python 3.12 (unittest, run with `./deploy --test`), TypeScript (vitest, `npm test` and `npm run check` in `web/`), JSON.

**Spec:** `docs/superpowers/specs/2026-11-11-language-record-design.md`

## Global Constraints

- Nothing changes on screen, in a stored learnsub, or in any translatable text. No message is added or reworded.
- The reading-aids prompt (`readings._prompt`) stays byte for byte what it is: its hash is the cache key.
- `hasLlmAids`, `transcriberOf`, `SPOKEN` (members and order) and `models.for_language` give today's values for all nineteen languages.
- The aligner's container imports `learnsubs.ctc.models` without `languages.json`: nothing in `models.py` may read the registry at import.
- A name stays where it means the Japanese thing itself: the `furigana` and `romaji` aid ids and catalogue keys, the furigana styles found by `ingest.py` and `subs/analyse.ts`, `render/furigana.ts`'s kana-over-kanji splitting, and everything inside `ja.py`.
- Scratch scripts and output go in `/Users/jmz/git/learnsubs/work/language-record/`, never in the repo or `/tmp`.
- In this worktree `npm run check` stops at two `./$types` errors that come from the checkout layout; also run `npx tsc --noEmit -p tsconfig.scripts.json`, `-p tsconfig.service-worker.json` and `-p convex/tsconfig.json`.
- Never push to `main` and never run `./deploy` without `--test` or `--status`.

## Review Focus

- **A language with aids no LLM writes (ja, zh, ko).** `serve.source_engine` and `readings.annotate` test `lang.aids` for truth today, which meant "an LLM writes them". They must keep meaning that: ja's engine string names no readings model and `annotate` costs nothing for ko. (Test in Task 2.)
- **The aligner container.** Importing `learnsubs.ctc.models` with `learnsubs.langs` unimportable must still give `REGISTRY`. (Test in Task 2.)
- **A code with no `spoken` record.** `langs.get("it")` raises `ValueError` naming the code, not `KeyError` or `ModuleNotFoundError`. (Test in Task 2.)
- **A viewer's stored switches.** `localStorage.readings = {"furigana": false}` leaves the `above` aid off after the rename; a stored `{"above": true, "furigana": false}` reads `true`. (Test in Task 4.)
- **Word dicts written before the rename.** A word dict with `kana`/`romaji` keys and no `above`/`below` is read without error and yields no aids. (Test in Task 4.)

---

### Task 1: A fixture per spoken language, from today's behaviour

**Files:**
- Create: `tests/langs/<code>.json` for each code in `languages.json` `spoken` (nineteen)
- Create: `tests/test_language_fixtures.py`
- Scratch: `/Users/jmz/git/learnsubs/work/language-record/make_fixtures.py`

**Interfaces:**
- Produces: the fixture shape below, which Tasks 2 and 4 must leave passing.

```json
{
  "lang": { "iso3": "per", "quote": ["«", "»"], "joiner": " ", "cue_sep": " ", "word_gap": " ", "cased": true,
            "rtl": true, "transcriber": "elevenlabs/scribe-v2", "aligner": "mms" },
  "clean": [["[music] - سلام\\N(laughs) خوبی؟ ♪", "سلام خوبی؟"]],
  "tokens": { "text": "…", "words": [{ "surface": "…", "core": "…", "reading": "", "roman": "…", "kana": "", "romaji": "" }] },
  "numbers": [["25", "bistopanj"], ["1984", "…"]],
  "compare_key": ["…", "…"],
  "hallucinations": { "hit": "…", "miss": "…" },
  "prompt": "<readings._prompt(lang, [(text, words)]) for the tokens line, or null where no LLM writes aids>"
}
```

- [ ] **Step 1: Write `tests/test_language_fixtures.py`**

`LanguageFixturesTest`, reading `tests/langs/*.json`:
- `test_every_spoken_language_has_a_fixture`: `{p.stem for p in dir.glob("*.json")} == set(langs.SPOKEN)`.
- `test_each_language_behaves_as_its_fixture` (one `subTest` per code): every `lang` field equals the `Lang`'s (`aligner` is `models.for_language(code).key` with `LEARNSUBS_ALIGNER` unset); each `clean` pair; `asdict` of each tokenised word restricted to the fixture's keys; each `numbers` pair as `"".join(w.roman for w in tokenize(text))`; `compare_key`; `hallucinations.hit` is found by `lang.hallucinations` and `miss` is not; `prompt` equals `readings._prompt(lang, [(text, words)])`, or the language has no LLM-written aids.

- [ ] **Step 2: Run it and see it fail**

Run: `./deploy --test 2>&1 | tail -20` (time it; say so if it is over two minutes)
Expected: FAIL in `test_every_spoken_language_has_a_fixture` (no fixtures), everything else as before.

- [ ] **Step 3: Write `make_fixtures.py` and generate the fixtures**

It runs under the test environment (the `uv run --with …` line of `./deploy`'s `pipeline_tests`, with this script in place of `unittest`), and for each spoken code writes the fixture from the current `langs.get(code)`. Inputs: the `tokens` line is `SAMPLES[code]` of `tests/test_languages.py` (ja: `「鈴原」は3分間待った。`); `clean` cases are a bracketed cue, a parenthesised cue, a dialogue dash, `\N` and a music note around that language's words, plus one case that shows the language's own cleaning (ur: Arabic letter forms; ja: inline furigana and a speaker label; zh: a lyric line); `numbers` are `25` and `1984`; `hallucinations.hit` is one phrase from the language's pattern, written out, and `miss` is the sample line.

- [ ] **Step 4: Read every fixture once**

Each of the nineteen is read against what the module's docstring says the language does (Turkish ı as i, Māori macrons dropped, Korean `romaji` filled, Hindi and Urdu numbers empty). A fixture that records a bug is still today's behaviour: note it in the commit message, don't fix it here.

- [ ] **Step 5: Run the tests and see them pass**

Run: `./deploy --test 2>&1 | tail -5`
Expected: OK.

- [ ] **Step 6: Commit**

`git add tests/langs tests/test_language_fixtures.py` — "A fixture for each spoken language holds what it does today: cleaning, words, numbers, quotes, its transcriber and aligner, and the prompt for its reading aids"

---

### Task 2: The record, and Python reading it

**Files:**
- Modify: `learnsubs/langs/languages.json` (a `spoken` record on nineteen languages; `_comment`)
- Modify: `learnsubs/langs/__init__.py`, `learnsubs/langs/spaced.py`, `learnsubs/langs/ja.py`, `learnsubs/langs/zh.py`
- Modify: `learnsubs/readings.py`, `learnsubs/serve.py:74-79`, `learnsubs/ctc/models.py`
- Delete: `learnsubs/langs/{ar,de,en,es,fa,fr,he,hi,id,ko,mi,pt,ru,sw,tr,uk,ur}.py`
- Test: `tests/test_languages.py`, `tests/test_ctc_models.py`, `tests/test_language_fixtures.py` (unchanged)

**Interfaces:**
- Consumes: the fixtures of Task 1.
- Produces:
  - `languages.json` `languages.<code>.spoken`: `iso3`, `hallucinations`, and where they apply `quote`, `transcriber`, `align`, `uroman`, `numbers` (`"num2words"` | `"own"`), `fold` (a dict of letter to letter), `aids` (`above`: `{id, draw: "ruby"|"inline", by, ask?}`, `below`: `{id, by, ask?}`, `by` one of `"module"`, `"aligner"`, `"llm"`). No `checked` yet (Task 5). The top-level `transcribers` and `llmAids` stay until Task 3.
  - `langs.get(code: str) -> Lang`, cached; `ValueError(f"no language support for {code!r} (add its \"spoken\" record to learnsubs/langs/languages.json)")` for a code without one.
  - `Lang.aids: dict` (the record's `aids`, `{}` when none) and `Lang.asks -> tuple[str | None, str | None]` (the `ask` of `above` and of `below`). `Aids` is removed.
  - `spaced.make(code: str, record: dict) -> Lang`.
  - `ja.py`, `zh.py`: module-level `clean`, `tokenize`, `compare_key`; no `LANG`.
  - `models.for_language(code, force=None)` and `models.non_commercial_languages(spoken)` unchanged in signature; `models.DEFAULT` is gone.

- [ ] **Step 1: Write the failing tests**

In `tests/test_languages.py`:
- `RegistryTest.test_the_spoken_list_names_the_languages_with_a_spoken_record`: `set(langs.SPOKEN) == {c for c, e in langs.REGISTRY.items() if "spoken" in e}`.
- `RegistryTest.test_an_aid_has_a_prompt_only_where_an_llm_writes_it`: for every aid, `("ask" in aid) == (aid["by"] == "llm")`, `by` is one of the three, and `above` has `draw` in `("ruby", "inline")`.
- `RegistryTest.test_a_language_without_a_record_is_refused`: `langs.get("it")` raises `ValueError` whose text contains `'it'`.
- `ReadingAidsTest.test_only_llm_written_aids_are_asked_for`: `langs.get("ko").asks == (None, None)`; `readings.annotate(langs.get("ko"), [("학교에", [])])["cost"] == 0.0`; `langs.get("ru").asks[1] is None` and `asks[0]` starts with `"a combining acute accent"`.
- `ReadingAidsTest`: its `SimpleNamespace(aids=Aids(...))` stand-ins become `SimpleNamespace(name=…, asks=("harakat", "a transliteration"))` and `asks=("stress", None)`.
- Remove `test_registry_matches_the_language_modules`.

In `tests/test_ctc_models.py`:
- `test_every_align_in_the_registry_is_a_known_spec`: each record's `spoken.get("align", "mms")` is in `models.REGISTRY`.
- `test_the_specs_load_without_the_language_registry`: a subprocess runs `import sys; sys.modules["learnsubs.langs"] = None; from learnsubs.ctc.models import REGISTRY; print(len(REGISTRY))` and exits 0.

In `tests/test_pipeline.py`, beside the `source_engine` assertions at line 848 (which already hold `{"align": "reazon-ja"}` for ja):
- `test_only_llm_written_aids_name_the_readings_model`: `serve.source_engine(langs.get("ko"), False) == {"align": "mms"}`; for `"ru"` the `align` value ends with `serve.ENGINES["readings"]`.

- [ ] **Step 2: Run and see them fail**

Run: `./deploy --test 2>&1 | tail -30`
Expected: the new tests fail (`KeyError: 'spoken'`, `AttributeError: asks`, `ModuleNotFoundError` for `it`); the fixture test still passes.

- [ ] **Step 3: Write the nineteen `spoken` records**

Each value is copied from the module it replaces: `spaced.make`'s arguments for the seventeen (`num=""` is `"numbers": "num2words"`, `num=None` is no `numbers`, `num="sw"`/`"mi"` is `"own"`; `romaji=True` is `"below": {"id": "romanization", "by": "aligner"}`), the `Lang(...)` arguments for ja and zh, `ctc/models.py` `DEFAULT` for `align`, and `web/src/lib/languages.ts` `READING_AIDS` for each aid's `id` and `draw` (`mode`). `Aids.form` becomes `above.ask` and `Aids.roman` `below.ask`, character for character. Urdu's `_URDU` table becomes `fold`. zh's pattern keeps its own `amara\.org`.

- [ ] **Step 4: Build `Lang` from the record**

- `langs/__init__.py`: check at import that the `spoken` list and the records agree; `get` builds from the record; `Lang.aids` and `Lang.asks`; delete `Aids`; rewrite the module docstring's "to add a language" paragraph (a record and a fixture).
- `spaced.make(code, record)`: `amara\.org` and `re.I` added as today; `fold` applied before `clean`; `by: "aligner"` fills `Word.romaji` from `Word.roman`.
- ja, zh: `Lang` is built in `get` from the record plus the module's three functions; `joiner=""`, `cue_sep="　"`, `cased=False` where the record's `segmenter` is not `spaces`. ja's pattern is compiled without `re.I` and zh's with it, as today: `get` compiles with `re.I` and the fixture must show that changes nothing for ja; if it does, the record carries the flag.
- `readings.py`: `_prompt` and `_accept` read `lang.asks`; `annotate` returns the zero result when `not any(lang.asks)`.
- `serve.source_engine`: `if any(lang.asks)`.
- `ctc/models.py`: `for_language` and `non_commercial_languages` import `langs` inside the function and read `spoken.get("align", "mms")`.
- Delete the seventeen modules.

- [ ] **Step 5: Run the tests and see them pass**

Run: `./deploy --test 2>&1 | tail -5`
Expected: OK, with `tests/langs/*.json` untouched (`git status --short tests/langs` prints nothing).

- [ ] **Step 6: Commit**

"A spoken language is its record in languages.json: seventeen modules that were data are gone, Japanese and Chinese keep only their code, and the aligner table reads the record"

---

### Task 3: The site and Convex derive from the record

**Files:**
- Modify: `web/src/lib/languages.ts`, `web/src/lib/languages.spec.ts`
- Modify: `learnsubs/langs/languages.json` (remove top-level `transcribers`, `llmAids`; `_comment`)

**Interfaces:**
- Consumes: the `spoken` records of Task 2.
- Produces: `LanguageInfo` gains `spoken?: { transcriber?: string; aids?: { above?: { id: string; draw: 'ruby' | 'inline'; by: string }; below?: { id: string; by: string } } }` (and the other fields, untyped beyond what the site reads). `READING_AIDS`, `readingAids`, `transcriberOf`, `hasLlmAids`, `SPOKEN` keep their names, shapes and values (the `above`/`line` shape is renamed in Task 4).

- [ ] **Step 1: Write the tests**

In `languages.spec.ts`:
- `it('derives each spoken language's reading aids from its record')`: `READING_AIDS` `toEqual` the literal table that is in `languages.ts` today, copied into the spec.
- `it('has no lists that mirror the records')`: `'transcribers' in registry` and `'llmAids' in registry` are false.
- `it('counts only aids an LLM writes')`: `hasLlmAids` is true for exactly `['ar', 'fa', 'he', 'hi', 'ru', 'uk', 'ur']` among `SPOKEN`; `transcriberOf` is Scribe for exactly `['fa', 'mi']`.

- [ ] **Step 2: Run and see the mirror test fail**

Run: `cd web && npx vitest run src/lib/languages.spec.ts`
Expected: FAIL in "has no lists that mirror the records"; the other two pass (they hold today's values).

- [ ] **Step 3: Derive, and remove the lists**

`READING_AIDS` is built from each record's `spoken.aids` (`draw` to `mode`, `below` to `line`); `transcriberOf` reads `spoken.transcriber`; `hasLlmAids` is "some aid is `by: 'llm'`". Remove the two top-level lists and their sentence in `_comment`.

- [ ] **Step 4: Run the suites**

Run: `cd web && npm test 2>&1 | tail -5 && npm run check 2>&1 | tail -5 && npx tsc --noEmit -p convex/tsconfig.json && npx tsc --noEmit -p tsconfig.scripts.json`; then `./deploy --test 2>&1 | tail -3`
Expected: all pass (check: the two known `./$types` errors only).

- [ ] **Step 5: Commit**

"The site's reading aids, transcribers and LLM-aid languages are read from each language's record; the lists that mirrored the modules are gone"

---

### Task 4: The two aids are `above` and `below` everywhere

**Files:**
- Python: `learnsubs/text.py`, `langs/__init__.py`, `langs/spaced.py`, `langs/ja.py`, `langs/zh.py`, `readings.py`, `timings.py`, `layers.py`, `addition.py`, `align.py`, `ctc/streams/ja_reazon.py`, and the tests and fixtures that name the fields (`tests/langs/*.json`, `tests/subtitle_cases.json`, `tests/test_{addition,layers,timings,languages,typeset_subs,quality_cli}.py`)
- Web: `src/lib/languages.ts`, `picked.svelte.ts`, `Readings.svelte`, `render/{learnsub,plan,ass,pagination,furigana}.ts`, `render/Subtitles.svelte`, every spec and e2e file that names them, and any other file `grep -rnE "show_furigana|show_romaji|max_romaji_cols|readings\.(furigana|romaji)|\.kana\b|\.romaji\b|romajiLines|romajiText" web/src web/convex web/scripts web/e2e` finds

**Interfaces:**
- Consumes: Task 2's `Lang.aids`, Task 3's derived `READING_AIDS`.
- Produces (the spec's table, exactly):
  - Python `Word.above`, `Word.below`; word dicts keyed `above`, `below`.
  - Web `Word.above?`, `Word.below?`; `ReadingAids = { above?: { id; draw: 'ruby' | 'inline' }; below?: { id } }`; `readings: { above?: boolean; below?: boolean }`; `readingsFor(...)` returns `{ above, below }`; theme `show_above`, `show_below`, `max_below_cols`; `Block.ruby`, `Block.belowLines`; `belowText`.
  - `furigana_size` (the size of ruby text) and `reading_inline` keep their names.

- [ ] **Step 1: Write the failing tests**

- `web/src/lib/picked.spec.ts` (create if there is none): with `localStorage.readings = '{"furigana":false,"romaji":true}'`, a fresh import gives `readings.above === false` and `readings.below === true`; with `'{"above":true,"furigana":false}'`, `readings.above === true`; `keepReadings()` then stores only `above` and `below`.
- `tests/test_layers.py`: `test_a_word_written_before_the_rename_has_no_aids`: a unit whose word dicts carry `kana`/`romaji` and no `above`/`below` builds its layer without error and with no `read`.
- `tests/test_languages.py`: the existing aid assertions name the new fields (`w.above`, `.below`).

- [ ] **Step 2: Run and see them fail**

Run: `cd web && npx vitest run src/lib/picked.spec.ts`; `./deploy --test 2>&1 | tail -20`
Expected: FAIL (`readings.above` undefined; `AttributeError: 'Word' object has no attribute 'above'`).

- [ ] **Step 3: Rename in Python**

`Word.kana` to `above`, `Word.romaji` to `below`, the dict keys with them, and the comments that describe them. In the fixtures, a scratch script renames the two keys in `tests/langs/*.json` and nothing else (`git diff --stat tests/langs` shows only those lines).

- [ ] **Step 4: Rename in the web**

The table above. `picked.svelte.ts` reads `stored.above ?? stored.furigana` and `stored.below ?? stored.romaji`.

- [ ] **Step 5: Check nothing generic keeps a Japanese name**

Run: `grep -rnE "kana|romaji|furigana" learnsubs web/src web/convex web/scripts web/e2e --include='*.py' --include='*.ts' --include='*.svelte' | grep -vE "learnsubs/langs/ja\.py|learnsubs/quality/|i18n/messages/"`
Expected: every remaining line is one the Global Constraints name (an aid id, a catalogue key, a furigana style, kana-over-kanji splitting, a comment about Japanese itself). Read the list; rename what isn't.

- [ ] **Step 6: Run everything**

Run: `./deploy --test 2>&1 | tail -3`; `cd web && npm test 2>&1 | tail -5 && npm run check 2>&1 | tail -5 && npx tsc --noEmit -p convex/tsconfig.json && npx tsc --noEmit -p tsconfig.scripts.json && npx tsc --noEmit -p tsconfig.service-worker.json`
Expected: all pass.

- [ ] **Step 7: See the player unchanged**

With the dev server and a Japanese and an Arabic learnsub (the fixtures the render specs use), one screenshot each with both aids on, saved in the work folder: ruby over kanji with a romaji line, vowel marks inline with a transliteration line.

- [ ] **Step 8: Commit**

"The two reading aids are called above and below, for where they are drawn, in the pipeline's words, the viewer's switches and the themes; a viewer's switches are carried over"

---

### Task 5: Readiness, the tier list and the generated table

**Files:**
- Modify: `learnsubs/langs/languages.json` (`spoken.checked` on nineteen, `gloss` on ten, `site` on twenty; `_comment`)
- Create: `learnsubs/langs/__main__.py`
- Modify: `web/scripts/catalogue.ts`, `web/scripts/catalogue.spec.ts`
- Modify: `docs/language-support.md`, `DESIGN.md` ("Languages"), `CLAUDE.md` (the `EVERY_CHANGE` sentence), `web/README.md:22`, `README.md:7`
- Test: `tests/test_languages.py`

**Interfaces:**
- Consumes: the records of Task 2.
- Produces:
  - `spoken.checked`: `{transcribe: "film"|"unscripted"|"read", align: "film"|"read"|"none", influence: "set"|"none", aids?: "library"|"unmeasured"}` with the spec's values.
  - `languages.<code>.gloss: "sample"` and `languages.<code>.site: "every"`.
  - `langs.__main__.table() -> str`: the Markdown table (columns: language, transcriber, aligner, aligner input, numbers, aid above, aid below, and the four `checked` values), rows in `SPOKEN` order; `python -m learnsubs.langs` prints it.
  - `EVERY_CHANGE: readonly string[]` in `catalogue.ts`, now `Object.keys(languages).filter(site === 'every')`, sorted.

- [ ] **Step 1: Write the failing tests**

`tests/test_languages.py` `ReadinessTest`:
- `test_every_spoken_language_says_what_was_checked`: `checked` has exactly `transcribe`, `align`, `influence`, plus `aids` iff the record has `aids`; each value is one the spec lists; `aids` is `"unmeasured"` iff some aid is `by: "llm"`.
- `test_the_values_are_what_the_docs_measured`: `transcribe` is `film` for `ja`, `read` for `uk`, `id`, `mi`, `unscripted` for the rest; `align` is `film` for `ja`, `none` for `mi`; the `gloss: "sample"` languages are exactly `sr ka sq ga lo km my de am mn`.
- `test_the_doc_holds_the_generated_table`: the text between `<!-- generated by: python -m learnsubs.langs -->` and `<!-- end generated -->` in `docs/language-support.md` equals `table()`.

`web/scripts/catalogue.spec.ts`:
- `it('keeps the twenty languages marked in the registry in step')`: `EVERY_CHANGE` `toEqual` the literal twenty of today; every one of them has `site === 'every'` in `languages.json`.

- [ ] **Step 2: Run and see them fail**

Run: `./deploy --test 2>&1 | tail -20`; `cd web && npx vitest run scripts/catalogue.spec.ts`
Expected: FAIL (`KeyError: 'checked'`, no markers in the doc, `site` undefined).

- [ ] **Step 3: Record readiness and derive the tier list**

The values of the spec's Readiness table. `_comment` says once what each `checked` value means, and that every catalogue was written and read by Claude with no fluent reviewer.

- [ ] **Step 4: Generate the table and put it in the doc**

`docs/language-support.md` "Per language": the planning table and its "Shared work first" list are replaced by one sentence (what the table is and how to regenerate it) and the generated block. In "Influence (Jev)", the five cells for id, pt, ja, de and sw are replaced by "lost" with a note under the table: they held MAI's FLEURS error rates from the first commit, and the run's output is gone.

- [ ] **Step 5: Update the docs that name the old places**

`DESIGN.md` "Languages": one record per language, what `spoken`, `gloss` and `site` hold, and that readiness is recorded and drives nothing a visitor sees. `CLAUDE.md` and `web/README.md`: the languages kept in step are those with `"site": "every"` in `languages.json` (`EVERY_CHANGE` reads it). `README.md:7`: where a spoken language's methods live now.

- [ ] **Step 6: Run everything**

Run: `./deploy --test 2>&1 | tail -3`; `cd web && npm test 2>&1 | tail -5 && npx tsc --noEmit -p tsconfig.scripts.json`; `node --import tsx scripts/check-catalogue.ts 2>&1 | tail -3` (the checker's own summary: 0 problems, as before)
Expected: all pass.

- [ ] **Step 7: Commit**

"Each language says what was checked for it: transcription, alignment, influence and aids for a spoken one, a read sample for a gloss target, and whether its catalogue is kept in step; the per-language table of the language notes is generated from the records"
