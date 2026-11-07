# A unified CTC alignment handler, Japanese first: design

## Why

Supplied subtitles are aligned with MMS-300m (`learnsubs/mms.py`, `learnsubs/align.py`), whose weights are CC-BY-NC-4.0
(so is its base): no commercial use. Qwen3-ForcedAligner (Apache-2.0) was tried first and is on hold: it assumes the
text covers everything said in the audio, which subtitles do not (docs: `2026-11-07-qwen-aligner-design.md`, spike
results in `work/qwen-aligner/spike/spike.md`). MMS's design is what works: CTC emissions, a free `<star>` token at both
ends of each cue, per-cue alignment, and a per-cue shift search by path score. So keep that design and swap in
permissively licensed CTC fine-tunes, language by language.

Evidence (`work/ctc-ja/spike.md`, one 5-minute Ghost in the Shell excerpt, Japanese SDH, references MAI word times and
MMS): `reazon-research/japanese-wav2vec2-large-rs35kh` ("B", Apache-2.0, 35,000 hours of ReazonSpeech) is within 300 ms
of MAI for 90.2% / 93.3% of words (loose / strict mapping) against MMS's 85.8% / 89.2%, recovers +1.5 s, -1.5 s and
drifting shifts on 91.7-100% of cues, and runs 35 s of CPU per 5 minutes against MMS's 44. A harness generic over models
reproduced the old MMS output exactly (0 differences), so the refactor has a regression anchor.

The user accepted the ReazonSpeech dataset terms question (CDLA-Sharing-1.0, Japanese Copyright Act Article 30-4) for B.

## Scope

In:

- One generic CTC aligner (emissions, star column, per-cue alignment, shift search, finish) driven by a per-model spec.
- A registry from spoken language to (model spec, target stream). MMS is one spec with an a-z romanisation stream and
  stays the default for every language without a permissive model yet. Japanese moves to B.
- One Modal app, `learnsubs-ctc`, for all CTC models, MMS included. The old `mms.py` module and `learnsubs-mms` app are
  replaced by it (a hard cutover for the code and the app, as usual), but **MMS support stays**: it is a registered
  spec (`mms`, `commercial: False`) with its own class, routable for any language, kept for testing and development
  (comparisons, regressions, languages that have no permissive model yet). This is a deliberate exception to the
  hard-cutover rule: the *model* is not retired. Its tests stay in the suite.
- Emission column pruning: a film's table keeps only the blank and the columns its subtitles' targets use. That cuts
  a 3,003-column model to a few hundred to about 1,000 columns (measured 747-1,043 for Japanese, against 23 for
  MMS), about 1.5-2 GB in float32 for a 2 h film: within the pipeline container's memory for typical inputs, not
  for very long Japanese films (the memory limit and `MAX_MINUTES` are in `serve.py`).

Out:

- Other languages' models (each is its own comparison, later; English `wav2vec2-base-960h` is the easy next one) and
  the Qwen aligner (stays on hold; its Task 1 commit `c39959d` stays until the Chinese comparison).
- Fixing `ja.clean` for inline readings, duplicate SDH cue merging, `ja.read_number`'s rendaku (see Known items).
- The site's cost estimator.

## Components (`learnsubs/ctc/`)

- `models.py`: `ModelSpec` (frozen dataclass) and `REGISTRY: dict[str, ModelSpec]`, plus `for_language(code, force=None)`.
  Fields: `key` (the name recorded in layers), `hf_id`, `revision` (a commit, safetensors only), `license`,
  `commercial: bool`, `blank: int`, `star_lp: float = -2.0`, `min_tokens: int`, `low_conf: float`, `chunk_s = 30.0`,
  `context_s = 2.0`, `gpu = "T4"`, `usd_per_s`, and `stream` (the name of its stream). The three tuned settings differ per
  model: B's reading stream averages token probability 0.20 against MMS's 0.43, and B judged offsets on 63 cues
  against MMS's 75 at the same threshold.
- `streams/`: one module per stream. A stream turns a cue's `Word`s into target token ids:
  `targets(words: list[Word], vocab: Vocab) -> list[list[int]]`, one id list per word (empty when the word is not
  targeted). It gets the whole cue because inline readings need context. `Vocab` is the model's `vocab.json`
  (token -> id) loaded without `transformers`. Streams: `mms_roman` (today's `Word.roman` ids) and `ja_reazon`.
- `engine.py`: `CtcAligner(spec, vocab, remote)`: `plan_columns(cues_words)`, `emissions(audio, columns)` (a
  `(log-probs over the kept columns with the <star> last, frame seconds)` tuple; the aligner keeps the column map,
  also set with `set_columns` for a cached table), `targets(words)`, `path_logprob`, `estimate_offsets`, `align_cue`,
  and the static `finish`, moved from `align.py` unchanged in behaviour.
- `remote.py`: Modal app `learnsubs-ctc`.
- `align.py` keeps the orchestration (`align_section`, `realign_separated`, `main`) on top of the engine.

`REGISTRY` is the single list of what runs where: a test prints the spoken languages whose default spec has
`commercial: False`, and the README lists them (today everything but Japanese). MMS stays registered whether or not any
language defaults to it.

## Routing

`for_language(code)` returns the language's spec (Japanese -> B, others -> MMS). `LEARNSUBS_ALIGNER=<key>` (environment,
read at call time) forces one spec for every language (`mms` is the safety switch back), and `--model KEY` does the same
on the section runner. `--local` runs any spec on the CPU in-process, as MMS does today. `serve.ENGINES` loses its
single `"align"` entry; `serve.align_engine(lang)` returns the routed spec's `key` and `source_engine` records it. It
must not import torch (`modal deploy` loads `serve.py`), so the registry module imports only the standard library.

## Remote app

`learnsubs-ctc` has one Modal class per spec, generated from `REGISTRY` in a loop. Each has its own image: the shared
pip layer (`torch`, `transformers`, `soundfile`, `numpy`, `certifi`, pinned to `uv.lock`) plus the spec's weights
baked in at build, so each model scales to zero separately. Weights load with `Wav2Vec2ForCTC.from_pretrained(hf_id,
revision=..., use_safetensors=True)`; never `trust_remote_code`, never a pickle checkpoint.

Method `logprobs(batch, columns)`: for each piece, run the model, take `log_softmax` over the FULL vocabulary, then keep
only `columns` (the blank plus the ids the film's targets use) and return fp16, as `mms.py` does for all 31 columns.
Pieces are 30 s with 2 s of context and per-piece `(x - mean) / std`, trimmed back, exactly as in `mms.py`.
`align_section` builds the targets for every cue first (streams are cheap), takes the union of their ids, and sends it
with each batch. The `<star>` column is appended locally as now. The on-disk cache `emissions_<audio>_<key>.pt` stores
the kept columns and the column list, so a stale or mismatched cache is never reused.

## The Japanese stream (`ja_reazon`)

From the spike (all counted on 545 words):

- Per word: NFKC on `Word.core` (full-width digits and Latin otherwise become `<unk>`), lowercase Latin, then greedy
  longest match over the vocab. This equals `Wav2Vec2CTCTokenizer` on every word, so no `transformers` tokenizer is
  needed at runtime. Digits stay digits (ReazonSpeech captions write them).
- Drop `<unk>` (id 0 is B's blank, so it can never be a target) and the tokens `。 、 ? ! ▁`.
- A word with a character outside the vocab (here `祓`) is encoded from its `Word.kana` instead (100% timed, against
  99.8% with the character dropped).
- Inline readings such as `水仙(すいせん)` survive `ja.clean` in production (6.2% of cues in the excerpt) and become
  separate words, one holding the `(`. The stream targets only the reading inside `(...)`; the contiguous kanji words
  just before it get no targets, and after `finish` take the reading's span. (The unspoken kanji otherwise packs into
  1-2 frames before the reading.) Their cue text and the learner display are unchanged.
- Word ends are unreliable for B (24% of words come out 40 ms or shorter, because CTC output is peaky); starts are
  reliable. `finish` is unchanged and downstream keeps using starts.

A kana-reading stream (`Word.reading`) tied within 300 ms and recovered shifts best (96.9-100%); it is kept in the
harness as the fallback if the held-out excerpt prefers it, not built now.

## Output contract

`src_aligned.json` keeps its shape. `score` is the mean token probability as now; the separation retry uses the spec's
`low_conf`. `offset_stats` is unchanged. The layers' engine record names the spec key; the `audio` field stays the audio file's name.

## Validation gates

1. **Equivalence:** the engine with the `mms` spec reproduces the old pipeline on the recorded excerpt: identical word
   starts and offsets on the base, +1.5 s, -1.5 s and drift variants (the spike's harness already did this; run once
   again against the committed code, using the old code from git history). Not committed.
2. **Held-out Japanese:** before Japanese is routed to B by default, run B and MMS on an excerpt of Ghost in the Shell
   episode 2 (the held-out set in `work/quality-input/ghost-in-the-shell/README.txt`) with the same MAI reference
   (about $0.01 of MAI, asked first) and the same variants. B must stay within about 3 points of MMS's agreement with
   MAI and recover shifts on at least 90% of cues; if not, Japanese stays on MMS and the result goes to the user.
3. **Offline tests (CI, no torch):** registry and routing (every spoken language routes; the commercial list), stream
   functions on synthetic vocabularies and on real strings from the spike (digits, full-width, Latin, OOV, inline
   readings), column pruning (kept columns equal the full table's columns), and `align_engine`. The torch parts of the
   engine run in a test skipped without torch, on synthetic peaky emissions with known alignments.

## Known items (not part of this change)

- `ja.clean` leaves half-width `(reading)` forms in the cue text (shown to learners, counted as words).
- Duplicate SDH cues (identical text in consecutive cues) are mis-aligned by every aligner.
- `ja.read_number` gives `さんひゃく` for 300 (spoken `さんびゃく`); only kana targets are hurt.
- One excerpt, one film, one kind of track: the held-out gate narrows this; long films and non-SDH tracks stay untested.

## Rollout notes for the user

- The pipeline deploy creates `learnsubs-ctc` (with the `mms` class). `learnsubs-mms` is then unused; deleting it on
  Modal is optional housekeeping (an idle app costs nothing, see below), best done after the first successful prod job
  on the new app.
- No new secrets. `LEARNSUBS_ALIGNER=mms` in the Modal secret `learnsubs` switches every language back to MMS.
- Prod's first Japanese job is the first run of B on Modal's GPU; cost per film is unmeasured until then.
- Keeping several Modal apps or classes costs nothing while idle: Modal's pricing page says "Once your application has
  scaled down to zero containers you no longer get charged"; our classes scale to zero (`scaledown_window=10`, no
  `min_containers`). Starter allows 200 deployed apps. The pricing page does not say whether image builds are billed
  or whether images cost storage, so those are unknown; each class's image is rebuilt only when its pins change.
