# Mandarin and Cantonese, simplified and traditional: design

2026-11-23. Follows the research report and the experiments of the same week (`work/chinese-support/reports/`, not in
git: "Chinese and Cantonese language support" for the reasoning and decisions D1 to D13, "Chinese and Cantonese
experiment results" for every figure quoted here, `work/chinese-support/experiments/<id>/` for scripts and data). The
owner agreed the report's thirteen decisions, ruled that MMS stays as the forced aligner, and said no guard against
Cantonese audio is needed for its own sake. Not yet approved.

## What this is for

Chinese is two spoken languages written in two scripts, and today the project knows one of each: `zh` is Mandarin in
simplified characters, and `yue` (Cantonese) is only a language to translate into. A Taiwan or Hong Kong reader gets
the simplified site and simplified glosses. A Cantonese film is made as if it were Mandarin: the two Chinese-audio
films in the owner's library are both Cantonese, and both would pass every check with wrong words and wrong readings.

After this:

- A film in Mandarin or in Cantonese can be studied, whichever script its text is in.
- Anyone who reads Chinese reads the site, the translations and the spoken line in their own script.
- A learner of Cantonese gets what was said (佢哋喺邊度, "where are they"), with Jyutping, not the film's written-
  Chinese subtitle (他們在哪裡, the same meaning in the written standard), which becomes a translation line.

Success is: The Last Dance, made from its Cantonese track, shows verbatim Cantonese with Jyutping, timed words, an
English gloss and its own subtitles as the Chinese translation; a Link Click episode made once can be read in either
script by two people watching together; a browser set to Taiwan Chinese opens the site in traditional characters.

## Goals, and what is left out

In:

1. Script as a recorded property of every Chinese text, with the other script stored beside it as a rendering.
2. One reader preference for the script Chinese is read in, applied to the site, the translations and the spoken line.
3. A traditional Chinese site catalogue.
4. Cantonese as a spoken language: transcription, words, Jyutping, numbers, timing, and the roles of a film's
   subtitles.
5. A check that a gloss asked for in Cantonese is Cantonese.

Out (each could follow; none is needed for the above):

- Telling Cantonese from Mandarin by listening. Track titles and the viewer's choice decide. The measured recipe
  (three Qwen3-ASR probes, no error on 82 clips, $0.0007 a film) is in the experiment results if it is wanted later.
- Separate Taiwan and Hong Kong character standards, Hong Kong glyph fonts, Zhuyin, Taiwan readings. Hong Kong
  wording for written-Chinese glosses (the model can write it when asked; not designed here).
- A simplified Cantonese site catalogue, and simplified Cantonese as a spoken line's stored text. A Cantonese source
  layer is always traditional; simplified is its rendering.
- More than one supplied translation in a job.
- Grammar-word notes for Cantonese words (each is 77 more texts), and an influence `host` rule for Cantonese.
- A check for Cantonese wording left in a Mandarin gloss (not measured; the one tool tried caught 0 of 15).
- Rewriting stored layers. A learnsub made before this has one script and keeps it.
- Replacing MMS. The owner's ruling.

Anti-goals:

- Two texts of one film that differ only in script. One text, two renderings. (A Taiwan gloss is a different
  text: its words differ.)
- Converting original dialogue with vocabulary changes. Only character-for-character conversion is ever applied.
- New translatable text. This design adds one message, "Jyutping".

## Approaches

**Where script lives.** Three ways were weighed (the report's options A to C, plus conversion in the browser):

1. *Script is part of a language's identity* (`zh-Hans`, `zh-Hant`, `yue-Hant` as separate languages). Every place
   that keys by code would change (the code pattern in `timings.py` and `v3.ts`, Convex's "one current translation per
   source, kind and language", `normalizeLanguage`, signs, URLs), and a film would hold two Chinese glosses that say
   the same thing. Rejected.
2. *Convert in the browser when drawn.* Nothing new is stored. But the converter's tables are megabytes, the rules
   that go with them (著, quotation marks, the Cantonese ones) would have to be kept the same in two languages, and
   a correction could never be made once and kept. Rejected.
3. *Identity is the spoken variety; each text records the script it is written in; the pipeline stores the other script
   as a rendering.* This is the Serbian second-script field, widened. Chosen: it changes no identity, each viewer of
   a shared session reads their own script, and a rendering is made once and kept.

**How Cantonese words get their times.** The recogniser that writes the best Cantonese gives no word times.
Alternatives were a recogniser that does (MAI-Transcribe-2: 25 to 36% of characters wrong on Cantonese), or carrying
another recogniser's times over (87% of words within 300 ms of the aligner's). Chosen: the transcript's lines are
timed by the forced aligner, as supplied subtitles are.

## Constraints

- Real money: no change to balances, ledger rows or card fields. A job's price must still cover what it now does
  (the estimator's terms are named below).
- Text is stored as written. A rendering never replaces it.
- Conversions used here keep length: one code point in, one out (measured on 23,375 lines, 20,749 traditional and 2,626 simplified, no exception), so a
  rendering's lines have the same positions as the stored ones.
- Layers stay format 5: new fields are optional, and a reader that doesn't know them shows the stored script.
- The site's catalogues follow CLAUDE.md: Claude writes and reviews every message; no translation service or model.

## The model

### Registry

`learnsubs/langs/languages.json`:

- `zh` and `yue` gain `"scripts": ["Hans", "Hant"]`: the scripts their text may be recorded in. `script` stays, and
  now means the default: what is assumed where nothing is recorded and what `yue` is always written in by a model.
- `zh` gains `"catalogues": {"Hant": "zh-Hant"}`: a second site catalogue for readers of that script.
- `yue` gains `names` (粵語, 粤语, 廣東話, 广东话: "Cantonese" in both scripts, formal and everyday), a `spoken` record
  (below), and `"segmenter": "pycantonese"`.
- Nothing else changes for Mandarin. Its English name stays "Chinese", so no prompt or Jev question changes wording.

Codes stay `zh` and `yue` everywhere inside. A tag with a script is composed only where something outside reads it:
the page's `lang`, `Intl`, fonts, the `.ass` file. Those tags are `zh-Hans`, `zh-Hant`, `yue-Hant`, `yue-Hans` (all
accepted by every engine tried; `cmn` and `zh-yue` are not usable).

### Layers

A source layer or translation layer in a language with `scripts` gains:

- `"script"`: `"Hans"` or `"Hant"`, the script the stored text is in. Decided once for the whole layer by counting the
  characters only one script writes (`langs/han_scripts.json`), with the language's default when the evidence is thin
  (under 20 such characters, or a tie). For a gloss it is the script the model was asked to write.
- `"scripts"`: the other script's rendering, keyed by its code, present when converting changes at least one line.
  - Translation layer: the existing field, unchanged in shape (`texts`, `tr`, and `glosses` where the layer has them).
    `tr` equals the stored `tr`, since positions are the same.
  - Source layer: new, `{"Hant": {"texts": [...]}}`: every line converted, the same number of lines, each the same
    length in code points as its stored line. Words' runs and readings apply unchanged.

`validateV3` and `parseLearnsub` accept the source-side field and refuse one whose line count or line lengths differ.
`validate_v3` in Python checks the same.

### Converting

One module, `learnsubs/langs/han.py`, pipeline only. The site never converts.

- Package: OpenCC 1.4.2 (PyPI `OpenCC`) replaces `opencc-python-reimplemented` 0.1.7 in pyproject, the image list in
  `serve.py` and `deploy`'s test install loop. On Mandarin text the two give identical `t2s` output (0 of 3,583 film
  lines differ); on Cantonese the new one is right in all 37 differences.
- `to_hans(text)`: `t2s`, with three additions.
  - 著 becomes 着 where it is the aspect particle, by the rule `zh.py` already has (not in 著名 "famous" and the
    other words read zhù). `t2s` leaves every 著 alone: against Link Click's official simplified track that was 27 of
    the 29 real conversion differences in 7,041 characters (3.8 per 1,000 without the rule).
  - Corner-bracket quotation marks become curly ones (「」 to “”, 『』 to ‘’), as simplified text writes them.
  - A character `t2s` would turn into one outside the Basic Multilingual Plane stays as it is. That keeps 嗰 ("that",
    Cantonese), which `t2s` makes 𠮶, a character missing from the Noto fonts.
- `to_hant(text)`: `s2tw` (Taiwan forms, characters only). Double curly quotation marks become corner brackets in a
  line that holds Chinese characters; single ones are left alone, since the same mark is the apostrophe of an English
  word. Measured against the official traditional tracks it is wrong at 0.88 characters per 1,000 (麵 "noodles"
  written 面 "face").
  - A model pass at the ambiguous characters was designed, built and then removed (2026-11-23). About 9% of
    characters have more than one traditional form, and on a test set of 150 such positions the gloss model was right
    at 145 where `s2tw` was right at 133. But that set was weighted toward `s2tw`'s errors. On a whole film `s2tw` is
    wrong at about 1% of these positions and the model changes about 3% of the ones it had right: on Link Click
    S01E01 the model fixed 2 characters and broke 7 (`s2tw` matched the official track at 197 of 199 positions, the
    model's text at 193). It cost $0.001 a film. A pass that asks only at the few characters where `s2tw`'s errors
    concentrate was not tried; the 16 known errors are kept as a test fixture for it, and the removed code is
    in commits e09aa93f, d1bd9ac1 and 499cd8bd ("Where a simplified character has several traditional forms, the gloss
    model chooses" and the two after it), taken out in 20b7da14.
- A conversion that changes any line's length is not used: the layer is written with no rendering, and the trace
  says so. The figure above is from 23,375 lines, not from every phrase the tables hold.

`layers.py` adds the rendering to source and translation layers alike, after pairing and scoring, which never see it.

### Mandarin text in either script

- `zh.py` takes the layer's script instead of guessing per cue. The rule that reads 著 as 着 (the aspect particle)
  then applies to every line of a traditional track, which fixes its 4 wrong readings in 3,868 cues, and no longer
  applies to a simplified line that happens to hold 後 ("after").
- `han_scripts.json`: six characters that are normal in Hong Kong writing count for neither script: 晒 "completely",
  吓 "a bit", 响 "at", 糍 (in 糯米糍, "rice ball"), 恒, 咤.

## The reader's script

One preference, kept in the browser beside the reading switches: the script the viewer reads Chinese in, `Hans`,
`Hant`, or unset.

- Unset, it follows the viewer's language: for `zh`, traditional when the browser's tag says Taiwan, Hong Kong, Macau
  or `Hant`, otherwise simplified; for `yue`, traditional unless the tag says `Hans`. For a viewer who reads neither,
  it stays unset and every Chinese text is shown as written.
- `normalizeLanguage` still returns `zh` or `yue`. A second function reads the script from the same tag.
- Set or derived, it chooses:
  - the site catalogue for `zh` (`zh.json` or `zh-Hant.json`); `yue` always reads `yue.json`;
  - which rendering of every Chinese line is drawn: the spoken line, both translations, and the word glosses under
    spoken words. A layer with no rendering in that script is shown as written.

It does not decide which gloss is made or which subtitle track is used; those have their own rules (below), the same
for every viewer.

**Choosing it.** No new text:

- The language list on `/you` shows Chinese twice, named by `Intl` for `zh-Hans` and `zh-Hant` ("Simplified
  Chinese", "Traditional Chinese"; 简体中文, 繁體中文), and Cantonese once. Picking one sets the language and the script.
- The player's row of reading switches gains one switch when a line on screen has a rendering in another script. Its
  label is `Intl`'s name for the script `Hant` in the site's language ("Traditional", 繁體, "traditionnel", with its
  first letter capitalised). On is traditional, off is simplified. It sets the preference.

As built (2026-11-23): the switch shows what is drawn, and is mixed where the Chinese lines on screen differ in script;
a press on a mixed switch chooses the script other than the one the viewer reads now (traditional for a viewer who
reads neither), since the first rule left a control that did nothing (DESIGN.md, "The reader's script"). Following the
browser again on `/you` forgets the chosen script only for a language with scripts; a viewer of another language keeps
the script they chose for Chinese films.

**Drawing.** `rebuild` gives each spoken word its form in every stored rendering, as translation words already have.
`inScript(units, script)` swaps spoken words too. The player plans its lines from that and the `.ass` download is
written from the same units. The drawn learnsub a cowatch host sends carries the forms, so each guest reads their
own script; a peer on an older build ignores them.

**Tags and fonts.** Each side's `lang` and font come from the script actually drawn (the layer's `script`, or the
rendering's), not from the language's default. For a layer with no `script` (made before this), `han-script.ts`
still guesses, now for `yue` as well. The interface's own font rule for `zh` stops catching traditional text: today
`:lang(zh)` also matches `zh-Hant`, which is drawn in simplified shapes. Subtitle fonts stay Noto Sans CJK SC and TC;
Cantonese uses TC (Taiwan glyph forms) until a Hong Kong face is added.

## Chinese glosses: two wordings, each in its own script

The gloss model has two reliable ways of writing Mandarin, and they differ in words, not only in characters.

| Asked for | Script check, 22 batches of two films | Word glosses lost, of 485 | Wording |
|---|---|---|---|
| simplified (today's prompt) | all passed | 0 | mainland |
| traditional, "with the words used in Taiwan" | all passed | 0 | Taiwan |
| traditional, with mainland words | 5 never passed | 84 | mostly Taiwan anyway |

Asked for simplified it writes 出租车 for "taxi" and 打印机 for "printer"; asked for traditional it writes 計程車 and
印表機 (33 of 34 and 32 of 34 such words in a probe, 34 of 34 with Taiwan named). It cannot be made to write mainland
wording in traditional characters. So:

- **The mainland gloss** is what a `zh` gloss is today: asked for in simplified, `script` `Hans`, with its traditional
  rendering made by `to_hant`. A reader of traditional characters who wants mainland wording reads that rendering.
- **The Taiwan gloss** is a second gloss, made only when someone asks for it: the same prompt with the script phrase
  "traditional Chinese characters, with the words used in Taiwan", `script` `Hant`, with a simplified rendering by
  `to_hans`. Its word glosses use the same phrase.
  As built (2026-11-24), the phrase goes on: ", and every person's name written in Chinese characters as Taiwan
  transliterates it, never in Latin letters". On the 187 English lines of one 10-minute excerpt (Alice and Steve
  S01E01), the phrase above left a mean of 5.0 lines with a character's name in Latin letters in 6 runs (never 0) and
  this one 1.1 in 8 (0 in 5; 3 in three, each time the same 30-line batch; the mainland gloss 0 in 3), with Taiwan's
  wording and the script check unchanged (`work/chinese-varieties-5/tw-names/report.md` and `adopted.md`). A Taiwan
  gloss's lines and word glosses then have each character only simplified writes made traditional
  (`han.mend_simplified`), which the batch's script check lets through in 12 of 18 runs (难 for 難 "hard"): on the 3,553
  lines of 19 Taiwan glosses it mended the 15 that had one and nothing else, where converting whole lines would also
  have changed 76 good ones. The line is made simplified first and the character taken from it made traditional, so
  that OpenCC's phrases, which are simplified, choose between two traditional forms (頭发 as 頭髮 "hair", not 頭發).
  As built (2026-11-24), measured after that: one stray put at every eligible place of two films' real traditional
  tracks (3,446 trials) was restored exactly 3,433 times, with no other character changed; of the 13 not restored, 7
  are Taiwan's standard form and 6 are errors (about 0.15 to 0.17% of single strays). On The Last Dance's and Link
  Click's traditional tracks, the traditional site catalogue and 4,968 saved word glosses the mend changed nothing. It
  never touches a character both scripts write (然后 "then" stays as written), changes a listed character in a
  person's own name (李慧琼 to 李慧瓊, 1 line in about 21,000 real traditional lines), and makes the Japanese kanji of a
  quoted title traditional. The names fault was left where the phrase leaves it (3 runs in 8), with no re-ask check.
  Also as built (stage 2b): a Taiwan gloss's word glosses are told the grammar-word notes written in Chinese, converted
  to traditional (`wordgloss`), not none: they are what keep a Japanese or Korean film's particles glossed right.
- A Chinese translation therefore carries an optional `"region": "TW"` beside its language. Wherever a translation is
  keyed by kind and language (the uniqueness rule in `timings.py` and `v3.ts`, Convex's one current translation per
  source, kind and language, the default translation, the list of glosses that can be asked for, the `gloss` URL
  parameter), the region joins the key. Absent means mainland, which is every Chinese translation made so far. The job
  and the pipeline request carry `targetRegion`. Only a gloss has a region: supplied subtitles are `zh` as written.
- It is named by `Intl` for `zh-TW` ("Chinese (Taiwan)", 中文（台灣）), in the list of glosses a viewer can ask for and
  in the player's choice of translation. No new text.
- Which Chinese translation a reader is shown first: the Taiwan gloss when the film has one and the browser's tag
  names Taiwan; otherwise the mainland one, in the reader's script. A viewer's own choice in the player stands, as now.
- A gloss into `yue` is always asked for in traditional (asked for simplified Cantonese, 3 batches of 10 came back
  traditional), and its simplified form is a rendering.

## Which of two Chinese subtitle tracks is used

A file may carry the same subtitles in simplified and in traditional. A job uses one track; the other is not read.
"Preferred" means only which one the Get form has selected when it opens. The viewer can pick the other.

- **As the spoken line** (a Chinese film with Chinese subtitles in both scripts): by where the film was made. The
  traditional track for a production of Taiwan, Hong Kong or Macau, the simplified one otherwise, including when the
  country is unknown. The country is Wikidata's country of origin, which the site already stores for a title
  (`countries`). The reason is that the two tracks are not always the same text: Link Click, a mainland show, has a
  traditional track localised for Taiwan (主管 where the simplified track and, by inference, the speech have 领导,
  "boss"; 螢幕 for 屏幕, "screen"), so its simplified track is the one that follows what is said.
- **As a translation** (Chinese subtitles of a film in another language): the traditional track. Nothing spoken
  depends on it, and traditional to simplified is the more exact direction.
- Either way the chosen track is stored as written and the other script is its rendering. A simplified reader of a
  film whose traditional track was chosen reads that track converted, not the file's own simplified track.
- A film already made keeps the track it was made from.

## The traditional Chinese site

- `web/src/lib/i18n/messages/zh-Hant.json` with its `sources` file, held to the rules of every other catalogue.
- It is written from `zh.json`: each message converted with `s2tw`, then read by Claude against its English, with
  the ambiguous characters and mainland-only wording corrected. A batch that changes `zh.json` changes it in the same
  pass. The owner accepted this route (D9).

  As built (2026-11-23): the term table first applied was wrong in places, and a second complete reading by another
  Claude agent corrected 57 of the 725 messages. The generic "film" is 影片, and 電影 "cinema film" only where a film is
  set against a series; "session" is 工作階段, not the mainland 會話; "video" is 影片 for a film and 視訊 for the
  stream. No fluent reader has seen the catalogue; its least sure terms are listed in
  `work/chinese-varieties-3/second-reading.md`.
- `check-catalogue.ts` gains the simplified-or-traditional test for the three Chinese catalogues (it sees both as one
  Unicode script today), with the six exceptions above.
- The sign-in email (`web/convex/emailMessages.json`) gains `zh-Hant`; the client names the catalogue it reads.
- `Intl` and `<html lang>` get `zh-Hans`, `zh-Hant` or `yue-Hant`. Chromium has no Cantonese locale data, so for a
  Cantonese interface `Intl` is given `zh-Hant-HK` as its second choice: language names, dates and lists then come in
  traditional Chinese, not in the browser's own language.

## Cantonese as a spoken language

### The record and the module

`yue.spoken`:

| Field | Value |
|---|---|
| `iso3` | `chi` (ISO 639-2 has no Cantonese code) |
| `quote` | 「 and 」 |
| `transcriber` | `qwen/qwen3-asr-1.7b` |
| `times` | `aligner` (new field; absent means the transcriber's own word times, as today) |
| `aids.above` | `{"id": "jyutping", "draw": "ruby", "by": "module"}` |
| `credits`, `hallucinations` | as `zh`'s in traditional, plus the stock lines the recognisers invented over music |
| `checked` | `transcribe: unscripted`, `align: none`, `influence: none`, `aids: library` |

As built (2026-11-24): `checked.align` is `film`. On The Last Dance 2153–2453 s, an excerpt no timing change was
judged on, 94.0% of 414 word starts were within 100 ms of MAI's character times (98.8% within 300 ms), counting words
whose first character sits in a run of two or more characters the two recognisers agree on. `transcribe` stays
`unscripted`: on film it was scored only against the experiment's model-built reference, not against native subtitles,
which on a Cantonese film are written Chinese. `influence` stays `none`: no run measured it.
`docs/language-support.md`, "Mandarin and Cantonese in both scripts", has the runs.

`learnsubs/langs/yue.py` supplies `clean`, `shown`, `tokenize`, `compare_key` and the film-vocabulary rules. It shares
`zh`'s cleaning of bracketed notes, lyric rows and speaker dashes.

### Transcription

- Qwen3-ASR through OpenRouter, `language=yue`, in the pipeline's existing chunks of at most 25 s. On 30 minutes of
  hand-transcribed Cantonese TV and vlog speech it has 6.1% of characters wrong, against 10.8% for gpt-transcribe and
  25% for MAI; merging recognisers with a model did not beat it. On film there is no hand reference: judged against
  the film's subtitle for meaning it wins 55 to 59% of the places where it and gpt-transcribe differ, which could be
  chance. So the transcriber stays one registry value, easy to change.
- Three guards on each chunk's text, as measured: a unit of 1 to 6 characters repeated 4 or more times is cut to two
  copies; runs in Thai, Cyrillic, kana, Hangul, Arabic and Devanagari are removed; a chunk with more than 9 tokens a
  second is dropped.
- The text is then made traditional: `s2tw`, then a short list of Cantonese rules (`han.CANTONESE`). The main
  ones are 系 to 係 ("to be") except in words that keep 系 such as 系統 and 體系 ("system"), and the particle spellings
  噶 to 㗎 and 咧 to 呢. The list started as the experiment's (`e1b-merge`, section 3), with the two rules it proposed
  and did not apply (箇 to 個, and 只 to 隻 after 呢, 嗰 or 一, "this", "that", "one"), and changed during building: the
  experiment's 系 rule looked for the words that keep 系 in the wrong place and never found them (體系 became 體係), and
  is fixed; the rules for 嚇 "scare" and 吓 "huh?, a bit", for 鬱 (made 郁 "move", but kept in 陰鬱 "gloomy"), for the
  particle 咧 and for 只 ("only", or a measure word) were revised from counts in the experiment's own transcripts and
  from words they changed wrongly. Measured as the experiment had them, without the two it did not apply: 1.5 wrong
  characters per 1,000. The source layer's `script` is `Hant`.

  As built (2026-11-24), the twelve rules, in order, on `s2tw`'s output: 1 系 to 係 "to be" (its lookbehind moved
  before 系, so 系統 and 體系 "system" keep 系); 2 繫 to 係, keeping 聯繫 "contact" and 繫鞋帶 "tie shoelaces"; 3 𠮶
  to 嗰 "that"; 4 揾 to 搵 "find"; 5 曬 to 晒 "all", keeping 曬太陽 "sunbathe"; 6 嚇 to 吓 "a bit, huh?" except where
  it means "scare" (rewritten three times: after 驚 "fright", 恐 "fear" or 威 "threat", before 我 "me", 一 in 嚇一跳
  "gave a start", 走 "away", 醒 "awake", 咗 "done" and the like; before 大 only where 家 or 自 does not follow, since
  提醒吓大家 is "just reminding everyone", so 嚇大家 "scare everyone" now rests on 0 cases against 1 in the
  repository's text); 7 鬱 to 郁 "move", keeping 陰鬱 "gloomy", 鬱結 "pent-up" and the like; 8 譁 to 嘩 "wow"; 9 噶 to
  the particle 㗎; 10 咧 to the particle 呢, keeping 大大咧咧 "happy-go-lucky" and 咧嘴 "grin"; 11 箇 to 個 (two
  spellings of the general measure word); 12 只 to the measure word 隻 after 呢, 嗰 or 一 ("this", "that", "one"; not
  in 萬一 "what if", 唯一 "the only", 之一 "one of"), and also after 哩 ("this", in an older spelling), 咗 "done", 邊
  "which", 成 "whole" and 住 "-ing" where 只 does not start a word for "only" (有 "have", 係 "is", 要 "want", 不
  "not", 可 "can", 怕 "fear" or 能 "able" after it). Rule 12's five characters were added from a round trip of two
  corpora of transcribed speech (UD Cantonese-HK and HKCanCor, made simplified and back), where the rules' right and
  wrong characters went from 10,261 and 14 to 10,296 and 14; on other real Cantonese text (5.8 million Han
  characters), at the 17 places the text writes 只, unguarded they made 5 right and 12 wrong (變成只係 "became only"),
  and with the guard 5 right and none wrong; the guard words were chosen after reading those lines. Counted over every
  place they fire, the places where the text writes 隻 (which the round trip must restore) included, they made 173
  right and 12 wrong unguarded, and 172 and none with the guard (the comment on rule 12 in `learnsubs/langs/han.py`).
  On film, every character the rules wrote on The Last Dance 550–850 s and Another World 760–1060 s was right (23 and
  31, read by one non-fluent reader), before rules 6 and 12 changed; rule 6 wrote nothing on any of the three
  excerpts.
- `relay.TRANSCRIBERS` and the site's cost estimate gain the model ($0.027 an audio hour). The price had been measured
  on whole recordings; during building it was confirmed at exactly $0.027 an audio hour sent in the pipeline's chunks.

### Timing

A language whose `times` is `aligner` has a transcript with no word times of its own, so its words are timed as it is
transcribed, before any of its lines is cut: each chunk's words are aligned by MMS inside the chunk's span
(`align.chunk_words`). A word MMS has no letters for (a Latin word; as built, 2026-11-24, the particle 㗎 and 嗰 "that"
have letters, `yue._unread`) is put beside the timed words either side of it. No word lasts longer than 1.0 s, and
0.3 s more for each character it says beyond its first,
whether MMS timed it or not: MMS can stretch a word it barely hears over a silence. From there the transcript's lines
are cut and timed by the same rules as any transcript's. The aligner's input is the existing Mandarin toneless pinyin
of the characters (through `zh`'s romaniser on a simplified copy): on 2,732 Cantonese words of gpt-transcribe's text
that put 94.2% of word starts within 100 ms of an independent recogniser's times (97.5% within 300 ms, 3.1% of words
without a time of their own), against 88.5% for Jyutping input and 67.8% for Qwen's aligner. On Qwen's text of two
300 s film excerpts (The Last Dance and Another World), against MAI's character times, 89.1% and 98.3% of word starts
were within 100 ms (94.0% and 99.8% within 300 ms), 3.5% and 0.9% of words had no time of their own, and no line was
over 7 s (the longest 4.28 and 3.76 s). This changed during building: the first design cut each chunk's lines before
aligning them, on times shared out by characters, so the pause rules ran on invented times, and one line spanned a
7.6 s silence. The alignment gate does not apply to a transcript. The estimate for a transcribed Cantonese job includes
the aligner's time, which a transcribed job in other languages does not have.

As built (2026-11-24): the paragraph above already describes the timing as built (it was rewritten while building),
and two things were added since. A word the film's own tokenizer later cuts out of a word the aligner timed (the
vocabulary step's names and verdicts, below) takes its characters' share of that word's time: on the two excerpts
above 87 of 592 and 73 of 591 words were re-timed, and no two words of a line start together. And a third excerpt, The
Last Dance 2153–2453 s, which no timing change was judged on: 94.0% of 414 word starts within 100 ms and 98.8% within
300 ms, 3.6% of words (22 of 615) with no time of their own, the longest line 4.70 s; about equal to the experiment's
94.2% within 100 ms (one word in 414) and worse than its 3.1% untimed. All the excerpts' figures within 100 and 300 ms
were measured before the tokenizer's re-timing was added (the first two in a free replay with stage 4a's final timing
code, the third on stage 4c's paid run) and were not measured again after it; with it, the same words stayed untimed,
the longest lines did not change, and no line went over 7 s. One word there, 你 "you", was timed 4.0 s early across a
pause and took its line's cut with it. Three words the cap shortened in Another World may really be that long (嗬啊！
"huh!"): nobody listened.

### Words, readings, numbers

- **Words.** PyCantonese `segment`, run on each stretch between punctuation marks, with Latin words and digit runs kept
  whole (F1 82.8 against a hand-segmented treebank, where one character a word scores 54.5 and jieba 78.7). The same
  tokenizer splits a Cantonese translation, which today is one character a word.
- **A film's own words.** The per-film vocabulary step then runs for `yue` (on 80 lines it raised F1 from 82.6 to
  88.3, and cut lines with a split wrong for study from 87 to 28 of 199). It needs four changes the experiment lists:
  a verdict may re-cut the words around a flagged word, not only split it; names the lexicon already knows are taken;
  a surname joins its given name; and names in a Latin-script translation are matched by Cantonese romanisation
  (Jyutping and Hong Kong spellings such as Chan, Wong, Mok), not pinyin.

  As built (2026-11-24), the first change is not made: each guessed word is asked about alone, as Mandarin's are, with
  no neighbours and no re-cut. Showing each guess between its neighbours, with three-word re-cuts, was built and run on
  real lines. On the experiment's 199 written film-like lines (Claude's reference), lines with a split wrong for study
  were 36 and 31 in two askings with neighbours, and 38 and 33 alone (lenient count 28 and 23, against 22 and 19);
  word-boundary F1 on 80 hand-segmented lines 88.0 with neighbours, 88.7 and 88.9 alone; on The Last Dance's lines 0
  to 39, read by one non-fluent reader, 5 (2) wrong with neighbours, 3 (0) alone. Two askings of one way differ by 5
  lines, so the two are equal within noise; but with neighbours 132 to 146 of 324 answers could not be read (5 of 312
  alone), the free rule decided 96 to 98 of 162 guesses (7 to 13 of 156 alone), 3 of 7 re-cuts were wrong (the one on
  real film made the non-word 老鼠翻 "mouse-turn"), and asking alone sends about 27% fewer input tokens. Asking alone
  gives up 3 right repairs seen on written lines (嗌交 "quarrel" kept whole). Both ways are worse than the
  simulation's 28 (21) on the strict count. The other three changes are built.

  As built (2026-11-24), a name character's forms are the Hong Kong spellings in a table (`langs/yue_names.py`: 207
  surnames and 284 given-name characters, written by Claude from its own knowledge, unsure entries marked) and
  ToJyutping's first reading only, not every reading it knows. False matches were counted on 19,087 real Cantonese
  lines, with no time window. With keys from the capitalised words of real English subtitles (Another World, Link
  Click), the model's English glosses of the excerpts and 252 common English words, taken whether or not the subtitles
  also write them in lower case, every reading gave 96 ("Lie" over 呢係 "this is"), the first reading with the table
  10, with no right match lost. Recall, on the given names of 173 real Hong Kong public figures: 141 as the table was
  first written, 144 with a reviewer's additions (the nearly independent figure), and 160 after the table was extended
  from that same set, so 160 overstates it. With the keys a translation really gives (a word the file writes in lower
  case is never one; 386 keys), the table makes 3 false matches on the 19,087 lines ("Mama" over 麻麻 "so-so" twice,
  "Taiwan" once), and the same 3 on HKCanCor's 16,162 lines alone (`tests/test_yue.py`). A rule deriving a Hong Kong
  spelling for every character found 159 of the 173 but made 337 to 343 false matches ("Yeah" over 嘢啊) on the 19,087
  lines, so it only checks the table. On real film the match never fired: Another World's English subtitles gave 0
  right and 0 false matches, and The Last Dance has no Latin translation.
- **Jyutping.** ToJyutping run on the whole line, each word taking its characters' syllables, written with tone
  digits and a space between syllables ("keoi5 dei6" over 佢哋, "they"), with the experiment's override list (返
  "back" faan1, 咪 "then" mai6, 唧 zek1, 坐 "sit" co5, a verb's 下 haa5) and 呀 read aa3. Changed during building: a
  verb's 下 is read after the verb's own override (坐下 "sit down" co5 haa5, where the experiment read zo6 haa5); 下
  stays haa6 at the start of 下午 and 下晝 ("afternoon"), 下面 ("below") and 下次 ("next time") after a verb; and 吓 is
  read by where it stands, haa2 "huh?" as an utterance of its own (first in the line, or after a mark or a space),
  haa5 "a bit" after a word. No model step: one made readings worse. Expected: about 1.3 wrong readings per 100
  characters of film dialogue.

  As built (2026-11-24): on 30 lines of the first two excerpts, 1 sure and 1 doubtful wrong reading in 244 Han
  characters (0.4 per 100, 0.8 with the doubtful one), read by one non-fluent reader; a small sample, taken before the
  readings below changed. Three more overrides came from reading the real runs: the particle 咯 lo3 (ToJyutping read
  it gok1 at all 6 places on two excerpts), 行 hong4 "trade" in 行內人 and 行外人 "insider, outsider", and 逗下 "tease a
  bit" haa5. Still read wrong: 會 "will" in 生意會 ("business will…", taken as 意會 "grasp"), 同行街 "go shopping with"
  and 一行人 "a party of travellers". No test says whether a reading is right.
- **Numbers.** Digits are read by Cantonese rules (兩 before a measure word, clock time in five-minute units, 蚊 for
  dollars) for the reading and the aligner; the text keeps its digits. The rules are the experiment's `yue_numbers.py`
  (34 of 36 held-out forms right, where today's Mandarin handling gets 10), fixed during building where a defect put a
  wrong reading on a common line, each of its 221 measured forms reading as before: 7-11 and a floor (12/F, G/F)
  beside a character (去7-11買嘢 "go to 7-Eleven to buy things"), 2.5個鐘 ("two and a half hours", read 兩個半鐘),
  $3.50蚊 ("three dollars fifty", 蚊 said once) and a time with a full-width colon (3：15).

  As built (2026-11-24), three more number readings were fixed: a time or score written with a full-width colon
  (10：00), counted only between digits, since the broader pattern read 請打：999 "please call: 999" as nine hundred
  and ninety-nine; 7-11點 as a time ("7 to 11 o'clock"), not the shop; and 2.5日 "two and a half days". The 221
  measured forms read as before after each fix. Left wrong: 7-11 before 月餅 "mooncakes", 點心 "dim sum" or 日本 "Japan"
  is read as numbers where it is the shop; 2.5日幣 "2.5 yen" and 2.5日語 "2.5 Japanese" are read as days; 0912：345 has
  its first run read as a number; an ASCII colon before a full-width time (時間:10：00 "time: 10:00") keeps the time
  from being read as one. No digit was met on film: the transcriber writes numbers in characters.
- `compare_key` is toneless Jyutping, so spelling variants of one word compare equal.
- The label of the reading switch is one new message, **"Jyutping"** (`site.reading.jyutping`), approved with D11.

### A Cantonese film's tracks

- **Audio.** A track's title is read when its tag says only Chinese: 粤语, 粵語, 廣東話, "Cantonese" make it `yue`;
  国语, 國語, 普通话, "Mandarin" keep it `zh`. With no such word, the tag decides and the viewer may choose
  Cantonese, now that it is a spoken language. Where two audio tracks have the same language, the Get page shows
  their titles, which are the file's own words.
- **Chinese subtitles.** For any subtitle track tagged or named Chinese, the text decides between `zh` and `yue`,
  not only for untagged tracks. The marker test is tightened: 係 does not count inside 關係 ("relation"), which today
  makes written-Chinese text look Cantonese.
  - Written Chinese (`zh`) on a Cantonese film is a translation: it is offered as the film's Chinese subtitles and is
    never the spoken line. It differs from the speech in 95% of cues. A job still carries one supplied translation.
    The track in the viewer's own language is preselected as today; when the file has none, the written-Chinese
    track is. Either can be added to the stored source afterwards, as any further translation is.
  - Written Cantonese (`yue`) in traditional characters is a candidate for the spoken line, as any spoken-language
    subtitle is. In simplified characters it is not (the agreed decision D8: not until measured), and the film is
    transcribed. As a supplied translation it is stored as written, with `script` `Hans`, and its traditional
    rendering is made as a transcript's is: `s2tw` and the Cantonese rules.

    As built (2026-11-24), against the experiment's advice never to convert simplified Cantonese back, which was given
    before the rules existed. Measured free on UD Cantonese-HK (1,004 sentences) and HKCanCor (16,162 utterances),
    their own traditional text made simplified and back: Cantonese words lost per 1,000 Han characters 29.8 with
    `s2tw` alone and 0.19 with the rules (UD), 59.2 and 0.11 (HKCanCor); every wrong character, 0.84 per 1,000 on UD,
    inside `s2tw`'s range on Mandarin subtitles (0.66 to 1.19), and 1.46 on HKCanCor, above it; no line changed
    length. What this does not measure: genuine simplified Cantonese subtitles, none of which was found, with their
    sound-alike spellings (系 for 喺 "at", 左 for 咗 "done") and the standard words the rules would misfire on (晒衣服
    "sun-dry clothes", 中文系 "Chinese department"); rules 9 to 11 are barely exercised; and the figures predate the
    changes to rules 6 and 12.
- **Dubs.** A film whose original language is known only from a title tagged `zh` is not judged a dub for having
  `yue` audio, or the reverse; Wikidata's original-language statement, where present, decides.

As built (2026-11-24), with every rule in `docs/source-selection.md`:

- An audio title is read through the registry's names, so 广东话 "Guangdong speech" counts as Cantonese, and 普通話
  and 華語 "Chinese speech" as Mandarin. Labels the survey of 592 files never met (粤配 "Cantonese dub" and the like)
  are left out.
- A subtitle track's text decides its script as well as its language: where the text was read as Chinese or Cantonese,
  the script its characters are in wins over the one its label says, for D8 and for every other choice made by script.
  A label naming either variety does not count against the text, but one saying Mandarin on text read as Cantonese
  still does.
- Written Chinese is the default translation of a Cantonese film only when the file has no subtitles in the viewer's
  language, and never a forced, signs, songs, commentary or description track: it would translate only part of the
  film and be dropped by the coverage check after it was priced. On The Last Dance's real file, its two 1,521-line
  tracks read as written Chinese in all 8 windows each. Taken by default it cost about $0.027 per five minutes on the
  real run, roughly doubling the influence part of a Hong Kong Cantonese job.
- Wikidata's statement: plain Chinese (the macrolanguage) makes neither variety a dub, since read literally it would
  make every Cantonese film's own audio one; Cantonese and Mandarin decide between them. "Cantonese" (Q9186), whose
  `yue` code Wikidata marks deprecated, is read as `yue` by name, from a table that also reads Standard Taiwanese
  Mandarin and Taiwanese Hokkien; a stated language with no usable code leaves the titles to decide. Q9186 is stated by
  1,380 films and "Yue Chinese" (Q7033959) by 149.
- A copy whose audio track says only Chinese, with no title naming a variety, may match a Cantonese recording if its
  audio fingerprint does; the automatic archive match does not.
- Make refuses a translation in the spoken language before any card top-up, with the existing message: before, the
  top-up ran and the server then refused the job, leaving the credit on the balance.

### Glosses of and into Cantonese

- A Cantonese film is glossed as any other. Prompts name it "Cantonese".
- A batch asked for in `yue` must be labelled Cantonese by `cantonesedetect` when its lines are joined (1 false alarm
  in 56 good batches; every batch with 6 or more written-Chinese lines in 30 caught). A batch that fails is asked
  again like a wrong-script batch. Unlike that check, when the tries run out the last answer is kept and noted in the
  trace: the check errs on short lines, and a gloss should not fail on it.

  As built (2026-11-24): a batch passes when the detector labels it `cantonese` or `neutral` (no marker of either
  variety). With `cantonese` alone, 41 of 109 single Cantonese transcript lines were asked again for nothing; with
  `neutral` too, 1, and on the experiment's 30-line batches nothing changes (no batch was `neutral`). The cost: written
  Chinese with no telling word passes in short batches (41 of 123 single lines, 5 of 61 pairs, none at 6 lines or more).
  The answer kept when the tries run out is the last one in the right script. Only line glosses are checked; word
  glosses are too short for the detector. The experiment's false alarms were 1 in 48 good batches, not 1 in 56 (that
  count took the hand-written blocks twice). On a real run, an English episode glossed into Cantonese (Alice and
  Steve S01E01, 495 lines), one natural batch of 17 was labelled `mixed` four times and kept: 1 false alarm in 17,
  worse than the experiment. 30 of its lines read by Claude: 0 in written Chinese, 27 natural, 3 stiff.

## Errors

- A conversion that changes a line's length: the layer has no rendering and is shown as written (see "Converting").
  Tests hold the lengths on the fixture.
- A layer whose source-side `scripts` has the wrong shape is refused by `validateV3`.
- A transcript chunk emptied by the guards is a chunk with no speech.
- No new message is shown for any of these.

## Testing

- **Conversion:** a shared fixture of lines with their two renderings (the 16 places `s2tw` erred on the official
  tracks, 嗰, the six exceptions), read by Python and by the site's rendering tests; length kept on the experiment's
  23,375 lines, run once, not in CI.
- **Layers:** a traditional Mandarin source and a simplified gloss each carry `script` and the other rendering; a layer
  in one script only has no field; old layers load.
- **The site:** `rebuild`, `inScript` and the `.ass` export on a source-side rendering; the preference derived from
  browser tags (`zh-TW`, `zh-HK`, `zh-CN`, `yue-HK`); the switch shown only when a rendering exists; the language list.
- **Cantonese:** `tests/langs/yue.json` as every spoken language has; the number set (221 forms) and the Jyutping
  overrides as tests; the three guards on the experiment's looping and foreign-script chunks; track choice on the
  real track lists of The Last Dance and Another World.
- **Catalogue:** `check-catalogue.ts zh-Hant` reports 0 problems.
- **A real run** through the debugger, once each: The Last Dance from its Cantonese track with its subtitles as the
  Chinese translation; Another World; Link Click S01E01 from its traditional track, opened in both scripts. The Link
  Click run is the first of a traditional source through the pipeline (every Chinese measurement so far is on
  simplified text, and that file carries lyrics in notes and signs in brackets), and is made by picking the
  traditional track by hand: for a mainland show the form selects the simplified one. One Taiwan gloss of an
  English film, read beside its mainland gloss.

  As built (2026-11-24), the runs made, each a five-minute excerpt: The Last Dance twice from its Cantonese track
  (550–850 s by the debugger's flags, 2153–2453 s from the Get form's defaults, with its written-Chinese track as the
  translation), Another World once (760–1060 s), and Link Click S01E01 (12–312 s) from its traditional track and,
  for comparison, from its simplified one; the Link Click learnsub was drawn in both scripts through the site's
  rendering code, not opened in the player. The Taiwan gloss of Alice and Steve S01E01 (the first ten minutes) was run
  once beside its mainland gloss, then in 21 runs of five wordings (three of those runs with the mainland's) to
  measure how it asks for names, and twice through the product as committed. `docs/language-support.md`,
  "Mandarin and Cantonese in both scripts", has the figures.
- **Glosses and tracks:** two Chinese glosses of one film, mainland and Taiwan, are both current and are told apart
  by region everywhere a translation is keyed; the form's selection for a pair of tracks by the film's country, as a
  spoken line and as a translation.

## Order of work

Each stage ships on its own and leaves the product whole.

1. Conversion and recording in the pipeline: the package, `han.py`, `script` and renderings on new layers, `zh.py`
   by layer, the six exceptions.
2. The reader's script on the site: the preference, the list and the switch, drawing, tags and fonts, track
   preselection. Then the Taiwan gloss: `region` on a translation and `targetRegion` on a job.
3. The traditional catalogue and email, `Intl`'s tags.
4. Cantonese: the module and record, transcription and its timing, tracks, the gloss check, the vocabulary step's
   changes, "Jyutping".
5. The real runs, and `docs/language-support.md` and DESIGN.md brought up to date with the measured figures.

## Left to the builder

- How a layer's script reaches `zh.py`'s functions (a `Lang` made for the film, as `vocab.film` makes one).
- How transcript lines are cut when the transcriber gives no word times, and each line's window within its chunk.
- The exact estimator terms and the engine strings that change.
- The table of Hong Kong name spellings for the vocabulary step, and where it comes from.
- Where the `cantonesedetect` and PyCantonese packages' licences are recorded (PyCantonese is MIT and its segmenter's
  data CC BY 4.0, MPL 2.0 and CC0; `cantonesedetect`'s package metadata names none: read its repository first).

## What is known only by proxy

As designed (2026-11-23): No fluent person checked the Cantonese judgements behind these choices, and no film was
transcribed or timed by hand. Film transcription accuracy rests on a model-made reference and the subtitle; timing
rests on agreement with another recogniser, measured on a different recogniser's text than the one chosen. The real
runs in stage 5 are the first look at the whole path on a film.

As built (2026-11-24), after the real runs (`docs/language-support.md`, "Mandarin and Cantonese in both scripts", has
every figure with its condition).

What the runs now show (on film, unless said otherwise):

- The whole Cantonese path runs on real film, from the Get form's defaults to layers in the format the site reads, on
  three five-minute excerpts of two films, The Last Dance and Another World. Every Han word has a Jyutping reading, and
  every line's simplified rendering keeps its length.
- Timing on the chosen transcriber's own text, the gap the design named: 89.1%, 98.3% and 94.0% of word starts within
  100 ms of MAI's character times on the three excerpts, against the experiment's 94.2% on another recogniser's text:
  the first is worse, and the third about equal (one word in 414). Measured before stage 4b re-timed words the film's
  own tokenizer cuts out of a timed word, and not measured again after it.
- Transcription on the pipeline's chunks: 24.5%, 9.3% and 11.2% of characters wrong; the first is worse than its base
  rates (19.5% over six clips of the film; 23.7% for the same clip in the experiment).
- The traditional Mandarin path on one excerpt of Link Click: the same words, readings and verdicts as the same
  excerpt made from the simplified track, on the 87 lines the two store alike. The aligner fitted the traditional
  track a little worse (local fit 0.875 against 0.925), put down to the two official tracks' separate timing: an
  inference no run tested.
- The Taiwan gloss's wording, its script check, its names fault (3 runs in 8) and the mend of stray simplified
  characters, on one ten-minute excerpt of one English series.
- The gloss check's false alarms on a real Cantonese gloss: 1 in 17 batches, worse than the experiment's 1 in 48.
- The vocabulary step: on written lines (the experiment's 199, Claude's reference), worse than the simulation
  promised (38 and 33 lines wrong, against 28), its neighbours and re-cuts no help; on film, 3 of 40 Last Dance lines
  wrong for study (0 on the lenient count), read by one non-fluent reader.

Still known only by proxy:

- **Transcription accuracy on film**: against a model-built reference uncertain at about 15%, never a hand
  transcription.
- **Timing**: against another recogniser's times, only where the two agree; no word was timed by hand, and no one
  listened to the words the runs found suspect (a 0.80 s 你 "you" on Link Click; long interjections in Another World).
- **Every Cantonese judgement**: splits, readings, glosses, the spelling rules' choices and the Hong Kong name table
  were read by Claude, a non-native reader. No fluent listener or reader checked any of them, or the traditional
  catalogue's Taiwan usage.
- **Readings**: no test says whether a reading is right; each wrong one was found by reading a few dozen lines.
- **Names in a Latin translation**: recall measured on a list of public figures the table was extended from; the
  match never fired on real film.
- **Simplified Cantonese made traditional**: measured on native traditional text sent round, not on genuine simplified
  Cantonese subtitles.
- **The player**: the Link Click learnsub was drawn in both scripts through the site's rendering code, never opened in
  the player; Jyutping was drawn on the site only for three lines served from a fixture; no Cantonese job went through
  the real site and Convex, and no work was chosen on the form for one.
- **Breadth**: two Cantonese films and one Mandarin episode, in five-minute excerpts; one English episode for the
  glosses into Chinese. No other source language for the Taiwan gloss (Japanese names), and no genuine written-Cantonese
  subtitle track.
