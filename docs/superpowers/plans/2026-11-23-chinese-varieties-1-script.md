# Chinese varieties, stage 1: script recorded and converted in the pipeline. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Chinese layer the pipeline writes records the script it is in and carries the other script as a
rendering, and Mandarin text is analysed by its layer's script.

**Architecture:** A pure module, `learnsubs/langs/han.py`, detects a text's script and converts each way with OpenCC
1.4.2, keeping length. A second module, `learnsubs/han_choice.py`, asks the gloss model to choose among traditional
forms where a simplified character has several. `layers.py` writes `script` and `scripts` on source and translation
layers; `zh.py` reads the layer's script instead of guessing per cue. The site is not changed: it ignores the new
fields until stage 2.

**Tech Stack:** Python 3.12, OpenCC 1.4.2 (PyPI `OpenCC`), jieba, pypinyin, unittest (`python -m unittest discover -s
tests`), the pipeline's own model plumbing (`vocab.ask`, `gloss.Tally`).

**Spec:** `docs/superpowers/specs/2026-11-23-chinese-varieties-design.md` (sections "The model", "Converting",
"Mandarin text in either script", "Errors", "Testing"). Stage 1 of its "Order of work". Figures and data it cites are
in `/Users/jmz/git/learnsubs/work/chinese-support/experiments/` (not in git; read only).

## Global Constraints

- Text is stored as written. A rendering never replaces it.
- A conversion keeps length: one code point in, one out. A conversion that changes any line's length is not used:
  the layer is written with no rendering and the trace says so. A rendering is never a reason for a job to fail.
- Layers stay format 5. `script` and `scripts` are optional fields.
- A source layer made before this has no `script`. Anything that reopens it (adding a translation) must split and
  read its words exactly as before, or the rebuild check fails on a film someone paid for.
- Only character-for-character OpenCC configurations: `t2s` and `s2tw`. Never `s2twp`, `tw2sp` or any phrase
  configuration that changes words.
- Six characters count for neither script: 晒 吓 响 糍 恒 咤.
- No new translatable text. No change to balances, ledger rows or card fields.
- A new Python package goes in three places: `pyproject.toml` with `uv.lock`, the image list in
  `learnsubs/serve.py`, and the `pipeline_tests` install loop in `deploy`.
- Never push to `main` and never run `./deploy` (only `./deploy --test`). Commit on the working branch.
- Before any command that takes more than about 2 minutes, say how long and ask (CLAUDE.md).

## Review Focus

1. **A stored source without `script` gets a translation added.** Its words must rebuild exactly as before this
   change (Task 5 pins it).
2. **The model's answer is unusable** (no answer, fewer answers, a character that was not offered, the call
   raises): every such position keeps `s2tw`'s character, the job goes on, and what was spent is still tallied
   (Task 4 pins it).
3. **A layer with almost no Chinese** (English lines in a `zh` track, a 3-line clip): the script is the language's
   default and no rendering is written unless a line changes (Task 3 and Task 6 pin it).
4. **A layer in one script holding a few characters of the other** (a Taiwan film title in simplified lines, a
   simplified name in a traditional track): the majority decides, the minority characters survive both conversions,
   and 著名 ("famous") in a simplified layer is not rewritten (Task 3 and Task 5 pin it).
5. **Characters outside the Basic Multilingual Plane** (𠮶, 𡃁): lengths are counted in code points and such a
   character never appears in a rendering unless it was in the stored text (Task 3 pins it).

---

### Task 1: The site reads layers that carry the new fields

The spec says stage 1 ships alone because readers take only the fields they know. This task proves it before
anything writes them.

**Files:**
- Test: `web/src/lib/learnsub/layers.spec.ts` (add to it; create beside `layers.ts` if absent)

**Interfaces:**
- Consumes: `assembleTimings` (`web/src/lib/learnsub/layers.ts`), `validateV3` (`web/src/lib/learnsub/v3.ts`).
- Produces: nothing later tasks call. The layer shapes it pins are the ones Task 6 writes.

- [ ] **Step 1: Write the test**

```ts
it('assembles layers that record a Han script and carry the other as a rendering', () => {
	// Take the spec file's existing valid zh source layer and translation layer (or build the smallest pair:
	// one cue "你好", one word, one unit), then add the fields the pipeline will write:
	const source = { ...validSource, script: 'Hans', scripts: { Hant: { texts: validSource.texts } } };
	const translation = {
		...validTranslation, language: 'zh', script: 'Hans',
		scripts: { Hant: { texts: validTranslation.texts, tr: validTranslation.units.map(u => u.tr) } }
	};
	const timings = assembleTimings({ lang: 'ja', source, translations: [translation] });
	expect(validateV3(timings)).toEqual([]);   // or whatever "valid" is in this spec file's other tests
	expect(timings.source.texts).toEqual(validSource.texts);
});
```

- [ ] **Step 2: Run it**

Run (in `web/`; a worktree borrows the base checkout's `node_modules` by symlink and takes `PUBLIC_CONVEX_URL` from
the base checkout's `web/.env.local`): `npx vitest run src/lib/learnsub/layers.spec.ts`
Expected: PASS with no change to site code. If it FAILS, stop: stage 1 cannot ship before the site tolerates the
fields. Report the failure; do not loosen the site here.

- [ ] **Step 3: Commit**

```bash
git add web/src/lib/learnsub/layers.spec.ts
git commit -m "The site assembles layers that record a Han script and carry a rendering"
```

### Task 2: OpenCC 1.4.2 replaces opencc-python-reimplemented

**Files:**
- Modify: `pyproject.toml` (the `opencc-python-reimplemented>=0.1.7` line), `uv.lock`
- Modify: `learnsubs/serve.py` (the image's package list, `"opencc-python-reimplemented==0.1.7"`)
- Modify: `deploy` (the `pipeline_tests` loop's package names)
- Modify: `learnsubs/han_scripts.py` (`installed()` and the docstring), `ATTRIBUTIONS.md`
- Modify: `tests/test_gloss_script.py` (the test that rebuilds the table from the installed package)
- Test: `tests/test_han.py` (new)

**Interfaces:**
- Produces: `from opencc import OpenCC` still works (`OpenCC("t2s")`, `OpenCC("s2tw")`), now from the package `OpenCC`.

- [ ] **Step 1: Write the failing test** in `tests/test_han.py`

```python
import unittest
from importlib.metadata import version
from opencc import OpenCC

class Package(unittest.TestCase):
    def test_the_converter_is_opencc_1_4_2(self):
        self.assertEqual(version("OpenCC"), "1.4.2")

    def test_t2s_and_s2tw_keep_length(self):
        for config, text in (("t2s", "這個世界最令人難受的是「窮」"), ("s2tw", "这个世界最令人难受的是“穷”"),
                             ("t2s", "嗰個人喺邊度"), ("s2tw", "头发 发现 面条 里面")):
            self.assertEqual(len(OpenCC(config).convert(text)), len(text), (config, text))

    def test_mandarin_t2s_is_what_the_old_package_gave(self):
        # 3,583 film lines gave identical output under both packages (e4-conversion); these are the pipeline's own cases
        self.assertEqual(OpenCC("t2s").convert("陸光這什麼情況啊"), "陆光这什么情况啊")
        self.assertEqual(OpenCC("t2s").convert("跟著我"), "跟著我")  # t2s leaves 著: han.to_hans handles it
```

- [ ] **Step 2: Run to verify it fails**

Run: `uv run python -m unittest discover -s tests -p 'test_han.py' -v`
Expected: FAIL, `PackageNotFoundError: OpenCC`.

- [ ] **Step 3: Swap the package**

Replace the dependency in the three places with `OpenCC` pinned to 1.4.2 (`uv lock` after editing `pyproject.toml`).
Confirm a Linux wheel exists for the image before going on:
`uv run --no-project --python 3.12 pip download OpenCC==1.4.2 --only-binary=:all: --platform manylinux2014_x86_64 --python-version 3.12 -d /tmp/opencc-wheel --no-deps`
(expected: one `.whl` saved). The official wheel ships compiled dictionaries, not the text tables, so
`han_scripts.installed()` can no longer find them: remove it, make the table path a required argument of
`python -m learnsubs.han_scripts <path/to/OpenCC/data/dictionary>`, and replace the test in
`tests/test_gloss_script.py` that compares the committed file with `build(installed())` by one that holds the
committed file's `source` to name version 1.4.2. The 1.4.2 tables are at
`/Users/jmz/git/learnsubs/work/chinese-support/experiments/e4-conversion/data/opencc-1.4.2/OpenCC-ver.1.4.2/data/dictionary`.

- [ ] **Step 4: Run the tests**

Run: `uv run python -m unittest discover -s tests -p 'test_han.py' -v` then `-p 'test_zh.py'`, `-p 'test_gloss_script.py'`, `-p 'test_language_fixtures.py'`
Expected: PASS. A `test_zh.py` failure here is a difference between the two packages on Mandarin: stop and report
the line, do not edit the expectation.

- [ ] **Step 5: Check the install loop without the borrowed environment**

Run: `mv .venv .venv.aside && ./deploy --test; mv .venv.aside .venv` (about 2 minutes: say so first)
Expected: the offline tests pass. A package missing from `deploy`'s loop fails here and nowhere else.

- [ ] **Step 6: Commit**

```bash
git add pyproject.toml uv.lock learnsubs/serve.py deploy learnsubs/han_scripts.py ATTRIBUTIONS.md tests/test_han.py tests/test_gloss_script.py
git commit -m "The Chinese converter is OpenCC 1.4.2"
```

### Task 3: The script tables, and `langs/han.py`

**Files:**
- Modify: `learnsubs/han_scripts.py` (`build`), `learnsubs/langs/han_scripts.json` (rebuilt)
- Create: `learnsubs/langs/han.py`
- Create: `tests/fixtures/han.json`
- Test: `tests/test_han.py`

**Interfaces:**
- Consumes: `langs.HAN_ONLY` (`learnsubs/langs/__init__.py`), `zh._ZHU` and the 著 rule in `zh._analysis`
  (move both into `han.py`; `zh.py` imports them back).
- Produces, all in `learnsubs/langs/han.py`:
  - `NEITHER: str = "晒吓响糍恒咤"`
  - `MANY: dict[str, str]`: each simplified character with more than one traditional form, to those forms in the
    table's order (`"发"` to `"發髮"`), read from `han_scripts.json`'s new key `many`.
  - `script_of(lines: Iterable[str], default: str) -> str`: `"Hans"` or `"Hant"`. The script with more characters
    only it writes, when the two counts together reach 20 and differ; otherwise `default`.
  - `to_hans(text: str) -> str`: `t2s`; then 著 to 着 except inside the `_ZHU` words; then 「」 to “” and 『』 to ‘’;
    and any position where `t2s` produced a character above U+FFFF keeps the input's character.
  - `to_hant(text: str) -> str`: `s2tw`; then “” to 「」 and ‘’ to 『』.
  - `many(text: str) -> list[tuple[int, str]]`: for each position (code point index) of `text` holding a key of
    `MANY`, the position and its forms.
  - `rendering(lines: list[str], script: str, hant: Callable[[list[str]], list[str]] | None = None) -> tuple[str, list[str]] | None`:
    the other script's code and `lines` in it (`to_hans` per line from `"Hant"`; `hant(lines)` or `to_hant` per line
    from `"Hans"`). `None` when no line changes, or when any line's length in code points changes.

- [ ] **Step 1: Write the fixture** `tests/fixtures/han.json`: `{"to_hant": [[simplified, traditional], ...],
  "to_hans": [[traditional, simplified], ...]}`. Fill `to_hant` with lines `s2tw` gets right, taken from the paired
  official tracks (`/Users/jmz/git/learnsubs/work/chinese-support/experiments/e4-conversion/out/q9_items.json`,
  items whose `got` equals `want`, 20 of them, whole lines), and `to_hans` with 20 lines from the same tracks
  including at least five with 著 as the particle and two with 著名 or 顯著. The 16 lines `s2tw` gets wrong are Task
  4's.

- [ ] **Step 2: Write the failing tests** (add to `tests/test_han.py`)

```python
import json
from pathlib import Path
from learnsubs import langs
from learnsubs.langs import han

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "han.json").read_text())

class Tables(unittest.TestCase):
    def test_six_hong_kong_characters_count_for_neither_script(self):
        for c in "晒吓响糍恒咤":
            self.assertNotIn(c, langs.HAN_ONLY["Hans"]); self.assertNotIn(c, langs.HAN_ONLY["Hant"])

    def test_one_to_many(self):
        self.assertEqual(han.MANY["发"], "發髮")
        self.assertIn("麵", han.MANY["面"]); self.assertIn("面", han.MANY["面"])
        self.assertNotIn("你", han.MANY)
        self.assertEqual(han.many("我吃面"), [(2, han.MANY["面"])])

class ScriptOf(unittest.TestCase):
    def test_the_majority_decides(self):
        # 22 characters only one script writes in each set (the bar is 20)
        hant = ["這個世界最令人難受的是窮", "我們當喃嘸師傅的說句好聽的就是吃十方飯", "說句難聽的就是發死人財",
                "想要得到別人尊重還是請你們幫個忙"]
        hans = ["这个世界最令人难受的是穷", "我们当喃呒师傅的说句好听的就是吃十方饭", "说句难听的就是发死人财",
                "想要得到别人尊重还是请你们帮个忙"]
        self.assertEqual(han.script_of(hant, "Hans"), "Hant")
        self.assertEqual(han.script_of(hans, "Hant"), "Hans")

    def test_a_film_title_in_the_other_script_does_not(self):
        lines = ["我们昨晚看了樂來越愛你", "这部电影让人难过得说不出话来", "你们觉得这个导演怎么样",
                 "还是那个导演的电影讓人难过", "他们说这样的电视剧没什么意思"]   # 29 simplified-only, 4 traditional-only
        self.assertEqual(han.script_of(lines, "Hant"), "Hans")

    def test_thin_evidence_is_the_default(self):
        self.assertEqual(han.script_of(["你好", "OK", "Hello there"], "Hant"), "Hant")
        self.assertEqual(han.script_of(["你好", "這"], "Hans"), "Hans")
        self.assertEqual(han.script_of([], "Hans"), "Hans")

class Converting(unittest.TestCase):
    def test_the_fixture(self):
        for s, t in FIXTURE["to_hant"]:
            self.assertEqual(han.to_hant(s), t)
        for t, s in FIXTURE["to_hans"]:
            self.assertEqual(han.to_hans(t), s)

    def test_to_hans(self):
        self.assertEqual(han.to_hans("跟著我"), "跟着我")
        self.assertEqual(han.to_hans("他很著名"), "他很著名")
        self.assertEqual(han.to_hans("他說「你好」"), "他说“你好”")
        self.assertEqual(han.to_hans("嗰個人"), "嗰个人")          # t2s alone gives 𠮶 (U+20BB6)
        self.assertEqual(han.to_hans("这个人"), "这个人")

    def test_to_hant(self):
        self.assertEqual(han.to_hant("他说“你好”"), "他說「你好」")
        self.assertEqual(han.to_hant("头发"), "頭髮")
        self.assertEqual(han.to_hant("樂來越愛你"), "樂來越愛你")

    def test_length_is_kept_in_code_points(self):
        for text in ("嗰個𡃁仔", "他說「你好」", "这个世界"):
            self.assertEqual(len(han.to_hans(text)), len(text)); self.assertEqual(len(han.to_hant(text)), len(text))

class Rendering(unittest.TestCase):
    def test_each_way(self):
        self.assertEqual(han.rendering(["跟著我", "OK"], "Hant"), ("Hans", ["跟着我", "OK"]))
        self.assertEqual(han.rendering(["头发", "OK"], "Hans"), ("Hant", ["頭髮", "OK"]))

    def test_nothing_changes(self):
        self.assertIsNone(han.rendering(["OK", "你好"], "Hans"))

    def test_the_callers_converter_is_used_from_simplified(self):
        self.assertEqual(han.rendering(["面"], "Hans", hant=lambda lines: ["麵"]), ("Hant", ["麵"]))

    def test_a_changed_length_is_no_rendering(self):
        self.assertIsNone(han.rendering(["面条"], "Hans", hant=lambda lines: ["麵"]))
```

- [ ] **Step 3: Run to verify they fail**

Run: `uv run python -m unittest discover -s tests -p 'test_han.py' -v`
Expected: FAIL, `cannot import name 'han'`.

- [ ] **Step 4: Rebuild the tables.** In `han_scripts.build`, leave the six `NEITHER` characters out of both sets
  and add `"many"`: `{c: "".join(forms)}` for each single-character key of `STCharacters` with more than one form.
  Set `source` to say OpenCC 1.4.2. Run `uv run python -m learnsubs.han_scripts <the 1.4.2 dictionary path of Task 2>`
  and commit the regenerated `han_scripts.json`. Say in the commit message how many characters each set gained or
  lost against the old file.

- [ ] **Step 5: Write `learnsubs/langs/han.py`** to the Interfaces above. It imports `opencc` and
  `langs.HAN_ONLY` only; no model, no network. Move `_ZHU` and the 著 rule out of `zh.py` into it as
  `particle_zhe(text: str) -> str` (same length; 著 to 着 outside the zhù words) and have `zh._analysis` call it.

- [ ] **Step 6: Run the tests**

Run: `-p 'test_han.py'`, `-p 'test_zh.py'`, `-p 'test_gloss_script.py'`
Expected: PASS. `test_gloss_script.py` holds the exact counts of `HAN_ONLY` in places: update a count only where
the six exceptions or the 1.4.2 tables explain it, and say which in the commit message.

- [ ] **Step 7: Commit**

```bash
git add learnsubs/han_scripts.py learnsubs/langs/han_scripts.json learnsubs/langs/han.py learnsubs/langs/zh.py tests/fixtures/han.json tests/test_han.py tests/test_gloss_script.py
git commit -m "A Chinese text's script is detected and converted each way, keeping length (langs/han.py)"
```

### Task 4: The model chooses among traditional forms

**Files:**
- Create: `learnsubs/han_choice.py`
- Modify: `tests/fixtures/han.json` (add `"chosen"`)
- Test: `tests/test_han_choice.py` (new)

**Interfaces:**
- Consumes: `han.to_hant`, `han.many` (Task 3); `vocab.ask(prompts, tally) -> (answers, error)` where each prompt is
  `(prompt: str, max_tokens: int, read: Callable[[str], T | None])` (`learnsubs/vocab.py`); `gloss.Tally`.
- Produces: `han_choice.chosen(lines: list[str], tally: Tally, ask=vocab.ask) -> list[str]`: `lines` (simplified) in
  traditional: `han.to_hant` of each, with the model's choice written at every position `han.many` gives where the
  model answered with one of that position's forms. Same number of lines, same lengths. Never raises for a model
  failure. `ITEMS = 50` positions a request.

- [ ] **Step 1: Add the 16 measured errors to the fixture** as `"chosen"`: `[[simplified line, position, s2tw's
  character, the official track's character], ...]` from
  `/Users/jmz/git/learnsubs/work/chinese-support/experiments/e4-conversion/out/q9_items.json` (the items whose `got`
  differs from `want` by a wrong pick; `scripts/judgements.json` there marks them class `a`).

- [ ] **Step 2: Write the failing tests**

```python
import json, unittest
from pathlib import Path
from learnsubs import han_choice
from learnsubs.gloss import Tally
from learnsubs.langs import han

CASES = json.loads((Path(__file__).parent / "fixtures" / "han.json").read_text())["chosen"]

def answering(pick):
    """A stand-in for vocab.ask: answers every numbered item of every prompt with pick(n, candidates)."""
    def ask(prompts, tally):
        tally.add({"usage": {"cost": 0.001}})
        return [read(json.dumps({"answers": pick(prompt)})) for prompt, _, read in prompts], None
    return ask

class Chosen(unittest.TestCase):
    def test_the_models_choice_is_written_where_s2tw_erred(self):
        for line, pos, got, want in CASES:
            self.assertEqual(han.to_hant(line)[pos], got)
            out = han_choice.chosen([line], Tally(), ask=answering(lambda prompt: _all(prompt, want)))
            self.assertEqual(out[0][pos], want)
            self.assertEqual(len(out[0]), len(line))

    def test_an_answer_that_was_not_offered_keeps_s2tws_character(self):
        self.assertEqual(han_choice.chosen(["我吃面"], Tally(), ask=answering(lambda p: {"1": "饭"})), [han.to_hant("我吃面")])

    def test_a_missing_answer_keeps_s2tws_character(self):
        self.assertEqual(han_choice.chosen(["我吃面"], Tally(), ask=answering(lambda p: {})), [han.to_hant("我吃面")])

    def test_a_failed_call_keeps_s2tws_text_and_does_not_raise(self):
        failed = lambda prompts, tally: ([None] * len(prompts), "RuntimeError: 503")
        self.assertEqual(han_choice.chosen(["我吃面", "头发"], Tally(), ask=failed), [han.to_hant("我吃面"), han.to_hant("头发")])

    def test_lines_with_nothing_to_choose_ask_nothing(self):
        asked = []
        han_choice.chosen(["你好", "OK"], Tally(), ask=lambda prompts, tally: (asked.append(prompts), ([], None))[1])
        self.assertEqual(asked, [])

    def test_what_was_spent_is_tallied(self):
        tally = Tally()
        han_choice.chosen(["我吃面"], tally, ask=answering(lambda p: {"1": "麵"}))
        self.assertGreater(tally.cost, 0)

    def test_positions_are_asked_fifty_a_request(self):
        sizes = []
        def ask(prompts, tally):
            sizes.extend(p.count("【") for p, _, _ in prompts)
            return [None] * len(prompts), "x"
        han_choice.chosen(["发" * 120], Tally(), ask=ask)
        self.assertEqual(sizes, [50, 50, 20])
```

(`_all(prompt, want)` is a test helper answering every item number in `prompt` with `want`.)

- [ ] **Step 3: Run to verify they fail**

Run: `uv run python -m unittest discover -s tests -p 'test_han_choice.py' -v`
Expected: FAIL, `No module named 'learnsubs.han_choice'`.

- [ ] **Step 4: Write `learnsubs/han_choice.py`.** One prompt per `ITEMS` positions, asked together through `ask`.
  The prompt is the one the experiment measured, word for word, with each item written as the experiment wrote it:

```python
PROMPT = """Each item below is a line of Mandarin film subtitles in simplified Chinese, with one character marked like 【这】. \
For each item, choose which traditional Chinese character (Taiwan standard forms) the marked character should be written \
as in that line, from that item's candidates only. Answer with JSON only: {{"answers": {{"1": "字", "2": "字", ...}}}}, one \
candidate for every item number.

{items}"""
# an item: f'{n}. {line[:pos]}【{line[pos]}】{line[pos + 1:]}  candidates: {" ".join(forms)}'
```

  `read` returns the `answers` object or `None` when the content has no JSON object. `max_tokens` 2000.

- [ ] **Step 5: Run the tests**

Run: `uv run python -m unittest discover -s tests -p 'test_han_choice.py' -v`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add learnsubs/han_choice.py tests/fixtures/han.json tests/test_han_choice.py
git commit -m "Where a simplified character has several traditional forms, the gloss model chooses (han_choice.py)"
```

### Task 5: Mandarin is analysed by its layer's script

**Files:**
- Modify: `learnsubs/langs/__init__.py` (`Lang`, new `in_script`)
- Modify: `learnsubs/langs/zh.py` (`_analysis` and what calls it)
- Modify: `learnsubs/job.py` (where a job takes its `Lang`: before `vocab.film`, and where a stored source is reopened)
- Test: `tests/test_zh.py`, `tests/test_job_seams.py`

**Interfaces:**
- Consumes: `han.script_of`, `han.particle_zhe` (Task 3).
- Produces:
  - `Lang.script: str | None = None` (a dataclass field): the script of the text this `Lang` reads, when known.
  - `langs.in_script(lang: Lang, script: str | None) -> Lang`: `lang` with `script` set and, where its module defines
    `in_script(script) -> dict[str, Callable]`, those functions replaced. For a language whose registry entry has no
    `scripts`, and for `script=None`, `lang` itself.
  - `zh._analysis(text: str, script: str | None = None) -> str`: `None` is today's behaviour, unchanged. `"Hant"`:
    the simplified copy with the 著 rule on every line. `"Hans"`: the simplified copy with no 著 rule.
  - `job.source_script(lang, d) -> str | None`: `han.script_of` of the cleaned lines of `d/src.srt` with the
    registry's `script` as default, for a language with `scripts`; else `None`.

- [ ] **Step 1: Write the failing tests** (add to `tests/test_zh.py`)

```python
class ByLayerScript(unittest.TestCase):
    def test_no_script_is_as_before(self):
        self.assertEqual(zh._analysis("默念著"), "默念著")           # read zhù: the known per-cue limit, kept for old layers
        self.assertEqual(zh._analysis("以後著急"), "以后着急")

    def test_a_traditional_layer(self):
        self.assertEqual(zh._analysis("默念著", "Hant"), "默念着")
        self.assertEqual(zh._analysis("他很著名", "Hant"), "他很著名")
        lang = langs.in_script(langs.get("zh"), "Hant")
        self.assertEqual([(w.surface, w.above) for w in lang.tokenize("默念著")], [("默念", "mòniàn"), ("著", "zhe")])
        self.assertEqual(lang.script, "Hant")

    def test_a_simplified_layer(self):
        self.assertEqual(zh._analysis("以後著名", "Hans"), "以后著名")   # 後 is simplified by t2s; 著 is left alone
        self.assertEqual(langs.in_script(langs.get("zh"), "Hans").script, "Hans")

    def test_words_keep_the_characters_as_written(self):
        lang = langs.in_script(langs.get("zh"), "Hant")
        self.assertEqual("".join(w.surface for w in lang.tokenize("跟著我")), "跟著我")

    def test_a_language_with_one_script_is_itself(self):
        ja = langs.get("ja")
        self.assertIs(langs.in_script(ja, "Hant"), ja)
        zh_lang = langs.get("zh")
        self.assertIs(langs.in_script(zh_lang, None), zh_lang)
```

and to `tests/test_job_seams.py`, in that file's style: a job whose `src.srt` is traditional reaches `vocab.film`
and `align_section` with a `Lang` whose `script` is `"Hant"`; a job reopening a stored source layer that has no
`script` field uses a `Lang` whose `script` is `None`, and one reopening a layer with `"script": "Hant"` uses
`"Hant"`.

- [ ] **Step 2: Run to verify they fail**

Run: `uv run python -m unittest discover -s tests -p 'test_zh.py' -v`
Expected: FAIL, `_analysis() takes 1 positional argument` and `module 'learnsubs.langs' has no attribute 'in_script'`.

- [ ] **Step 3: Implement.** Twelve functions of `zh.py` reach `_analysis`. Do not thread a parameter through them:
  keep one `contextvars.ContextVar` in `zh.py` that `_analysis` reads when its `script` argument is `None`, and have
  `zh.in_script(script)` return each of the module's `Lang` functions wrapped to run with it set. Add
  `"scripts": ["Hans", "Hant"]` to the `zh` entry of `languages.json` (and to `yue`'s; it has no module yet and
  `in_script` returns it unchanged apart from `script`). In `job.py`, set the script from `source_script` before
  `vocab.film`, and from the stored layer's `script` (absent: `None`) wherever a stored source is reopened.

- [ ] **Step 4: Run the tests**

Run: `-p 'test_zh.py'`, `-p 'test_job_seams.py'`, `-p 'test_language_fixtures.py'`, `-p 'test_languages.py'`, `-p 'test_vocab.py'`
Expected: PASS, with no existing expectation edited.

- [ ] **Step 5: Commit**

```bash
git add learnsubs/langs/__init__.py learnsubs/langs/zh.py learnsubs/langs/languages.json learnsubs/job.py tests/test_zh.py tests/test_job_seams.py
git commit -m "Mandarin text is analysed by its layer's script, not each cue's"
```

### Task 6: Layers record their script and carry the other as a rendering

**Files:**
- Modify: `learnsubs/layers.py` (`source_layer`, `translation_layer`, `_second_script`)
- Modify: `learnsubs/job.py` (`publish_source`, the `write` of `add_translations`)
- Modify: `learnsubs/serve.py` (`ENGINES`)
- Modify: `DESIGN.md` ("Languages": replace "Chinese is not decided…" with what is now built)
- Test: `tests/test_layers.py`

**Interfaces:**
- Consumes: `han.script_of`, `han.rendering`, `han.to_hans`, `han.to_hant` (Task 3); `han_choice.chosen` (Task 4);
  `Lang.script` (Task 5).
- Produces:
  - `source_layer(d, lang, aligned, hant=None) -> dict`: as now, plus, when `lang.script` is set, `"script"` and,
    where `han.rendering(texts, lang.script, hant)` gives one, `"scripts": {other: {"texts": [...]}}`.
  - `translation_layer(source, exported, hant=None) -> dict`: as now, plus, for a language whose registry entry has
    `scripts`, `"script"` (`han.script_of(texts, the registry's script)`) and, where there is a rendering,
    `"scripts": {other: {"texts": [...], "tr": [each unit's tr, unchanged], "glosses": [...]}}`; `glosses` as
    `_second_script` writes it today, each gloss converted with `han.to_hans` or `han.to_hant` (no model: a word gloss
    has no line to judge by).
  - `hant`: `Callable[[list[str]], list[str]] | None`, simplified lines to traditional. `None` is `han.to_hant` per
    line. A job passes `lambda lines: han_choice.chosen(lines, tally)` with the tally its other model spend uses.
  - `layers.check_scripts(layer: dict) -> None`: raises `ValueError` unless every entry of `scripts` has as many
    `texts` as the layer and each as long, in code points, as its stored line.

- [ ] **Step 1: Write the failing tests** (add to `tests/test_layers.py`, using its helpers for a source directory
  and an aligned source)

```python
class HanScripts(unittest.TestCase):
    def test_a_traditional_source_records_it_and_carries_simplified(self):
        layer = source_layer(d, langs.in_script(ZH, "Hant"), aligned_of(["這個世界最令人難受的", "跟著我"]))
        self.assertEqual(layer["script"], "Hant")
        self.assertEqual(layer["scripts"], {"Hans": {"texts": ["这个世界最令人难受的", "跟着我"]}})
        self.assertEqual(layer["texts"], ["這個世界最令人難受的", "跟著我"])
        check_scripts(layer)

    def test_a_simplified_source_uses_the_callers_converter(self):
        layer = source_layer(d, langs.in_script(ZH, "Hans"), aligned_of(["我吃面"]), hant=lambda lines: ["我吃麵"])
        self.assertEqual((layer["script"], layer["scripts"]), ("Hans", {"Hant": {"texts": ["我吃麵"]}}))

    def test_a_source_with_no_script_is_as_before(self):
        layer = source_layer(d, ZH, aligned_of(["這個世界"]))
        self.assertNotIn("script", layer); self.assertNotIn("scripts", layer)

    def test_a_source_the_conversion_leaves_alone_has_no_rendering(self):
        layer = source_layer(d, langs.in_script(ZH, "Hans"), aligned_of(["OK", "你好"]))
        self.assertEqual(layer["script"], "Hans"); self.assertNotIn("scripts", layer)

    def test_a_converter_that_changes_a_length_leaves_no_rendering(self):
        layer = source_layer(d, langs.in_script(ZH, "Hans"), aligned_of(["面条"]), hant=lambda lines: ["麵"])
        self.assertNotIn("scripts", layer)

    def test_a_chinese_translation(self):
        layer = translation_layer(source, exported_zh(["这个世界最令人难受的是穷", "我们走吧"]))   # a ja source, zh gloss
        self.assertEqual(layer["script"], "Hans")
        self.assertEqual(layer["scripts"]["Hant"]["texts"], ["這個世界最令人難受的是窮", "我們走吧"])
        self.assertEqual(layer["scripts"]["Hant"]["tr"], [u["tr"] for u in layer["units"]])
        check_scripts(layer)

    def test_a_cantonese_translation_defaults_to_traditional(self):
        layer = translation_layer(source, exported("yue", ["好"]))
        self.assertEqual(layer["script"], "Hant"); self.assertNotIn("scripts", layer)

    def test_serbian_is_untouched(self):
        layer = translation_layer(source, exported("sr", ["Љубав"]))
        self.assertNotIn("script", layer); self.assertIn("Latn", layer["scripts"])

    def test_check_scripts_refuses_a_line_of_another_length(self):
        with self.assertRaises(ValueError):
            check_scripts({"texts": ["面条"], "scripts": {"Hant": {"texts": ["麵"]}}})
```

- [ ] **Step 2: Run to verify they fail**

Run: `uv run python -m unittest discover -s tests -p 'test_layers.py' -v`
Expected: FAIL, `source_layer() got an unexpected keyword argument 'hant'` and `KeyError: 'script'`.

- [ ] **Step 3: Implement** in `layers.py` to the Interfaces above. Write a rendering that fails `check_scripts`
  as no rendering, and note it with `trace.note("script.rendering", kept=False, why=...)` when a trace is active.
  In `job.py`, build `hant` once per job from `han_choice.chosen` and the job's tally, and pass it to both layer
  functions. In `serve.ENGINES`, add ` han-1` to both source engine strings and ` script-2` to `"gloss"`, each with
  a comment in the file's style saying what it means (a Chinese layer records its script and carries the other,
  by OpenCC 1.4.2 `t2s` with the 著 rule or `s2tw` with the model's choice at one-to-many characters).

- [ ] **Step 4: Run the tests**

Run: `./deploy --test` (about 2 minutes: say so first)
Expected: the offline Python tests pass.

- [ ] **Step 5: Commit**

```bash
git add learnsubs/layers.py learnsubs/job.py learnsubs/serve.py DESIGN.md tests/test_layers.py
git commit -m "A Chinese layer records its script and carries the other script as a rendering"
```

### Task 7: One film each way

**Files:** none changed unless a defect is found. Scratch goes under `/Users/jmz/git/learnsubs/work/chinese-varieties-1/`
(written from the shell).

**Interfaces:**
- Consumes: the debugger (`python -m learnsubs.debug`, README "Reading a run"), Link Click S01E01 and its two
  subtitle files in `/Volumes/aux/test_media/` (`corpus.json` names them).

- [ ] **Step 1: The traditional track, offline.** Copy the film's stored run (`cp -Rc`) and run the film from
  `subs/Link Click - S01E01.bstation.zh-Hant.ass` with `--offline` (say how long first; alignment on the CPU is about
  half the audio's length). Expected: the source layer has `"script": "Hant"` and `scripts.Hans.texts` with the
  stored lines' count and lengths; every line holding 著 as a particle reads `zhe`; the model pass of a simplified
  layer is not reached. Paid stages whose answers aren't cached fail as `--offline` says; that is expected for the
  gloss of a new source.

- [ ] **Step 2: The simplified track, paid.** Run the film from the simplified file with the run's cache, so only
  the new requests are sent (cents: under the $1 pre-approved for testing; say what it cost). Expected: `"script":
  "Hans"`, `scripts.Hant.texts` present, the gloss layer likewise. Compare `scripts.Hant.texts` with the official
  traditional file at the 16 positions of the fixture's `chosen` cases that fall in this episode: record how many
  now match.

- [ ] **Step 3: Report** in `work/chinese-varieties-1/report.md`: the two layers' `script` values, the count of
  rendered lines, the 16-position result, the model pass's cost for the film, and whether that cost is under one
  cent. If it is not, say so plainly: the site's estimate (`web/convex/estimator.ts`) would then need a term for it
  in stage 2.

- [ ] **Step 4: Tell the user** stage 1 is finished and tested, and ready to commit and push (the user pushes).

---

## Changes during execution (2026-11-23)

- **Task 2:** the assertion that the committed table's `source` names 1.4.2 moved to Task 3, which rebuilds the table.
- **Task 3:** the forms offered at a character with several traditional forms are Taiwan's (麵, not OpenCC's 麪);
  `to_hant` converts double curly quotation marks only, in a line holding a Han character (’ is an apostrophe).
- **Task 7's finding, and Task 8:** on Link Click S01E01 the model's choice fixed 2 characters and broke 7 (`s2tw`
  alone matched the official traditional track at 197 of 199 positions, the model's text at 193). Tasks 4 and 6's
  model pass was removed in a Task 8: `han_choice.py`, `han.MANY`, `han.many` and the `hant` parameter are gone, and a
  simplified text's traditional rendering is `han.to_hant` (`s2tw`) alone. The 16 known errors stay as a fixture
  (`to_hant_wrong`). The design document says the same. Task 8's brief was written at execution time and is not in
  this file.
