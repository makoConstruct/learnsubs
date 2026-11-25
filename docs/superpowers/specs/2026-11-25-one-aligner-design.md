# One forced aligner for every spoken language: design

## Why

Supplied spoken-language subtitles (and Cantonese transcripts, whose transcriber gives no word times) are timed by a
CTC model: MMS-300m for 19 languages, whose weights are CC-BY-NC-4.0, and `reazon-ja` for Japanese. The site now takes
real money and is heading to commercial availability, so the non-commercial weights have to go. The owner's ruling
(2026-11-25): replace MMS for all spoken languages, remove it and every other superseded model entirely, some loss of
quality is acceptable, and get it into production.

A spike the same day (`/Users/jmz/git/learnsubs/work/aligner-replace/results.md`: tables, scripts, rerun commands)
found no loss to accept. Meta's Omnilingual ASR CTC model `omniASR_CTC_300M_v2` (Apache-2.0, one model for every
language, writes native-script characters, takes no language hint), run through the project's own `CtcAligner`
untuned, beat the production aligner's word starts on every film tried: within 100 ms of the transcriber's word times
they rose on all 14 films (English 90.3 -> 94.8 and 92.9 -> 97.1; Russian, Korean, Hebrew, Mandarin up 0.3 to 4.4
points; Japanese against `reazon-ja` up 4 to 7.5) and on the Cantonese clips of experiment E2 (94.2 -> 97.3, with
every word timed where MMS timed 96.9%). Line starts rose on 12 films and fell on two (Russian 89.9 -> 89.3 of 159
lines, Link Click S01E01 95.5 -> 94.5 of 419). Word ends as stored fell on most, until the tail below is added. The
input was each word as written, lowercased, its numbers spelled out; English's a-z spelling is its written form
(letters and apostrophes), and the two were measured to give the same times.

## Goals

- Every spoken language is aligned by one permissively licensed model. No non-commercial weights are downloaded, baked
  into an image, or loaded anywhere.
- MMS, `reazon-ja` and the parked Qwen forced aligner are removed: specs, streams, switches, tests, documentation, the
  site's mention of them.
- Timing no worse than today on the measured films (gates below), and the engine's rules that rest on "the model
  heard this word" keep working.
- A word the model has no characters for is timed from the audio around it, not from its neighbours' edges.

## Non-goals

- Word ends as the player shows them (`CtcAligner.finish` running a word on to the next): a display choice, measured
  in the spike, decided separately.
- Removing `Word.roman` and uroman: the line-length floor (`frames.shortest`), the debugger's comparisons and the
  quality tooling still read the a-z spelling. Only its use as the aligner's input goes.
- Regenerating published learnsubs. Layers made with the old aligners stay as they are.
- The site's cost estimator beyond what its tests tie to the model spec; it is recalibrated from real runs after
  release if the GPU time differs.
- The 1B model. It is one registry line away (see Approaches).

## Anti-goals

- A fallback path to MMS "just in case". The owner asked for removal; going back is a revert.
- A language quietly timed worse because nobody measured it: every one of the 20 is measured before it is routed.

## Constraints

- Weights load from safetensors only, at a pinned commit; never a pickle, never `trust_remote_code` (existing rule).
- `modal deploy` loads `serve.py` and `ctc/models.py` without torch.
- The CTC app's image pins its packages to `uv.lock` (`tests/test_pins.py`): torch 2.14.1, transformers 5.18.0,
  numpy 2.5.3.
- The relay refuses column ids at or beyond the model's outputs; anything synthetic (the `<star>`, the any-letter
  columns) is made by the client.
- Claude does not push or deploy. The first GPU run of the new model is after the owner pushes.
- Reworded site text needs the owner's yes on the exact English, and only English changes.

## Approaches

### How the model is loaded

1. **Meta's own library** (`omnilingual-asr` 0.2.0 on fairseq2). Its checkpoint is a `.pt` pickle from
   dl.fbaipublicfiles.com; fairseq2 pins torch 2.8.0 and numpy 1.x and has no wheels past Python 3.12. It cannot share
   an environment with the pipeline, so it would mean a second image with its own pins, no `--local` path, and a
   pickle. Rejected.
2. **The transformers port** (`OmniASRForCTC`, weights `hf-audio/omniasr-ctc-300m-v2`, Apache-2.0, safetensors).
   The class was merged to transformers main on 2026-11-16 and is in no release: using it means pinning the whole
   pipeline to a development commit of transformers. Rejected for the dependency, not the weights.
3. **The port's weights in the class the engine already uses** (chosen). The model is a plain wav2vec2-large: the
   port's 422 tensors are `Wav2Vec2ForCTC`'s under other names, plus one position-convolution weight that wav2vec2
   keeps as direction and length. Measured in the spike (`harness/port.py`): loaded this way under the project's
   pinned transformers 5.18.0, the log-probs match fairseq2's on four 34 s pieces of film, the best column the same in
   100% of frames and the largest difference 0.005 among log-probs over -10 (the stored tables are float16). No new
   dependency, no pickle, official Apache-2.0 weights pinned by commit, and `--local` works as it does today.

### Which model

The repository lists three families. The `W2V` models are the pre-trained encoders with no text output. The `LLM`
models put a language-model decoder on the encoder: better transcripts, but they write text a token at a time and
give no per-frame probabilities, so they cannot be used for forced alignment. The `CTC` models are the ones that can:
300M, 1B, 3B and 7B, each in a v1 and a v2 (a larger character table, lower error by the authors' account).

Chosen: **CTC 300M v2**, the one the spike measured. It already beats today's aligners, is the size of MMS (1.3 GB,
about 16x real time on a laptop CPU), and fits the T4 the app runs on. The 1B v2 was measured on the weakest film of
each of six languages before this was written. Word starts within 100 ms, 300M -> 1B: English 94.8 -> 96.1, Hebrew
94.1 -> 95.3, Japanese 96.2 -> 97.9, Korean 97.4 -> 96.8, Mandarin 96.4 -> 96.3, Russian 95.7 -> 96.0; line starts
moved between -1.5 (Mandarin) and +6.0 (Japanese, 184 lines). That is about half a point on average, up in four and
down in two, for twice the CPU time and three times the weights: not worth it now. The choice is one `ModelSpec`, so
moving to 1B later is a registry edit and a rerun of the gates.

## Design

### The registry (`learnsubs/ctc/models.py`)

One spec, key `omniasr-300m-v2` (the name layers record): `hf_id` `hf-audio/omniasr-ctc-300m-v2`, `revision`
`fb9c4942543c9f3dbfa09df7d448618dd47cd1b5`, Apache-2.0, blank 0, 10,288 outputs, stream `written`, 30 s pieces with
2 s of context and no padding (as the spike ran it), T4.

Removed: the `mms` and `reazon-ja` specs; the `commercial` field and `non_commercial_languages`; the
`LEARNSUBS_ALIGNER` switch and the runner's `--model`; `default_key` and the `align` field of a language's record
(Japanese's); `FULL_TABLE` (in `ctc/engine.py`). `REGISTRY` and `for_language` stay, with one entry, so the remote app's class-per-spec
loop, the relay and the layer records keep their shape and a later model is one more entry. (My call: a one-entry
registry over deleting the abstraction.)

### Loading (`ctc/engine.load_model`, `ctc/remote._download`, `streams.load_vocab`)

`load_model` reads the repository's `model.safetensors`, builds the `Wav2Vec2Config` from the tensors' own shapes,
renames the tensors (the map in the spike's `harness/port.py`), and loads them strictly: any tensor without a place,
or any place but `masked_spec_embed` left unfilled, is an error. The vocabulary is the repository's `vocab.json`.
Audio is normalised per piece as today (`piece_logprobs`), which is what the model expects.

### The target stream (`ctc/streams/written.py`)

One stream for every language: a word becomes the characters the model would write for it.

- The word as said where its file gave a reading (`Word.said`), else its core. Numbers spelled out in the language
  (`spaced.spell_numbers` with the record's speller and decimal mark; `zh._numerals` for Chinese and Cantonese).
- NFC, lowercased. Only letters and marks are targets, and an apostrophe inside a word; punctuation, hyphens and
  symbols are not (the model writes none). A Latin-script language is given its accents (the vocabulary has them);
  if one of them misses gate 9 as written and passes without its accents, that language's record says to drop them. Hebrew, Arabic, Persian and Urdu lose their vowel points first: the model
  writes them unpointed, as subtitles do. Other scripts keep their marks (an Indic vowel sign is a letter).
- A Han character the vocabulary lacks is tried in the other script's form (alignment only).
- Japanese keeps what `ja_reazon` does today, over the new vocabulary: NFKC, inline readings `水仙(すいせん)` taking
  the reading's span, a word with a character the vocabulary lacks read from its kana. How a digit is given (as
  written, or as its reading) is settled by measurement on the three Japanese films.
- **A character with no target is an any-letter token**, not a gap. Two extra columns the client adds beside the
  `<star>`, both `log(1 - p_blank)`, taken in turn (CTC parts a repeat by a blank). In the spike, with 10% of words
  hidden from the aligner, their starts within 100 ms went from 55.5 / 18.2 / 15.8% (English / Chinese / Korean: today's
  rule, a word starting where the one before ends) to 81.1 / 93.2 / 87.1%, the other words unchanged. A word whose
  number has no speller (Hindi, Urdu) gets them too, one a digit. The two columns are made from the blank column of
  the table the path runs on and take no part in the renormalisation below. They are no evidence of whose speech it
  is: they are left out of a word's score, and a word made only of them scores 0.0 (timed, not heard), so it counts
  as found for the line's frame and against the fit check's confidence, as an unheard word does. (My call.)

`mms_roman` and `ja_reazon` are removed (the latter's logic moves into `written`).

### Scores

The model is peaky and takes no language hint: in a noisy scene it writes nothing, or stray letters of another
script, yet the path still times the words. Raw, 59% of an English episode's words score under 0.1 and 216 of 462
lines count as heard (MMS: 31%, 384). So a word's score is taken from renormalised probabilities: each letter's among
the film's own columns, with the blank left out (`p / (1 - p_blank)` after a log-sum-exp over the kept columns). On
the same episode: 8% under 0.1, 415 lines heard; word starts move by under half a point on all 14 films.

The path itself runs on the table as the model gives it, which is what the headline figures were measured on; the
builder may run it on the renormalised table instead if the gates hold (they did within noise in the spike).

`HEARD`, the separation retry's `low_conf`, `job.check_alignment`'s confidence floor and `UNWRITTEN`, and the least
tokens a line needs to be judged (8 letters says little about a line of Han characters or Hangul) are set again on
this score, by the gates below. The spec carries what is the model's; the constants' comments say what they were
set on.

### Word ends

A CTC spike sits where a letter starts, so the path ends a word at its last letter's start: against the
transcriber's ends the new model's are a median 22 to 70 ms early (MMS: 14 early to 17 late). Left so, a line's last
word, which nothing runs on, ends early: within 100 ms of the transcriber's end in 57.8% of Link Click S01E01's lines
where MMS has 90.9%, 51.0% against 77.0% on Sebasi. So the spec carries a tail (`tail_s`, 0.06 to 0.08) added to each
word's path end before `finish` runs, no later than the next word's start. Simulated on the spike's output with
`finish`'s run-on as it is (`harness/ends2.py`), an 80 ms tail puts stored word ends within 100 ms at or above
production's on 11 of 14 films and within 1.4 points on the rest (Russian TEDx 86.3 against 87.7), and last words of
lines above production's on all 14 (Link Click 98.0, Sebasi 85.6, English 78.6 against 46.3). `finish` is otherwise
untouched.

### The file's shift

`estimate_offsets` takes the middle of the stretch of shifts that score alike. With the new model that lands late on
files whose cues are as short as their speech: the film median of (shift minus the shift that centres the
transcriber's words in the cue) is +0.146 s on a Hebrew talk, +0.095 and +0.056 on the Russian films (MMS: -0.019,
-0.026, -0.022), and 80%, 41% and 36% of their lines are then "first found before their cue" (MMS: 1%, 12%, 15%); the
fit check warns over 40% (`job.MAX_BEFORE_CUE`), so two films that fit would warn. Elsewhere the two agree within
0.06 s. Word times are right either way; the shift moves
a translation that shares the file's timing and feeds the warning.

This is fixed before release, measure first: find why (the candidates are the plateau's edges with one-frame spikes
and the line's own span ending at its last letter's start), then make the estimate agree with the model-free shift
(gate 3). If no change to the estimate reaches the gate, a line's shift is taken from its own found words (their
span's middle against the cue's) at the best-scoring shift, smoothed as now.

### Callers

- `align.py`: `make_aligner` loses `force`; `chunk_words`' comments and the Cantonese caps are checked against the
  new model (its unread characters are few: 5 of 6,224 in the clips). `yue._unread` and the letters Cantonese gave MMS
  go if nothing else reads them.
- `serve.py`: the engine strings name the new key and bump their markers; the image's pins are unchanged.
- `ctc/remote.py`: one class; `_download` bakes the safetensors and the vocabulary.
- `learnsubs/qwen_align.py` and its tests are deleted.
- Everything else that names a model key or forces one: `quality/timing_cli.py` (`force='mms'`) and
  `quality/context.py` (its `'mms'` label), `langs/__main__.py` (the generated table's default aligner),
  `source_timing.main` and `align.main`, `__main__.py`'s `--model` and docstring, and the tests that use the old keys
  (`test_relay.py`, `test_spend.py`, `test_source_timing.py` among them). A search for `mms`, `reazon` and `qwen_align`
  over the repository finds nothing but history (plans, specs, dated notes) when the work is done.
- `web/`: nothing but the estimator's tie to the spec (`tests/test_ctc_models.py`) and the site message below.
- Documents: README's alignment paragraph, DESIGN.md, `docs/language-support.md` (its generated table and the
  alignment sections gain the new figures; the old ones stay as history), `docs/source-selection.md`, ATTRIBUTIONS.md
  (Omnilingual ASR, Apache-2.0, with its copyright line).

### The site message

`site.ai.built` says "a forced audio timing aligner (Meta's MMS, or ReazonSpeech's wav2vec2 for Japanese)". Proposed
English, the only text that changes: "a forced audio timing aligner (Meta's Omnilingual ASR)". The other catalogues
keep their older sentence until a translation batch.

## Gates

Scored with the spike's harness against the transcriber's word times, through the committed code, on the CPU
(`--local`), from the debugger runs' inputs. "Production's" is the figure the old aligner gives through the same
harness (recorded in results.md before anything is removed).

1. **Loader:** the committed loader's log-probs against the spike's stored tables on four pieces: best column the
   same in at least 99.9% of frames, no difference over 0.01 among log-probs over -10.
2. **Timing:** within 100 ms of the transcriber's, on each of the 14 films: word starts no lower than production's
   and no more than a point under the spike's; line starts no more than 1.5 points under production's, and higher
   than production's on the 14-film mean; word ends as stored (after `finish`) no more than 1.5 points under
   production's; last words of lines no more than 3 points under production's. Cantonese clips: word starts at
   least 96%. (My call on the margins: the spike's two films under production on line starts are 1 and 4 lines.)
3. **Shift:** on each film the median of (shift minus the model-free shift) within 0.05 s, and the share of lines
   first found before their cue no more than 5 points over production's.
4. **Hidden words:** with 10% of words hidden, starts within 100 ms at least 78% (English S01E01), 90% (Link Click
   S01E01), 84% (Sebasi), the other words within half a point of unhidden.
5. **Heard:** on each film the share of judged lines counted heard is at least production's less 5 points; with a
   line's text swapped for another line's, at most 10% of words score `HEARD` or more.
6. **Fit check:** every film passes as it is; with a quarter of its lines put 5 s late it warns as today; Link Click
   S01E02's subtitles on S01E01's audio are refused.
7. **Invariants:** a debugger run of each of the 14 films, paid stages replayed from its cache, fails no invariant
   production's run passes.
8. **Production paths:** Cantonese through `chunk_words` on the two 300 s excerpts of 4a: word starts within 100 ms
   at least 98.0% and 92.0%, untimed words no more than 0.7% and 3.3%. Japanese with `align_said` on the three films,
   under gate 2.
9. **The other 13 languages** (ar, hi, ur, fa, es, tr, uk, id, pt, fr, de, sw, mi): eight FLEURS clips each, as the
   2026-10-20 check, against the transcriber's word times: median error no more than 40 ms, at least 93% of word
   starts within 100 ms and none more than 3 points under MMS on the same clips, no word left untimed. The earlier
   clips (`work/langeval/`) are gone: this downloads eight test-split clips a language from `google/fleurs` on the
   Hub (CC-BY-4.0, a few MB) and pays the transcriber for about 20 minutes of audio (about $0.05). MMS is run on them once, before it is removed. A language that misses is put to the
   owner before the cutover, not routed.
10. **Suites:** `./deploy --test` and `npm run check`, `npm test` in `web/` green.

After the owner pushes (the first GPU run): one debugger job a language through the relay; the GPU's emissions
against the CPU's (gate 1's bar); the GPU seconds and cost of a film, set beside the estimator.

## Rollout

- One push releases web and pipeline together (CI). The CTC app keeps its name; the deploy replaces its two classes
  with one. A job already running in an old pipeline container that reaches alignment after the CTC app is replaced
  calls a class that is gone and fails: push when no job is running.
- If `LEARNSUBS_ALIGNER` is set in the Modal secret `learnsubs`, it is ignored from then on; remove it at leisure.
- Going back is reverting the change and pushing.
- Not covered by CI, to tell the owner at the end: any Modal app named `learnsubs-qwen-aligner` or `learnsubs-mms`
  left from earlier work can be deleted by hand.

## Left to the builder

- The order of work, within: gates' production figures recorded first; the 13 languages measured before MMS is
  deleted; removal last.
- The values of `HEARD`, `low_conf`, the fit check's floor, the least tokens to judge a line, and `tail_s`, within
  the gates.
- Whether the path runs on the raw or the renormalised table.
- How a Japanese digit and a Cantonese number are given to the model.
- The shift fix's form, within gate 3.
- Test structure, following the existing `tests/test_ctc_*.py`.

## Known limits

- The yardstick is another recogniser's word times, on words where transcript and subtitle agree. No human-timed
  reference exists but CantoCaptions' line starts for Another World.
- Thirteen languages are judged on read speech only, as they were for MMS.
- The weights and code are Apache-2.0 and the released corpus CC-BY-4.0; no statement was found for the whole
  training mix.
- The engine's line rules (`align_lines`) were tuned on MMS and `reazon-ja` output; gates 2 and 7 are what says they
  still serve.
