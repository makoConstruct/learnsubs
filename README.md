# learnsubs

Animated bilingual subtitles for learning a language by watching. Each word of the spoken language
lights up while it's spoken. Each English word lights up in proportion to how much of its meaning
comes from the word being spoken at that moment.

Spoken-language methods live in `learnsubs/langs/`; see
[Language support](docs/language-support.md) for supported languages and their
tokenization, readings and transcription choices. Older code uses `en` for the
translation side; current v3 archives support translations in multiple languages.

```
uv sync
uv run python -m learnsubs                 # all sections in sections.json
uv run python -m learnsubs B_kaworu --from=pair
uv run python -m learnsubs --separate      # also isolate the dialogue before aligning (slow, off by default)
mpv out/B_kaworu.mkv
```

For local credentials, copy `.env.example` to a private `.env` in this repository
root and run Python commands with `uv run --env-file .env ...`. The key is also
read from the process environment or legacy `./env`. Check configuration without
sending a request using `uv run --env-file .env python -m learnsubs.credentials`.

Reusable development-only reference construction, ASR-first timing experiments
and their separation from production are documented in
[Subtitle quality workflow](docs/subtitle-quality-workflow.md). Browser playback
and ASS downloads now paginate long semantic groups without changing stored
timings or word associations.

Generated transcripts retain MAI/Scribe word timestamps without acoustic alignment.
Supplied native subtitles use the MMS aligner on a Modal T4 GPU (about 2 cents per movie): run `uv run modal setup` once, and add a payment
method on modal.com (needed for GPUs). It deploys with the pipeline (`./deploy pipeline`, or CI). `--local` runs it on the CPU instead
(about 2x realtime, so ~1 h for a movie).

## Sources (`sections.json`)

Each source names the movie, its spoken language (`"lang"`) and where things are: `src_audio_stream`,
`en_audio_stream` (an English dub, optional), `src_sub_stream` / `tr_sub_stream` (subtitle tracks in the movie,
or null), or `src_subs` / `tr_subs` (external subtitle files; the translation in any language). Without native
subtitles, production uses the language-selected transcriber: MAI-Transcribe-2,
or Scribe v2 for Persian. Production selects non-silent audio and supplied
dialogue windows, rejects unsupported silent segments and splits long cues using
word timing and translation boundaries. This is separate from the full-audio,
ASR-first development path described above.

## Stages (`learnsubs/<stage>.py`, each runnable as `python -m learnsubs.<stage> [SECTION...]`)

| stage | what | output (`work/<section>/`) |
|---|---|---|
| extract | cut a 720p clip, the spoken-language audio, and the src and translation subtitles (ASR transcript when there are no src subtitles) | `clip.mkv src_full.wav src.srt tr.srt` |
| separate | isolate the dialogue with Kim's MelBand RoFormer (best vocal SDR in audio-separator). Slow on CPU, about 10x realtime. Off by default (`--separate`): word timings on the raw mix were as good on our test clips | `vocals.wav` |
| align | prepare learner-word timing and reading aids. Generated transcripts inherit ASR timestamps directly. Supplied native subtitles use MMS CTC alignment and subtitle offset estimation on the raw mix, on Modal or locally with `--local`; `--separate` optionally uses vocals for that path | `src_aligned.json` |
| transcribe | MAI-Transcribe-2 via OpenRouter (Scribe v2 for Persian). Reports how much of each cue was heard, to flag subtitle text that doesn't match the speech | transcription cache and `compare.json` |
| pair | group src and translation cues that overlap in time into units. Translation cues are kept as written, with their line breaks, dialogue dashes and sound cues; what isn't spoken is shown but never asked about | `units.json` |
| influence | Jev merges neighbouring units whose translations cross, then asks a Score question for every translation×src word pair whose cues overlap in time, asked from the src side only, phrased as word alignment ("in a word-by-word alignment of this translation, is the English word \"Y\" aligned with the Japanese word 「X」?"; as accurate as asking both ways at half the cost, and it tells repeated words apart). Each word is quoted with its neighbours (`ctx` mode) so look-alikes ("1" vs "01") stay apart | `units_merged.json influence_jev_ctx_srconly_aligned.json` |
| render | sharpen the influences (row/column competition, floor), ease them, and animate colour, opacity and weight per word. Lines that overlap in time are stacked, never drawn over each other. Also writes the archive's file, `<section>.timings.json`: timings and influences with each word given as character spans of its subtitle cue, and no subtitle text (`learnsubs/timings.py`) | `out/<section>.{ass,mkv,timings.json}` |

Experiments: `python -m learnsubs.llm_influence` (cheap-LLM baselines) and `python -m learnsubs.evaluate`
(compares against the frozen, hand-annotated set in `eval/B_kaworu/`).

## Theme

The defaults are in `themes/default.json`. To override some of them, run
`python -m learnsubs.render --theme=mine.json`, where `mine.json` contains only the keys you want to change,
e.g. `{"show_src": false}`. `src_word_gap` (the space between spoken-language words) defaults to the language's
own: a hair space for Japanese, a normal space for French.
`show_furigana` (readings over the kanji, `furigana_size`) and `show_romaji` (the Japanese line again in romaji) are
drawn only by the web renderer, from the readings in the archive's sealed copy; `render.py` ignores them.

## Evaluation (hand-annotated gold, `eval/`)

Sections A (94 units) and B (45 units). Top-1 is the share of EN words whose brightest JA source is correct:

| method | top-1 A / B | Pearson A / B |
|---|---|---|
| Jev, `ctx` refs, "is \"Y\" aligned with 「X」" (default) | 0.93 / 0.93 | 0.87 / 0.83 |
| Jev, `ctx` refs, "how much does 「X」 contribute to \"Y\"" | 0.93 / 0.95 | 0.84 / 0.82 |
| Jev, numbered refs | 0.91 / 0.93 | 0.82 / 0.82 |
| Jev, prefix refs | – / 0.92 | – / 0.79 |
| DeepSeek V4 Flash, one call per unit | – / 0.62 | – / 0.64 |
| Qwen3-235B, one call per unit | – / 0.61 | – / 0.55 |

What the renderer applies on top (competition + floor + ease): Pearson 0.87 / 0.84, and false highlights
are halved compared with the ease curve alone.

## Web site

`web/`: the Learnsubs Archive, a SvelteKit app on Convex and Cloudflare. It opens a learnsub in the browser with the
viewer's copy of the video; a `.timings.json` file from the CLI doesn't open on the site. See `web/README.md`.
