# Chinese varieties, stage 4b: Cantonese words a film has of its own, and glosses into Cantonese checked. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The per-film vocabulary step (`learnsubs/vocab.py`) runs for Cantonese (`yue`) with the four changes experiment
E8 lists: a verdict may re-cut the words around a flagged word, names the lexicon already knows are taken, a surname
joins its given name, and names in a Latin-script translation are matched by Jyutping and Hong Kong spellings. A gloss
asked for in Cantonese is checked to be Cantonese by `cantonesedetect`, asked again when it is not, and kept when the
tries run out. First, the eight items 4a parked are settled, each with its own test.

**Architecture:** `vocab.py` stays language-neutral. Two generic additions, both inert for Mandarin: a guess may come
with the words either side of it (`(before, word, after)`), and then the WORDS prompt shows them and a verdict may cut
all three; and `spellings` may read a hyphenated name ("Tai-man") as one word, where the `Lang` says so. Cantonese
gets the five film-vocabulary rules in `learnsubs/langs/yue.py` (`spelt`, `nameable`, `guessed`, `unglued`,
`knowing`), on PyCantonese's lexicon (rime-cantonese's keys and HKCanCor's words) and a table of Hong Kong name
spellings written for this plan (`learnsubs/langs/yue_names.py`). Because a Cantonese transcript's words were timed by
the aligner before the film's words are known, a word that the film's tokenizer cuts out of a timed word takes its
share of that word's time by characters (`source_timing.by_character`), so no two words share a start. The variety
check is `langs.wrong_variety`, applied in `gloss.gloss_batch` after the script check. No site, Convex or registry
file changes.

**Tech Stack:** Python 3.12 (unittest, `uv`), PyCantonese 5.0.0 with rustling 0.9.0, ToJyutping 3.2.0,
cantonesedetect 1.1.2 (new), OpenCC 1.4.2, jieba (Mandarin, unchanged).

**Spec:** `docs/superpowers/specs/2026-11-23-chinese-varieties-design.md`, sections "Cantonese as a spoken language" →
"Words, readings, numbers" (the bullet "A film's own words") and "Glosses of and into Cantonese"; "Errors";
"Testing"; "Left to the builder" (the table of Hong Kong name spellings, where licences are recorded). The 4a plan's
outline of 4b (`docs/superpowers/plans/2026-11-23-chinese-varieties-4a-cantonese-transcribed.md`, "Plans to follow")
was the starting list; its items are reordered and resized here. The parked items are in
`/Users/jmz/git/learnsubs/work/chinese-varieties-4a/sdd/progress.md` (its last lines) with the reviewer's evidence in
`.../sdd/final-fix-report.md`. Measurements, read only, in `/Users/jmz/git/learnsubs/work/chinese-support/experiments/`
(abbreviated `EXP/` below): `e8-segmentation`, `e6-gloss`, `e7-jyutping`; and
`/Users/jmz/git/learnsubs/work/chinese-support/reports/Chinese and Cantonese experiment results.md`.

## Global Constraints

Values, each with the file it was measured in. Copy them as given; where a value here differs from its source, the
difference is named and is deliberate.

- **What E8's figures are, exactly** (`EXP/e8-segmentation/results.md` Q1, Q2, "Method", "Limits";
  `EXP/e8-segmentation/scripts/combo.py`; `EXP/e8-segmentation/out/combo_log.json`). They are **a simulation of the
  step, not the step**: `combo.py` sent `vocab.py`'s NAMES and WORDS prompts verbatim, each asked **once** (the real
  step asks WORDS twice and has a free rule for disagreements: not reproduced), with no translation (so no spelt names
  and no hint), took a listed name when it was 2 to 4 Han characters **not in the lexicon**, split a flagged word only
  when the parts spelt it, and kept it otherwise. **None of the four changes was applied**: E8 lists them from the
  errors that remained. Each of its three sets was treated as one film.
  - **F1 82.6 → 88.3** (PyCantonese per stretch → plus the simulated step): words matched by exact span, punctuation
    ignored, on **80 lines** of UD Cantonese-HK (a hand-segmented treebank of three student films and LegCo debates,
    UD's conventions, e.g. 唔係 "is not" as two words), the sample every model was asked about
    (`out/model_sample.json`). E8: "a difference of 2–3 F1 on the sample is noise."
  - **Lines with a split wrong for study, 87 → 28 of 199** (lenient 78 → 21): **199 Tatoeba lines**, colloquial
    *written* Cantonese, not transcripts (about 20 read like formal written Chinese), against a learner reference
    written by Claude (`EXP/e8-segmentation/judge/film_ref.txt`, criteria in results.md Q2), checked by no fluent
    speaker.
  - What the simulated step did (`out/combo_log.json` counts): guessed places 50 on the UD sample, 162 on the 200
    film-like lines, 12 on the 20 probe lines; split 43, 128, 9. Most splits are a particle or function word PyCantonese
    glued to its neighbour (機嚟, 走啦, 收個).
  - So: the four changes are **unmeasured**, and 4b's step is measured for the first time in Task 7, on the same 80
    and 199 lines with E8's own scorers (copied), and on real transcript lines read by hand.
- **The lexicon** (`EXP/e8-segmentation/scripts/lexicon.py`): `pycantonese.data.rime_cantonese.CHARS_TO_JYUTPING`'s
  keys (121,768) and every word of `pycantonese.hkcancor()` (7,221 distinct): 123,834 entries in
  `EXP/e8-segmentation/out/pyc_lexicon.txt` (Task 5 asserts its own lexicon equals that file's lines). HKCanCor's
  proper-noun tags, counted 2026-11-24 on `hkcancor().tokens()` (each `Token(word, pos, jyutping, ...)`): `nr` 813
  tokens (people), `ns` 699 (places), `nz` 296, `nt` 127, and `xnr` 179, `xnz` 88, `xnt` 65.
- **What PyCantonese 5.0.0 does to real names and the four changes' targets** (printed 2026-11-24, `segment` on each
  string): 佢係咪的士司機嚟㗎 "is he a taxi driver?" → 佢|係|咪|的士|司|機嚟|㗎 (司機 "driver" broken; 機嚟 guessed);
  陳大文今日 "Chan Tai-man today" → 陳|大文|今日; 李嘉誠同梁振英都係香港人 "Li Ka-shing and Leung Chun-ying are both Hong
  Kongers" → 李|嘉誠|同梁振英都|係|香港人 (李嘉誠 and 梁振英 are rime keys, so E8's rule declined them); 郭志斌話
  "Kwok Chi-bun says" → one token; 郭文玥嗎 "Kwok Man-yuet?" → 郭文|玥嗎; 叫我志斌得啦 "just call me Chi-bun" →
  叫|我志斌得啦; 禮拜一見 "see you Monday" → 禮拜|一見; 我哋去音樂會 "we're going to the concert" → 我哋|去|音樂|會;
  大家明白 "everyone understands" → 大家|明白. **What change 1 can reach:** only a cut next to a guessed word.
  司|機嚟 and 禮拜|一見 are reachable (機嚟, 一見 are guessed); 音樂|會, which the 4a outline cited, is not (neither
  part is guessed) and stays as PyCantonese cut it.
- **The names in the two films** (taken from the files, 2026-11-24). The Last Dance's traditional subtitles
  (`EXP/e1-transcription/subs/last-dance.hant.srt`): 文哥 "Brother Man" 42 times, 道生 6, 郭志斌 4, 郭文玥 2, 魏先生
  "Mr Ngai" 2, 朱先生 "Mr Chu", 謝蓮姐 "Sister Tse Lin", 吳小姐 "Miss Ng", 阿明 "Ah Ming". Qwen's transcript of the
  550–850 s excerpt (`/Users/jmz/git/learnsubs/work/chinese-varieties-4a/runs/ld1/job.4/transcript/src.srt`): 文哥,
  明叔 "Uncle Ming", 志斌 and 斌哥 "Brother Bun", 杜生 (Qwen's hearing of 道生), 傑仔 "Kit", 小李 "Little Lee", 蕭然.
  Another World's English subtitles (`EXP/e1-transcription/subs/another-world.en.srt`): Gudo, Yuri, Kenji, Goran, Mok,
  Yin, Keung, Ying, Duan, Nyer; in the 760–1060 s excerpt Qwen wrote "General Mok" as 莫將軍 (once 木將軍), "Uncle
  Yin" as 燕叔叔 and 嚴叔, "Goran" as 胡蘭. **Base rate for change 4 on these films:** every Latin name in the Another
  World excerpt is one syllable (Mok, Yin) or not Cantonese (Goran, Kenji), and the matcher takes runs of 2 to 4
  characters, so it is expected to find no name there; The Last Dance has no Latin translation. Change 4 mainly serves
  live-action Hong Kong films with full names ("Chan Tai-man"); Task 7 reports what it found and says this plainly.
- **The Hong Kong name-spelling table** (the coordinator's decision, 2026-11-24): written by Claude from its own
  knowledge of Hong Kong Government romanisation, **no outside dataset, so no licence to record**. About 150 surnames
  and 150 given-name characters; one character may have several spellings (陳 Chan; 黃 and 王 both Wong; 吳 and 伍
  both Ng; 張 Cheung; 鄭 Cheng; 楊 Yeung; 周 Chow or Chau; 曾 Tsang; 莫 Mok; 葉 Yip; 謝 Tse; 徐 Tsui; 蔡 Choi or Tsoi; 許
  Hui; 歐陽 Au-Yeung), and the commonest given-name syllables where they differ from Jyutping (志 Chi, 偉 Wai, 國 Kwok,
  家 Ka, 嘉 Ka, 俊 Chun, 文 Man, 明 Ming, 華 Wah, 強 Keung, 輝 Fai, 傑 Kit, 欣 Yan, 詩 Sze, 慧 Wai), and 阿 Ah, the
  prefix of a familiar name. Every entry the writer is unsure of carries a `# unsure` comment. **Matching rule:** a
  Latin name in the translation is matched to a run of 2 to 4 Han characters when each character's spelling is one of
  that character's listed spellings or its Jyutping without tone (any of ToJyutping's candidates), compared
  case-insensitively and ignoring hyphens and spaces; a two-character surname (歐陽) may match as one unit.
- **The variety check** (`EXP/e6-gloss/results.md` §5 "Gate"; `EXP/e6-gloss/scripts/gate.py`, rule R1):
  `cantonesedetect.CantoneseDetector()` with its defaults (`split_seg=False`, `use_quotes=False`), judging the batch's
  lines joined with "，"; the batch passes when the label is `"cantonese"`. Measured on 30-line batches: 47 of 48
  model batches and 8 of 8 human Cantonese blocks passed (1 false alarm in 56: a batch with Mandarin 要是 "if"); 20 of
  20 written-Chinese or Mandarin blocks caught; with written-Chinese lines put into a Cantonese batch, 13 of 18 caught
  at 3 of 30 lines and 18 of 18 at each of 6, 10, 15 and 30. Its labels are `cantonese`, `swc`, `mixed`, `neutral`
  (and two quote labels never given with `use_quotes=False`). A batch that fails is asked again as a wrong-script batch
  is: the same request with the next seed, up to `gloss.ANSWERS` (4) answers. **Not** the firmer re-ask E6 tried (one
  added sentence in the prompt): the design says "asked again like a wrong-script batch" (see the open question).
  When the tries run out, the last answer that passed the script check is kept, cached, and noted (`gloss.variety`).
  Only line glosses are checked: word glosses are a word or two each, too short for the detector (E6: line by line it
  caught 4 of 34 stiff lines).
- **`cantonesedetect` 1.1.2** (checked 2026-11-24 from the cached wheel `cantonesedetect-1.1.2-py3-none-any.whl` and
  the cached PyPI index, whose newest release is 1.1.2): pure Python, `Root-Is-Purelib: true`, no dependencies, needs
  Python 3.11 or later (`enum.StrEnum`); metadata names no licence, the wheel ships `LICENSE`: **MIT, Copyright (c)
  2024 粵語計算語言學基礎建設組 (CanCLID)** ("Cantonese Computational Linguistics Infrastructure Development
  Workgroup"); authors Chaak Ming Lau, Mingfei Lau, Ann Wai Huen To. Its patterns are regular expressions in its own
  code; it ships no data file.
- **The parked items of 4a** (`.../sdd/progress.md`, last lines), each with its fix and test in Task 1:
  - Parked: a time with a full-width colon and minutes starting with 0 (10：00, 3：05) reads digit by digit. Cause:
    `yue_numbers` rule 3's `(?<![\d.,:])(?:999|0\d+)(?![\d.,:%])` reads "00" before the clock rule, and its
    lookarounds lack `：`.
  - Parked: 7-11點 "7 to 11 o'clock" and 7-11號 "the 7th to the 11th" read as the shop "seven eleven".
  - Parked: rule 6's 大 (a character before which 嚇 "scare" stays) turns 提醒吓大家 "just reminding everyone" into
    嚇 where the verb 提醒 is outside the list. Narrowed to 大 not before 家 or 自. Base rate (ledger): the
    experiment's Qwen texts hold one such case against two of 嚇大 "scared into growing up".
  - Also for 4b, **included**: `amara.org` (a stock line) spans a sentence mark and drops its whole chunk (a chunk is
    up to 25 s of dialogue; local fix in a Cantonese-only path); `No.1` after a Han character (佢係No.1 "he's number
    one": `\bNo\.` fails after a Han character); `2：1` as a score (the score rule takes only `:`); 2.5日 read
    兩個半日 for 兩日半 "two and a half days" (and 1.5年 一個半年 for 一年半 "a year and a half"). Each is one
    pattern in a Cantonese-only module and appears in supplied written Cantonese, which E10 says is where the number
    rules matter ("Qwen writes numbers in characters").
  - Also for 4b, **left out**: `SENTENCE_END` does not split before a digit. It is the pattern every language's lines
    are cut at (`transcribe.sentence_cues`), so a fix moves Mandarin's and Japanese's lines; and in E1b's Qwen answers
    (`EXP/e1b-merge/transcripts/qwen-chunked/*.json`, 91,110 characters of text, each answer's text appearing about
    twice) there are 5 digits in all and none after a sentence mark. Full-width colons: 10, none between digits;
    "amara", "No.", "7-11": 0 each. So every number item has a base rate of about zero in transcripts.
  - The number rules' 221 measured forms must still give exactly the six known misses (testset ids 47, 107, 122, 145,
    180; heldout id 27), and every existing case of the Cantonese rules (`tests/test_han.py`) must not move.
- **Lessons this plan designs around.** Code and lists taken from an experiment are tested beyond the experiment's own
  cases, and the riskiest are named in each task (E8's `with_names` returned the tokens unchanged whenever a token was
  not found in the flat line). Rules tuned on invented phrases went wrong twice in 4a: where 4b adds a rule, its base
  rate from real text is given, or "none" is said.
- **Money.** No change to balances, ledger rows or card fields. The step's requests are reported as `readings` spend
  (`job.make_source`'s `readings_spend`, as Mandarin's are), and gloss re-asks as `gloss`. **The site's estimate does
  not change**: `jobQ` gives `aids: hasLlmAids(lang)`, false for `yue` as for `zh`, so neither language's step has an
  estimate term, and `fit` leaves their rows out of the readings rate (`has(q, 'readings')` is false). Settlement
  charges actual spend × (1 + margin), capped at the estimate's high (`economy.settle`), so the step is paid for at cost
  and never above the high. Expected size, extrapolated from E8's simulated step ($0.0034 for 300 lines asked once,
  `EXP/e8-segmentation/results.md` "Method"): about $0.00003 a line with two askings and the longer window prompt,
  about $0.045 for a 1,500-line film, which is about 5% of the $0.90 predicted for a 90-minute transcribed Cantonese
  job with one gloss (transcribe 48,600 + align 52,900 + gloss 9,900 + influence 792,000 µUSD) and about 2.6% with a
  supplied translation as well. The high is about 1.56 × the prediction by default (`e.high` 1.3 × 1.2). Task 6 pins
  that a `yue` job's estimate is unchanged to the µUSD; Task 7 measures the step's real spend per line and stops to
  report if it extrapolates above 5% of the prediction. Gloss re-asks: at most 3 more requests a batch, expected on
  about 1 batch in 56.
- **Text:** no new site message, no catalogue or `sources` file changes. Model prompts (not site text) gain one
  sentence and one item format for Cantonese only (Task 3). Errors are codes, not messages.
- **Mandarin unmoved.** For `zh` the WORDS prompt, the NAMES prompt and every request body stay byte-identical (so the
  caches still answer), and the step's decisions on Link Click S01E01 and S01E02 (both sources each) stay exactly as
  they are, proved by an offline replay of `vocab.film` before and after (Task 3).
- **Packages** go in four places: `pyproject.toml` with `uv.lock`, `learnsubs/serve.py` `PACKAGES`, the
  `pipeline_tests` loop in `deploy`, and `ATTRIBUTIONS.md`. `tests/test_pins.py` holds the image to the lock.
- **Tests.** Python, from the worktree root: `uv run python -m unittest discover -s tests -p '<file>'`; the whole
  offline suite is `./deploy --test` (about 2 minutes: say so). No site test changes, but Task 6 runs
  `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vitest run convex/economy.spec.ts`
  from `web/` to show the estimate is unchanged.
- **Paid testing:** Task 7 only, $1.00 in all for this plan, stop at $0.80 spent and report. Expected about $0.15.
  Nothing else here sends a paid request (Task 3's Mandarin replay and Task 5's threshold measurement are offline).
  Never print the key.
- Never push and never deploy (`./deploy --test` only). Commit on the working branch. Before anything over about 2
  minutes, say how long. Scratch goes in `work/chinese-varieties-4b/` inside this worktree (git-ignored); the
  coordinator copies it out. Every Chinese example in a report carries an English gloss.

### Two ages at once

4b changes only the pipeline (`learnsubs/`, `pyproject.toml`, `uv.lock`, `deploy`, `ATTRIBUTIONS.md`). No file the
site or Convex reads changes (`languages.json` is untouched). 4a is not on `main`; the ledger's ruling is that the
branch "goes out whole", so 4a and 4b ship in one push, and the pairings below are those of that push.

- Convex or the Worker on either build, pipeline new: no difference to the site. A Cantonese source layer has the
  same shape (format 5); only where its words are cut differs. `vocabulary.json` stays in the job's directory.
- Engine strings are records only (Convex stores `engine`, nothing reads it). `align-chunks` and `align-subtitles`
  become `words-4`: every language's supplied-subtitle source records `words-4` from this push although only
  Cantonese changed (the precedent of `words-2` and `words-3`); `align-transcript` (Mandarin's transcripts) keeps
  `words-3`. `gloss` gains `variety-1` for every target, as `script-1` did.
- A Cantonese source layer made by 4a's code (none in production: only the debugger runs in
  `/Users/jmz/git/learnsubs/work/chinese-varieties-4a/` and test fixtures) is reopened by 4b's code through
  `addition.rebuild_source`, which uses the stored words, their `runs` and `lang.clean`, never `tokenize`: its lines
  and words come back exactly as stored (Task 6 pins this on a fixture cut from 4a's own Last Dance layer, with
  `yue.tokenize` and `yue.knowing` made to raise). A translation added to it later refers to those stored words. A
  new job of the same film is split by the film's own words.
- A Cantonese translation already made keeps its words (nothing re-splits a stored translation). A new gloss into
  `yue` is checked; an old one is not rewritten.
- Caches. A gloss answer cached by earlier code that fails the variety check is asked again by a paid run and counted
  as unsent by an offline one (Offline raised), as the script check does (Task 2). The 4a debugger runs have no
  `vocab` answers for Cantonese, so their offline replays now stop at the step, counted: Task 7 pays for them.
  Mandarin's vocab and gloss caches still answer: the requests are byte-identical.
- The Modal image gains `cantonesedetect`; the pipeline imports it only inside `langs.wrong_variety` (lazily), so
  `modal deploy`, which loads `serve.py` without the pipeline's packages, is unaffected.

## Review Focus

1. **Mandarin is unmoved.** Every change in `vocab.py` is inert where a guess is a plain string and `hyphens` is false:
   the prompts and request bodies are byte-identical and the Link Click decisions identical. Task 3 pins it by unit
   tests and by the offline replay of all four Link Click inputs before and after.
2. **Names and re-cuts change where words are cut.** A name is a word wherever it stands, except where it would cut
   inside a PyCantonese token that is a lexicon word (家明 "Ka-ming" inside 大家明白 "everyone understands"); a
   re-cut is taken only when both askings give the identical cut, never crosses a stretch's edge or a name, and parts
   must spell the window; two windows that overlap: the first wins. The surname join only before a 2-character name
   or kept guess. Tasks 3 and 5 pin each with a named case.
3. **The time of a word cut out of a timed word.** In a Cantonese transcript the aligner timed PyCantonese's plain
   words before the film's words were known. A word cut from one (嚟 out of 機嚟) must take its share of that word's
   time, not the whole of it (`inherit_timestamps` shares a split token's whole interval), and a word equal to a
   timed word must keep its times exactly. Task 6 pins both, and that other languages' transcripts are untouched.
4. **The Hong Kong spellings match too much or too little.** Spellings are shared by many characters (Wong, Man, Ka,
   Wai); a false match makes a name of ordinary characters, which then becomes a word wherever it stands. The table's
   unsure entries, a sample of 30 read by the reviewer, the hyphen rule only for Cantonese, and the real names of the
   two films. Task 4 pins them.
5. **The variety check's failure path.** The kept answer is the last that passed the script check, cached under the
   batch's last request so an offline replay returns it with nothing counted; an answer cached by older code that
   fails is asked again; printed and raised messages carry no subtitle text; no other language is checked. Task 2 pins
   each.
6. **Money.** The step's spend is reported as `readings`, the gloss re-asks as `gloss`; no estimate changes for any
   language; the real spend is measured against the margin. Task 6 pins the kinds and the estimate; Task 7 measures.

---

### Task 1: The carry-overs of 4a

**Files:**
- Modify: `learnsubs/langs/yue_numbers.py` (rules 2, 3, 5, 11; its docstring's list of changes), `learnsubs/langs/han.py`
  (`CANTONESE` rule 6, its comment and the module docstring), `learnsubs/transcribe.py` (`_without_stock_lines`)
- Test: `tests/test_yue.py` (`NumbersTest`), `tests/test_han.py` (`CantoneseRulesTest`), `tests/test_transcribe.py`
  (`HeardTranscriptTest`)

**Interfaces:**
- Produces: `yue_numbers.spoken(text: str) -> str` and `yue_numbers.spans(text: str) -> list[tuple[int, int, str]]`,
  as now, with the five fixes below. Consumed by `yue.tokenize` (readings and the aligner's letters) and Task 5.
- Produces: `han.CANTONESE` rule 6 with the lookahead
  `(?![親到死倒人壞我你佢自一唬窒怕咗走醒]|大(?![家自]))`, the rest of the rule as now. Consumed by `yue.heard`.
- Produces: `transcribe._without_stock_lines(lang, text: str, a: float, b: float) -> str`: every match of
  `lang.hallucinations` is found in the whole chunk's text first, and every sentence a match overlaps is dropped (the
  sentences from the one holding its start to the one holding its end), each noted as now; what no match touches is
  kept as written. Consumed by `transcribe_section` (aligner-timed languages only, as now).

- [ ] **Step 1: Write the failing tests**, each a named case with its English gloss:

```python
class CarriedOverTest(unittest.TestCase):  # in tests/test_yue.py
    def test_a_full_width_colon_time_whose_minutes_start_with_0(self):
        from learnsubs.langs.yue_numbers import spoken
        self.assertEqual(spoken("10：00"), spoken("10:00"))           # "ten o'clock": 十點
        self.assertEqual(spoken("10：00"), "十點")
        self.assertEqual(spoken("3：05"), spoken("3:05"))             # "five past three": as testset id 67 reads 3:05

    def test_7_11_before_a_time_or_a_date_is_two_numbers(self):
        from learnsubs.langs.yue_numbers import spoken
        for form in ("7-11點", "7-11號", "7-11日", "7-11月", "7-11時", "7-11歲"):  # "7 to 11 o'clock", "the 7th to the 11th"...
            with self.subTest(form):
                self.assertNotIn("seven eleven", spoken(form))
                self.assertEqual(spoken(form), BEFORE_THE_WAVE[form])
        self.assertEqual(spoken("去7-11買嘢"), "去seven eleven買嘢")  # "go to 7-Eleven to buy things": still the shop

    def test_no_1_after_a_han_character(self):
        from learnsubs.langs.yue_numbers import spoken
        self.assertEqual(spoken("佢係No.1"), "佢係number one")       # "he's number one"

    def test_a_score_with_a_full_width_colon(self):
        from learnsubs.langs.yue_numbers import spoken
        self.assertEqual(spoken("贏咗2：1"), "贏咗二比一")             # "won 2-1", as 贏咗3:2 (testset id 164) reads

    def test_a_half_day_or_year_is_said_after_its_noun(self):
        from learnsubs.langs.yue_numbers import spoken
        self.assertEqual(spoken("2.5日"), "兩日半")                   # "two and a half days", not 兩個半日
        self.assertEqual(spoken("1.5年"), "一年半")                   # "a year and a half"
        self.assertEqual(spoken("2.5個鐘"), "兩個半鐘")               # "two and a half hours": as before
        self.assertEqual(spoken("1.5小時"), "一個半小時")             # "an hour and a half": testset id 91, as before
```

  `BEFORE_THE_WAVE`: each form's `spoken` from the module as it was before 4a's final wave,
  `/Users/jmz/git/learnsubs/work/chinese-varieties-4a/final/yue_numbers_before.py` (run it on the six forms in
  scratch and paste the strings, each with its gloss; the ruling was "before the wave the numbers were at least
  right": if one is not, say so before pasting it). `tests/test_han.py`, through `to_hant(<simplified>,
  cantonese=True)`: 提醒吓大家 → 提醒吓大家 ("just reminding everyone"); 我唔系吓大嘅 → 我唔係嚇大嘅 ("I don't scare
  easily": unchanged); 吓走 → 嚇走 ("scare away": unchanged). `tests/test_transcribe.py`:
  `_without_stock_lines(yue, "你好。字幕由Amara.org社區提供。走啦。", 0, 10)` ("Hello. Subtitles by the Amara.org
  community. Let's go.") is `"你好。走啦。"` with one `transcribe.dropped` note whose text is
  `字幕由Amara.org社區提供。`; the existing 你好。多謝大家收看！走啦。 case is unchanged.
- [ ] **Step 2: Run them and see them fail** (`-p 'test_yue.py'`, `-p 'test_han.py'`, `-p 'test_transcribe.py'`).
- [ ] **Step 3: Implement.** In `yue_numbers.spoken`: rule 3's second pattern gains `：` in both lookarounds; the 7-11
  rule's lookahead becomes `(?![A-Za-z\d點號日月時歲])`; the No. rule becomes `(?<![A-Za-z\d])No\.\s?(\d+)`; the score
  rule takes `[:：]` in its pattern and lookarounds; rule 11 reads `N.5` before 日 or 年 as `N日半` / `N年半` (the
  other time nouns as now). Riskiest: the 7-11 lookahead must not stop 7-11 before other Han characters (去7-11買嘢);
  rule 3's lookaround must not stop 0 phone numbers (`0\d+` alone). In `han.py`: rule 6 as Interfaces gives. In
  `transcribe.py`: as Interfaces gives; a match that lies inside one sentence behaves exactly as before.
- [ ] **Step 4: Run** `-p 'test_yue.py'` (including `test_the_221_forms_give_their_spoken_form_but_the_six_known`),
  `-p 'test_han.py'`, `-p 'test_transcribe.py'`, `-p 'test_align_ctc.py'`. Expected: PASS; the 221 forms give exactly
  the six known misses; every existing rule case passes unchanged.
- [ ] **Step 5: Commit**: "Cantonese 10：00, 7-11點, No.1 after a character, 2：1 and 2.5日 are read as said, 吓 before
  大家 stays 'a bit', and a stock line that spans a full stop drops only its own sentences".

---

### Task 2: A gloss asked for in Cantonese is checked to be Cantonese

**Files:**
- Modify: `pyproject.toml`, `uv.lock`, `learnsubs/serve.py` (`PACKAGES`, `ENGINES["gloss"]` and its comment),
  `deploy` (the `pipeline_tests` loop), `ATTRIBUTIONS.md`, `learnsubs/langs/__init__.py` (`wrong_variety`),
  `learnsubs/gloss.py` (`gloss_batch`, the module docstring)
- Test: `tests/test_gloss_script.py`, `tests/test_pins.py` (unchanged: it reads `PACKAGES`)

**Interfaces:**
- Produces: `import cantonesedetect` (1.1.2) in the project environment, the Modal image and `./deploy --test`.
- Produces: `langs.wrong_variety(code: str, lines: list[str]) -> str | None`: for `code == "yue"`, None when
  `CantoneseDetector().judge("，".join(lines))` is `"cantonese"`, else
  `f"cantonesedetect labels the lines {label}, not cantonese"`; None for every other code. Counts and labels only,
  never text. The detector is imported inside the function and made once (`functools.cache`).
- Produces: `gloss.gloss_batch` (signature unchanged): an answer that passes the script check is checked with
  `wrong_variety(tr.code, lines)`; one that fails is printed (`"  gloss: asked again, " + why`), remembered as the
  batch's kept answer, and asked again with the next seed, as a wrong-script answer is. When the `ANSWERS` tries run
  out and a kept answer exists, it is written to the cache under **the batch's last request** (seed `ANSWERS - 1`),
  noted `trace.note("gloss.variety", t0=cues[0].start, t1=cues[-1].end, lines=len(cues), label=<the last label>,
  tries=ANSWERS)`, printed (`"  gloss: kept, " + why + f", {ANSWERS} times"`), and returned. With no kept answer, the
  existing paths (a wrong script fails the gloss; a miscount splits the batch) are unchanged. Offline: a kept answer
  is returned only when it is found under the last request; one found under an earlier request (cached by older code)
  is a request the paying run would have sent again: `sending("gloss")` counts it. Consumed by `gloss_srt`, Task 7.
- Produces: `ENGINES["gloss"] == "prompt-2 turns-1 script-2 variety-1"` (comment: a Cantonese batch
  `cantonesedetect` doesn't label Cantonese is asked again, and the last such answer is kept).

- [ ] **Step 1: Write the failing tests** in `tests/test_gloss_script.py`, with real lines of The Last Dance excerpt
  (550–850 s): its own written-Chinese subtitles (`.../4a/runs/ld1/job.4/transcript/tr.srt`) and Qwen's Cantonese for
  the same speech (`.../src.srt`), each with its gloss:

```python
# The Last Dance, 550-850 s: the film's written-Chinese subtitles, and what the speakers said, as Qwen wrote it
# ("to earn others' respect", "you must first respect yourself!", "why the outburst?", "the brat won't shape up, don't
# ask", "how was that kid yesterday?", "I don't think he'll last long", "don't ever use the word 'partner'", "you're my
# only partner in this life")
WRITTEN = ["想要得到別人尊重", "就必須先尊重自己！", "為什麼大發雷霆了？", "臭小子不長進，別提了", "昨天那小子怎樣？",
           "我覺得他幹不了多久", "千萬別用「搭檔」這個詞", "我這輩子只有你一個搭檔"]
# ("we want people's respect,", "first you have to respect yourself,", "the brat's no good,", "how's that young guy
# today?", "don't ever use the word 'partner'!", "you're my only partner in this life", "so could you help bring him
# along?", "I'd say he won't last long")
SPOKEN = ["我哋要人尊重啊，", "首先都要尊重自己先得㗎，", "衰仔唔生事，", "今日嗰靚仔點啊？", "千祈唔好嚟拍檔呢個字啊！",
          "我今生今世淨係得你係拍檔嘅啫～", "咁你幫手逗下人得唔得啊？", "我話覺得佢唔住得耐嘅。"]

class VarietyTest(unittest.TestCase):
    def test_written_chinese_is_not_cantonese(self):
        self.assertEqual(langs.wrong_variety("yue", WRITTEN), "cantonesedetect labels the lines swc, not cantonese")
        self.assertIsNone(langs.wrong_variety("yue", SPOKEN))
        self.assertIsNone(langs.wrong_variety("zh", WRITTEN))   # no other language is checked
        self.assertIsNone(langs.wrong_variety("en", ["Hello."]))
```

  (Run the detector on both lists before trusting the expected labels; if one differs, find out why before changing
  the test.) In `GlossScriptTest` (its `batch` helper; cues `len(SPOKEN)`):
  - `test_a_cantonese_gloss_in_written_chinese_is_asked_for_again`: answers `WRITTEN`, then `SPOKEN` → returns
    `SPOKEN`; 2 calls, 2 costs, 1 cached (the second); printed `["  gloss: asked again, cantonesedetect labels the lines
    swc, not cantonese"]`.
  - `test_the_last_answer_that_passed_the_script_check_is_kept`: answers `WRITTEN` ×4 → returns `WRITTEN` (no
    RuntimeError); 4 calls; exactly one cached, under the fourth request's key (`seed` 3); the trace (open a
    `trace.recording`) has one `gloss.variety` note with `label` `swc` and `tries` 4; nothing printed or noted holds a
    character of the lines.
  - `test_an_answer_in_the_wrong_script_after_one_kept_does_not_fail_the_gloss`: answers `WRITTEN`, `WRITTEN`, and two
    in simplified characters (`SIMPLIFIED`) → returns the second `WRITTEN`; one cached, under seed 3's key.
  - `test_offline_the_kept_answer_is_found_and_nothing_is_counted`: replay the previous cache with
    `credentials.offline()` → the same lines, `unsent == {}`, nothing sent.
  - `test_offline_an_older_cached_answer_that_isnt_cantonese_is_a_request_not_sent`: `WRITTEN` cached under the
    first request (as 4a's code cached it) → `credentials.Offline`, `unsent == {"gloss": 1}`.
  - `test_other_languages_are_not_checked`: a `zh` gloss answered `WRITTEN` once returns it after one call.
- [ ] **Step 2: Run them and see them fail** (`-p 'test_gloss_script.py'`): `AttributeError: ... wrong_variety`.
- [ ] **Step 3: Add the package.** `pyproject.toml`: `"cantonesedetect==1.1.2"` with a one-line comment (the check
  that a gloss asked for in Cantonese is Cantonese). `uv lock`, `uv sync`. `serve.py` `PACKAGES`:
  `"cantonesedetect==1.1.2"`. `deploy`'s loop: add `cantonesedetect` (check the name with
  `uv export --frozen --format requirements-txt --no-hashes | grep -i cantonesedetect`). `ATTRIBUTIONS.md`, in its
  existing form (What, Source, Licence): cantonesedetect (the check that a gloss asked for in Cantonese is Cantonese;
  <https://pypi.org/project/cantonesedetect/1.1.2/>, by Chaak Ming Lau, Mingfei Lau and Ann Wai Huen To; MIT,
  Copyright (c) 2024 粵語計算語言學基礎建設組 (CanCLID), the "Cantonese Computational Linguistics Infrastructure
  Development Workgroup", as its wheel's `LICENSE` says; its package metadata names no licence). The wheel's `METADATA`
  names no repository of its own (only its predecessor, github.com/CanCLID/canto-filter, and a licence badge pointing
  at an unrelated project): cite PyPI, not a guessed repository URL.
- [ ] **Step 4: Implement** `wrong_variety` and `gloss_batch` as Interfaces give. The module docstring of `gloss.py`
  gains two sentences: the check, its figures (1 false alarm in 56 good batches; every batch with 6 or more
  written-Chinese lines in 30 caught) and why the last answer is kept (the check errs on short lines, and a gloss
  should not fail on it).
- [ ] **Step 5: Run** `-p 'test_gloss_script.py'`, `-p 'test_pins.py'`, `-p 'test_wordgloss.py'`, then
  `./deploy --test` (about 2 minutes: say so). Expected: PASS, `OK`.
- [ ] **Step 6: Commit** (`pyproject.toml uv.lock learnsubs/serve.py deploy ATTRIBUTIONS.md learnsubs/langs/__init__.py
  learnsubs/gloss.py tests/test_gloss_script.py`): "A gloss asked for in Cantonese is asked again when cantonesedetect
  doesn't find it Cantonese, and the last answer is kept".

---

### Task 3: The vocabulary step takes a guess with its neighbours, and a hyphenated name

**Files:**
- Modify: `learnsubs/vocab.py` (`spellings`, `_said`, `judged`, `film`, a WORDS variant, the module docstring),
  `learnsubs/langs/__init__.py` (`Lang.hyphens`, `get`, the `Lang` comment on the film-vocabulary rules),
  `learnsubs/debug/query.py` (`_vocabulary`: a re-cut's reason and the neighbours)
- Test: `tests/test_vocab.py`, `tests/test_debug_query.py`
- Scratch (not committed): `work/chinese-varieties-4b/mandarin/replay.py` and its outputs

**Interfaces:**
- Produces: `vocab.spellings(tr, hyphens: bool = False) -> list[dict[str, str]]`: as now, and with `hyphens` a
  capitalised word joined by hyphens to further letter runs ("Tai-man", "Au-Yeung", "Chi-Bun") is one word, its key the
  letters in lower case without hyphens ("taiman"), written as the translation writes it; the lower-case test reads
  the joined key. Consumed by `film` (`hyphens=lang.hyphens`), Task 4.
- Produces: `Lang.hyphens: bool = False` (a name its Latin translation spells may join its syllables with hyphens, as
  Hong Kong writes Tai-man), from the module's `HYPHENS` in `langs.get`. Consumed by `film`; set by Task 4.
- Produces: guesses with neighbours. `Lang.guessed` may return `(before, word, after)` tuples, `before` and `after`
  the words the tokenizer put either side of `word` in its stretch, `""` at an edge. `film` keys each guess by what
  `guessed` returned; its record entry gains `"before"` and `"after"` for a tuple; `words` passed to `lang.knowing` is
  keyed the same way. A plain-string guess (Mandarin's) is exactly as now.
- Produces: `vocab.AROUND` (the WORDS prompt's added paragraph) and the item format for a tuple guess,
  `f"{i}: {word}   between: {before or '-'} and {after or '-'}   in: {line}"`. A batch of plain strings gets today's
  prompt unchanged. The paragraph, exactly: `"Each string is shown with the words the program put just before and after
  it in its line (- where there is none). Where the program cut those wrongly too, give as the parts the words of all
  three together, in order: 司 機嚟 㗎 is 司機 嚟 㗎."` (司機 "driver", 嚟 and 㗎 particles), placed after WORDS' first
  paragraph.
- Produces: `vocab._said(word: str, verdict, around: str | None = None) -> list[str] | None`: as now; with `around`
  (before + word + after, longer than `word`), parts that spell `around`, or are as long as it, are its cut.
- Produces: `vocab.judged(lang, word: str, verdicts: list, names, around: str | None = None) -> dict`: as now, and a
  cut of `around` from an asking counts only when every asking answered with the same cut of `around`: then `parts`
  is that cut, `by` `"model"`, and that asking's `said` is `"around"`. A cut of `around` the other asking does not
  give counts as no verdict on the word (`None`), and the rest goes as now. Consumed by `film`, Task 5's `knowing`
  (a `parts` that spells `around` re-cuts the three words).

- [ ] **Step 1: Record the baseline of Mandarin, before any edit.** Write `work/chinese-varieties-4b/mandarin/replay.py`:
  for each of `linkclick-s01e01-zh` and `linkclick-s01e02-zh` and each variant (`subtitles`, `transcript`), copy into a
  fresh scratch directory `/Users/jmz/git/learnsubs/work/debug/<film>/job.6/<variant>/src.srt`, its
  `kept/tr.before-sync.srt` as `tr.srt` (the file as it was when the step read it), and `transcript.json` where it
  exists; copy `/Users/jmz/git/learnsubs/work/debug/<film>/paid/vocab/` into scratch and point `vocab.CACHE` at the copy
  (never write into the base checkout); run `vocab.film(langs.get("zh"), d, transcribed=<variant == "transcript">,
  tr_language="en")` inside `credentials.offline()`; save `vocabulary.json` and, for every line of `src.srt`, its words
  by the returned `tokenize` (`[(w.surface, w.core, w.above, w.roman)]`) to `baseline/<film>-<variant>.json`. Run it
  before this task's first edit. If an input raises `Offline` (a request the cache lacks), say which and use the copies in
  `/Users/jmz/git/learnsubs/work/pipeline-rounds/2026-11-16/words/pay/` with their own cache, and report it.
- [ ] **Step 2: Write the failing tests** in `tests/test_vocab.py`:
  - `SpellingsTest.test_a_hyphenated_name_is_one_word_where_the_language_says_so`: `spellings([Cue(0, 1000, "Just call
    me Chi-bun, Mr Kwok.")], hyphens=True)` has `"chibun": "Chi-bun"` and `"kwok": "Kwok"`; `"Au-Yeung"` gives
    `"auyeung"`; `"Kwok Chi-bun"` gives `"kwokchibun": "Kwok Chi-bun"`; with `hyphens=False` the same lines give what they
    give today (`"chi": "Chi"`).
  - `JudgedTest.test_a_recut_is_taken_when_both_askings_give_it`: with `around="司機嚟㗎"`, word `機嚟`, verdicts
    `[(False, ["司機", "嚟", "㗎"]), (False, ["司機", "嚟", "㗎"])]` → `parts == ["司機", "嚟", "㗎"]`, `by == "model"`,
    `said == ["around", "around"]`; one asking re-cutting and the other saying `(False, ["機", "嚟"])` → the re-cut is
    no verdict, and the word goes as a word with one verdict does today (the free rule decides); two different
    re-cuts → both no verdict.
  - `FilmTest.test_a_guess_with_its_neighbours_is_asked_about_with_them`: a stand-in Lang (`replace(ZH, ...)` with
    `guessed` giving `[("司", "機嚟", "㗎")]` for the line 佢係咪的士司機嚟㗎 "is he a taxi driver?" and `knowing`
    recording the `words` it is given); the stand-in `post` reads the new item format. The WORDS prompt holds
    `AROUND` and `"0: 機嚟   between: 司 and 㗎   in: 佢係咪的士司機嚟㗎"`; `words` reaches `knowing` keyed
    `("司", "機嚟", "㗎")`; the record's entry has `"before": "司"`, `"after": "㗎"`.
  - `FilmTest.test_mandarin_s_prompts_are_unchanged`: the requests `test_what_the_model_is_asked` sends contain no
    `between:` and no `AROUND`, and their bodies' SHA-256 (as `_ask` keys the cache) equal the values the same test
    gives before this task's first edit (print them there first and paste them, with a comment saying so).
  `tests/test_debug_query.py`: a `vocab.words` note whose word was re-cut shows reason `re-cut` and its neighbours.
- [ ] **Step 3: Run them and see them fail.**
- [ ] **Step 4: Implement** as Interfaces give. `film`'s printed line counts re-cuts with splits. The module docstring
  gains one paragraph: a language may show each guess with its neighbours, and a re-cut needs both askings (why: E8's
  remaining errors were confident cuts beside a guess, 司|機嚟; the model's single answers vary, as Mandarin's do).
- [ ] **Step 5: Run** `-p 'test_vocab.py'`, `-p 'test_zh.py'`, `-p 'test_debug_query.py'`, then the replay again on
  fresh copies and compare: every `vocabulary.json` and every line's words identical to the baseline (a byte
  comparison of the saved JSON). Expected: PASS, and "4 of 4 identical".
- [ ] **Step 6: Commit** (`learnsubs/vocab.py learnsubs/langs/__init__.py learnsubs/debug/query.py tests/test_vocab.py
  tests/test_debug_query.py`): "The vocabulary step may show a guessed word between its neighbours and take a re-cut
  of the three when both askings give it, and read a hyphenated name as one; Mandarin's requests and decisions are
  unchanged".

---

### Task 4: Hong Kong name spellings, and names matched by them

**Files:**
- Create: `learnsubs/langs/yue_names.py`
- Modify: `learnsubs/langs/yue.py` (`spelt`, `HYPHENS`, the docstring), `tests/test_translation_languages.py`
  (`yue_names` joins the helper modules of
  `test_a_language_has_a_module_only_where_its_words_are_not_split_by_spaces`)
- Test: `tests/test_yue.py` (`NamesTest`)

**Interfaces:**
- Consumes: `vocab.spellings(tr, hyphens=True)`, `Lang.hyphens` (Task 3).
- Produces, in `learnsubs/langs/yue_names.py`: `SURNAMES: dict[str, tuple[str, ...]]` (about 150; a character, or a
  two-character surname such as 歐陽 or 司徒, to its spellings as Hong Kong writes them: `"陳": ("Chan",)`,
  `"周": ("Chow", "Chau")`, `"歐陽": ("Au-Yeung",)`); `GIVEN: dict[str, tuple[str, ...]]` (about 150 characters
  common in given names, each to its Hong Kong spellings where they differ from its Jyutping: `"志": ("Chi",)`, and
  `"阿": ("Ah",)`, the prefix of a familiar name); `spellings(chars: str) -> frozenset[str]`: the forms a-z that may
  spell `chars` (a character, or a surname of two): its table spellings and, for one character, each of ToJyutping's
  candidate readings without its tone digit, lower case, hyphens and spaces removed. Consumed by `yue.spelt` and
  Task 5 (`SURNAMES` for the surname join).
- Produces: `yue.spelt(texts: list[str], keys) -> list[tuple[int, int, int, str]]`: as `zh.spelt` (each run of 2 to 4
  Han characters of a line's analysis copy that a key spells, `(line, start, end, key)`, places the line's own),
  with each character's forms from `yue_names.spellings` and a two-character surname matched as one unit. Consumed by
  `vocab.translation_names` (once Task 5 gives `yue` its `knowing`).
- Produces: `yue.HYPHENS = True`, so `langs.get("yue").hyphens` is True.

- [ ] **Step 1: Write the failing tests** in `tests/test_yue.py`, on real names. The Han names are from the films'
  files (Global Constraints); the Latin forms are Hong Kong spellings by this table's conventions, constructed:

```python
class NamesTest(unittest.TestCase):
    def test_the_table(self):
        from learnsubs.langs import yue_names
        self.assertGreaterEqual(len(yue_names.SURNAMES), 140)
        self.assertGreaterEqual(len(yue_names.GIVEN), 140)
        for chars, spelt in {**yue_names.SURNAMES, **yue_names.GIVEN}.items():
            self.assertRegex(chars, r"^[一-鿿]{1,2}$")
            for s in spelt:
                self.assertRegex(s, r"^[A-Z][a-z]*(-[A-Za-z][a-z]*)?$")
        for chars, s in (("陳", "Chan"), ("黃", "Wong"), ("王", "Wong"), ("吳", "Ng"), ("伍", "Ng"), ("張", "Cheung"),
                         ("鄭", "Cheng"), ("楊", "Yeung"), ("周", "Chow"), ("周", "Chau"), ("曾", "Tsang"), ("莫", "Mok"),
                         ("葉", "Yip"), ("謝", "Tse"), ("徐", "Tsui"), ("蔡", "Choi"), ("蔡", "Tsoi"), ("許", "Hui"),
                         ("歐陽", "Au-Yeung"), ("郭", "Kwok"), ("魏", "Ngai"), ("朱", "Chu"), ("杜", "To")):
            self.assertIn(s, yue_names.SURNAMES[chars], chars)
        for chars, s in (("志", "Chi"), ("偉", "Wai"), ("國", "Kwok"), ("家", "Ka"), ("嘉", "Ka"), ("俊", "Chun"),
                         ("文", "Man"), ("明", "Ming"), ("華", "Wah"), ("強", "Keung"), ("輝", "Fai"), ("傑", "Kit"),
                         ("欣", "Yan"), ("詩", "Sze"), ("慧", "Wai"), ("斌", "Bun"), ("阿", "Ah"), ("道", "To"),
                         ("生", "Sang"), ("玥", "Yuet"), ("燕", "Yin")):
            self.assertIn(s, yue_names.GIVEN[chars], chars)

    def test_names_of_the_last_dance_are_matched_by_their_hong_kong_spellings(self):
        # From The Last Dance's subtitles and Qwen's transcript of its 550-850 s: 叫我志斌得啦 "just call me Chi-bun",
        # 郭志斌話 "Kwok Chi-bun says", 郭文玥嗎 "Kwok Man-yuet?", 阿明哥叫我嚟 "Brother Ah Ming sent me", 我叫杜生 "I'm
        # Mr To" (Qwen's hearing of 道生)
        self.assertEqual(yue.spelt(["叫我志斌得啦"], {"chibun"}), [(0, 2, 4, "chibun")])
        self.assertEqual(yue.spelt(["郭志斌話"], {"kwokchibun"}), [(0, 0, 3, "kwokchibun")])
        self.assertEqual(yue.spelt(["郭文玥嗎"], {"kwokmanyuet"}), [(0, 0, 3, "kwokmanyuet")])
        self.assertEqual(yue.spelt(["阿明哥叫我嚟"], {"ahming"}), [(0, 0, 2, "ahming")])
        self.assertIn((0, 2, 4, "tosang"), yue.spelt(["我叫杜生"], {"tosang"}))
        self.assertEqual(yue.spelt(["叫我志斌得啦"], {"ziban"}), [(0, 2, 4, "ziban")])  # Jyutping zi3 ban1 without tones

    def test_a_one_syllable_name_is_not_matched(self):
        # Another World, 760-1060 s: "General Mok is innocent" over 莫將軍係無辜㗎, "Uncle Yin" over 燕叔叔
        self.assertEqual(yue.spelt(["莫將軍係無辜㗎，", "燕叔叔"], {"mok", "yin"}), [])

    def test_a_translation_s_hyphenated_name_is_found_in_the_lines(self):
        # Qwen's line at 207 s of the excerpt, and an English line written for this test (the film has none)
        src = [Cue(207_000, 209_000, "啊，叫我志斌得啦。")]
        tr = [Cue(207_100, 209_000, "Ah, just call me Chi-bun.")]
        found = vocab.translation_names(langs.get("yue"), src, tr)
        self.assertEqual({n: v["spelt"] for n, v in found["names"].items()}, {"志斌": "Chi-bun"})
```

  (Take the line's real time from `ld1/job.4/transcript/src.srt` and correct 207 s if it differs. Check each Han
  name against the file it is from before trusting the test.)
- [ ] **Step 2: Run them and see them fail** (`ModuleNotFoundError: yue_names`).
- [ ] **Step 3: Write the table.** `SURNAMES` about 150 entries and `GIVEN` about 150, from Hong Kong Government
  romanisation as Claude knows it, the commonest first; every spelling Hong Kong uses for a character (周 Chow and
  Chau); `# unsure` on each entry the writer is not sure of, and a header comment saying where the table comes from
  (Claude's knowledge, no outside dataset, so nothing to attribute), how it is used, and that a reviewer checked a
  sample. No entry is copied from memory of a list one cannot name.
- [ ] **Step 4: Implement** `yue_names.spellings`, `yue.spelt`, `yue.HYPHENS`. Riskiest: a character whose
  ToJyutping candidates include a rare reading that spells a common English word ("man", "on"); keys come only from
  capitalised words the translation never writes in lower case, which `spellings` already ensures.
- [ ] **Step 5: Run** `-p 'test_yue.py'`, `-p 'test_translation_languages.py'`, `-p 'test_vocab.py'`. Expected: PASS.
- [ ] **Step 6: Commit**: "Names a Latin translation spells are found in Cantonese lines by Jyutping and Hong Kong
  spellings (Chan, Wong, Chi-bun)". Note for the reviewer: read 30 entries at random and every `# unsure` one.

---

### Task 5: Cantonese's film-vocabulary rules

**Files:**
- Modify: `learnsubs/langs/yue.py` (`_lexicon`, `_proper`, `nameable`, `guessed`, `unglued`, `GLUED`, `knowing`,
  `_pieces` and `_words` taking a cut, `in_script`, the module docstring)
- Test: `tests/test_yue.py` (`FilmWordsTest`), `tests/test_vocab.py` (`FilmTest`: a Cantonese film)
- Scratch (not committed): `work/chinese-varieties-4b/glued/measure.py` and its output

**Interfaces:**
- Consumes: `yue_names.SURNAMES` (Task 4), the window and hyphen interfaces (Task 3).
- Produces: `yue._lexicon() -> frozenset[str]` (cached): `CHARS_TO_JYUTPING`'s keys and HKCanCor's words, equal to
  E8's `pyc_lexicon.txt`; `yue._proper() -> frozenset[str]`: HKCanCor words tagged `nr`, `ns`, `nt`, `nz`, `xnr`,
  `xnt`, `xnz`.
- Produces: `yue.nameable(word: str) -> bool`: 2 to 4 Han characters (on the analysis copy), and no HKCanCor word
  unless a proper noun there (change 2: 李嘉誠 "Li Ka-shing", a rime key, is nameable; 大家 "everyone" is not; 香港
  "Hong Kong", tagged `ns`, is).
- Produces: `yue.guessed(text: str, names=()) -> list[tuple[str, str, str]]`: each word of 2 or more Han characters
  that is no lexicon word and no name, once the names are words, as `(before, word, after)`: the words beside it in its
  Han stretch, `""` at an edge or where the neighbour is a name.
- Produces: `yue.unglued(word: str, names=(), sure: bool = False) -> tuple[list[str], int]`: the free rule. `edge` is
  HKCanCor's count, as a one-character word, of the commoner of the word's first and last characters; over `GLUED`
  (or `sure`), the word is cut by forward maximum matching over the lexicon and the names (words up to 4 characters,
  single characters where nothing matches); otherwise it stays whole.
- Produces: `yue.GLUED: int`, chosen in Step 1 from E8's film set and stated in a comment with its counts, as
  `zh.GLUED`'s comment states its own.
- Produces: `yue.knowing(names: dict, words: dict | None = None) -> Callable[[str], list[Word]]`: `tokenize` for the
  film, readings and the aligner's letters as `tokenize` gives them (`_words` with a film's cut). On each Han stretch,
  in order: PyCantonese's words; each name is a word wherever it stands (longest first; a place is skipped where the
  name would cut inside a word PyCantonese gave that is a lexicon word of 2 or more characters); each guess in
  `words` (keyed `(before, word, after)`) by its parts: a cut of the three re-cuts them, else the word is cut or kept
  (left to right; a guess whose word or neighbour an earlier re-cut took is left); a guess not in `words` goes by
  `unglued`; then a surname of `SURNAMES` standing alone right before a 2-character name, or a 2-character guess its
  verdict kept whole, joins it (change 3), never making a word over 4 characters. Numbers and Latin words as
  `tokenize` cuts them.
- Produces: `yue.in_script(script)`: for both scripts also the five rules, each reading the analysis copy (`"Hans"`
  through the same-length traditional copy, words keeping the characters as written).
- From this task `langs.get("yue")` has `knowing`, so `vocab.film` runs for Cantonese in a job (Task 6 settles its
  timing and its engine string: **do not ship between this task and Task 6**).

- [ ] **Step 1: Measure `GLUED`, free.** `work/chinese-varieties-4b/glued/measure.py`: on E8's 199 settled film-like
  lines (`EXP/e8-segmentation/out/set_film.jsonl`, reference `judge/film_ref.txt` with `judge.py`'s reading of it),
  each place `guessed` finds (no names): label it a word (no firm boundary inside the reference, firm boundaries at its
  ends), a glue (a firm boundary inside), or either; for each threshold, how many glues `unglued` splits and words it
  keeps. Choose `GLUED` where both are best (say how the trade-off was made); report the same counts on the UD
  sample's guessed places against UD's own words. Write the counts in `GLUED`'s comment and say this is tuned on the
  set it is reported on, written lines, not transcripts.
- [ ] **Step 2: Write the failing tests** in `tests/test_yue.py` (every cut below was printed by PyCantonese 5.0.0 on
  2026-11-24; if one differs once the code runs, find out which side is wrong before changing the test):

```python
class FilmWordsTest(unittest.TestCase):
    cut = staticmethod(lambda tokenize, text: "|".join(w.core for w in tokenize(text)))

    def test_lexicon_is_e8_s(self):
        lines = Path("/Users/jmz/git/learnsubs/work/chinese-support/experiments/e8-segmentation/out/pyc_lexicon.txt")
        if not lines.exists():  # outside the tree: checked on the machine that has it
            self.skipTest("E8's lexicon file is not on this machine")
        self.assertEqual(yue._lexicon(), frozenset(w for w in lines.read_text(encoding="utf-8").split("\n") if w))
        self.assertEqual(len(yue._lexicon()), 123_834)

    def test_nameable(self):
        for word, ok in (("李嘉誠", True), ("郭志斌", True), ("香港", True), ("大家", False), ("我", False),
                         ("郭志斌話事人", False)):  # Li Ka-shing, Kwok Chi-bun, Hong Kong, "everyone", "I", too long
            self.assertEqual(yue.nameable(word), ok, word)

    def test_guessed_words_come_with_their_neighbours(self):
        self.assertEqual(yue.guessed("佢係咪的士司機嚟㗎"), [("司", "機嚟", "㗎")])     # "is he a taxi driver?"
        self.assertEqual(yue.guessed("李嘉誠同梁振英都係香港人", {"李嘉誠": "", "梁振英": ""}), [])  # names are words

    def test_a_recut_mends_a_confident_cut(self):
        tokenize = yue.knowing({}, {("司", "機嚟", "㗎"): ["司機", "嚟", "㗎"]})
        self.assertEqual(self.cut(tokenize, "佢係咪的士司機嚟㗎"), "佢|係|咪|的士|司機|嚟|㗎")
        self.assertEqual(self.cut(yue.tokenize, "佢係咪的士司機嚟㗎"), "佢|係|咪|的士|司|機嚟|㗎")  # plain, as 4a

    def test_names_the_lexicon_knows_are_words(self):
        tokenize = yue.knowing({"李嘉誠": "", "梁振英": ""}, {})
        self.assertEqual(self.cut(tokenize, "李嘉誠同梁振英都係香港人"), "李嘉誠|同|梁振英|都|係|香港人")
        self.assertEqual(self.cut(yue.knowing({"郭志斌": ""}, {}), "郭志斌話"), "郭志斌|話")  # "Kwok Chi-bun says"

    def test_a_name_never_cuts_inside_a_dictionary_word(self):
        self.assertEqual(self.cut(yue.knowing({"家明": "kaming"}, {}), "大家明白"), "大家|明白")  # "everyone understands"

    def test_a_surname_joins_its_given_name(self):
        self.assertEqual(self.cut(yue.knowing({"大文": "taiman"}, {}), "陳大文今日"), "陳大文|今日")  # "Chan Tai-man today"
        kept = yue.knowing({}, {("陳", "大文", "今日"): ["大文"]})
        self.assertEqual(self.cut(kept, "陳大文今日"), "陳大文|今日")

    def test_a_glued_particle_is_split_by_the_free_rule(self):
        # written after Step 1: if the measured GLUED keeps one of these whole, report it; don't move GLUED to fit
        for word, parts in (("機嚟", ["機", "嚟"]), ("走啦", ["走", "啦"]), ("無辜㗎", ["無辜", "㗎"])):  # particles 嚟, 啦, 㗎
            self.assertEqual(yue.unglued(word)[0], parts, word)
        self.assertEqual(yue.unglued("機嚟", sure=True)[0], ["機", "嚟"])

    def test_readings_follow_the_film_s_words(self):
        tokenize = yue.knowing({}, {("司", "機嚟", "㗎"): ["司機", "嚟", "㗎"]})
        self.assertEqual([w.above for w in tokenize("佢係咪的士司機嚟㗎")][4:6], ["si1 gei1", "lai4"])
```

  `tests/test_vocab.py`, `FilmTest` with `lang=langs.get("yue")` (its `post` answering the window format):
  `test_a_cantonese_film_s_words`: the lines 佢係咪的士司機嚟㗎 and 李嘉誠同梁振英都係香港人, the model listing 李嘉誠 and
  梁振英 and re-cutting `("司", "機嚟", "㗎")` in both askings → the record's names are 李嘉誠 and 梁振英 (`by` `model`),
  its word entry has `parts` `["司機", "嚟", "㗎"]`, `by` `model`, `said` `["around", "around"]`; the returned Lang cuts
  both lines as above; the spend is reported.
- [ ] **Step 3: Run them and see them fail.**
- [ ] **Step 4: Implement.** `_pieces(a, cut)` and `_words(text, script, cut=None)` take the stretch cutter, so
  `tokenize` and `knowing` share one path (`tokenize` passes `pycantonese.segment`: its output must not change; the
  existing `WordsTest` cases pin it). Riskiest, each with a test beyond those above: a name across two PyCantonese
  words that are no lexicon words (郭文|玥嗎 with name 郭文玥 "Kwok Man-yuet" → 郭文玥|嗎); a name at a stretch's edge
  beside a number (2個郭志斌); two adjacent guesses whose windows overlap; a re-cut whose parts are as long as the
  window but spell other characters (cut at their lengths, as `_said` does); a line in simplified characters through
  `in_script("Hans")`. E8's `with_names` returned the tokens unchanged when a token was not found in the flat line:
  work on positions, never `find`.
- [ ] **Step 5: Run** `-p 'test_yue.py'`, `-p 'test_vocab.py'`, `-p 'test_translation_languages.py'`,
  `-p 'test_language_fixtures.py'`, `-p 'test_job_seams.py'`. Expected: PASS.
- [ ] **Step 6: Commit**: "A Cantonese film's lines are split knowing its own words: names the lexicon knows, a
  surname with its given name, and a cut beside a guessed word mended when the model says so twice".

---

### Task 6: The step in a Cantonese job: its words' times, its engine and its price

**Files:**
- Modify: `learnsubs/source_timing.py` (`by_character`, `asr_section`), `learnsubs/serve.py` (`ENGINES`:
  `align-chunks`, `align-subtitles` and their comment)
- Create: `tests/fixtures/yue_layer_4a.json` (cut from 4a's own Last Dance layer)
- Test: `tests/test_source_timing.py`, `tests/test_job_seams.py` (`TimedByTheAlignerTest`), `tests/test_layers.py` or
  `tests/test_addition.py` (wherever `rebuild_source` is tested)

**Interfaces:**
- Consumes: `yue.knowing` (Task 5), `vocab.film` (Task 3).
- Produces: `source_timing.by_character(words: list[dict]) -> list[dict]`: a transcriber's words, each word whose
  letters (as `source_timing._key` reads them) are 2 or more Han characters split into one word a letter, a mark
  staying with the letter before it (靚仔。 "handsome guy." is 靚 and 仔。), the pieces sharing its interval in equal
  parts (the last ending at its end exactly), each keeping its `score`; other words (Latin, one character, no valid
  times) as they are. In `asr_section`, applied to the transcript's words
  before `inherit_timestamps` where `lang.times == "aligner"`; every other language as now. So a word equal to a timed
  word keeps exactly its interval, a word joining timed words takes their union, and a word cut out of a timed word
  takes its characters' share. Consumed by `make_source` (through `asr_section`).
- Produces: `ENGINES["align-chunks"] == "chunks-2 frames-1 words-4 han-1"`, `ENGINES["align-subtitles"] ==
  "shown-5 frames-7 words-4 han-1"` (comment: words-4, a Cantonese film's lines are split into words knowing its own
  too, vocab.py with langs/yue.py; Mandarin's and every other language's words are as they were). `align-transcript`
  keeps `words-3`.

- [ ] **Step 1: Cut the fixture.** From `/Users/jmz/git/learnsubs/work/chinese-varieties-4a/final/runs/ld1/job.7/
  transcript/layers/source.json` (made by 4a's code in its final wave's replay), the first 8 cues with their texts,
  shifts, `scripts.Hans` texts, `script` and words (renumbered as the layer's format requires), written by a scratch
  script; check it passes `validate_v3` and rebuilds at d4fcedb4's code before using it. Each line gets an English
  gloss in the test's comment.
- [ ] **Step 2: Write the failing tests.**
  - `tests/test_source_timing.py`: `by_character([{"word": "機嚟", "start": 1.0, "end": 1.4, "score": 0.8}, {"word":
    "show", "start": 1.4, "end": 1.9, "score": None}])` gives 機 1.0–1.2 and 嚟 1.2–1.4 (score 0.8 each) and `show` as it
    was; an `asr_section` on a two-line `yue` transcript whose words are 佢|係|咪|的士|司|機嚟|㗎 with times, run with
    `yue.knowing({}, {("司", "機嚟", "㗎"): ["司機", "嚟", "㗎"]})`'s tokenize: 司機 runs from 司's start to the middle
    of 機嚟, 嚟 from there to 機嚟's end, no two words share a start; the same section with the plain `yue.tokenize`
    writes `src_aligned.json` byte for byte as it does with `by_character` patched to give its input back (so where the
    film's words are the timed words, nothing moves); a `zh` transcript's `asr_section` is unchanged (the existing
    tests) and `by_character` is never called for it.
  - `tests/test_job_seams.py`: the existing `yue` transcript test's engine becomes `"mms chunks-2 frames-1 words-4
    han-1"`; a new test where `vocab.film` (patched) reports `spend(0.0003)` for a `yue` job: `made.spent` holds
    `("readings", 0.0003)` and no other kind for it; the supplied-subtitles `yue` and the `zh` tests keep their
    engines but `align-subtitles`' marker (`words-4`).
  - Rebuild: `rebuild_source(<the fixture>, langs.in_script(langs.get("yue"), "Hant"), d)` with `yue.tokenize`,
    `yue._words` and `yue.knowing` patched to raise gives back the fixture's 8 lines and every word's surface, start,
    end and reading. (This test passes before the task's code changes too: it pins that nothing 4b does reaches a
    stored layer. Say so in its docstring.)
  - From `web/`: `npx vitest run convex/economy.spec.ts` (with the env prefix): the existing test "times a Cantonese
    transcript with the aligner, and prices Qwen" passes unchanged (`aids: false`, `p.transcribe` 5400,
    `p.align` 8100): the estimate does not change.
- [ ] **Step 3: Run them and see them fail** (the engine string and `by_character`).
- [ ] **Step 4: Implement.** `asr_section`'s docstring says why (a Cantonese transcript's words were timed before the
  film's own words were known).
- [ ] **Step 5: Run** `-p 'test_source_timing.py'`, `-p 'test_job_seams.py'`, `-p 'test_align_ctc.py'`,
  `-p 'test_transcribe.py'`, `-p 'test_pipeline.py'`, the rebuild test's file, then `./deploy --test` (about 2
  minutes: say so). Expected: PASS, `OK`.
- [ ] **Step 6: Commit**: "A word the film's own tokenizer cuts out of a timed Cantonese word takes its characters'
  share of its time, and a Cantonese source records words-4".

---

### Task 7: The step and the check on real lines

No product code unless a defect is found (then: a test, the fix, its own commit, and say so in the report).

**Files:** scratch only, `work/chinese-varieties-4b/` (runs, copies of E8's scorers, logs, scripts, `report.md`).

**Interfaces:**
- Consumes: everything above; the debugger (`uv run --env-file /Users/jmz/git/learnsubs/.env python -m
  learnsubs.debug`), as `/Users/jmz/git/learnsubs/work/chinese-varieties-4a/report.md` and `.../final-fix-report.md`
  ("Measured for free") ran and replayed it; E8's sets and scorers (`EXP/e8-segmentation/out/set_*.jsonl`,
  `out/model_sample.json`, `judge/film_ref.txt`, `scripts/score.py`, `scripts/judge.py`), copied, never edited in
  place.

**Budget:** $1.00 in all; stop at $0.80 and report. Expected about $0.15: E8's three sets through the step about
$0.01; the two excerpts again about $0.12 (the step, and gloss and influence for the lines and units whose words
changed; 4a paid $0.105 for both whole); the English episode glossed into Cantonese about $0.01. Before each paid run,
run it with `--offline` (or `credentials.offline()`) to count the requests it lacks, and say how long it will take.

- [ ] **Step 1: E8's lines through the real step.** For each set (the 80 UD sample lines, the 200 film-like lines, the
  20 probe lines), one scratch "film": a `src.srt` of one cue a line (cue *i* from *i*×3 s, 2 s long), no `tr.srt`;
  `vocab.film(langs.get("yue"), d, spend=...)` with `vocab.CACHE` in scratch; each line's words by the returned
  `tokenize`, written as `out/seg/step4b__<set>.jsonl` in a scratch copy of E8's folder; also `yue.tokenize`'s (4a's
  plain words) as `plain4a__<set>.jsonl`. Run the copied `score.py` (UD sample) and `judge.py` (film lines, its
  `CANDS` extended in the copy) first on `pycantonese_p` and `combo` (they must reproduce 82.6 and 88.3, 87 and 28:
  else stop and report), then on the two new candidates. Report: F1 and lines wrong (strict and lenient) for all four,
  with what E8's figures were (a simulation, Global Constraints) and the noise E8 names; the names taken, re-cuts,
  surname joins and free-rule decisions, with examples glossed.
- [ ] **Step 2: The Last Dance excerpt again.** `cp -a /Users/jmz/git/learnsubs/work/chinese-varieties-4a/final/runs/ld1
  work/chinese-varieties-4b/runs/ld1`, then the debugger with `--run ld1 --runs work/chinese-varieties-4b/runs
  --lang yue --audio-track 0 --src-subs none --tr-subs 1 --tr-language zh --target en --from 550 --to 850
  --local-align --yes` (transcription and emissions come from the cache: $0 for them). Check: every stage done; the
  step's names (expected from the model: 文哥, 志斌, 明叔 and the like; no translation spells any: the translation is
  Chinese); re-cuts; the source layer's words; no two words of a line share a start; the longest line, lines over 7 s
  (0 before), words without a time of their own (3.5% before); the layer rebuilds. **Hand-read sample:** lines 0 to 39
  of the source, before (4a's layer, job 7) and after, each split read under E8's criteria (results.md Q2
  "Criteria"): lines with a split wrong for study, strict and lenient, each wrong split listed with its gloss. State
  the base rate as E8's (87 → 28 of 199 written lines, a simulation) and that this is 40 transcript lines read by one
  non-fluent reader.
- [ ] **Step 3: Another World's excerpt again**, the same way (`--tr-subs 0 --tr-language en --from 760 --to 1060`):
  what the translation-spelling route found with the Hong Kong table (expected nothing: Global Constraints says why),
  the model's names, re-cuts; the same timing checks.
- [ ] **Step 4: An English excerpt glossed into Cantonese.** A scratch script: copy
  `/Users/jmz/git/learnsubs/work/debug/alicesteve-s01e01-en/job.3/subtitles/src.srt` (Alice & Steve S01E01's English
  subtitles, 549 lines) into a scratch directory, `gloss.CACHE` in scratch, `gloss.gloss_srt(d, langs.get("en"),
  target="yue", spend=...)` inside a `trace.recording`. Report: batches, the detector's label of each batch's answers,
  batches asked again and why, answers kept despite the check (`gloss.variety` notes), wrong-script re-asks, refusals;
  read 30 lines of the gloss beside their English and count those you judge written Chinese rather than Cantonese
  (E6's base rate: 55 natural, 5 stiff, 0 written Chinese of 60 English → Cantonese lines), saying how sure you are.
  Then replay the same call offline: the same `gloss.srt`, nothing counted.
- [ ] **Step 5: Money.** From the runs' spend events: the step's `readings` spend per source line and per minute;
  extrapolate to a 90-minute film and compare with that film's predicted price (Global Constraints' arithmetic) and
  with the gap between prediction and high. If the step would be over 5% of the prediction, stop and report before
  anything else.
- [ ] **Step 6: Write `work/chinese-varieties-4b/report.md`:** the answer first; a table of every figure beside its
  base rate and what kind of evidence each is; twelve lines of The Last Dance side by side (4a's words, 4b's words,
  the English gloss, each Chinese line glossed); what the runs showed that tests could not; what this could not check
  (no fluent reader; the hand-read sample is one reader's; two 5-minute excerpts; change 4 had no real chance to fire);
  the spend. If a figure is worse than its base rate, say so plainly. Do not edit the design: list the figures that
  would amend its "A film's own words" bullet for the coordinator.
- [ ] **Step 7: Tell the user** stage 4b is finished and tested, and ready to commit and push with 4a (the user
  pushes).

---

## Plans to follow

4c (a Cantonese film's tracks) is outlined at the end of the 4a plan and is independent of 4b. Stage 5 (the design's):
the remaining real runs, `docs/language-support.md`'s prose and DESIGN.md brought up to date.
