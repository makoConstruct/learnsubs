# One record per language

2026-11-11. Item 5 of the project evaluation of 2026-11-10 (section 1.2 and 1.3).

## Why

A spoken language's facts are kept in up to six places by hand: `languages.json` (name, script, and three lists that
mirror the modules), `learnsubs/langs/<code>.py`, the aligner table in `learnsubs/ctc/models.py`, the number spellers
in `langs/spaced.py`, the reading-aid table in `web/src/lib/languages.ts`, and the catalogue tier list in
`web/scripts/catalogue.ts`. Seventeen of the nineteen modules are data written as code. The generic reading-aid
fields carry Japanese names (`Word.kana` holds Arabic vowel marks). Nothing records what evidence each language has.

## Outcome

- A language's facts are written once, in its record in `learnsubs/langs/languages.json`. Python, the site and Convex
  read that record.
- A new language written with spaces between words is one record and one fixture.
- Each role a language plays says what evidence it has.
- Nothing changes on screen, in a stored learnsub, or in any translatable text.

## The record

`languages.json` `languages.<code>` keeps `name`, `aliases`, `names`, `script`, `rtl`, `segmenter`, `font` and
`second`, and gains:

```json
"fa": {
  "name": "Persian", "aliases": ["fas", "per"], "names": ["Farsi"], "script": "Arab", "rtl": true,
  "site": "every",
  "spoken": {
    "iso3": "per", "quote": ["«", "»"], "uroman": "fas", "numbers": "num2words",
    "transcriber": "elevenlabs/scribe-v2",
    "hallucinations": "زیرنویس|ممنون که تماشا کردید|سابسکرایب",
    "aids": {
      "above": { "id": "vowels", "draw": "inline", "by": "llm", "ask": "its short vowels (zabar, zir, pish), …" },
      "below": { "id": "transliteration", "by": "llm", "ask": "a simple learner transliteration (Finglish) …" }
    },
    "checked": { "transcribe": "unscripted", "align": "read", "influence": "set", "aids": "unmeasured" }
  }
}
```

`spoken` (present: the pipeline can transcribe and align the language):

| Field | Meaning | Absent means |
|---|---|---|
| `iso3` | ISO 639-2 tag for mkv tracks | required |
| `quote` | how a Jev question quotes a word | `"` and `"` |
| `hallucinations` | regex of an ASR model's stock phrases over music and silence; `amara\.org` is added for spaced languages as today | required |
| `transcriber` | OpenRouter transcription model | `microsoft/mai-transcribe-2` |
| `align` | key in `ctc/models.py` `REGISTRY` | `mms` |
| `uroman` | ISO 639-3 code given to uroman, for a spaced language not written in Latin script | Latin spelling, accents removed |
| `numbers` | `num2words` (its language is the code) or `own` (a speller in `spaced.py`: Swahili, Māori) | numbers are left to the aligner |
| `fold` | letters replaced before cleaning (Urdu: Arabic forms of ي ك ى to the Urdu ones) | none |
| `aids` | `above` and `below`, see "Reading aids" | no aids |
| `checked` | see "Readiness" | required |

The top-level `transcribers` and `llmAids` lists go. The top-level `spoken` list stays as what it alone can say: the
order the home page lists the spoken languages in. Loading the registry fails unless that list names exactly the
languages with a `spoken` record.

### What stays code

- `langs/ja.py` and `langs/zh.py` keep `clean`, `tokenize`, `compare_key` and their numerals. They no longer build a
  `Lang`: `langs.get(code)` builds it from the record, taking those three functions from the module when one exists.
  `joiner`, `cue_sep`, `word_gap` and `cased` follow from the record's `segmenter` (a language not split by spaces
  joins with nothing, separates cues with an ideographic space and is uncased).
- `langs/spaced.py` keeps the shared tokenizer, romanisers and number spellers. `spaced.make` takes a record.
- The other seventeen modules are deleted. `langs.get` raises `ValueError` for a code with no `spoken` record.
- `ctc/models.py` loses `DEFAULT`. `for_language` and `non_commercial_languages` read `spoken.align`, importing
  `langs` inside the function: the aligner's container imports `models.REGISTRY` only and is not shipped the JSON.
- `learnsubs/quality/langs/` is a prototype with its own modules and is left alone.

## Reading aids

A spoken word has up to two aids for learners. They differ in where they are drawn, not in what they are (pinyin is a
romanisation, and is drawn over the word as textbooks set it):

- **`above`**: attached to each word. `draw` is `ruby` (over it: furigana, pinyin) or `inline` (in its place: the
  word with vowel or stress marks).
- **`below`**: the words again, romanised, as their own line under the spoken line (romaji, transliteration, Roman
  Urdu). The layout is unchanged: its own line breaks, each word lit with its written word.

Each has `id`, which names its label in the catalogue (`site.reading.<id>`: `furigana`, `pinyin`, `vowels`, `stress`,
`romaji`, `romanization`, `transliteration`, `romanUrdu`), and `by`:

| `by` | Who writes it | Languages |
|---|---|---|
| `module` | the language's tokenizer | ja (both), zh (`above`) |
| `aligner` | the aligner's romanisation (uroman) is shown | ko (`below`) |
| `llm` | `readings.py`, asked for `ask` in the prompt's words | ar, fa, he, hi, ru, uk, ur |

The `Aids` dataclass goes; `readings.py` reads `ask` from the record. The site derives `READING_AIDS`,
`transcriberOf` and `hasLlmAids` (some aid is `by: llm`) from the record.

### One pair of names

| Today | After |
|---|---|
| `Word.kana`, `Word.romaji` (and the `kana`/`romaji` keys of word dicts in work files) | `Word.above`, `Word.below` |
| `Aids.form`, `Aids.roman` | `aids.above.ask`, `aids.below.ask` |
| `ReadingAids` `above`, `line` | `above`, `below` |
| `readings.furigana`, `readings.romaji` (the viewer's switches, in `localStorage`) | `readings.above`, `readings.below` |
| theme `show_furigana`, `show_romaji`, `max_romaji_cols` | `show_above`, `show_below`, `max_below_cols` |
| `Block.furigana`, `romajiLines`, `romajiText` and the like in `render/` | `ruby`, `belowLines`, `belowText` |
| `spaced.make(romaji=True)` | `aids.below.by: "aligner"` |

A name stays where it means the Japanese thing itself: the `furigana` and `romaji` aid ids and their catalogue keys,
the furigana styles `ingest.py` and `subs/analyse.ts` find in ASS files, and everything inside `ja.py`.

The stored layer already holds a neutral `read` pair, so no format changes. A viewer's two switches are read once
from the old keys (`stored.above ?? stored.furigana`). Word dicts in a local `work/` folder from before the change
lose their aids on a rerun; jobs on Modal run to the end on the image they started with.

## Readiness

`checked` values are taken from what `docs/language-support.md` and the specs say was measured. Where the docs are
unclear, the lower level is recorded.

| Field | Values | Today |
|---|---|---|
| `spoken.checked.transcribe` | `film` (a film against its native subtitles), `unscripted` (about 20 clips of unscripted speech), `read` (FLEURS or Common Voice only) | `film`: ja. `read`: uk, id, mi. `unscripted`: the other fifteen |
| `spoken.checked.align` | `film`, `read` (8 FLEURS clips), `none` | `film`: ja (held-out excerpt, 2026-11-07). `none`: mi. `read`: the rest |
| `spoken.checked.influence` | `set` (the 14-pair set), `none` | `set` for all nineteen |
| `spoken.checked.aids` | `library` (written by code), `unmeasured` (LLM-written, no reference check) | `library`: ja, zh, ko. `unmeasured`: ar, fa, he, hi, ru, uk, ur. Absent where a language has no aids |
| `gloss` | `sample` (24 lines glossed and read by Claude, 2026-11-10) | sr, ka, sq, ga, lo, km, my, de, am, mn. Absent: not checked |
| `site` | `every` (kept in step with each English change) | the 20 of `EVERY_CHANGE`. Absent: brought up in batches |

`EVERY_CHANGE` in `web/scripts/catalogue.ts` is read from `site`. That every catalogue was written and read by Claude
with no fluent reviewer is said once, in the file's `_comment`.

Readiness is recorded and tested, and drives nothing a visitor sees.

## The doc

`python -m learnsubs.langs` prints a Markdown table of the spoken languages from the record: transcriber, aligner and
its input, numbers, aids, and the four `checked` values. `docs/language-support.md` "Per language" holds that table
between two marker comments, in place of the pre-build planning table, and a test fails when the doc and the
generator differ. The five Jev cells that hold MAI error rates (id, pt, ja, de, sw: written that way in the first
commit, and the run's output is gone) are marked as lost.

## Tests

- **Fixtures first.** Before any other change, `tests/langs/<code>.json` is written for each of the nineteen from
  today's behaviour: cleaning cases, a tokenised line (surface, core, aligner spelling, both aids), a number, the
  quote marks, the iso3, the transcriber, the aligner, a hallucination phrase that matches and a line that doesn't,
  and the aids prompt where an LLM writes them. `tests/test_languages.py` checks every fixture and requires one for
  every spoken language. The refactor must leave all nineteen passing unchanged, except for the key rename
  (`kana`/`romaji` to `above`/`below`), which is its own commit.
- **The registry:** the `spoken` list equals the set of `spoken` records; every `align` is a `REGISTRY` key; an aid
  `by: llm` has `ask` and no other has; every `checked` value is one of the table's.
- **The site:** `languages.spec.ts` holds the derived `READING_AIDS`, `transcriberOf` and `hasLlmAids` to today's
  values; `picked` carries the old switch names over; the catalogue checker's tier list equals today's twenty.
- The parity test `test_registry_matches_the_language_modules` goes with the mirrors it checked.

## Order of work

1. Fixtures from today's behaviour.
2. The record, and Python reading it; seventeen modules deleted.
3. The aligner table and number spellers read the record.
4. The site and Convex derive from the record.
5. The rename to `above`/`below`.
6. Readiness, the tier list, the generated doc.

Both targets deploy. `./deploy`'s `sources()` and the workflow's path filters gain `tests/langs` only if a web test
reads it (none is planned to).

## Not in this item

Script or region on a viewer's language (zh-Hant), loading subtitle fonts on demand, speaker-label cleaning, the
subtitle-language check, routing gloss models by readiness, showing readiness to visitors, and word-under-word
drawing of the `below` aid (the record could later carry it as a `draw` value).

## As built

Built as above, with these differences:

- **`word_gap` is a record field.** Japanese puts a hair space (U+200A) between words on screen and Chinese a plain
  space, so it doesn't follow from the segmenter. Japanese's record names it; a space where absent.
- **`models.default_key(code)`** replaces `models.DEFAULT`: the record's `align`, `mms` where it names none.
- **The theme key `furigana_size` is `above_size`.** It sizes the `above` aid drawn as ruby, pinyin as much as
  furigana. `reading_inline` keeps its name.
- **A cowatch film put on before the rename keeps its aids.** Its details, kept in the source's browser and held by
  its peers, name the aids `kana` and `romaji`; `parseLearnsub` reads those where the new names aren't there. A page
  still on the build before this one, watching with a page on this one, shows no aids until it reloads.
- **`docs/language-support.md` is a pipeline source** in `./deploy` and the workflow's filter, since a pipeline test
  holds its generated table to the records. It also gained the account of the ten glosses read on 2026-11-10.
- **Every hallucination pattern is compiled ignoring case.** Japanese's wasn't; it has no cased letters.

Checked: the offline Python tests (571) and the web tests (2,329) pass; the fixtures of the nineteen languages are
unchanged but for the two renamed keys; the final reviewer ran the old and new code side by side over 84 inputs per
language and found only the differences listed here; 12 browser tests of the reading switches and ASS export pass,
with a screenshot of ruby over a line below and of marks inline over a line below.
