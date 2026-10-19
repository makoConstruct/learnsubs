# learnsubs

Animated bilingual subtitles for learning a language by watching. Each word of the spoken language
lights up while it's spoken. Each English word lights up in proportion to how much of its meaning
comes from the word being spoken at that moment.

Supported spoken languages: Japanese (`ja`) and French (`fr`), one module each in `learnsubs/langs/`. Languages
written with spaces between words share `langs/spaced.py`, so adding one (Spanish, German…) is a few lines
like `langs/fr.py`. In code and file names the spoken language is `src` and the translation is `en`.

```
uv sync
uv run python -m learnsubs                 # all sections in sections.json
uv run python -m learnsubs B_kaworu --from=pair
uv run python -m learnsubs --separate      # also isolate the dialogue before aligning (slow, off by default)
mpv out/B_kaworu.mkv
```

For your own OpenRouter key, create a private root `.env` from [`.env.example`](.env.example), edit it
locally, and prefix Python commands with `uv run --env-file .env`. The
[local key setup instructions](docs/subtitle-pagination-lab.md#local-openrouter-key) include a check
that never prints or sends the key. Process environment values take precedence; the older `./env`
file remains supported when `OPENROUTER_API_KEY` is absent from the environment. An explicitly empty
key fails rather than falling back to another account.

The MMS aligner runs on a Modal T4 GPU (about 2 cents per movie): run `uv run modal setup` once, and add a payment
method on modal.com (needed for GPUs). The app deploys itself on first use. `--local` runs it on the CPU instead
(about 2x realtime, so ~1 h for a movie).

## Sources (`sections.json`)

Each source names the movie, its spoken language (`"lang"`) and where things are: `src_audio_stream`,
`en_audio_stream` (an English dub, optional), `src_sub_stream` / `en_sub_stream` (subtitle tracks in the movie,
or null), or `src_subs` / `en_subs` (external subtitle files). With no `src` subtitles, Whisper transcribes the
speech. The audio is cut in the gaps between EN cues, or around the speech Silero VAD finds when there are no EN
subtitles either (Whisper hallucinates over music and noise: "Merci." every few seconds in French). Whisper's long
segments are cut where the EN cues change, so each
EN line gets its own src line (neighbouring lines are often different speakers), then into sentence-sized cues. English subtitles are required from `pair` on.

## Stages (`learnsubs/<stage>.py`, each runnable as `python -m learnsubs.<stage> [SECTION...]`)

| stage | what | output (`work/<section>/`) |
|---|---|---|
| extract | cut a 720p clip, the spoken-language audio, and the src/EN subtitles (Whisper's transcript when there are no src subtitles) | `clip.mkv src_full.wav src.srt en.srt` |
| separate | isolate the dialogue with Kim's MelBand RoFormer (best vocal SDR in audio-separator). Slow on CPU, about 10x realtime. Off by default (`--separate`): word timings on the raw mix were as good on our test clips | `vocals.wav` |
| align | clean the SDH text (speaker labels, sound cues, inline furigana, duplicate cues), split it into learner-sized words (MeCab/UniDic for Japanese, spaces for French), romanize them, estimate the subtitle offset, then run CTC forced alignment per cue on the raw mix. The MMS-300m emissions come from Modal (`learnsubs/mms.py`), or the CPU with `--local`. With `--separate`, aligns on the vocals, or separates only the windows around low-confidence cues | `src_aligned.json` |
| transcribe | Whisper large-v3-turbo via OpenRouter. Reports how much of each cue was actually heard, to flag subtitle text that doesn't match the speech | `whisper.json compare.json` |
| pair | group src and EN cues that overlap in time into units. EN cues are kept as written, with their line breaks, dialogue dashes and sound cues; what isn't spoken is shown but never asked about | `units.json` |
| influence | Jev merges neighbouring units whose translations cross, then asks a Score question for every EN×src word pair whose cues overlap in time, asked from the src side only, phrased as word alignment ("in a word-by-word alignment of this translation, is the English word \"Y\" aligned with the Japanese word 「X」?"; as accurate as asking both ways at half the cost, and it tells repeated words apart). Each word is quoted with its neighbours (`ctx` mode) so look-alikes ("1" vs "01") stay apart | `units_merged.json influence_jev_ctx_srconly_aligned.json` |
| render | sharpen the influences (row/column competition, floor), ease them, and animate colour, opacity and weight per word. Lines that overlap in time are stacked, never drawn over each other. Also writes the archive's file, `<section>.timings.json`: timings and influences with each word given as character spans of its subtitle cue, and no subtitle text (`learnsubs/timings.py`) | `out/<section>.{ass,mkv,timings.json}` |

Experiments: `python -m learnsubs.llm_influence` (cheap-LLM baselines) and `python -m learnsubs.evaluate`
(compares against the frozen, hand-annotated set in `eval/B_kaworu/`).

## Theme

For interactive page-size and boundary experiments using existing subtitles, see the
[offline pagination lab](docs/subtitle-pagination-lab.md). It uses the web renderer and needs no API key.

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

`web/`: the learnsubs Archive, a SvelteKit app on Convex and Cloudflare. It rebuilds a learnsub in the browser
from a `.timings.json` file and the viewer's own subtitles. See `web/README.md`.
