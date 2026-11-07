# Qwen3-ForcedAligner for supplied subtitles: design

> **On hold (2026-11-07).** Per-cue Qwen was worse than MMS on ja/en in the spike (`work/qwen-aligner/spike/spike.md`). The CTC handler in `2026-11-07-ctc-handler-design.md` replaces it for now; Qwen stays here for the Chinese comparison.

## Why

`learnsubs/mms.py` aligns supplied subtitles with `MahmoudAshraf/mms-300m-1130-forced-aligner`, which is CC-BY-NC-4.0
(so is its base, `facebook/mms-300m`). That blocks commercial use. `Qwen/Qwen3-ForcedAligner-0.6B` is Apache-2.0 (code
too: `qwen-asr`, Apache-2.0) and, by its authors' benchmark, more accurate (33-53 ms average error against 101-246 ms
for NFA). It covers 11 languages, of which 9 are spoken languages of the site.

## Scope

In:

- A Qwen aligner for supplied subtitles in `zh ru en es ko pt ja fr de`. It is the default for those languages.
- The MMS path stays in the code and can still be chosen for those languages (see Routing).
- The other 10 spoken languages (`ar hi ur fa tr he uk id sw mi`) stay on MMS. They remain a licensing problem for
  commercial use; nothing in this change fixes that, and the docs say so.

Out:

- Generated transcripts: they already keep the transcriber's timestamps and never reach an aligner.
- `learnsubs/quality/` (internal tooling that scores MMS timing): stays on MMS.
- The site's job-cost estimator (`web/scripts/calibrate.ts`, flag `mms`): it prices alignment by whether the job has
  supplied subtitles. Qwen's GPU price differs a little; recalibrating is a separate step once there are real runs.
- Any attempt to make Qwen emit scores. It gives none (accepted, see Consequences).

## Routing

`align.backend(lang)` returns `"qwen"` when `lang.code` is in `QWEN_LANGUAGES`, otherwise `"mms"`. The environment
variable `LEARNSUBS_ALIGNER=mms` forces MMS for every language, and `--mms` does the same on the section runner
(`python -m learnsubs align`). `align.make_aligner(lang, remote)` returns the right object, and every caller
(`serve.py`, `source_timing.py`) uses it instead of constructing `Aligner` directly, so a Qwen job never downloads or
loads MMS weights.

`QWEN_LANGUAGES` maps our code to Qwen's language name: zh Chinese, ru Russian, en English, es Spanish, ko Korean,
pt Portuguese, ja Japanese, fr French, de German. Italian and Cantonese are supported by Qwen but are not spoken
languages here.

`ENGINES["align"]` becomes per backend (`align_engine(lang)`): `qwen3-forced-aligner-0.6b` or
`mms-300m-1130-forced-aligner`. `source_engine` records the one that ran.

## The Qwen app

`learnsubs/qwen_align.py` is a second Modal app, `learnsubs-qwen-aligner`, deployed with the other two: `pipeline` in
`web/scripts/deploy-release.ts` gains `learnsubs.qwen_align` in its list of apps (before `learnsubs.serve`, which
calls it by name). `modal deploy -m` imports the module with only `modal` installed, so `qwen_align.py` imports
`torch` and `qwen_asr` inside the Modal methods only, as `mms.py` does.

- **Image:** its own pins, not `uv.lock`'s. `qwen-asr==0.0.6` requires `transformers==4.57.6`, while the lockfile and
  the MMS image use `transformers==5.18.0`, so the two cannot share an environment. `tests/test_pins.py` keeps
  checking MMS and the pipeline against the lockfile; the Qwen image's pins are listed in `qwen_align.PACKAGES` with a
  comment saying why they are outside it, and a test checks that they are all `==` pins. The weights are baked into
  the image, as for MMS.
- **Remote only.** There is no `--local` CPU path for Qwen, because its dependencies cannot live in the project
  environment. `--local` with a Qwen language uses MMS (and says so). The real-audio check below uses a throwaway
  environment under `work/`.
- **GPU:** L4 with `bfloat16`, the dtype the model is published for (a T4 has no native bf16, and fp16 is unvalidated
  for this model). `qwen_align.USD_PER_S` is the L4's price, used for the spend record. Whether a T4 in fp16 is good
  enough is worth measuring later; it would be a two-line change.
- **Interface:** `Qwen.align(batch: list[tuple[bytes, str, str]]) -> list[list[tuple[str, float, float]]]`: for each
  window, FLAC audio, text and Qwen language name in; `(unit text, start s, end s)` out, relative to the window.

## Windows

The model handles at most 5 minutes of speech per call. `windows(cues, margin_s=4.0, max_s=240.0)` groups
consecutive cues so that each window's audio (first cue start - margin to last cue end + margin) is at most
`max_s`. A single cue longer than that gets a window of its own, clamped to the audio length. The 4 s margin covers the
subtitle shifts seen so far (up to 1.5 s, searched to 3 s by MMS) and absorbs drift inside the window. Windows are
independent, so drift does not accumulate. Text for a window is its cues' cleaned text joined by a space.

All windows go in one batched remote call per ~10 min of audio, as MMS does, and `gpu_seconds` is the wall-clock
time of the calls.

## From units to our words

Qwen tokenises the text itself (its own splitter per language, e.g. nagisa for Japanese and soynlp for Korean) and
returns units that need not equal our `Word`s. `qwen_align.assign(units, cues_words)` maps them back by characters:

1. Normalise each unit's text and each word's surface with `source_timing._key` (letters, numbers and marks, case
   folded), concatenate both sequences, and match them with `difflib.SequenceMatcher(autojunk=False)`.
2. Each matched character takes its unit's interval; a word's `start`/`end` are the min and max over its characters.
3. A word with no matched character stays untimed. `Aligner.finish` interpolates it between its neighbours as now.

No time gating is involved (unlike `inherit_timestamps`, which trusts the subtitle's own times, and so cannot be
reused: the subtitle times are exactly what may be wrong). Windows are matched separately, so a failure is local.
`stats` counts timed and untimed words.

## Output contract

`src_aligned.json` keeps its shape:

- Word `start`/`end` as above; `score` is `null` (Qwen gives no probabilities).
- A cue's `start`/`end` are the first word's start and the last word's end, or the subtitle's own times for a cue
  with no timed word.
- A cue's `offset` is its start minus the subtitle's start, so downstream code that reads it sees the real shift. It
  is not smoothed: Qwen places each cue from the audio, so there is nothing to smooth.
- `offset_stats` carries `cues_used`, `median` and `range` (as MMS's does, minus the smoothing figures), and `timing`
  carries `{"method": "qwen", "model": ..., timed_words, untimed_words}`, the way ASR-timed output does.
- Cached emissions (`emissions_*.pt`) are MMS-only and not written.

## Consequences (accepted)

For the 9 Qwen languages:

- No word confidence scores.
- No low-confidence retry on separated vocals: it is triggered by scores. A section that was fully separated
  (`vocals.wav` present, `--separate`) is still aligned on the vocals, as now.
- No uroman or other romanisation is used for alignment (Qwen reads native script). The tokenizer still produces
  `Word.roman`; it is simply not used here.
- The reading-aid step (`readings.annotate`) is unchanged and runs for both backends.

## Failure handling

- A window the model rejects or returns nothing for leaves its words untimed (and is counted in `stats`); the cues
  keep the subtitle's own times, as an unaligned MMS cue does.
- If every window fails (the app is down, or nothing matched), `align_section` raises, so the job fails and shows
  the error, instead of shipping subtitle times labelled as aligned.

## Testing

Offline unit tests (no model, no network):

- `windows`: grouping, margin, the 240 s cap, an over-long single cue, clamping to the audio length.
- `assign`: identical text, punctuation and case differences, a unit that splits one word into two, one that merges
  two, a word Qwen drops (stays untimed), repeated words (no cross-matching), Japanese without spaces.
- `backend` / `make_aligner`: each covered language goes to Qwen, the others to MMS, and `LEARNSUBS_ALIGNER=mms` and
  `--mms` override; a Qwen job never imports `mms` (as `test_pipeline` already checks for transcription-only jobs).
- `align_section` with a stub Qwen aligner: the output shape, `offset` values, `score` null, the all-windows-failed
  error.
- Engine strings, the spend record using the Qwen rate, and the pins test for the Qwen image.

Real model, once, locally (not in CI): one short clip (about 1 minute) in two languages (for example English and
Japanese) with its subtitles, on the CPU in a throwaway environment, to confirm the real output format
(time unit, how zh and ja are split) and that `assign` matches real output. I will say how long it takes before
starting it. The first run on Modal happens after you deploy; I cannot deploy.

## Rollout notes for you

- The pipeline deploy (CI, or `./deploy pipeline`) adds the app `learnsubs-qwen-aligner`; no new secrets or env vars. Modal needs the GPU
  (L4) enabled on the account, as for the T4.
- `LEARNSUBS_ALIGNER=mms` on the Modal pipeline app (the `learnsubs` secret or the app's env) is the switch back, if
  Qwen output looks wrong in production. I will tell you the exact command at the end.

## Open points to settle during implementation

- Whether `qwen-asr==0.0.6` runs with a torch version that has CUDA wheels on Modal; the image will pin what the
  throwaway environment test shows working.
- How Qwen splits Chinese and Japanese (characters or words) and whether it keeps punctuation as units. `assign` is
  written not to depend on either; the real-audio check confirms.
