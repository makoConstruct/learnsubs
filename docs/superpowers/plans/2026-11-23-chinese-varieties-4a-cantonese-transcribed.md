# Chinese varieties, stage 4a: Cantonese transcribed, timed and read in Jyutping. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cantonese (`yue`) is a spoken language. A film in Cantonese is transcribed by Qwen3-ASR, its text cleaned by
three guards and written in traditional characters with the Cantonese rules, timed by MMS one chunk at a time, split
into words by PyCantonese, given Jyutping over each word, its digits read by Cantonese rules, priced with the aligner's
time, and offered on the site. Supplied subtitles in traditional written Cantonese are aligned as any spoken
language's are.

**Architecture:** The registry (`learnsubs/langs/languages.json`) gives `yue` a `spoken` record with a new field
`times: "aligner"`, and `segmenter: "pycantonese"`. A new module `learnsubs/langs/yue.py` gives the `Lang` its
cleaning (zh's), words (PyCantonese on each stretch between punctuation marks), Jyutping (ToJyutping with an override
list), the aligner's letters (zh's toneless pinyin of what is said) and, for its transcripts, `heard`: the three guards
and the conversion to traditional characters. Digits are read by `learnsubs/langs/yue_numbers.py`, copied from the
experiment. The Cantonese rules after `s2tw` live in `learnsubs/langs/han.py` beside the Mandarin conversion. For a
language whose `times` is `aligner`, `transcribe.py` keeps one segment per chunk (the transcriber's own times are not
used), and `align.align_transcript` times every line of a run of chunks together inside those chunks, as experiment
E2 measured. Convex prices such a job with the aligner's terms and the new transcriber's rate. The site's only
changes beside that are two guards on the Get form that a spoken Cantonese makes necessary.

**Tech Stack:** Python 3.12 (unittest, `uv`), PyCantonese 5.0.0 with rustling 0.9.0, ToJyutping 3.2.0, OpenCC 1.4.2,
pypinyin (through `zh.py`), the CTC engine (`learnsubs/ctc/`); Convex (convex-test under vitest), SvelteKit with Svelte
5, TypeScript, vitest 4 (every test must assert).

**Spec:** `docs/superpowers/specs/2026-11-23-chinese-varieties-design.md`, sections "Registry", "Converting",
"Cantonese as a spoken language" ("The record and the module", "Transcription", "Timing", "Words, readings, numbers";
not "A Cantonese film's tracks" and "Glosses of and into Cantonese", which plans 4c and 4b take), "Errors", the
"Cantonese" line of "Testing", stage 4 of "Order of work". Measurements behind it, read only, in
`/Users/jmz/git/learnsubs/work/chinese-support/experiments/` (abbreviated `EXP/` below): `e1-transcription`,
`e1b-merge`, `e2-aligners`, `e7-jyutping`, `e8-segmentation`, `e10-numbers`; and
`/Users/jmz/git/learnsubs/work/chinese-support/reports/Chinese and Cantonese experiment results.md`.

## Global Constraints

Values, each with the file it was measured in. Copy them as given; where a value here differs from its source, the
difference is named and is deliberate.

- **Transcriber:** `qwen/qwen3-asr-1.7b` through OpenRouter, `language=yue` (the `Lang`'s code), `response_format`
  `verbose_json`, in the pipeline's existing chunks of at most 25 s (`transcribe.MAX_CHUNK_S`). Price $0.027 an audio
  hour (`EXP/e1-transcription/results.md` §9; `EXP/e1b-merge/results.md` "For the decision"). Its answers come in two
  shapes (per-character "words" with times, or one segment whose start equals its end with one "word" holding the whole
  text; 185 and 202 of the 401 chunks in `EXP/e1b-merge/transcripts/qwen-chunked/*.json`, 14 with neither) and name
  the language `yue`, `cantonese`, `chinese`, `english` or `thai`: only the answer's `text` is used.
- **The three guards, in this order, on each chunk's text** (`EXP/e1b-merge/scripts/qwen_usable.py`, `guard`):
  - G1 repeat: `re.compile(r"(.{1,6}?)\1{3,}", re.S)`, each match replaced by two copies of its unit
    (哈哈哈哈哈 "hahaha…" → 哈哈; 不要！ "don't!" ×100 → 不要！不要！).
  - G2 other scripts: `re.compile(r"[฀-๿Ѐ-ӿ぀-ヿ가-힯؀-ۿऀ-ॿ]+[\s,.!?，。！？]*")`
    removed (Thai, Cyrillic, kana, Hangul, Arabic, Devanagari runs and the marks after them; Latin stays).
  - G3 density: tokens `re.compile(r"[A-Za-z][A-Za-z']*|\d|[㐀-鿿\U00020000-\U0003ffff々〇]")`; a chunk
    with more than `9.0` tokens per second of its own length is dropped whole.
- **The Cantonese rules after `s2tw`, in this order** (rules 1 to 10: `EXP/e1b-merge/scripts/qwen_usable.py`
  `OVERRIDES` then `SPELLING`; rules 11 and 12: `EXP/e1b-merge/results.md` §3 "Not applied" and "For the decision",
  which the design takes):
  1. `(?<![體派星科直院母父旁嫡世水])系(?![統列數譜])` → `係` ("to be"). **Differs from the source:** the experiment
     wrote the lookbehind after `系`, where it looks at `系` itself and never matches, so 體系 "system" became 體係.
     The measured 1.5 wrong characters per 1,000 were made with that defect.
  2. `(?<![聯維牽])繫(?![鞋帶])` → `係`
  3. `\U00020BB6` (𠮶) → `嗰` ("that")
  4. `揾` → `搵` ("find")
  5. `曬(?![太乾衫黑傷])` → `晒` ("all, completely"; 曬太陽 "sunbathe" kept)
  6. `(?<![驚恐威])嚇(?![親到死倒人壞我你佢自一唬窒怕])|(?<=[睇試諗搵唱等傾行坐問食玩聽講飲息瞓洗執學望幫借用做攞整計叫帶拎搞估打推拉開關查教陪抱摸揀數寫讀畫影拍換改煮買賣答勸氹理])嚇` → `吓`
     ("huh?" and "a bit"). 嚇 "scare" stays after 驚, 恐, 威, and before what follows it when it means "scare" (親到死倒人壞,
     a pronoun 我你佢自, 一 as in 嚇一跳 "gave a start", 唬窒怕), unless a verb that takes "a bit" stands before it (睇吓我
     "take a look at me", 幫吓我 "help me out"). **Differs from the source** (rulings of 2026-11-24): the experiment kept
     嚇 only before 親到死倒人壞, which turned 嚇我 "scare me", 嚇一跳 and 嚇自己 into 吓. In its own 379 Qwen texts 吓 is an
     interjection or a clause-final particle 8 times of 10 and "scare" twice (吓自己, 吓你哋): this rule is right on all ten.
     A first revision (吓 only before punctuation or after a short verb list) was replaced the same day: it broke 幫吓手
     "lend a hand", 吓啦, 吓咩？ "huh, what?" and 吓吓 "every time".
  7. `(?<![憂抑沉陰蔥鬱])鬱(?![悶金結積鬱])` → `郁` ("move"; the guards 陰, 蔥, 鬱 before and 結, 積, 鬱 after were added
     by the same ruling: 陰鬱 "gloomy", 鬱結 "pent-up", 鬱鬱 "depressed". No 鬱 occurs in the experiment's Qwen texts)
  8. `(?<!喧)譁` → `嘩` ("wow")
  9. `噶` → `㗎` (a particle)
  10. `(?<!咧)咧(?![咧嘴開])` → `呢` (a particle: 203 of the experiment's Qwen texts' 咧 are it, as in 其實咧 "actually…";
      the guards keep 大大咧咧 "happy-go-lucky", 咧嘴 and 咧開嘴 "grin", added by the same rulings)
  11. `箇` → `個`
  12. `(?<=[呢嗰])只|(?<![萬唯之]一)(?<=一)只` → `隻` (measure word after "this", "that", "one"; not after 萬一 "what
      if", 唯一 "the only", 之一 "one of", where 只 is "only": the same ruling. 嗰只系 "that one is" is in the
      experiment's texts, so 只 before 係 is not guarded)
  Each replaces one code point by one: a converted line keeps its length.
- **Jyutping** (`EXP/e7-jyutping/results.md` "What it means"; code `EXP/e7-jyutping/scripts/engines.py` `OVERRIDES`,
  `V_HAA5`, `_tj_rules`): ToJyutping 3.2.0 on the whole line, through `ToJyutping.customize(entries)` with
  `{"返": "faan1", "咪": "mai6", "唧": "zek1", "坐": "co5"}` and, for each of the 23 characters of
  `"睇試諗搵唱等傾行坐問食玩聽講飲休息瞓洗執學望揾"`, the entry `<character>下` = `"<its reading> haa5"`, its reading
  being its override where it has one, else ToJyutping's own. **Differs from the source:** the experiment took
  ToJyutping's own reading for every one, so 坐下 "sit down" read zo6 haa5 against its own 坐 co5. Then every 呀 reads
  `aa3` (the design's house rule: ToJyutping reads 呀嘛 aa6 maa5). Each word's reading is its characters' syllables with
  tone digits and a space between them ("keoi5 dei6" over 佢哋, "they"). No model step. Expected on film: about 1.3
  wrong readings per 100 characters (medium confidence).
- **Words** (`EXP/e8-segmentation/results.md`; `EXP/e8-segmentation/scripts/seg_venv.py`, `pycantonese_p`):
  PyCantonese 5.0.0 `segment` on each stretch of Han characters between punctuation marks and spaces. Latin words and
  number expressions are cut out first and kept whole (the design's rule; the experiment passed them to `segment`
  inside their stretch). F1 82.8 on UD Cantonese-HK, 87 of 199 film-like lines with a split wrong for study, before the
  vocabulary step (plan 4b).
- **Numbers** (`EXP/e10-numbers/yue_numbers.py`, copied verbatim; test sets `EXP/e10-numbers/testset.json`, 185
  forms, and `EXP/e10-numbers/heldout.json`, 36): with the experiment's comparison (spaces and punctuation removed,
  Latin lower-cased, both sides `t2s`), every form gives its preferred spoken form but exactly these six, which the
  test lists: ids 47, 107, 122, 145, 180 of the test set and id 27 of the held-out set (checked by running the file on
  2026-11-23). The text keeps its digits; the reading and the aligner get the spoken form.
- **Aligner:** MMS (`mms`), unchanged. A word's letters are `zh.roman` of what it says (its characters, or a number's
  spoken form): toneless Mandarin pinyin through a simplified copy. Words with no letters (Latin, 㗎, 嗰) get no time of
  their own and are interpolated. Measured, on gpt-transcribe's text against MAI's character times on 2,732 words of 9
  clips: 94.2% within 100 ms, 97.5% within 300 ms, 3.1% of words without a time of their own
  (`EXP/e2-aligners/results.md` table 1, condition A). MMS on Qwen's text was never measured: Task 8 is the first look.
- **The `yue` record**, exactly: `iso3` `chi`; `quote` `["「", "」"]`; `transcriber` `qwen/qwen3-asr-1.7b`; `times`
  `aligner`; `credits` `["字幕"]`; `hallucinations`
  `字幕|請不吝點贊|請不吝點讚|訂閱|明鏡與點點|感謝觀看|多謝大家收看|多謝大家睇時局新聞|amara\.org` (zh's in traditional,
  and Whisper's two stock lines from `EXP/e1-transcription/results.md` §8; not 多謝大家 alone: 多謝大家今日嚟送 "thank you
  all for coming to see him off" is real dialogue in The Last Dance); `aids.above`
  `{"id": "jyutping", "draw": "ruby", "by": "module"}`; `checked` `{"transcribe": "unscripted", "align": "none",
  "influence": "none", "aids": "library"}`. The entry gains `"segmenter": "pycantonese"`. `spoken` lists `yue` right
  after `zh`. `names` is plan 4c's.
- **Money.** No change to balances, ledger rows or card fields. A transcribed Cantonese job is estimated with the
  aligner's terms (`align`, `align:container`) as a job with supplied subtitles is, and its transcriber's rate
  `transcribe:qwen/qwen3-asr-1.7b` = 540 µUSD a minute ($0.027 an hour is 450; the 20% above price is the margin
  MAI's 2000 has over its $0.10 an hour). No other language's estimate changes; additions are unchanged.
- **Text:** one new message only, `site.reading.jyutping`: `Jyutping`, in `web/src/lib/i18n/messages/en/site.json`,
  approved with decision D11. No other catalogue, no `sources` file changes. Errors are codes, not messages.
- **Text is stored as written.** A Cantonese transcript is stored in traditional characters (`script` `Hant`); its
  simplified rendering is `han.to_hans` (嗰 kept).
- **Packages** go in four places: `pyproject.toml` with `uv.lock`, `learnsubs/serve.py` `PACKAGES`, the `pipeline_tests`
  loop in `deploy`, and `ATTRIBUTIONS.md` for data they ship. `tests/test_pins.py` holds the image to the lock.
- **Tests.** Python, from the worktree root: `uv run python -m unittest discover -s tests -p '<file>'`; the whole
  offline suite is `./deploy --test` (about 2 minutes: say so). Site, from `web/`:
  `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vitest run <file>`.
  `npm run check` in a worktree stops at three false `Cannot find module './$types'` errors: when only those appear, run
  `npx tsc --noEmit -p tsconfig.service-worker.json` and `npx tsc --noEmit -p tsconfig.scripts.json` by hand.
- **Paid testing:** Task 8 only, $1.00 in all for this plan, stop at $0.80 spent and report. Nothing else here sends a
  paid request. Never print the key.
- Never push and never deploy (`./deploy --test` only). Commit on the working branch. Before anything over about 2
  minutes, say how long. Scratch goes in `work/chinese-varieties-4a/` inside this worktree (git-ignored); the
  coordinator copies it out. Every Chinese example in a report carries an English gloss.

### Two ages at once

`web/src/lib/learnsub/release.ts` deploys Convex's functions, then the pipeline (Modal), then the Worker; a tab may run
an older Worker build for days. `languages.json` is in both targets' sources, so one push ships it to all three.

- Convex new, pipeline old (minutes): Convex accepts `lang: "yue"` (its validator is built from `SPOKEN`), but no
  client offers it (the old bundle's `SPOKEN` lacks it). A `yue` job sent anyway (an API call, a debugger run against
  prod) fails at `langs.get` before anything is paid for: spend 0, so `economy.settle` charges 0 and gives a free slot
  back.
- Convex and pipeline new, Worker old: no Cantonese offer; a Cantonese learnsub opened there shows its text with no
  Jyutping switch (`READING_AIDS` lacks `yue`); `validateV3` takes any `lang` string (`web/src/lib/learnsub/v3.ts:95`).
- Pipeline new, Convex old (only by a hand `./deploy pipeline`): Convex refuses `yue` jobs; nothing else differs.
- `times` is read by Convex (`jobQ`) and the pipeline from the same push's file: an old Convex has no `yue` job to price.
- `segmenter: "pycantonese"`: the site reads only whether it is `spaces` (`trJoiner`), unchanged. A stored Cantonese
  translation keeps its one-character words: nothing re-splits a stored translation (`addition.rebuild_source`
  rebuilds only the source, from stored words and `lang.clean`).
- A `yue` source layer made now is reopened by later plans, whose tokenizer will differ (4b): the rebuild uses only
  `lang.clean` and the stored words, so `yue.clean` must stay exactly `zh.clean` (Task 6 pins a rebuild).

## Review Focus

1. **The two lists copied from the experiments** (the Cantonese rules, the Jyutping overrides). Their riskiest
   entries: rule 1's lookbehind (moved, so 體系, 派系, 世系 keep 系), rule 6 (嚇自己 is known wrong), rule 11 (箇中
   "therein" becomes 個中), rule 12 (only after 呢, 嗰, 一), 坐下's reading (co5 haa5, not the experiment's zo6 haa5),
   and 呀 read aa3 everywhere. Task 3 and Task 4 pin each with a named case.
2. **A word's reading and letters by position.** Number spans and words don't line up one to one (`$20`, `3:15`,
   `2-3個`); ToJyutping returns one reading per character of the spoken line, not the written one. A reading must land
   on the word whose surface it came from, a span's spoken form on the first word it overlaps. Task 4 pins it.
3. **Lines with no word times of their own.** A line the fragment rule joined across two chunks; a chunk the guards
   emptied; a window whose words have no letters (㗎, English); a line whose words all go untimed. Every line gets
   times inside its window and the layer still rebuilds. Task 5 and Task 6 pin them.
4. **Everything that isn't Cantonese stays as it was.** A Mandarin transcript is still timed by MAI's word times
   (`asr_section`); a Mandarin, Japanese or Russian estimate is unchanged to the µUSD; `zh.py` is not touched. Tasks 5,
   6 and 7 each keep one such test.
5. **Money.** The estimate of a transcribed Cantonese job includes the aligner and the new rate, exactly; an addition
   to a Cantonese source has no aligner term. Task 7 pins it.
6. **Making Cantonese spoken changes what the Get form may take as a spoken line.** An untagged written-Chinese track
   on a Cantonese film must not be read as Cantonese for a 係 inside 關係 "relation", and a simplified Cantonese track
   is never the spoken line (decision D8: such a film is transcribed). Task 7 pins both.

---

### Task 1: The Cantonese packages

**Files:**
- Modify: `pyproject.toml`, `uv.lock`, `learnsubs/serve.py` (`PACKAGES`), `deploy` (the `pipeline_tests` loop),
  `ATTRIBUTIONS.md`
- Test: `tests/test_yue.py` (new)

**Interfaces:**
- Produces: `import pycantonese` (5.0.0, with `rustling` 0.9.0) and `import ToJyutping` (3.2.0) in the project
  environment, the Modal image and `./deploy --test`. Consumed by Task 4.

What was checked for this plan (2026-11-23, PyPI JSON and a scratch install):
- `pycantonese` 5.0.0 (2026-05-26), `License-Expression: MIT`, requires `rustling>=0.8.0`; wheels for
  `cp310-abi3-manylinux_2_17_x86_64` (42 MB), 55 MB installed. It ships its segmenter's model (33 MB) and data:
  rime-cantonese (CC BY 4.0), HKCanCor (CC BY 4.0), Common Voice yue sentences (MPL 2.0), CTCPC (CC0 1.0), and CantoMap
  (GPL-3.0), which `segment` does not use (`EXP/e8-segmentation/results.md` Q5). Import 0.8 s, first `segment` 0.2 s.
- `rustling` 0.9.0 (2026-07-20), MIT. **Coordinator's ruling:** 0.9.0, not 0.10.0 (released 2026-11-20, three days
  before this plan): both reproduce E8's `pycantonese_p` output on all 1,004 UD lines, and a release that new is not
  taken into a paid pipeline's image when an older one gives the same words. E7's "12 MB" suggests the experiments ran
  on 0.10.0, so Task 1 reruns the 1,004-line comparison on 0.9.0 and says so. Pin it in `PACKAGES` too: the image would
  otherwise take whatever is newest.
- `ToJyutping` 3.2.0 (2024-09-24), BSD-2-Clause (the wheel's `LICENSE`; no licence in its metadata), 0.4 MB, no
  dependencies; its `trie.txt` is built from rime-cantonese (CC BY 4.0, per `EXP/e7-jyutping/results.md` table 6; the
  wheel does not say so). Import 0.15 s.

- [ ] **Step 1: Write the failing test** in `tests/test_yue.py`:

```python
import unittest
from importlib.metadata import version


class PackagesTest(unittest.TestCase):
    def test_the_cantonese_packages_are_the_ones_measured(self):
        self.assertEqual((version("pycantonese"), version("rustling"), version("ToJyutping")), ("5.0.0", "0.9.0", "3.2.0"))

    def test_they_split_and_read_cantonese(self):
        import pycantonese, ToJyutping
        self.assertEqual(pycantonese.segment("佢哋喺邊度"), ["佢哋", "喺", "邊度"])  # "where are they"
        self.assertEqual(ToJyutping.get_jyutping_list("佢哋"), [("佢", "keoi5"), ("哋", "dei6")])
```

- [ ] **Step 2: Run it and see it fail** (`-p 'test_yue.py'`): `PackageNotFoundError`.
- [ ] **Step 3: Add the packages.** `pyproject.toml`: `"pycantonese==5.0.0"`, `"rustling==0.9.0"`,
  `"ToJyutping==3.2.0"`, with a one-line comment (what each is for, and that rustling is pinned because PyCantonese's
  words depend on it). `uv lock`, then `uv sync`. `serve.py` `PACKAGES`: the same three pins. `deploy`'s loop: add
  `pycantonese rustling tojyutping` (the names as `uv export` writes them; check with
  `uv export --frozen --format requirements-txt --no-hashes | grep -i -E 'pycantonese|rustling|tojyutping'`). Confirm
  Linux wheels exist for the image: `uv run --no-project --python 3.12 pip download pycantonese==5.0.0 rustling==0.9.0 ToJyutping==3.2.0 --only-binary=:all: --platform manylinux2014_x86_64 --python-version 3.12 -d work/chinese-varieties-4a/wheels --no-deps`
  (three `.whl` files).
- [ ] **Step 4: `ATTRIBUTIONS.md`.** Two sections in its existing form (What, Source, Licence): PyCantonese (what we use:
  its word segmenter, whose model is trained on HKCanCor, rime-cantonese, Common Voice and CTCPC data; each data set's
  licence as above; the GPL-3.0 CantoMap data is in the installed package and unused); ToJyutping (Jyutping over
  Cantonese words; code BSD-2-Clause, Copyright (c) 2024 Cantonese Computational Linguistics Infrastructure Development
  Workgroup; its dictionary from rime-cantonese, CC BY 4.0, <https://github.com/rime/rime-cantonese>).
- [ ] **Step 5: Run** `-p 'test_yue.py'`, `-p 'test_pins.py'`, then the loop without the borrowed environment:
  `mv .venv .venv.aside && ./deploy --test; mv .venv.aside .venv` (about 2 minutes: say so). Expected: PASS, `OK`.
- [ ] **Step 6: Commit** (`pyproject.toml uv.lock learnsubs/serve.py deploy ATTRIBUTIONS.md tests/test_yue.py`):
  "The Cantonese word splitter and Jyutping are PyCantonese 5.0.0 and ToJyutping 3.2.0".

---

### Task 2: Cantonese numbers

**Files:**
- Create: `learnsubs/langs/yue_numbers.py` (from `EXP/e10-numbers/yue_numbers.py`, verbatim, then `spans` added)
- Create: `tests/fixtures/yue_numbers/testset.json`, `tests/fixtures/yue_numbers/heldout.json` (copied verbatim
  from `EXP/e10-numbers/`; each item has its English gloss)
- Modify: `tests/test_translation_languages.py` (`yue_numbers` joins the helper modules of
  `test_a_language_has_a_module_only_where_its_words_are_not_split_by_spaces`)
- Test: `tests/test_yue.py`

**Interfaces:**
- Produces: `yue_numbers.spoken(text: str) -> str` (the experiment's, unchanged: digits in a Hong Kong Cantonese line
  as said, in traditional characters; nothing else changes).
- Produces: `yue_numbers.spans(text: str) -> list[tuple[int, int, str]]`: each place in `text` that `spoken` rewrites,
  `(start, end, said)` in code points, in order and not overlapping, found by matching `text` against `spoken(text)`
  with `difflib.SequenceMatcher(None, text, spoken(text), autojunk=False)`: each opcode that is not `equal` is a span
  `(i1, i2, said[j1:j2])`; an insertion (`i1 == i2`) is joined to the span before it (or after it at the text's start).
  Consumed by Task 4 (`yue.tokenize`).

- [ ] **Step 1: Write the failing tests** in `tests/test_yue.py`:

```python
from opencc import OpenCC
FIX = Path(__file__).parent / "fixtures" / "yue_numbers"
_t2s = OpenCC("t2s")
norm = lambda s: _t2s.convert(re.sub(r"[^\w]|_", "", s).lower())  # EXP/e10-numbers/scripts/score.py's comparison

class NumbersTest(unittest.TestCase):
    def test_the_221_forms_give_their_spoken_form_but_the_six_known(self):
        from learnsubs.langs.yue_numbers import spoken
        missed = {(name, x["id"]) for name in ("testset", "heldout")
                  for x in json.loads((FIX / f"{name}.json").read_text(encoding="utf-8"))
                  if norm(spoken(x["written"])) != norm(x["spoken"])}
        # 97年 (a count or a year), $1,000,000 (with 蚊 "dollars" or without), 1203號房 (room number read as a cardinal),
        # a bare 2 answering "how many?", iPhone 15 (read in English), 25% (廿五 for 二十五)
        self.assertEqual(missed, {("testset", 47), ("testset", 107), ("testset", 122), ("testset", 145),
                                  ("testset", 180), ("heldout", 27)})
        self.assertEqual(sum(len(json.loads((FIX / f"{n}.json").read_text())) for n in ("testset", "heldout")), 221)

    def test_spans_say_where_the_digits_are_and_how_they_are_said(self):
        from learnsubs.langs.yue_numbers import spans
        self.assertEqual(spans("我有2個仔"), [(2, 3, "兩")])        # "I have two sons": 兩 before a measure word
        self.assertEqual(spans("3:15見"), [(0, 4, "三點三")])       # "see you at 3:15", in five-minute units
        self.assertEqual(spans("$20"), [(0, 3, "二十蚊")])          # "twenty dollars"
        self.assertEqual(spans("2-3個"), [(0, 3, "兩三")])          # "two or three"
        self.assertEqual(spans("佢哋喺邊度"), [])                   # "where are they": no digits
```

- [ ] **Step 2: Run them and see them fail** (`ModuleNotFoundError`).
- [ ] **Step 3: Copy the module and the two fixtures; write `spans`;** add `"yue_numbers"` to the helper set of
  `test_a_language_has_a_module_only_where_its_words_are_not_split_by_spaces`. Keep the experiment's docstring; add a
  line naming its source and the measured 34 of 36 held-out forms.
- [ ] **Step 4: Run** `-p 'test_yue.py'` and `-p 'test_translation_languages.py'`. Expected: PASS.
- [ ] **Step 5: Commit**: "Digits in a Cantonese line are read as Hong Kong speech says them".

---

### Task 3: The Cantonese rules after `s2tw`

**Files:**
- Modify: `learnsubs/langs/han.py` (`CANTONESE`, `to_hant`, the module docstring)
- Test: `tests/test_han.py`

**Interfaces:**
- Produces: `han.CANTONESE: tuple[tuple[re.Pattern, str], ...]`: the twelve rules of Global Constraints, in order,
  compiled.
- Produces: `han.to_hant(text: str, cantonese: bool = False) -> str`: as now, and with `cantonese` the rules applied
  after `s2tw` and the quotation marks. Same length as `text`. Consumed by Task 4 (`yue.in_script("Hans")`), Task 5
  (`yue.heard`), and plan 4c (the rendering of a supplied simplified Cantonese translation). `rendering` is unchanged.

- [ ] **Step 1: Write the failing tests** in `tests/test_han.py`, one case per rule and per exception, each with its
  gloss in a comment, and the length:

```python
class CantoneseRulesTest(unittest.TestCase):
    def test_each_rule(self):
        cases = [("我系学生", "我係學生"),      # "I am a student": 系 "to be"
                 ("系统", "系統"), ("体系", "體系"), ("派系", "派系"),  # "system", "system", "faction": 系 kept
                 ("联系", "聯繫"), ("关系", "關係"),  # "contact" keeps 繫; "relation" is 係 already
                 ("系咪", "係咪"),              # "isn't it"
                 ("𠮶个", "嗰個"), ("揾工", "搵工"),  # "that one", "look for work"
                 ("做晒", "做晒"), ("晒太阳", "曬太陽"),  # "all done"; "sunbathe" keeps 曬
                 ("等吓", "等吓"), ("吓一跳", "吓一跳"),  # "wait a bit", "a start"
                 ("郁手", "郁手"), ("忧郁", "憂鬱"),  # "make a move"; "melancholy" keeps 鬱
                 ("哗", "嘩"),                  # "wow"
                 ("噶喇", "㗎喇"), ("你咧？", "你呢？"),  # particles: 噶 to 㗎, 咧 to 呢 ("and you?")
                 ("箇", "個"), ("呢只狗", "呢隻狗"), ("一只狗", "一隻狗"),  # "this dog", "a dog": 隻 the measure word
                 ("只系", "只係")]              # "it's only": 只 "only" kept
        for simplified, traditional in cases:
            with self.subTest(simplified):
                self.assertEqual(han.to_hant(simplified, cantonese=True), traditional)
                self.assertEqual(len(han.to_hant(simplified, cantonese=True)), len(simplified))

    def test_mandarin_is_converted_as_before(self):
        for line in ("我系学生", "你咧？", "一只狗"):
            self.assertEqual(han.to_hant(line), OpenCC("s2tw").convert(line))
```

  Check every expected value above with OpenCC 1.4.2 before trusting it (`s2tw` already gives 聯繫, 關係, 一隻狗,
  曬太陽 and 憂鬱 for those inputs); 體系 is the case the experiment's code got wrong.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** In the docstring: where the rules come from, the one rule moved, the measured 1.5 per
  1,000 (made before rules 11 and 12, and with rule 1's defect), and that every rule keeps length.
- [ ] **Step 4: Run** `-p 'test_han.py'`, `-p 'test_layers.py'`, `-p 'test_zh.py'`. Expected: PASS, Mandarin unchanged.
- [ ] **Step 5: Commit**: "Cantonese text is made traditional with the Cantonese rules after s2tw".

---

### Task 4: Cantonese is a spoken language: its record, its words and Jyutping

**Files:**
- Create: `learnsubs/langs/yue.py`, `tests/langs/yue.json`
- Modify: `learnsubs/langs/languages.json` (the `yue` entry, `spoken`, `_comment`), `learnsubs/langs/__init__.py`
  (`Lang.times`, `from_record`, the module docstring, the "Cantonese has no module yet" comment in `in_script`),
  `learnsubs/text.py` (`_tokenize_unspaced`, `tokenize_tr`'s docstring), `learnsubs/relay.py` (`TRANSCRIBERS`),
  `docs/language-support.md` (the generated table only: `python -m learnsubs.langs`)
- Modify: `web/src/lib/i18n/messages/en/site.json` (`site.reading.jyutping`), `web/src/lib/languages.ts` (`Spoken`
  gains `times?: string`: a JSON import is typed `string`, so a literal type would not compile)
- Test: `tests/test_yue.py`, `tests/test_languages.py` (`SPOKEN`, `SAMPLES`, the transcriber test, `ReadinessTest`),
  `tests/test_translation_languages.py`, `tests/test_language_fixtures.py` (reads the new fixture), `tests/test_relay.py`

**Interfaces:**
- Consumes: `yue_numbers.spans` (Task 2), `han.to_hant(..., cantonese=True)` (Task 3), the packages (Task 1).
- Produces, in `learnsubs/langs/yue.py`:
  - `clean = zh.clean`, `shown = zh.shown` (the same functions: bracketed notes, lyric rows, speaker dashes).
  - `jyutping(text: str) -> list[str | None]`: one reading per character of `text` (ToJyutping customized as Global
    Constraints say, then 呀 as `aa3`); `None` for a character with none.
  - `tokenize(text: str) -> list[Word]`: the cut and surfaces as `zh._words` makes them (a mark or space sticks to
    the word before it; what leads the line leads its first word); tokens: number expressions
    `(?:(?:US|HK)?\$)?\d+(?:,\d{3})*(?:[.:/-]\d+)?%?` on a copy with full-width digits and letters folded (same
    length), Latin words `[A-Za-z]+(?:['’][A-Za-z]+)*`, and each other stretch of Han characters through
    `pycantonese.segment`. For each word: `above` its Jyutping (the syllables of the characters of what it says, space
    apart, `""` when none), `roman` `zh.roman(what it says)`, `reading` and `pos` `""`. What a word says: its core, but
    where `yue_numbers.spans(text)` has a span overlapping the word's surface, the span's spoken form instead (a span's
    form goes to the first word it overlaps; others it covers say nothing). Jyutping is read once per line, on the line
    with every span replaced by its spoken form, and handed back to the words through the spans' positions.
  - `compare_key(text: str) -> str`: the toneless Jyutping of `text` as `tokenize` reads it, letters a to z only,
    Latin words lower-cased as written.
  - `in_script(script: str) -> dict`: for `"Hant"`, `tokenize` and `compare_key` as they are; for `"Hans"` (a
    supplied simplified source, which the site will not offer: Task 7), the same reading a same-length traditional copy
    (`han.to_hant(text, cantonese=True)`, or the text itself where a length differs), the words keeping the
    characters as written.
- Produces: `Lang.times: str | None = None` (from the record's `times`; `"aligner"`: a transcript in the language is
  timed by the aligner, Task 6). Consumed by Tasks 5, 6 and 7 (the site reads the registry's field).
- Produces: `text.tokenize_tr(text, "yue")`: PyCantonese's words (segmenter `pycantonese`), as the spoken line's.
- Produces: `relay.TRANSCRIBERS` with `"qwen/qwen3-asr-1.7b"`.

- [ ] **Step 1: Write the failing tests.** `tests/test_yue.py`:

```python
class WordsTest(unittest.TestCase):
    def words(self, text):
        return [(w.surface, w.core, w.above, w.roman) for w in yue.tokenize(text)]

    def test_words_jyutping_and_the_aligners_letters(self):
        self.assertEqual(self.words("佢哋喺邊度？"), [  # "where are they?"
            ("佢哋", "佢哋", "keoi5 dei6", "qudie"), ("喺", "喺", "hai2", "xi"), ("邊度？", "邊度", "bin1 dou6", "biandu")])

    def test_the_override_list(self):
        above = lambda text: {w.core: w.above for w in yue.tokenize(text)}
        self.assertEqual(above("坐下啦")["坐下"], "co5 haa5")   # "sit down": not zo6 haa5
        self.assertEqual(yue.jyutping("睇下先")[1], "haa5")     # "have a look first"
        self.assertEqual(yue.jyutping("返屋企")[0], "faan1")    # "go home"
        self.assertEqual(yue.jyutping("咪係囉")[0], "mai6")     # "isn't that so"
        self.assertEqual(yue.jyutping("唧")[0], "zek1")         # a particle
        self.assertEqual(yue.jyutping("你冇事呀嘛")[3], "aa3")  # "you're all right, aren't you": ToJyutping says aa6
        for verb in "睇試諗搵唱等傾行坐問食玩聽講飲休息瞓洗執學望揾":
            self.assertEqual(yue.jyutping(verb + "下")[1], "haa5", verb)

    def test_digits_are_read_as_said_and_kept_as_written(self):
        self.assertEqual([(w.core, w.above, w.roman) for w in yue.tokenize("我有2個仔")][2], ("2", "loeng5", "liang"))
        self.assertEqual([(w.surface, w.above) for w in yue.tokenize("3:15見")],   # "see you at 3:15"
                         [("3:15", "saam1 dim2 saam1"), ("見", "gin3")])
        self.assertEqual([(w.surface, w.above, w.roman) for w in yue.tokenize("$20")], [("$20", "ji6 sap6 man1", "ershiwen")])
        self.assertEqual("".join(w.roman for w in yue.tokenize("我有2個仔")), "woyoulianggezai")

    def test_latin_words_are_whole_and_have_no_reading(self):
        self.assertEqual([(w.core, w.above, w.roman) for w in yue.tokenize("阿John話close file")][:2],  # "John said 'close file'"
                         [("阿", "aa3", "a"), ("John", "", "")])

    def test_spelling_variants_compare_equal(self):
        self.assertEqual(yue.compare_key("佢哋喺邊度？"), "keoideihaibindou")

    def test_a_simplified_line_is_read_through_its_traditional_form(self):
        hans = langs.in_script(langs.get("yue"), "Hans")
        self.assertEqual([(w.core, w.above, w.roman) for w in hans.tokenize("我系学生")],  # "I am a student"
                         [("我", "ngo5", "wo"), ("系", "hai6", "xi"), ("学生", "hok6 saang1", "xuesheng")])
```

  (Every reading, word cut and letter string above was printed by PyCantonese 5.0.0, ToJyutping 3.2.0 and `zh.roman`
  on 2026-11-23, with the override list applied by hand; if one differs once the code runs, find out which side is
  wrong before changing the test.) `tests/langs/yue.json`, in the shape of `tests/langs/zh.json`: `lang`
  (`iso3` `chi`, `quote` 「 」, `joiner` "", `cue_sep` "　", `word_gap` " ", `cased` false, `rtl` false, `transcriber`
  `qwen/qwen3-asr-1.7b`, `aligner` `mms`); `clean` with zh's six cases rewritten in Cantonese (`[music] 佢哋喺邊度？` to
  `佢哋喺邊度？`, `- 你嚟咗\N- 我走先` "you came / I'm off" to `你嚟咗 我走先`, `♪ 星空下 ♪` "under the stars" to ``);
  `tokens` the first test's line; `numbers` `[["我有2個仔", "woyoulianggezai"], ["3:15見", "sandiansanjian"], ["$20", "ershiwen"]]`;
  `compare_key` the line above; `hallucinations.hit` `["多謝大家收看，下次見", "字幕:CaptionCube"]` ("thanks for
  watching, see you next time", "subtitles: CaptionCube"), `miss` `["多謝大家今日嚟送", "佢哋喺邊度？"]`; `prompt` null.
  `tests/test_languages.py`: `yue` in `SPOKEN` with sample `佢哋喺邊度？`; Cantonese transcribed by Qwen in the
  transcriber test; `ReadinessTest.test_the_values_are_what_was_measured`: `align` `none` is `["mi", "yue"]` and
  `influence` `set` is every spoken language but `yue`. `tests/test_translation_languages.py`:
  `words("佢哋喺邊度？", "yue")` is `[("佢哋", "佢哋", True), ("喺", "喺", False), ("邊度？", "邊度", False)]`; the
  `OK啦` cases still pass. `tests/test_relay.py` needs no edit: its equality test now includes Qwen.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** The record and entry exactly as Global Constraints give them; in `_comment`, `times`
  (where absent, a transcript keeps its transcriber's word times; `aligner`, its lines are timed by the aligner one run
  of chunks at a time) and the segmenter `pycantonese`. `Lang.times` with a comment in the style of its neighbours.
  `yue.py`'s docstring names what each part rests on (E7, E8, E10, E2) and the figures. Regenerate the table in
  `docs/language-support.md` with `uv run python -m learnsubs.langs`, between its markers. Add the message, English
  only, after `site.reading.pinyin`.
- [ ] **Step 4: Run** `-p 'test_yue.py'`, `-p 'test_languages.py'`, `-p 'test_language_fixtures.py'`,
  `-p 'test_translation_languages.py'`, `-p 'test_relay.py'`; from `web/`, `npx vitest run src/lib/languages.spec.ts
  src/lib/render/reading-aids.spec.ts convex/jobs.spec.ts` (with the env prefix) and
  `node --import tsx scripts/check-catalogue.ts zh-Hant` (0 problems; `site.reading.jyutping` counts as behind).
  Expected: PASS.
- [ ] **Step 5: Commit**: "Cantonese is a spoken language: PyCantonese's words with Jyutping over them".

---

### Task 5: A Cantonese transcript: three guards, traditional characters, one segment a chunk

**Files:**
- Modify: `learnsubs/langs/yue.py` (`heard`), `learnsubs/langs/__init__.py` (`Lang.heard`, `get`),
  `learnsubs/transcribe.py` (`transcribe_section`, the module docstring), `learnsubs/serve.py` (`ENGINES["heard"]`,
  `source_engine`)
- Test: `tests/test_yue.py`, `tests/test_transcribe.py`

**Interfaces:**
- Consumes: `han.to_hant(..., cantonese=True)` (Task 3), `Lang.times` (Task 4).
- Produces: `yue.heard(text: str, seconds: float) -> tuple[str, list[str]]`: a transcriber's answer for a chunk of
  `seconds` as the transcript keeps it, and the guards that changed it, by name (`"repeat"`, `"script"`, `"dense"`):
  G1, G2, G3 in order, then `han.to_hant(text, cantonese=True)`; `("", [..., "dense"])` for a dropped chunk.
- Produces: `Lang.heard: Callable[[str, float], tuple[str, list[str]]] | None = None`, from the module (`get`'s list of
  module rules). Consumed by `transcribe_section`.
- Produces, in `transcribe_section` for a language whose `times` is `"aligner"`: one segment per chunk sent,
  `{"start": a, "end": b, "text": heard text}` (the chunk's own span, not the answer's times), none for a chunk whose
  text is empty after `heard`; `res["words"] = []`. Each chunk a guard changed or dropped is noted:
  `trace.note("transcribe.heard", t0=ms, t1=ms, guards=[...], before=answer text, after=kept text)` (the conversion
  alone, which changes nearly every chunk, is not). Every other
  language's segments and words are as now. `transcript_lines` is unchanged: with no words, `sentence_cues` cuts a
  long segment by letters within the chunk (its existing proportional mode). Consumed by Task 6.
- Produces: `source_engine(lang, True)["transcribe"]` with `ENGINES["heard"]` (`"guards-1 hant-yue-1"`, commented:
  G1 to G3 and the Cantonese rules) after `ENGINES["transcribe"]` where the language has `heard`.

- [ ] **Step 1: Write the failing tests.** `tests/test_yue.py`, each with E1b's own material:

```python
class HeardTest(unittest.TestCase):
    def test_a_loop_is_cut_to_two(self):
        self.assertEqual(yue.heard("不要！" * 129, 20.0), ("不要！不要！", ["repeat"]))  # "don't!", 387 characters (aw3)
        self.assertEqual(yue.heard("哈哈哈哈哈", 2.0)[0], "哈哈")                          # "haha"

    def test_other_scripts_are_removed_and_latin_kept(self):
        self.assertEqual(yue.heard("佢走咗。สวัสดีครับ。OK啦", 5.0), ("佢走咗。OK啦", ["script"]))  # "he's gone. OK"

    def test_a_chunk_too_dense_to_be_speech_is_dropped(self):
        # "I don't know what you want, but now isn't the time; they're all here": 19 characters, none repeated in a
        # run (a run would be cut by G1 first)
        line = "我唔知你想點但係而家唔係時候佢哋都喺度"
        self.assertEqual(yue.heard(line, 2.0), ("", ["dense"]))        # 9.5 tokens a second
        self.assertEqual(yue.heard(line[:18], 2.0), (line[:18], []))  # 9.0 a second is kept

    def test_the_text_is_made_traditional_with_the_cantonese_rules(self):
        self.assertEqual(yue.heard("咁富翁都未死噶，嗬？", 6.9), ("咁富翁都未死㗎，嗬？", []))  # "so the rich man isn't dead yet, huh?"
        self.assertEqual(yue.heard("今日嗰个靓仔点啊？", 3.0)[0], "今日嗰個靚仔點啊？")        # "how's that handsome guy today?"
```

  `tests/test_transcribe.py`, in `SpeechTranscriptionTest`'s way (patching `transcribe_clip` and the chunking): a
  `yue` section with two chunks answered in Qwen's two shapes (copy one answer of each shape from
  `EXP/e1b-merge/transcripts/qwen-chunked/aw1.json`, chunks 0 and 1; chunk 1's 噶 becomes 㗎) gives two segments whose
  times are the chunks' spans, not the answers' (chunk 1's answer says 6.88 to 6.88 s), whose text is `heard`'s, and
  `words == []`; a third chunk answered with the 387-character 不要！ loop gives one `transcribe.heard` note with
  `guards == ["repeat"]`, and the first two none; a chunk answered with the 19-character line in 2 s gives no segment;
  a `zh` section answered with MAI's shape keeps its segments' and words' times as before.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** Say in `transcribe.py`'s docstring that a language's record may name another transcriber
  (Qwen3-ASR for Cantonese), whose times are not used where the record's `times` is `aligner`.
- [ ] **Step 4: Run** `-p 'test_yue.py'`, `-p 'test_transcribe.py'`, `-p 'test_job_seams.py'`. Expected: PASS.
- [ ] **Step 5: Commit**: "A Cantonese transcript is Qwen3-ASR's text, guarded and made traditional, a segment a chunk".

---

### Task 6: A transcript timed by the aligner, chunk by chunk

**Files:**
- Modify: `learnsubs/align.py` (`windows`, `align_transcript`), `learnsubs/job.py` (`make_source`),
  `learnsubs/serve.py` (`ENGINES["align-chunks"]`, `source_engine`), `learnsubs/source_timing.py` (`main`: a section
  whose language's `times` is `aligner` is aligned)
- Test: `tests/test_align_ctc.py`, `tests/test_job_seams.py`

**Interfaces:**
- Consumes: segments a chunk each, `words` empty (Task 5); `yue.tokenize` (Task 4); `Lang.times`.
- Produces: `align.windows(lines: list[tuple[float, float]], chunks: list[tuple[float, float]]) -> list[tuple[float, float, list[int]]]`:
  the chunks (the transcript's segments' spans, seconds) joined wherever a line overlaps more than one, each run with
  the lines (by index) that overlap it, in order; a line overlapping no chunk is a window of its own span.
- Produces: `align.align_transcript(aligner: CtcAligner, d: Path, lang, spend=lambda usd: None) -> None`: the lines of
  `d/src.srt` (`lang.clean`), their words (`lang.tokenize`), aids (`readings.annotate`), emissions of
  `d/src_mono16k.wav` cached as `align_section` caches them; each window's lines' words aligned together by one
  `aligner.align_cue(em, frame_s, start, end, words)` (`PAD_S` and `<star>` ends as the engine has them, no bounds),
  then `CtcAligner.finish(words, start, end)`; each line framed by its words (`frames.by_words`, as `align_section`).
  Writes `d/src_aligned.json`: `{"lang", "audio", "readings", "timing": {"method": "aligner", "model": the transcript's,
  "transcript_sha256", "windows": n, "untimed_words": words aligned no time of their own}, "cues": [...]}`, each cue
  `{"start", "end", "offset": 0, "text", "words"}`. Notes `align.windows` in the trace (each window's span and lines)
  and the informational checks `asr_section` notes (`untimed.words`, `line.longest_s`). Consumed by `make_source`.
- Produces: in `make_source`, a transcribed source whose `lang.times == "aligner"` is timed by `align_transcript`
  with the `aligner` given (the debugger's) or `make_aligner(lang, remote=True)`, and its GPU spend reported as
  `align_section`'s is; any other transcript by `asr_section` as now. `check_alignment` is not applied to a
  transcript.
- Produces: `source_engine(lang, True)["align"]` = `"<spec.key> [<spec.marker>] chunks-1 frames-1 words-3 han-1"`
  for such a language (`ENGINES["align-chunks"]`, commented: a transcript with no word times of its own, each run of
  chunks its lines span aligned together inside them).

- [ ] **Step 1: Write the failing tests.** `tests/test_align_ctc.py`, a class beside `AlignSectionTest`:
  - `windows`: lines `[(0, 2), (2, 5), (5, 9)]` over chunks `[(0, 5), (5, 12)]` give
    `[(0, 5, [0, 1]), (5, 12, [2])]`; a line `(4, 7)` joined across them makes one window `(0, 12, [...])`; a line
    `(20, 22)` over no chunk is `(20, 22, [k])`.
  - `align_transcript` with the synthetic aligner `AlignSectionTest` uses, on a two-chunk `yue` transcript written to
    `src.srt` and `transcript.json` (two lines in the first chunk, one in the second): `align_cue` is called twice,
    once per window, with all of the window's words; every word has a start; each line's start and end are its words';
    `offset` 0; `timing.method` `aligner`; a window whose only word is 㗎 (no letters: no call) still gives the word
    and the line times inside the window.
  `tests/test_job_seams.py`, beside `SourceScriptTest`'s job test, with its fakes: a `yue` entry job with no source
  subtitles (transcript fakes writing a traditional Cantonese `src.srt` and `transcript.json`) reaches
  `align_transcript`, not `asr_section`, with `lang.script` `Hant`; the published layer has `script` `Hant`,
  `scripts.Hans.texts` with 嗰 kept, words read in Jyutping; `addition.rebuild_source` of that layer gives back its
  lines and words. A `zh` transcribed job still reaches `asr_section`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** Reuse `align_section`'s emission cache and column planning; do not change
  `align_section` or the engine.
- [ ] **Step 4: Run** `-p 'test_align_ctc.py'`, `-p 'test_job_seams.py'`, `-p 'test_pipeline.py'`, then
  `./deploy --test` (about 2 minutes). Expected: PASS, `OK`.
- [ ] **Step 5: Commit**: "A Cantonese transcript's lines are timed by MMS, a run of chunks at a time".

---

### Task 7: The site prices a Cantonese job, and keeps written Chinese off its spoken line

**Files:**
- Modify: `web/src/lib/languages.ts` (`timedByAligner`), `web/convex/economy.ts` (`jobQ`),
  `web/convex/estimator.ts` (`DEFAULT_ESTIMATOR.rates`, its comment), `web/src/lib/subs/text-language.ts` (the
  Cantonese marker count), `web/src/lib/render/track-choice.ts` (`spokenCandidates`)
- Test: `web/convex/economy.spec.ts`, `web/convex/estimator.spec.ts`, `web/src/lib/languages.spec.ts`,
  `web/src/lib/subs/text-language.spec.ts`, `web/src/lib/render/track-choice.spec.ts`

**Interfaces:**
- Consumes: the registry's `yue.spoken.times` and `transcriber` (Task 4).
- Produces: `timedByAligner(lang: string): boolean` — the language's record says `times: 'aligner'`.
- Produces: `jobQ(...)`: `align: (a.hasSrcSubs || timedByAligner(a.lang)) && !a.addition`; nothing else changes.
- Produces: `DEFAULT_ESTIMATOR.rates['transcribe:qwen/qwen3-asr-1.7b'] = 540`.
- Produces: in `languageFromText`, a 係 inside 關係 or 关系 ("relation") is not a Cantonese marker.
- Produces: `spokenCandidates(tracks, 'yue', kind)` leaves out a track whose `trackScript` is `'Hans'`; other languages
  as now. The debugger's track choice (`web/scripts/choose-tracks.ts`) follows by itself.

- [ ] **Step 1: Write the failing tests.** `economy.spec.ts`, in `describe('jobQ')`:

```ts
it('times a Cantonese transcript with the aligner, and prices Qwen', () => {
	const q = jobQ({ lang: 'yue', minutes: 10, hasSrcSubs: false, hasTrSubs: false, addition: false }, 600);
	expect(q).toEqual({ minutes: 10, transcriber: 'qwen/qwen3-asr-1.7b', srcChars: 6000, srcGuessed: true, trChars: 0, align: true, aids: false, translations: 1 });
	const p = predict(q, DEFAULT_ESTIMATOR);
	expect([p.transcribe, p.align]).toEqual([5400, 410 * 10 + 4000]);
	expect(jobQ({ lang: 'yue', minutes: 10, srcChars: 5000, hasSrcSubs: false, hasTrSubs: false, addition: true }, 600).align).toBe(false);
	expect(jobQ({ lang: 'zh', minutes: 10, hasSrcSubs: false, hasTrSubs: false, addition: false }, 600))
		.toEqual({ minutes: 10, transcriber: 'microsoft/mai-transcribe-2', srcChars: 6000, srcGuessed: true, trChars: 0, align: false, aids: false, translations: 1 });
});
```

  `languages.spec.ts`: `timedByAligner('yue')` true; `'zh'`, `'ja'`, `'xx'` false; `transcriberOf('yue')` is Qwen.
  `text-language.spec.ts`: 30 lines of written Chinese in traditional characters holding 佢 ("he") and 關係
  ("relation") and no other marker (write one such line, e.g. 佢們的關係很好，我不知道。, "their relationship is good, I
  don't know") read `zh`; the existing `yue` line still reads `yue`. `track-choice.spec.ts`: a Cantonese film (audio
  `yue`) with a `yue` track named 简体 and a `yue` track named 繁體 takes the traditional one as its spoken line; with
  only the simplified one it takes none (rule `none`), so the film is transcribed; a `zh` film with the same two
  `zh` tracks chooses as before.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** In `estimator.ts`'s comment: the rate's source ($0.027 an audio hour, E1 §9) and its 20%.
- [ ] **Step 4: Run** `npx vitest run convex src/lib/languages.spec.ts src/lib/subs src/lib/render/track-choice.spec.ts`
  and `npm run check` (with the known false errors handled as Global Constraints say). Expected: PASS.
- [ ] **Step 5: Commit**: "A Cantonese job is priced with its aligner, and simplified or written-Chinese tracks are not taken for spoken Cantonese".

---

### Task 8: Two real Cantonese excerpts

No product code unless a defect is found (then: a test, the fix, its own commit, and say so in the report).

**Files:** scratch only, `work/chinese-varieties-4a/` (runs, logs, scripts, `report.md`).

**Interfaces:**
- Consumes: the debugger (`uv run --env-file /Users/jmz/git/learnsubs/.env python -m learnsubs.debug`, its README
  "Reading a run"; `/Users/jmz/git/learnsubs/work/chinese-varieties-1/` shows how stage 1's runs were made), the films
  in `/Users/jmz/git/learnsubs/work/chinese-support/media/` (read only): `last-dance.mka` (audio 0 Cantonese, titled
  粤语; subtitles 0 simplified, 1 traditional, both written Chinese) and `another-world.mka` (one Cantonese audio
  track; English subtitles).
- Reference data, read only: silver transcripts `EXP/e1-transcription/reference/ld1.json`, `aw1.json`; MAI's character
  times `EXP/e1-transcription/transcripts/mai-yue/ld1.json`, `aw1.json`; scoring `EXP/e1-transcription/scripts/textnorm.py`
  (E1b's folding) and `EXP/e2-aligners/scripts/analyse.py` (runs of 2 or more characters where two texts agree).

**Budget:** $1.00 in all; stop at $0.80 and report. Expected spend about $0.25: Qwen $0.005 for 10 minutes, the gloss
about $0.01, influence about $0.2 (40 µUSD a source character a translation, three translations). Align on this
machine's CPU (`--local-align`: free, about 15 s of emissions a 5-minute excerpt). Say how long before each run.

- [ ] **Step 1: The Last Dance, 550 to 850 s** (E1's clip `ld1`): `--lang yue --audio-track 0 --src-subs none
  --tr-subs 1 --tr-language zh --from 550 --to 850 --local-align`. Its written-Chinese subtitles are the Chinese
  translation; the gloss is English.
- [ ] **Step 2: Another World, 760 to 1060 s** (`aw1`): `--lang yue --src-subs none --tr-subs <its English track>
  --from 760 --to 1060 --local-align`.
- [ ] **Step 3: Check each run's layers and trace:** every stage done; source `script` `Hant` and `scripts.Hans` with
  every line its stored length, 嗰 kept in it; every word with a Han character has Jyutping; `transcribe.heard` notes
  (how many chunks each guard changed, how many dropped); lines, words, words without a time of their own (base 3.1%),
  longest line; the layer rebuilds (`addition.rebuild_source`); the Last Dance's Chinese translation is stored `zh`.
- [ ] **Step 4: Measure against the experiments, each figure with its condition.**
  - Transcript against the silver reference, CER with E1b's folding. Base rate: Qwen made usable scored 19.5 on six
    Last Dance clips and 14.3 on three Another World clips (`EXP/e1b-merge/tables/film_silver.md`); the silver itself is
    uncertain at about 15%; these are one clip each, chunked by the pipeline, not E1's chunks.
  - Word starts against MAI's character times (shift MAI's clip times by 550 and 760 s where the run's are the
    film's), on runs of 2 or more characters where the two texts agree: within 100 and 300 ms. Base rate: 94.2% and
    97.5% (E2 condition A, gpt-transcribe's text, 9 clips). This is the first measurement of MMS on Qwen's text.
  - Jyutping: read 30 lines' readings against the dictionaries E7 used (rime-cantonese's word list is in
    `EXP/e7-jyutping/data/rime-cantonese/`), count the ones you judge wrong per 100 characters (E7 expects about 1.3),
    and say how sure you are.
- [ ] **Step 5: A screenshot** of one Last Dance line with Jyutping on, at desktop width and 390 px, by serving the
  run's layers through `web/e2e/fake-entry.ts` as `web/e2e/han-script.spec.ts` does (against a dev server and
  `web/scripts/convex-local up`). Name what it shows; a ruby that wraps or overlaps its neighbour is a defect to report,
  not to fix here.
- [ ] **Step 6: Write `work/chinese-varieties-4a/report.md`:** the answer first; a table of the figures above with
  their base rates; twelve lines side by side (transcript, the film's written-Chinese subtitle, the English gloss, each
  Chinese line glossed in English); what the runs showed that tests could not; what this could not check (no fluent
  listener, no hand timing, two 5-minute excerpts); the spend. If a figure is worse than its base rate, say so plainly.
- [ ] **Step 7: Tell the user** stage 4a is finished and tested, and ready to commit and push (the user pushes).

---

## Plans to follow

### 4b: Cantonese words a film has of its own, and glosses into Cantonese checked

**Goal:** The per-film vocabulary step runs for Cantonese with the four changes E8 lists, and a gloss asked for in
Cantonese is checked to be Cantonese. **Depends on:** 4a Tasks 1, 3, 4 (packages, `han.to_hant(cantonese=True)`,
`yue.py` and the `Lang`). Independent of 4c.

**Files:** `learnsubs/langs/yue.py` (`spelt`, `nameable`, `guessed`, `unglued`, `knowing`), `learnsubs/vocab.py`
(a verdict that re-cuts a window), `learnsubs/gloss.py` (the variety check), `learnsubs/serve.py` (`ENGINES`),
`pyproject.toml`, `uv.lock`, `deploy`, `ATTRIBUTIONS.md`, a Hong Kong name-spelling table under `learnsubs/langs/`,
tests `tests/test_yue.py`, `tests/test_vocab.py`, `tests/test_gloss_script.py`.

1. **`cantonesedetect` 1.1.2**: pinned in the four places. Its metadata names no licence, but its wheel ships
   `LICENSE`: MIT, Copyright (c) 2024 CanCLID (checked 2026-11-23); pure Python, 14 kB. Record it in `ATTRIBUTIONS.md`
   if the owner wants code licences there (today it lists only data).
2. **The gloss's variety check**: a `yue` batch must be judged `cantonese` by `CantoneseDetector().judge("，".join(lines))`
   (`EXP/e6-gloss/scripts/gate.py`); one that fails is asked again as a wrong-script batch is (`ANSWERS`); when the tries
   run out, the last answer that passed the script check is kept, cached so an offline replay finds it, and noted
   (`gloss.variety`). 1 false alarm in 56 good batches; every batch with 6 or more written-Chinese lines in 30 caught.
3. **A verdict may re-cut a window** around a flagged word (E8 change 1: 司|機嚟 "driver" broken; 音樂|會 "concert"):
   the WORDS prompt shows the word with its neighbours and its parts may cover them. Mandarin's decisions on Link Click
   S01E01 and S01E02 must stay as they are.
4. **Cantonese film-vocabulary rules**: `guessed` (PyCantonese words of 2 or more Han characters not in its lexicon:
   HKCanCor words and rime-cantonese's character keys, `EXP/e8-segmentation/scripts/lexicon.py`), `nameable` taking
   listed names the lexicon knows (change 2: 李嘉誠 Li Ka-shing), a surname joined to its given name (change 3),
   `knowing` cutting at the film's names (`with_names` in `EXP/e8-segmentation/scripts/combo.py`).
5. **Names matched by Cantonese romanisation** (change 4): Jyutping and Hong Kong spellings (Chan, Wong, Mok,
   Keung). The table and its source need the owner's word before it is built (the design leaves both to the builder).
6. **A real run**: the Last Dance excerpt again from 4a's cached transcript, with the step (names found, words
   re-cut, against E8's 88.3 F1 and 28 of 199 lines as base rates), and an English excerpt glossed into Cantonese
   (batches asked again, answers kept despite the check). Under $1.

### 4c: A Cantonese film's tracks

**Goal:** The Get form takes a Cantonese film as Cantonese, offers its written-Chinese subtitles as a translation,
and shows which audio track is which. **Depends on:** 4a (Cantonese spoken, the marker fix, the D8 rule, and
`han.to_hant(cantonese=True)`). Independent of 4b.

**Files:** `learnsubs/langs/languages.json` (`yue.names`), `web/src/lib/languages.ts`, `web/src/lib/render/track-choice.ts`,
`web/src/lib/subs/text-language.ts`, `web/src/routes/get/+page.svelte`, the dub test (`likelyDub`), `learnsubs/layers.py`
and `learnsubs/langs/han.py` (`rendering` by language), `learnsubs/debug/inputs.py` if it reads tags itself; tests in
the matching spec files and `tests/test_layers.py`.

1. **Audio titles**: `yue.names` (粵語, 粤语, 廣東話, 广东话); a track tagged only Chinese is `yue` for 粤语, 粵語, 廣東話,
   "Cantonese", and stays `zh` for 国语, 國語, 普通话, "Mandarin" (E0 defects 1 to 3: 广东话, 港配 "Hong Kong dub",
   中文(粤语), and mediabunny turning `zh-yue` into `zh`).
2. **Chinese subtitles decided by their text** for any track tagged or named Chinese, not only untagged ones.
3. **Written Chinese on a Cantonese film is a translation**, never the spoken line; preselected when the file has no
   track in the viewer's language; either can be added to the stored source later.
4. **Two audio tracks of one language show their titles** on the Get page (the file's own words; no new text).
5. **Dubs**: Wikidata's original language decides over a title tagged `zh`.
6. **A supplied simplified Cantonese translation**: stored `Hans`, its traditional rendering by
   `han.to_hant(cantonese=True)`.
7. **The real track lists** of both films as fixtures (the debugger's `--confirm`), and one paid Last Dance excerpt
   made from the form's own defaults. Under $1.

Stage 5 (the design's): the remaining real runs, `docs/language-support.md`'s prose and DESIGN.md brought up to date.
