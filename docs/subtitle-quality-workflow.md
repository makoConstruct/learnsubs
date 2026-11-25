# Development-only subtitle quality methods

`learnsubs.quality` is a separate, experimental path. Production creation does not
import it. Production uses its language-selected transcriber and retains its word
timestamps for generated transcripts. Supplied native subtitles still use CTC
alignment, by one model for every language (`omniasr-300m-v2` in
`learnsubs/ctc/models.py`), with nothing to choose and no UI toggle.

The reusable tools support two different tasks:

- **Reference construction:** carefully associate known-good native subtitle text
  with a translation, retaining exact character occurrences, SDH annotations,
  uncertainty and review history. Subtitle timings are absent from model prompts.
- **ASR-first timing experiments:** keep MAI or Scribe word occurrences and timing
  ownership. Supplied native subtitles are optional, untimed evidence for Japanese
  orthography/readings. Subtitle-only dialogue stays in `unmatched_native`; it
  never becomes a timed speech occurrence.

The old scene-specific runners, generated results, listening judgments and HTML
viewers are not part of this integration. Historical work remains on
`feat/association-reference-workflow` at `27591af`. Build future analysis views
from the reusable JSON artifacts as needed.

## Setup and credentials

Run from the repository root:

```sh
uv sync --locked
cp .env.example .env   # only when .env does not already exist
# Edit .env locally: OPENROUTER_API_KEY=...
uv run --env-file .env python -m learnsubs.credentials
```

The last command checks configuration presence without sending a request or
printing the key. `.env` is gitignored and is loaded explicitly by uv. Existing
process environment credentials and the legacy `./env` file are also supported.
Do not put secrets in `web/`, use `PUBLIC_`/`VITE_` prefixes, or copy them into
experiment records.

Keep input configurations, media and outputs under ignored `work/quality/` or
outside the checkout. The CLIs refuse tracked or nonignored output directories.
Artifact writes are immutable: a different result needs a new output filename.

## Reference workflow

An intake configuration records `sample_id`, `media_path`, `audio_stream`,
`clip_origin_seconds`, `language`, `split` (`development` or `heldout`), `scene`
and `tracks`. Paths are relative to the configuration file:

```json
{
  "sample_id": "scene-a",
  "media_path": "source.mkv",
  "audio_stream": 1,
  "clip_origin_seconds": 0,
  "language": "ja",
  "split": "development",
  "scene": {"start": 10, "end": 20, "context_start": 5, "context_end": 25, "family": "scene-a"},
  "tracks": {
    "native": {"path": "native.ass", "offset_seconds": 0},
    "english": {"path": "translation.srt", "offset_seconds": 0}
  }
}
```

`audio_stream` is the absolute ffmpeg stream index. Cue coordinates plus track
offsets use the same timeline as the scene. Boundary cues must be explicitly
included or excluded if they cross the selected scene; the importer explains
the required decisions. The corpus retains original subtitle bytes and hashes.
Development/heldout membership is enforced by scene family to prevent leakage.
The reference schema currently names target tracks `english` and `gloss`; it
is independent of production's v3 multilingual translation format.

```sh
uv run python -m learnsubs.quality import --config work/quality/intake.json
uv run python -m learnsubs.quality eligibility --sample REVISION --verdict accepted --reviewer NAME --note "Native text checked against audio"
uv run python -m learnsubs.quality request --sample ACCEPTED_REVISION --translation english --pass-id independent-a --model PROVIDER/MODEL
```

Each command prints the saved artifact path. Use the new revision produced by
eligibility review. Prepare a second request with a distinct `--pass-id` for an
independent annotation. Supply each request's `messages` to the chosen frontier
model independently; do not show either model the other answer.

`answer` imports raw semantic JSON plus an author JSON record
(`{"type":"model","identity":"PROVIDER/MODEL"}` or `type:"manual"`).
`compare` compares exact occurrence associations. `review` takes candidate
annotations and an explicit decision containing the final annotation,
alternatives, reviewer identity, rationale and unresolved spans. `freeze` accepts
reviewed records and produces an immutable reference with review tiers;
unreviewed model output is never gold. `evaluate` compares a frozen reference
with a manifest mapping `sample_revision:translation` to prediction paths.
Missing predictions count as missing, and unresolved reference spans are excluded
explicitly. Use each subcommand's `--help` for flags.

`tests/test_quality_cli.py` supplies a complete synthetic round trip;
`tests/test_quality_review.py` shows the review decision schema. These fixtures
test the contracts and are not linguistic benchmark evidence.

## Transcription and parsing

`quality.audio.extract_audio` fingerprints the source and extracts an immutable
mono 16 kHz PCM16 WAV. `transcribe_audio` sends either the whole clip or contiguous
chunks of at most 25 seconds, cut at quiet points after 15 seconds. It sends all
audio: **no voice-detection masking, native subtitle hints or subtitle boundaries**.
The resulting record retains model, request options, audio hash, raw chunk
responses, word/event metadata, original timeline origin and invalid-interval
diagnostics. Missing times are never filled in.

Example with an already extracted WAV:

```python
from pathlib import Path
import httpx
from learnsubs.quality.audio import transcribe_audio
from learnsubs.quality.provider import OpenRouter

with httpx.Client(timeout=180) as client:
    provider = OpenRouter(
        Path("work/quality/provider-mai"),
        model="microsoft/mai-transcribe-2",  # or elevenlabs/scribe-v2
        max_cost=1.0, max_calls=3, client=client,
    )
    result = transcribe_audio(
        Path("work/quality/audio.wav"), Path("work/quality/transcripts"),
        provider, origin=0, language="ja", chunking="whole-clip",
    )
    print(result["digest"])
```

Run a saved script with `uv run --env-file .env path/to/script.py`.
The provider helper caches requests and records billing. `max_cost` is a stop
threshold, not a hard provider charge ceiling: one call can exceed it.
Unknown billing or an interrupted call stops further paid requests. There are
no automatic POST retries. No model IDs or test budgets are production defaults.

`quality.parsing.validate_parsing` checks expression roles: dialogue, vocalization,
speaker label, sound effect, reading, display repeat and punctuation.
`spoken_units` retains subtitle **display windows** for analysis; those windows
are not acoustic boundaries and are not passed to the ASR-first policy.
`quality.ablation.compare_arm` compares transcription-only/native arms with
explicit occurrence mapping and missing/unresolved counts. Its analysis-only
`paginate` helper is separate from production's rendered-layout pagination.

## ASR-first timing and optional bounded alignment

```sh
# Exact ASR intervals, no acoustic model loading and no API request:
uv run python -m learnsubs.quality.timing_cli apply \
  --transcript work/quality/transcripts/TRANSCRIPT.json \
  --output work/quality/asr-baseline.json

# Prepare an untimed Japanese context request:
uv run python -m learnsubs.quality.timing_cli request \
  --transcript work/quality/transcripts/TRANSCRIPT.json \
  --sample work/quality/samples/REVISION.json \
  --output work/quality/context-request.json

# After independently obtaining the model's raw JSON answer:
uv run python -m learnsubs.quality.timing_cli apply \
  --transcript work/quality/transcripts/TRANSCRIPT.json \
  --sample work/quality/samples/REVISION.json \
  --answer work/quality/context-answer.json \
  --output work/quality/context-candidate.json
```

Answers must cover every ASR word exactly once, in order, without crossing
utterances. Expression intervals are the union of their original ASR word
intervals. Native evidence cannot add speech or supply times.

Japanese kana comparison, reading agreement and pronunciation targets live in
`quality/langs/ja.py`. These are experimental heuristics, including the current
0.75 reading-agreement gate. Unsupported enrichment languages retain ASR wording
and receive no Japanese reading rules.

For optional acoustic refinement, append `--strategy bounded --audio AUDIO.wav
--max-shift SECONDS --min-score SCORE`, using new output filenames. Both limits
must be chosen explicitly (shift: 0–1 seconds; score: 0–1). No universal values
are prescribed. The aligner's model runs **locally** only in this mode, with the
exact WAV fingerprinted by the transcript. It searches ASR-owned expression
windows and records model/code provenance. Low confidence, excessive movement,
missing pronunciation or introduced overlap fall back to the original ASR interval.
The same policy supports MAI and Scribe. For other languages, pronunciation
targets come from the existing production language tokenizer; native enrichment
is still unsupported. Japanese bounded alignment needs supported readings.

Timing outputs are marked experimental candidates. They are not accepted
directly by production or by the semantic reference freezer. Acoustic accuracy
still needs listening judgments and separately reviewed timing references.

## Production pagination

`web/src/lib/render/pagination.ts` is shared by playback, page navigation/repeat
and browser-generated ASS downloads. Its soft targets are seven seconds,
180 pixels on the 720-high reference canvas, and six rendered lines including
reading aids. It prefers source cue boundaries, punctuation (the sentence and
clause marks of `punctuation` in `learnsubs/langs/languages.json`, which the
pipeline cuts long transcript lines after) and speech gaps, then falls back to
safe word boundaries.

Pages change visibility only. Original words, timestamps, influence matrices
and highlight curves remain intact. A translation linked to words on several
pages appears on each relevant page; that is a repeated display, not duplicated
speech. Missing/overlapping word boundaries can leave an oversized group intact.
Unsplittable words are not cut or assigned invented times. RTL, inline readings,
furigana, pinyin and transliteration use the existing renderer.

This does not rewrite archived learnsubs or
alter the legacy Python `learnsubs.render` ASS renderer.

## Production ASR timestamp inheritance

`learnsubs/source_timing.py` handles transcription-only jobs and sections. It
keeps the existing transcription text and language tokenizer. Exact written-text
matches inside a cue's time window transfer MAI/Scribe word intervals to learner
words. A learner word spanning several ASR tokens takes their interval union;
several learner words inside one ASR token share that token's complete interval.
It does not interpolate, estimate offsets or call the aligner. Missing/ambiguous matches
remain untimed and are counted in the job log; a transcript with no usable
matching word timestamps fails explicitly. Reading aids remain available.

Both the hosted pipeline and default section runner retain CTC alignment for
supplied native subtitles, as does the standalone `python -m learnsubs.align`
command. The optional bounded experimental tool described above uses the same
model, locally. Existing archived files are not regenerated.
