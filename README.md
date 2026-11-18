# learnsubs

Animated bilingual subtitles for learning a language by watching. Each word of the spoken language
lights up while it's spoken. Each English word lights up in proportion to how much of its meaning
comes from the word being spoken at that moment.

A spoken language is its record in `learnsubs/langs/languages.json` (Japanese and Chinese also have a module in
`learnsubs/langs/`); see [Language support](docs/language-support.md) for the supported languages, what each uses
and what was checked for it. Older code uses `en` for the
translation side; a learnsub can hold translations in several languages.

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
Supplied native subtitles are aligned by a CTC model chosen per language in `learnsubs/ctc/models.py`, on a Modal T4 GPU
(about 2 cents per movie with MMS): run `uv run modal setup` once, and add a payment method on modal.com (needed for GPUs).
It deploys with the pipeline as the Modal app `learnsubs-ctc` (`./deploy pipeline`, or CI). `--local` runs it in-process
on the CPU instead (about 2x realtime with MMS, so ~1 h for a movie). Two models are registered: `mms` (MMS-300m) and
`reazon-ja` (ReazonSpeech wav2vec2, for Japanese; it writes less the longer its input, so it hears the audio in 5 s
pieces with 2 s of context and half a second of silence either side, where MMS hears 30 s ones). Japanese defaults to
`reazon-ja`: its weights are Apache-2.0, and it
was trained on ReazonSpeech, whose dataset terms are CDLA-Sharing-1.0 with a use clause under Article 30-4 of the
Japanese Copyright Act. MMS's weights are CC-BY-NC-4.0, so not for commercial use, and the other spoken languages still
default to it: Arabic, Chinese, English, French, German, Hebrew, Hindi, Indonesian, Korean, Māori, Persian, Portuguese,
Russian, Spanish, Swahili, Turkish, Ukrainian and Urdu (`models.non_commercial_languages`). `--model=KEY`
(`python -m learnsubs`) or `LEARNSUBS_ALIGNER=KEY` uses that model for every language. MMS stays registered for testing
and development whatever the defaults.

## Sources (`sections.json`)

Each source names the movie, its spoken language (`"lang"`) and where things are: `src_audio_stream`,
`en_audio_stream` (an English dub, optional), `src_sub_stream` / `tr_sub_stream` (subtitle tracks in the movie,
or null), or `src_subs` / `tr_subs` (external subtitle files; the translation in any language). Without native
subtitles, production uses the language-selected transcriber: MAI-Transcribe-2,
or Scribe v2 for Persian. Production selects non-silent audio and supplied
dialogue windows and rejects unsupported silent segments. A transcript segment is
cut into lines at the translation's line boundaries, placed by the segment's own
word times, and where the speech stops (1 s after a sentence's end, 1.5 s between any
two words), and a piece longer than `MAX_CUE_S` (7 s) at sentence ends, then
clause marks, in any script (`punctuation` in `learnsubs/langs/languages.json`); a
long piece with no punctuation is not cut further. A translation line doesn't cut an
opener of up to three letters off what it opens ("Well," and what follows within 1 s), nor a
phrase in two while it is being said (a cut at no mark with the next word within 0.35 s, when
the two pieces fit in a line; the cuts not made are noted, `transcribe.declined`), and a
line whose words take under 1.5 s and that ends at no mark (or an opener) is joined to the transcriber's next segment when
that follows within 0.1 s (the audio is sent in chunks, and a chunk's end can cut an
utterance); a short line that ends its sentence stays a line. Songs are not dialogue: what
is sung where the translation's ASS styles or its lines' notes (♪, or from "♪～" to "～♪")
say a song plays is not sent, and a stretch of five or more transcript lines over 45 s to
6 min that no translation line overlaps is left out as a song (none when a quarter of the
lines are in such stretches: the translation isn't a whole one). Nor is text on the screen:
a translation line all in capitals ("THE PREVIOUS DAY"; two different words or more, in a file
not written in capitals throughout: `text.on_screen`) makes no cut, supports nothing heard and
is no translation of what is said under it, though it is shown and paired as any line. This is separate from the full-audio,
ASR-first development path described above.

## Stages (`learnsubs/<stage>.py`, each runnable as `python -m learnsubs.<stage> [SECTION...]`)

| stage | what | output (`work/<section>/`) |
|---|---|---|
| extract | cut a 720p clip, the spoken-language audio, and the src and translation subtitles (ASR transcript when there are no src subtitles) | `clip.mkv src_full.wav src.srt tr.srt` |
| separate | isolate the dialogue with Kim's MelBand RoFormer (best vocal SDR in audio-separator). Slow on CPU, about 10x realtime. Off by default (`--separate`): word timings on the raw mix were as good on our test clips | `vocals.wav` |
| align | prepare learner-word timing and reading aids. Generated transcripts inherit ASR timestamps directly. Supplied native subtitles use CTC alignment (the language's model in `learnsubs/ctc/models.py`) and subtitle offset estimation on the raw mix, on Modal or locally with `--local`; `--separate` optionally uses vocals for that path | `src_aligned.json` |
| transcribe | MAI-Transcribe-2 via OpenRouter (Scribe v2 for Persian). Reports how much of each cue was heard, to flag subtitle text that doesn't match the speech | transcription cache and `compare.json` |
| pair | group src and translation cues that overlap in time into units. Translation cues are kept as written, with their line breaks, dialogue dashes and sound cues; what isn't spoken is shown but never asked about. A gloss keeps a line for each source line | `units.json` |
| influence | Jev merges neighbouring units whose translations cross (asked each way: one answer likely, and the two adding up to 0.8, so one barely likely answer alone merges nothing), then asks a Score question for every translation×src word pair whose cues overlap in time, asked from the src side only, phrased as word alignment ("in a word-by-word alignment of this translation, is the English word \"Y\" aligned with the Japanese word 「X」?"; as accurate as asking both ways at half the cost, and it tells repeated words apart). Each word is quoted with its neighbours (`ctx` mode) so look-alikes ("1" vs "01") stay apart | `units_merged.json influence_jev_ctx_srconly_aligned.json` |
| render | sharpen the influences (row/column competition, floor), ease them, and animate colour, opacity and weight per word. Lines that overlap in time are stacked, never drawn over each other. Also writes `<section>.timings.json`: timings and influences with each word given as character spans of its subtitle cue, and no subtitle text (`learnsubs/timings.py`). The site doesn't open it: the archive holds sealed layers (`learnsubs/layers.py`), which jobs write | `out/<section>.{ass,mkv,timings.json}` |

Experiments: `python -m learnsubs.llm_influence` (cheap-LLM baselines) and `python -m learnsubs.evaluate`
(compares against the frozen, hand-annotated set in `eval/B_kaworu/`).

## Debugger (`learnsubs/debug/`)

Runs a job's own code on a local film with the working tree's code and keeps every stage's output as a bundle
(`work/debug/<run>/bundle/`, described by `learnsubs/debug/schema.json`); see
`docs/superpowers/specs/2026-11-15-learnsub-debugger-design.md`.

```
uv run --env-file .env python -m learnsubs.debug FILM --confirm          # the tracks chosen as the Get page would, and why
uv run --env-file .env python -m learnsubs.debug FILM --from=60 --to=120 --source=transcript
uv run --env-file .env python -m learnsubs.debug FILM --run=NAME         # again, paying only for requests that changed
uv run python -m learnsubs.debug FILM --relay --cap=2 --from=60 --to=120 # paid with the deployed site's key, at most $2
uv run --env-file .env python -m learnsubs.debug serve [--port=3298]     # for the /debug page, on 127.0.0.1
uv run python -m learnsubs.debug jobs                                    # the deployed site's latest jobs and their IDs
uv run python -m learnsubs.debug FILM --job=ID                           # a job the site ran, from the debug artefact it stored
```

The flags change the choice: `--lang`, `--audio-track=N`, `--src-subs=N|FILE|none`, `--tr-subs=N|FILE|none`,
`--tr-language`, `--target`, `--source=subtitles|transcript|both`, and `--native`, `--learning` and `--originals=ja,en`
(the languages the work was made in: without them a film with audio in two languages may be a dub, and no
spoken-language subtitles are chosen). Supplied subtitles are aligned on the CPU (about half the audio's length). A run
prints the choice it starts on and, at a terminal, asks first (`--yes` doesn't); then it prints its stages as they
change, its bundle, whether it is sound and what it spent.

`--offline` pays for nothing, and needs no key: a paid answer is taken from the run's cache (`paid/`: one file an
answer, by its whole request), and a request that isn't there is not sent. The stage that needed it fails, saying how
many of its requests weren't in the cache; the stages before it are made, and a translation without its gloss or its
scores is skipped while the other goes on. It is how a change is validated without spending: run the film again
offline, and only what the change made the pipeline ask anew is missing. Not with `--relay`.

`--relay` needs no provider key here: the run's paid calls go through the relay on the pipeline's Modal app
(`learnsubs/relay.py`) with the deployed site's key, under a grant minted with the deploy key in the main checkout's
`env` (`web/scripts/debug-grant.ts`): `--cap=USD` (default 5, at most 50) for `--minutes=N` (default 60, at most 240).
Supplied subtitles are then aligned on the CTC app through the relay too, unless `--local-align`. Its spend is the
relay's estimate of each call, what it reports to the site, and the bundle marks it `estimated`. The relayed spend is
the site's: it counts toward the hourly cap and the alerts, shows on /console with no job, and stops at the site's
locks. When the relay refuses the grant (spent, locked, expired, or the site locked) the run ends with that error.

### Reading a run (pipeline rounds)

The commands a pipeline round is run with (`docs/superpowers/specs/2026-11-16-pipeline-rounds-design.md`, and the
project skill `pipeline-round`). Each reads a run's bundle and job directory as they are, stores nothing, prints text
about 120 columns wide or `--json`, and takes `--job=N` (default: the run's newest) and `--runs=DIR`. `RUN` is a
run's name or its directory.

```
uv run python -m learnsubs.debug score RUN [--against=prev|N|none]   # the scorecard; exit 1: an invariant failed, 2: a number got worse
uv run python -m learnsubs.debug decisions RUN [--rule=NAME] [--variant=V]   # every decision the stages traced, by rule
uv run python -m learnsubs.debug decisions RUN --against=prev|N [--rule=NAME]   # what the job decides that an earlier one didn't, and no longer does
uv run python -m learnsubs.debug disagreements RUN [--kind=K] [--note=N]     # the two sources' pairs that aren't equal
uv run python -m learnsubs.debug show RUN --at=M:SS[.s] [--span=S] [--variant=V]   # everything at a moment, in time order
uv run python -m learnsubs.debug corpus list                                 # the films, and the coverage map
uv run python -m learnsubs.debug corpus run [NAMES...] --offline             # each film from both sources, paying nothing
uv run --env-file .env python -m learnsubs.debug corpus run [NAMES...] [--budget=USD]   # the same, paid
uv run python -m learnsubs.debug corpus score [NAMES...]                     # a row a film; exits with the worst
uv run python -m learnsubs.debug corpus decisions [NAMES...] [--rule=NAME] [--against=prev]   # the rules, film by film
```

`score` (`learnsubs/debug/score.py`) says, for one job: each source's lines (how many, over the line limit, under
0.5 s, overlapping the next: as the file's own cues do, or made by alignment; anything unsaid left in shown text or
words); each translation's units and pages; what every rule decided, counted; the job's checks; the two sources
compared; the spend. Its invariants fail it outright: a valid bundle, no failed stage, no line over
`transcribe.MAX_CUE_S`, nothing unsaid in shown text (brackets of either width, a speaker label, an invisible format
character), no overlap alignment made, no transcript line dropped as a song over a dialogue line of the subtitles.
Every other number is compared with the job before it in the same run directory, unless the two were made from
different inputs: `MEASURES` in `score.py` is the one table of which way is better for each and how far it may move
the wrong way before the score says so. One of them is the debugger's own: the lines the bundle found no reason for
the start of, of which there should be none.

`decisions` lists what each rule did to each line, with the values it decided on and the English over the line, read
from the trace the stages write (`trace.note`): a rule that should be audited needs a note, and a note of a kind the
command doesn't know is listed under that kind's name. `--rule` with a name that matches none lists the rules a run
has. With `--against=prev` (or a job's number) it lists what changed between two jobs of the run, the counts first:
the decisions the newer job makes that the older didn't (made) and those it no longer makes (unmade), which is what
a change to a rule must be reported by. A decision is known by its rule, source and reason, the text it concerns and
what follows it, never by its time: one that only moved is the same, one whose reason changed is unmade and made,
and one whose text changed under it (a label the reader now takes out of the line) is listed apart, as the same
decision on a text that changed, with both texts. `disagreements` lists the pairs the comparison found different, only written
or only heard (other kinds and notes by `--kind` and `--note`), each with the line of both sources and the English.
`show` lists everything within some seconds of a moment: the file's cues and what the reader did to them, each
source's lines with their words (times, scores, readings) and their English, the translations' lines, units and
pages, the pairs that aren't equal and every decision made there.

`corpus` works on the film list, `corpus.json` in the films' directory (`$LEARNSUBS_MEDIA`, else `/Volumes/aux/test_media`;
outside git): an entry a film with its run's `name`, its `film` file, its `lang`, a `state` (`held-out` until a round
has audited it, then `tuned`), `vendor` and `format` (the coverage map is language by vendor by format), free
`notes`, and whatever its run must be told (`originals`, `srcSubs`, `trSubs`, `audioTrack`, `target`, ...). `corpus
run` makes each film from both sources into its run, one after another, and starts none once the films before it
have spent the budget (`--budget`; $3 for a paid run unless it says another); it never writes the list. `corpus
decisions` is `decisions` over every film, the held-out films first: with `--rule`, that rule's decisions on each
film; without, every rule's count by film (rules as rows, films as columns), which is the table of what each rule did
on the held-out films; with `--against=prev`, what each film's newest job made and unmade.

## Theme

The defaults are in `themes/default.json`. To override some of them, run
`python -m learnsubs.render --theme=mine.json`, where `mine.json` contains only the keys you want to change,
e.g. `{"show_src": false}`. `src_word_gap` (the space between spoken-language words) defaults to the language's
own: a hair space for Japanese, a normal space for French.
`show_above` (a language's reading aid over its words: furigana over kanji, pinyin; `above_size`) and `show_below`
(the spoken line again, romanised) are drawn only by the web renderer, from the readings in the archive's sealed copy;
`render.py` ignores them.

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
