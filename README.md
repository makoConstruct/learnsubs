# Learnsubs

[learnsubs.dreamshrine.org](https://learnsubs.dreamshrine.org)

Augmented subtitles that facilitate language learning through watching.

The primary feature is animated subtitles, where words flash as the corresponding words are spoken in the audio. There are also many other features.

## License

It's polyform noncommercial license. Not because we oppose commercial usage, but because if you want to use the technology commercially, you should have to talk to us, and in that case we will likely be able to come to a deal quickly and efficiently. If we ever fail in our duty to quickly and efficiently come to a deal, we commit non-bindingly to open sourcing.

The license's terms are in [LICENSE.txt](LICENSE.txt). Third-party code, data and models, and their licenses, are
credited in [ATTRIBUTIONS.md](ATTRIBUTIONS.md), which the site shows at
[/credits](https://learnsubs.dreamshrine.org/credits).

## Contributing

[CONTRIBUTOR AGREEMENT: have a lawyer check this section, or replace it with a link to a contributor license agreement
that contributors sign.]

By submitting a contribution to this repository (a pull request, a patch, or other code, data or text), you agree that:

- you wrote it, or otherwise have the right to submit it under these terms;
- [LICENSOR NAME] may use, copy, change and distribute it, and license it to others under any terms, including
  commercial ones, as well as under the PolyForm Noncommercial License that the rest of the project is under;
- you keep the copyright in it, and this grant can't be withdrawn.

## navigating

A spoken language is its record in `learnsubs/langs/languages.json` (Japanese, Chinese and Cantonese also have a
module in `learnsubs/langs/`); see [Language support](docs/language-support.md) for the supported languages, what
each uses and what was checked for it. Older code uses `en` for the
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

Generated transcripts retain MAI/Scribe word timestamps without acoustic alignment; Cantonese's, whose transcriber
gives no word times, are timed by the aligner below.
Supplied native subtitles are aligned by one CTC model for every spoken language, Meta's Omnilingual ASR 300M CTC model
(`omniasr-300m-v2` in `learnsubs/ctc/models.py`; weights `hf-audio/omniasr-ctc-300m-v2`, Apache-2.0, pinned by commit
and read from their safetensors), on a Modal T4 GPU: run `uv run modal setup` once, and add a payment method on
modal.com (needed for GPUs). What a movie costs on the GPU with it is measured after its first GPU run; with MMS, the
aligner before it, it was about 2 cents. It deploys with the pipeline as the Modal app `learnsubs-ctc`
(`./deploy pipeline`, or CI). `--local` runs it in-process on the CPU instead (about 16 times real time on an Apple M4's
CPU: 121 s for a 32-minute episode). It writes native-script characters and takes no language hint, so each word is
given to it as written (`Word.written`: lowercased, numbers spelled out, letters and marks only, with digits no speller
wrote out and an apostrophe inside a word; Japanese with its readings and a kana fallback), and a character its
vocabulary lacks is timed from the audio as any letter. No other model is registered and nothing chooses one: MMS
(CC-BY-NC-4.0 weights, not for commercial use) and `reazon-ja` were removed on 2026-11-25, with `--model`,
`LEARNSUBS_ALIGNER` and the list of languages whose aligner was non-commercial; see [Language
support](docs/language-support.md) for what was measured.

## Sources (`sections.json`)

Each source names the movie, its spoken language (`"lang"`) and where things are: `src_audio_stream`,
`en_audio_stream` (an English dub, optional), `src_sub_stream` / `tr_sub_stream` (subtitle tracks in the movie,
or null), or `src_subs` / `tr_subs` (external subtitle files; the translation in any language). Without native
subtitles, production uses the language-selected transcriber: MAI-Transcribe-2,
or Scribe v2 for Persian. MAI's provider, Azure, is asked not to mask words (its profanity filter wrote
swear words, and Vietnamese mong "to hope", as asterisks: `transcribe.PROVIDER_OPTIONS`). Production selects non-silent audio and supplied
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
lines are in such stretches: the translation isn't a whole one). So is a line no translation line
overlaps that is sounds alone (嗯 "mm", 啊 "ah": the language's `cry`, Chinese's; not a call, 嘿 "hey",
nor a sound that asks, 啊？) or, in a language not written in Latin letters, all in them ("Yes." in a
Cantonese film), once fragments are joined (`transcribe.stray_lines`). It is skipped without a whole
translation (as songs are), for a line in a gap of more than 90 s between the translation's lines either
side of it (a part it doesn't translate, the film's opening), and, for Latin letters, when the
translation's own lines are mostly Latin (English subtitles leave English said in the film without a
line). Nor is text on the screen:
a translation line all in capitals ("THE PREVIOUS DAY"; two different words or more, in a file
not written in capitals throughout: `text.on_screen`) makes no cut, supports nothing heard and
is no translation of what is said under it, though it is shown and paired as any line. This is separate from the full-audio,
ASR-first development path described above.

## Stages (`learnsubs/<stage>.py`, each runnable as `python -m learnsubs.<stage> [SECTION...]`)

| stage | what | output (`work/<section>/`) |
|---|---|---|
| extract | cut a 720p clip, the spoken-language audio, and the src and translation subtitles (ASR transcript when there are no src subtitles) | `clip.mkv src_full.wav src.srt tr.srt` |
| separate | isolate the dialogue with Kim's MelBand RoFormer (best vocal SDR in audio-separator). Slow on CPU, about 10x realtime. Off by default (`--separate`): word timings on the raw mix were as good on our test clips | `vocals.wav` |
| align | prepare learner-word timing and reading aids. Generated transcripts inherit ASR timestamps directly. Supplied native subtitles use CTC alignment (the one model in `learnsubs/ctc/models.py`) and subtitle offset estimation on the raw mix, on Modal or locally with `--local`; `--separate` optionally uses vocals for that path | `src_aligned.json` |
| transcribe | MAI-Transcribe-2 via OpenRouter (Scribe v2 for Persian). Reports how much of each cue was heard, to flag subtitle text that doesn't match the speech | transcription cache and `compare.json` |
| pair | group src and translation cues that overlap in time into units. Translation cues are kept as written, with their line breaks, dialogue dashes and sound cues; what isn't spoken is shown but never asked about. A gloss keeps a line for each source line | `units.json` |
| influence | Jev merges neighbouring units whose translations cross (asked each way: one answer likely, and the two adding up to 0.8, so one barely likely answer alone merges nothing), then asks each spoken translated word which src word it is aligned with, and each src word which translated word ("in a word-by-word alignment of this translation, which Japanese word is the English word \"Y\" aligned with?"), offering the words whose cues overlap in time and a no-word option, and keeps the pairs the answers claim (`claims` mode, `learnsubs/claims.py`). A word left with no pair is then given a host, a word of its own side it serves (the word before it in Japanese, a short list of Chinese particles by direction, otherwise one more question a word), and the hosts it is sure of join words into the unit's groups: the words that go together, which the player shows in colours of their own when the film is paused, or the whole time in its Advanced view (`learnsubs/groups.py`). Then, still within the stage, the line gloss's model writes a short gloss of each spoken word in the translation's language, which the player shows under the word in the same views (`learnsubs/wordgloss.py`: batches of 20 lines, a Japanese or Chinese word that plays several roles asked about with the roles to choose between (told in the translation's own language: `learnsubs/langs/noted/`), best effort, so a translation whose glosses fail is published without them; about a fifth of a cent a translation on a 1,300-word film, which took 72 s with them against 40 s without, its scores already made). On the hand-annotated sets' unseen parts, as the player shows them, it lights 8.9% of the translated words that have no source where a Score question for every pair lit 38.9%, and 94.7% of sure links where that lit 97.8%, at a little over half its cost with the host questions (56% over the twelve sets' units, 61% on a whole film) (that mode is still selectable as `ctx_srconly_aligned`; see Evaluation below). Each word is quoted with its neighbours (`ctx` mode) so look-alikes ("1" vs "01") stay apart | `units_merged.json influence_jev_ctx_claims.json groups_jev_ctx_claims.json glosses.json` |
| render | sharpen the influences (row/column competition, floor), ease them, and animate colour, opacity and weight per word. Lines that overlap in time are stacked, never drawn over each other. Also writes `<section>.timings.json`: timings and influences with each word given as character spans of its subtitle cue, and no subtitle text (`learnsubs/timings.py`). The site doesn't open it: the archive holds sealed layers (`learnsubs/layers.py`), which jobs write | `out/<section>.{ass,mkv,timings.json}` |

Experiments: `python -m learnsubs.llm_influence` (cheap-LLM baselines), `python -m learnsubs.evalsets score` (judges
any method's scores against the hand-annotated sets in `eval/`; see Evaluation below).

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
`--tr-language`, `--target`, `--target-region=TW` (a Chinese gloss in Taiwan's words and traditional characters),
`--source=subtitles|transcript|both`, and `--native`, `--learning` and what the Get page knows of the work once it is
chosen: `--originals=ja,en` (the languages of its native titles: without them a film with
audio in two languages may be a dub, and no spoken-language subtitles are chosen), `--stated=yue` (the languages
Wikidata states it was made in, which decide over `--originals`) and `--made-in=Q8646` (its countries of origin by
Wikidata id, which choose between a simplified and a traditional Chinese track). Before choosing, the debugger reads
the text of every text subtitle track, as the Get page does, so a Chinese track's text decides whether it is written
Chinese or written Cantonese; an image track, or one that can't be extracted, is chosen by its tag. Supplied
subtitles are aligned on the CPU (about a sixteenth of the audio's length on an Apple M4). A run prints the choice it
starts on and, at a terminal, asks first (`--yes` doesn't); then it prints its stages as they change, its bundle,
whether it is sound and what it spent.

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
A run of both sources also reports `stray.unheard`, a check with no limit: the transcript's lines left out as sounds
alone or Latin letters (`transcribe.stray_lines`) over a subtitle line that no kept line is heard under, listed under it.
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
`notes`, and whatever its run must be told (`originals`, `stated`, `madeIn`, `srcSubs`, `trSubs`, `audioTrack`,
`target`, ...). `corpus run` makes each film from both sources into its run, one after another, and starts none once
the films before it have spent the budget (`--budget`; $3 for a paid run unless it says another); it never writes the
list. `corpus decisions` is `decisions` over every film, the held-out films first: with `--rule`, that rule's decisions on each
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

Eight sets of units frozen as the pipeline made them, each translated word linked by hand to the spoken words of its
unit it comes from (`learnsubs/evalsets/`; `docs/superpowers/specs/2026-11-21-alignment-eval-sets-design.md`). A
link is sure (any careful reader would draw it) or possible (defensible, and a careful reader could differ); a word
with neither has no source; a unit the annotators can't judge is unsure, kept and not scored. The rules are in
`eval/GUIDELINES.md`.

The four main sets, Japanese and Chinese into English, each as a gloss and as supplied English subtitles, have a tune
part of 60 units and an unseen part of 40 from other films: Japanese tune from Ghost in the Shell S01E01 and S01E02
and Hanamaru Morning Radio E01, unseen from Chainsmoker Cat S01E01; Chinese tune from Link Click E01 and E02, unseen
from E03, the same show. The four check-only sets have 30 units: English into a Chinese gloss (Alice and Steve E01
and E02), and Japanese into German, Spanish and Korean glosses, made by glossing and pairing Ghost in the Shell
S01E02's stored source lines (`make`), with Jev asked afresh about the drawn units. A tune part may be looked at and
fitted to; unseen and check-only parts are for confirming a result, check-only for whether it holds outside English.
The three Japanese check-only sets are made from Ghost in the Shell S01E02, a film of the Japanese tune part, and
share some spoken lines with it: they say whether a result holds outside English, not whether it holds outside the
fitted film; `en-zh-gloss` (Alice and Steve) shares no film with any tune part.

Units were drawn at random (the seed is in each `units.json`) from the newest job of stored debugger runs, about half
from each source. The sets were annotated on 2026-11-21 by two blind passes, Claude Fable 5.2 and Claude Opus, neither
seeing Jev's scores or the other pass, and settled by the rule in `eval/GUIDELINES.md` (sure where both say sure,
possible where either drew a link); the passes are kept beside the settled links (`eval/<set>/passes/`,
`links.json`). The passes differ on 5% (Japanese to Korean) to 18% of a part's translated words, and on 25.1% in the
Chinese supplied set's unseen part (62 of 247), where 61 of the 62 differ only in possible links or in whether a link
is sure or possible. Both annotators are of one model
family, which raises their agreement and would favour a method of the same family. Seven of the 520 units are unsure.

```
uv run python -m learnsubs.evalsets score SET... [--scores=FILE,...]   # free and offline; Jev's eval/<set>/jev.json unless --scores
uv run python -m learnsubs.evalsets page SET [--limit=N]               # a page of the set's units and links, to check by eye
uv run python -m learnsubs.evalsets tiers SET... --scores=FILE,...     # words connected right, by the method's tiers
uv run python -m learnsubs.evalsets groups SET... [--scores=FILE,...]  # words judged by a claims mode's groups; eval/<set>/ctx_claims.json unless --scores
uv run --env-file .env python -m learnsubs.evalsets ask SET... [--mode=MODE]  # asks Jev (paid), writes eval/<set>/<MODE>.json
```

A score file is `{"method": NAME, "cost": USD | null, "scores": {unit id: matrix[translated word][spoken word]}}`,
scores in 0..1, as an influence file holds them. Over the spoken translated words of scored units:

- **top-1**: of words with a sure link, the share whose brightest spoken word is a sure link (the command also prints
  the share whose brightest is only possible). Where cells tie for brightest, any sure one is a hit; `top1_tied`
  counts the hits whose brightest also hold a cell that is not a sure link: a method with few score levels can reach
  top-1 through ties, and the count shows it (Jev ties once in the eight sets; the annotators, each pass scoring 1 on
  every sure link, for 1% to 3% of a set's words, where one pass gave a word two sure sources and the other one).
- **sure found**: of all sure links, the share lit (at or over the 0.2 floor): what top-1 misses where a word has two
  sources.
- **no source lit**: of words with no source, the share with any spoken word lit.
- **lit on no link**: of all lit cells, the share that are neither sure nor possible.

No sure link sits on a pair the pipeline's mask leaves unasked, in any set (the command's `sure_masked` column counts
them).

The scores are judged rendered, as the renderer shows them (repeated words paired in order, the theme's row and
column competition, its floor and ease); the command prints each row raw beside it. "Against settled" is the
headline. The settled links are made from both passes, so a method agrees with them more than with either annotator
alone: the "one annotator" rows score it against pass a and against pass b and average the two, and the annotators'
row, each pass scored as a method against the other, is the ceiling, read only against a method's "one annotator"
row (Jev's top-1 there is up to 2 points under its settled one). The annotators' top-1 is near 100% because they
almost never differ on which word is a word's source outright; their sure found is where they differ.

Jev (`ctx_srconly_aligned`, rendered, against settled), and the annotators one against the other:

| set | part | units (unsure) | top-1 | sure found | no source lit | lit on no link | annotators top-1 / sure found |
|---|---|---|---|---|---|---|---|
| `ja-en-gloss` | tune | 60 | 98.4% | 98.9% | 31% (15 of 48) | 19.0% | 100.0% / 95.1% |
| | unseen | 40 | 96.3% | 100.0% | 59% (10 of 17) | 25.1% | 100.0% / 94.9% |
| `ja-en-supplied` | tune | 59 (1) | 96.7% | 97.8% | 31% (16 of 51) | 21.9% | 99.6% / 93.6% |
| | unseen | 40 | 97.3% | 98.4% | 47% (8 of 17) | 29.2% | 100.0% / 93.2% |
| `zh-en-gloss` | tune | 60 | 98.2% | 99.3% | 43% (6 of 14) | 16.7% | 100.0% / 96.7% |
| | unseen | 40 | 96.8% | 99.5% | 38% (6 of 16) | 14.2% | 100.0% / 97.0% |
| `zh-en-supplied` | tune | 59 (1) | 96.7% | 99.5% | 16% (5 of 32) | 20.2% | 100.0% / 95.0% |
| | unseen | 37 (3) | 96.8% | 96.9% | 16% (5 of 32) | 20.7% | 100.0% / 92.5% |
| `en-zh-gloss` | check | 30 | 97.1% | 98.9% | 67% (2 of 3) | 19.3% | 100.0% / 96.6% |
| `ja-de-gloss` | check | 28 (2) | 96.1% | 96.4% | 50% (7 of 14) | 22.9% | 100.0% / 94.4% |
| `ja-es-gloss` | check | 30 | 98.4% | 97.7% | 28% (7 of 25) | 24.4% | 100.0% / 94.5% |
| `ja-ko-gloss` | check | 30 | 99.2% | 94.0% | – (none) | 13.2% | 100.0% / 98.9% |

Jev's answers cost $7.90 to $9.30 a million word pairs (a stored job's cost shared out by its pairs; for the
three made sets, what asking cost).

The claims mode (`ctx_claims`, the pipeline's default: one choice question for each spoken translated word and one
for each spoken word, the pairs the answers claim kept; `ask` wrote each `eval/<set>/ctx_claims.json`),
rendered, against settled, on the same units:

| set | part | top-1 | sure found | no source lit | lit on no link |
|---|---|---|---|---|---|
| `ja-en-gloss` | tune | 98.0% | 96.4% | 19% (9 of 48) | 7.1% |
| | unseen | 96.9% | 96.0% | 12% (2 of 17) | 6.6% |
| `ja-en-supplied` | tune | 98.1% | 96.6% | 14% (7 of 51) | 8.7% |
| | unseen | 98.2% | 95.9% | 6% (1 of 17) | 8.2% |
| `zh-en-gloss` | tune | 97.1% | 97.5% | 0% (0 of 14) | 4.0% |
| | unseen | 97.3% | 96.8% | 12% (2 of 16) | 4.4% |
| `zh-en-supplied` | tune | 95.6% | 98.4% | 3% (1 of 32) | 5.8% |
| | unseen | 94.7% | 93.9% | 0% (0 of 32) | 7.8% |
| `en-zh-gloss` | check | 98.8% | 97.8% | 67% (2 of 3) | 4.2% |
| `ja-de-gloss` | check | 96.1% | 97.3% | 29% (4 of 14) | 7.7% |
| `ja-es-gloss` | check | 97.6% | 96.2% | 20% (5 of 25) | 9.5% |
| `ja-ko-gloss` | check | 99.2% | 95.6% | – (none) | 3.6% |

Over the unseen parts of the four main sets and their four harder sets (`-x`) together, it finds 94.7% of sure links
where the pair questions found 97.8%, lights 8.9% of the words with no source (14 of 157) where they lit 38.9%, puts
6.7% of its lit cells on no link where they put 24.5%, and its top-1 is the same, 96.2%: what it loses is second
sources (a particle, a word of a phrase that renders one word), not a word's main source. Its answers cost $4.10 to
$5.00 a million word pairs with the host questions that make its groups, 51% to 64% of the pair questions' on the same
units (56% over the twelve sets; the two directions alone are 46%). A whole film made both ways, each with its supplied
subtitles and a gloss (Chainsmoker Cat S01E01), cost $0.196 where the pair questions had cost $0.321: 61%. Fewer words
light at all, as the sets predict: 64% of the film's translated words light in its supplied subtitles and 80% in its
gloss, where 80% and 90% did. Over the sets' unseen parts, a word with a sure link still lights (98% in supplied
translations and 99% in glosses, from 99% and 100%); a word whose only links are possible ones (a function word, a loose
rendering) lights 42% and 49% of the time, where it lit 69% and 79%; a word with no source 3% and 17%, from 30% and 51%.

Its groups (`groups` in each `ctx_claims.json`), judged word by word by `evalsets groups`: a word's shown counterparts
are the other side's words of its group, or of its lit cells when it is in no group; the annotators' own groups, read
loosely, are the words joined by sure links and by each word's host and alternative hosts. Over the unseen parts of
the four main sets and their four harder sets together:

| | Japanese, translated | Japanese, spoken | Chinese, translated | Chinese, spoken |
|---|---|---|---|---|
| words with a sure link | 501 | 475 | 512 | 439 |
| a sure link among those shown | 97.8% | 98.3% | 98.6% | 99.1% |
| and every one shown acceptable | 91.8% | 93.5% | 92.8% | 96.4% |
| words without | 399 | 313 | 383 | 327 |
| shown a counterpart | 79.4% | 85.0% | 67.6% | 72.8% |
| of those, every one acceptable | 88.6% | 83.5% | 84.2% | 81.9% |

A word with a counterpart of its own nearly always has it in its group; of the words without one (a particle, an
article, a loose rendering), two thirds to five sixths are shown with something, and about one in seven of those sits
with words the annotators would not accept, the spoken side more than the translated. The four check-only sets, never
tuned on, give 99.2% and 95.8% for translated words with a sure link and 98.0% and 96.2% for spoken ones; of the words
without, 86.5% and 90.5% are shown a counterpart, acceptable 85.6% and 89.5% of the time. In the film, a group is in
73% to 87% of a translation's units, and about two thirds of its words on either side are in one.

The word glosses have no judge of their own. Read against the annotators' glosses over 52 lines of the English sets,
and over 40 lines of the film, about 95% were fine; the rest are a wrong sense for the line (先生, "teacher", for a
doctor), a grammar word given its commonest label whatever it does in the line, or a label in an odd form (a note in
parentheses, a word repeated in place of its gloss).

The commonest-label fault was mostly Chinese 的 and 了: asked plainly, the model called 的 `[possessive]` in 30 of its
41 uses on the Chinese sets' unseen parts and 了 `[completed]` in 32 of 33, wrong in 24 and 20 of them by a reading of
each line. So a spoken language may bring notes (`noted` in its module): for each word that plays several roles, the
roles to choose between, each with the gloss to write and when the word plays it, and a request carries the notes of
the words among its own lines and no others. Chinese has eight (的 了 吧 呢 就 才 都 还) and Japanese seven (の に が と
で も か), chosen from the words whose glosses were wrong or uneven on the tuning parts and two whole films, and
worded there. On the unseen parts the notes leave 的 wrong in 7 of 41 and 了 in 2 of 33; the Japanese particles, which
were mostly right before, come out more evenly (に's 26 uses there were in 11 forms without notes, a word one time
and a label the next: "to", `[to]`, `[in]`, `[direction]`, `[object]`; with them they are 7 of its note's own), with a few worse (a でも that opens a sentence is two words to the tokenizer,
and its halves are glossed unevenly). The other words' glosses change with the notes a little more than they do
between two askings whose prompts differ by one note (18% and 19% of them on the Japanese and Chinese tuning parts,
against 15% and 12%), nearly all by a synonym. The notes name their glosses in English, and told so for a translation in another
language those come back in the answers: the German, Spanish and Korean sets' glosses came back with English labels
and words (39 to 47 of some 200 glosses, against none to 11 without). Saying more firmly that every gloss is in the
translation's language (in the notes, as the prompt's last words, in a system message, without the base prompt's own
English examples of labels) left 25 to 34 English labels in German's 35 to 44, and describing the roles without
naming a gloss for them left 9 in 44 on Chinese lines. So each translation language has the notes written in its own words
(`learnsubs/langs/noted/<code>.json`, checked by `python -m learnsubs.langs.noted CODE`): every role's gloss and its
description, with the Chinese and Japanese examples kept, each note beside the English it was written from, so that
a note reworded in English is no longer told from its older translation. They were written by Claude, one language
at a time, each against the role's description and not the English word. A role is one use of the word, not one
English word, and a particle that marks a case is glossed with a label for what it is doing in the line, not with a
preposition of the translation's language: に is `[destination]`, `[recipient]`, `[source]`, `[result]`, `[target]`,
`[location]`, `[time]`, `[agent]`, `[deadline]`, `[purpose]` or `[adverb]`, で `[place of action]`, `[means]`,
`[material]`, `[amount]` or `[cause]`. The line's translation already says what the line means; the gloss says what
the particle does there, which every language can name with a term and no preposition says the same way twice. The
first notes gave に "to" and "by", each for two uses that German and Korean say with different words (von and
spätestens, -에 and -에게); split by use, a pilot in four languages still found a dozen roles that some language says
two ways, and uses no split could mend (German um drei, am Montag and im April for the one use "when"). A role that
is a word in every language (and, but, if, also, still, all) keeps a word; where a language has one word for several
of them they are told as one line, since told "zu" twice the model took to marking which it meant ("zu [Ziel]").
`docs/word-gloss-notes.md` says how notes are written for another word or spoken language so that the roles are uses
from the start, with the brief a translator is given. Each translator said how sure it was of its language for
this: of the plain words nearly all were, and of the labels few, since hardly any grammar of Japanese or Chinese is
written in most of these languages and the terms are the translator's choice from the language's own school
grammar. A native reader is wanted for them. Māori's were checked against Paekupu's Te Reo Matatini word list and
Te Aka (`docs/word-gloss-notes-mi.md`: three that meant something else were replaced, and most of the rest are
words with a fitting sense that no source uses as the grammar term); Zulu's are five school-grammar terms and the
rest the translator's own. With them the labels of German, Spanish and Korean answers are in those languages, and on 34 of the unseen Chinese lines, put into German and
Spanish by hand, 的 and 了 are wrong in 6 of 58 uses and in 24 without notes. On a whole Japanese film put into
those three languages by the gloss model (some 2,000 glosses each), に comes in 13 to 15 forms where without notes
it comes in 24 to 33 and で in 7 to 11 where it came in 16 to 20 (German mostly [Zielort], [Bezugsobjekt],
[Empfänger], [Zeitpunkt] and [Ort], Korean [도착점], [상대], [시간] and [대상]), and the faults of form a batch
sometimes has whatever it is told (a tag after a gloss, as in "warten [und]": in up to 4 of 18 batches without
notes and up to 3 with) are no more frequent. On 140 of its lines in French, Turkish and Hindi, に takes the
note's labels in each ([cible] and [destination], [hedef] and [varış yeri], [लक्ष्य] and [प्रयोजन]) and Hindi's 54
glosses with English in them become one; one Turkish batch of seven answered with English labels all the same (19,
among them は `[topic]`, a word with no note), as one did without notes (6). No script shows that, so an answer
is judged by its noted words: a gloss of one that is a label of its note in English, and not one the language
writes the same, makes the answer one in English, which is asked again with seeds 1 and 2, and the one with the
fewest such labels is taken when each has some. The Turkish batch came back with 12, then 7, then none; a label on
a word without a note (the other batches' は `[topic]`) is not judged. A note
a language has not written falls back: where its roles are all labels (的 了 吧 呢), one request first asks the
model for those labels in the translation's language and the note is told with them (wrong in 3 of the same 58, and
the labels came back in the right script in each of nineteen languages asked, Portuguese without brackets, which are
added); a note with a word among its glosses is then not told, since a word for a role put into another language
without its line came out worse than the model writes unaided (に as "to" became Korean 으로). Labels that are not
one a role in the translation's script are asked for twice more, and then the lines are asked about without notes. About 2 requests in 100 with notes are answered in the spoken language's script, and are asked again.

A method may also say how sure each of its connections is (`learnsubs/evalsets/connections.py`): its score file names
its tiers in order (`"tiers": ["firm", "confirmed", ...]`), each word's connection gives one (`"tier"`), and a word may
show a second route beside its connection (`"also"`). `tiers` prints, for each part and each tier, the tier's share of
the words, the share connected right, the share right by either route, the words with a sure counterpart and without,
each with the share right, and the share right on each side, then the same for all tiers together; a word that gives
no tier, or that the connections leave out, is untiered. Tiers change nothing the `connections` command prints.

The old set, measured on sections A (94 units) and B (45 units) of one Japanese film into English with cells graded 0
to 3 (no longer kept). Top-1 is the share of EN
words whose brightest JA source is correct:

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
