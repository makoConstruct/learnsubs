# Learnsub debugger: design

2026-11-15. Not built yet.

## Intent

Making a learnsub is a chain of stages (read subtitles, sync, transcribe or align, write the source layer, gloss,
pair, score influences, write translation layers). When a learnsub comes out wrong, the cause is in one stage's
output, and today those outputs live in a temp directory that is deleted, described only by log lines. The debugger
keeps every stage's output for a run made from a local film with the working tree's code, and shows it as geometry:
what moved on the timeline at each stage, and which word was matched to which and how strongly. The same data is a
documented JSON bundle, so an agent can read a run, and compare two, without the page.

## Goals

- Run the job's own code path on a local film and keep everything each stage made.
- One machine-readable bundle per run, with a schema, complete enough that the page needs nothing else.
- A local page that draws the bundle while the run is going: a zoomable timeline with a lane per stage, and a
  word-matching view per unit.
- Re-run after a code or parameter change without paying again for stages the change didn't touch.
- Show how the audio and subtitle tracks were chosen, by the rules the Get page uses, and let the user confirm or
  change the choice before anything runs.
- Show every role the supplied translation subtitles play beside the gloss.
- Show where and why text is split at every level, down to the pages the player shows, for transcribed and for
  supplied sources: the tool is for settling the splitting and pagination rules.
- Make both kinds of source from one film and lay them against each other, as a bench for combining supplied
  source subtitles with a transcript.
- Optionally make the paid calls with prod's provider key, without that key ever being on this machine.

## Non-goals

- Inspecting the stages of a job that ran on prod. Prod keeps no intermediates, and this doesn't change that.
- A rule for combining the two sources. The debugger shows the evidence and runs a combining function someone
  writes; choosing the rule is the investigation it is for.
- New splitting or pagination rules. Same: it shows what today's do.
- Comparing two runs in the page (v1). The bundle makes this possible for an agent or a later view.
- Showing the result over the video with the site's renderer (v1). The page plays the run's audio only.
- Translating the page. It is English-only, like /console, and adds no catalogue messages.

## Anti-goals

- A copy of the pipeline's logic in the debugger. If the runner reimplements a stage, it debugs the copy.
- Anything of the debugger in the deployed site's bundle, or a public Convex function that does its work.
- Viewers' text or audio stored on prod because of this.
- A way to spend on prod's key that the console's spend cap and alerts don't see.

## Constraints

- Admin work is internal-only (CLAUDE.md). The page exists only under `vite --mode admin`, as /console does
  (`web/src/routes/console/+page.ts`).
- Temporary work goes under `/Users/jmz/git/learnsubs/work`, also from a worktree: runs are in `work/debug/<run>/`.
- Pre-economic phase: the relay's bookkeeping is one small table and the existing `spend` rows. No audit trail.
- The user deploys. The relay changes `learnsubs/serve.py` and `web/convex/`, which CI ships on a push to main.
- This machine has no Modal token. It has `OPENROUTER_API_KEY` in `.env` (a local key) and prod's
  `CONVEX_DEPLOY_KEY` in `./env`.

## Approaches

1. **Run the job's code locally, capture, view in an admin page (chosen).** Debugs the real code path with local
   edits, keeps artefacts on this machine, and re-runs cheaply through the answer caches.
2. **Have the prod job upload its intermediates.** Shows real jobs, but stores viewers' text on prod, can't re-run
   a stage and can't use local code.
3. **Extend the per-stage CLI (`python -m learnsubs --from=...`).** Has stage re-runs already, but it is the older
   `sections.json` path, which no longer matches what a job does (source first, translations rebuilt from the layer).

The user chose fresh runs from a local film and left the how to Claude; 1 is Claude's call.

## The parts

Built in this order: 0, A, B, D, C. Everything but C works today with the local key.

### 0. Track choice in one place

The rules that score tracks are central and tested: `web/src/lib/render/track-choice.ts` (`defaultSpoken`,
`defaultAudio`, `defaultSubtitles`, `defaultSpokenSubtitles`, `isPartialSubtitle`, `likelyDub`), described in
`docs/source-selection.md`. The order they are applied in is not: it is in the Get page's component
(`web/src/routes/get/+page.svelte`, `pickDefaults`, `pickSubtitles`, `pickSpokenSubtitles` and the function before
them that sets the language), mixed with the page's state. The audio track ("the first in the chosen language, or
the first") is there too.

That order moves into one pure function in `track-choice.ts`: from the audio and subtitle tracks, the viewer's own
language, the one being learned, and what is known of the work (a series' languages, original languages), to the
spoken language, the audio track, the spoken-language subtitles and the translation subtitles, each with the
candidates considered, their scores and the rule that decided. The Get page calls it and behaves as before (its
existing tests and e2e are the check); the reasons are data for the debugger and add no text to the site.

The debugger reads the film's tracks with ffprobe, maps them to the same `TrackChoice` shape, and runs that function
through a small node script. The browser reads tracks with its own parser (`subs/mkv.ts`, `subs/embedded.ts`), so a
flag the two read differently is a known gap; the bundle records the tracks as the debugger saw them.

### A. The runner and the bundle (`learnsubs/debug/`)

    uv run --env-file .env python -m learnsubs.debug FILM --lang=ja [--src-subs=TRACK|FILE] [--tr-subs=TRACK|FILE]
        [--tr-language=en] [--target=en] [--audio-track=N] [--from=S --to=S] [--run=NAME] [--local-align] [--relay]

- **Selection.** The first stage, `select`, holds every track, the choice part 0's function made with its reasons,
  and what the user changed. From the command line the flags are the changes, and `--confirm` prints the choice
  and stops; in the page it is a form (B). A run never starts on a default nobody saw.
- **Sources.** `--source=subtitles|transcript|both` (default: what the choice says). With `both`, the source step
  runs once for each in its own job directory, and each goes on to its translations, so everything after is per
  source **variant**. Stages and tracks in the bundle carry their variant.
- **Inputs.** ffmpeg makes what the browser would upload: the chosen audio track as 24 kbps mono Opus, and the
  chosen subtitle tracks copied out in their own format (or external files as they are). `--from/--to` cut a clip
  first, so a five-minute scene can be debugged for cents. The film's sealing key isn't needed: the runner uses a
  fixed dummy key and keeps the layers unsealed as well.
- **Code path.** `learnsubs/local_runner.py` already serves a folder over loopback in place of R2 and is the
  natural place for inputs and layer uploads. The runner builds a job dict as `serve.py` documents it and calls `job.make_source` and
  `job.add_translations` with the run folder as their directory, and a `Reporter` stand-in that writes events, log
  lines and spend to the run folder and "uploads" layers into it. Inputs are fetched from `file://` paths or a
  loopback server, whichever needs the smaller change to `job.fetch`. Small seams in `job.py` are fine (for
  example the aligner's `remote=True`, which is fixed there today); copies of its logic are not.
- **Capture.** Most artefacts are already files the stages write in the directory (`src.srt`, `tr.srt`,
  `src_aligned.json`, `units.json`, `units_merged.json`, `influence_jev_*.json`, layers). What exists only in
  memory or in a log line is captured through a recorder the stages call when one is installed, and which does
  nothing otherwise: the time map of a coarse sync (segments, lags, z), sound regions and the chunks sent to the
  transcriber, song windows, sign and song styles, the two placement scores, coverage, the allowed mask, units
  before and after `merge_crossed`, raw Jev scores before sharpening, alignment's per-line offsets and statistics,
  each check's value beside its threshold, and for every boundary a stage makes, why it is there (below). A snapshot of a file is taken when a later stage rewrites it in place
  (`tr.srt` before and after sync).
- **Bundle.** `work/debug/<run>/bundle/`: `manifest.json`, rewritten atomically as each stage ends, and one JSON
  file per stage. The manifest has the schema version, the run's inputs and options, the git commit and whether the
  tree was dirty, the engines (`serve.ENGINES`), and the stages in order, each with its state, start and end,
  spend, log lines, checks and the name of its file. Stage files hold data in two shapes the page draws without
  knowing the stage: **tracks** (a name, a kind, and intervals or points on the film's timeline in ms, each with
  an id, text and attributes, and optional links to the item it came from in an earlier track) and **matchings**
  (per unit: its source and translation words with their track ids, and named matrices over them: allowed, raw,
  sharpened). `schema.json` (JSON Schema) describes both and is checked in tests. Times are ms on the audio's
  timeline everywhere; a track from before a sync says so in its attributes rather than using another unit.
- **Re-running.** `--run=NAME` on an existing run reuses its inputs and its paid work, and nothing else. `job.py`
  expects an empty directory (its hardlinks and `mkdir` raise in a used one, and `rebuilt` would keep an old
  rebuild), so every run gets a fresh job directory, `work/debug/<run>/job.<n>/`, beside its `bundle.<n>/`; the
  newest is also `bundle/`. What is carried from one to the next lives in `work/debug/<run>/paid/`:
  - the gloss, readings and Jev answer caches (`job.job_caches` points them there instead of the job directory);
  - the CTC log-probs (`emissions_*.pt`, which `align.py` already keeps), copied in before alignment, so the GPU
    isn't paid twice and offsets and word alignment are computed again by the current code;
  - transcription answers, per chunk. Today only the whole `transcript.json` is reused, which would hide an edit to
    chunking or the prompt. `transcribe.py` gains a request cache like the others' (`CACHE`, keyed by the model,
    the prompt and the chunk's audio bytes). A prod job's is in its temp directory, as its other caches are, so
    nothing changes there.
  A stage whose requests didn't change therefore costs nothing, every stage's own code runs again, and there is no
  per-stage "resume from here".
- **Splitting, at every level.** Text is divided five times, and each is a track of boundaries with a reason on
  every one: supplied subtitles as read (`ingest.as_srt`: fragments joined, signs and songs taken out); a
  transcript's lines (`transcribe.sentence_cues`: at a translation line's boundary, at sentence punctuation, at a
  speech gap, or a hard cut past `MAX_CUE_S`); units (`pair.build_units`: which overlaps joined which lines);
  merged units (`influence.merge_crossed`: which crossing merged them, or which limit stopped it); and pages
  (`web/src/lib/render/pagination.ts`). Pages are made by the site's own `paginate`, run by a node script on the
  finished layers with the default theme and limits, and written to the bundle as a `pages` stage with each
  page's words, its ending and its warnings. If `paginate` turns out to need a browser to measure text, the page
  computes them instead and posts them back to the bundle.
- **The supplied translation and the gloss.** A `relations` section of the manifest says, for each source variant,
  which of its roles the supplied translation played, each pointing at the items it produced: telling typeset
  dialogue from signs in the source's reading; song windows left untranscribed; speech windows for transcription
  chunks; cut points for a transcript's lines (which the gloss inherits, since it is written on the source's
  lines); its own translation layer, placed moved with the source's shifts or left as it was, with both scores; or
  skipped, with its code. The gloss's side is the same list: which source lines it was written on, and which of
  those exist because of the supplied translation.
- **Alignment of supplied subtitles** needs the CTC model. Without a Modal token it runs on the CPU
  (`--local-align`, about half the audio's length), or through the relay (C).
- **Serving.** `python -m learnsubs.debug serve` listens on 127.0.0.1, lists runs, serves bundle files and the
  run's audio with range requests, and starts a run on POST (the page's "run again" button). One run at a time.

### B. The page (`/debug`, admin mode only)

`npm run debug` in `web/` starts the runner's server and `vite dev --mode admin`, opening /debug. The page polls
the manifest while a run is going.

    ┌ runs ▾  emma-clip-3   ja → en   a1b2c3d (dirty)   $0.41 ───────────────── [run again] ┐
    │ stages            │  00:12:00        00:12:10        00:12:20        00:12:30   ⟵ zoom │
    │ ✓ inputs     2s   │ audio     ▁▃▇▇▅▁▁▂▇▇▇▃▁▁▁▅▇▇▂▁▁                                    │
    │ ✓ read subs  1s   │ sound     ████████    ██████████     ███████                        │
    │ ✓ sync       3s   │ src raw      ▭▭▭▭▭▭      ▭▭▭▭▭▭▭        ▭▭▭▭                         │
    │ ✓ align     41s   │ src synced  ╲▭▭▭▭▭▭     ╲▭▭▭▭▭▭▭       ╲▭▭▭▭     (lines join moves)  │
    │ ✓ source     1s   │ words       ▮▮▮ ▮▮ ▮     ▮▮ ▮▮▮▮ ▮      ▮▮ ▮▮     (shade = score)    │
    │ ● gloss  12/40    │ tr placed    ▭▭▭▭▭▭▭     ▭▭▭▭▭▭▭▭       ▭▭▭▭▭                        │
    │ ○ pair            │ units       └──── 17 ───┘└──── 18 ────┘ └─ 19 ─┘                    │
    │ ○ influence       ├──────────────────────────────────────────────────────────────────── │
    │ ○ layers          │ unit 18   [allowed] [raw] [sharpened]        ▶ play                   │
    │ ─ log / checks ─  │   僕  は  君  に  会う  ため  に  生まれて  きた                       │
    │ coverage 0.62≥0.5 │    ╲      │        ╲╲     │        ╲                                  │
    │ placement 7.1/2.3 │    I   was  born  to  meet  you                                      │
    └───────────────────┴──────────────────────────────────────────────────────────────────────┘

- **Timeline.** One lane per track, in stage order, from the whole film down to a second. Where a track's items
  link to an earlier track's, the move is drawn as a line between them, so a sync that shifted a scene, or a
  placement that moved lines off their speech, is visible as slanted connectors. Words are boxes shaded by their
  aligner score. Clicking anything shows its JSON. Space plays the audio from the cursor, with a playhead.
- **New run.** A form: the film's path, then its tracks in three lists (audio, spoken-language subtitles,
  translation subtitles) with the default marked and, beside every track, its score and why it was or wasn't
  chosen. The user changes what they like, picks the source mode and a clip range, and starts.
- **Variants.** With two sources, their lanes are stacked in two groups on one timeline.
- **Boundaries.** A toggle draws each level's boundaries as ticks across its lane, coloured by reason; a page's
  extent is a bracket under its unit. Page limits (seconds, height, lines, boundary) can be changed in the page,
  which runs `paginate` again there and shows the difference from the bundle's pages. Clicking a page shows it as
  the player would lay it out.
- **Two translations.** Supplied subtitles and the gloss are neighbouring lanes, and lines join a translation line
  to the transcript cut it caused. In the matching view both can be shown against the same source words, one row
  above and one below.
- **Word matching.** For the selected unit: source words above, translation words below, a line per pair whose
  weight is the chosen matrix's value (allowed, raw, sharpened), and the same matrix as a heatmap. Hovering a word
  shows its row. Units that were merged show what they were merged from.
- **Stage rail.** State, time and spend per stage; selecting a stage shows its log and its checks as value beside
  threshold, and scrolls the timeline to its lanes. A failed or skipped stage shows its error there.
- The page reads only the bundle. Anything it shows can be found in the JSON by the id it displays.

### D. The source bench

For a run made with `--source=both`:

- A `compare` stage aligns the transcript's words to the supplied subtitles' words as a sequence, on the
  language's comparison key (as `transcribe.compare` does per line today), and writes it as a matching between the
  two sources: equal, different, only heard, only written. Each side keeps its own evidence: a subtitle word's CTC
  score and its line's shift, a transcript word's times, each line's share heard.
- The page draws it like a unit's matching, source over source, and on the timeline as lines between the two
  variants' word lanes, so a disagreement can be listened to where it happens.
- `--hybrid=module:function` names a Python function that is given both sources and the comparison and returns a
  third source in the same form (lines, and words with times). The runner writes it as a third variant, checks it
  as any source is checked (`layers.source_layer`, then the rebuild), and runs its translations. Nothing ships
  with a rule: one trivial example (the supplied text, with the transcript's times where the words are equal) shows
  the shape.

### C. The relay (prod's provider key, from this machine)

Every paid provider call is a POST to `openrouter.ai/api/v1/...` with one bearer key (`gloss.py`, `readings.py`,
`jev.py`, `transcribe.py`). Prod's key is only in the Modal secret.

- **Route.** `POST /relay/<path>` on the Modal web endpoint (`serve.py`'s `web`) forwards the body to
  `https://openrouter.ai/api/v1/<path>` with prod's key, for three paths only: `chat/completions`,
  `audio/transcriptions`, `systemone`. A fourth, `/relay/ctc/<model>`, passes alignment pieces to the CTC app, as
  the pipeline's own container calls it.
- **Token.** `internal.debug.grant({ capUsd, minutes })`, an internal Convex mutation, callable only with the
  deploy key in `./env`, makes a `debugGrants` row and returns a token: the grant's id, its expiry and the
  deployment's own site URL (`CONVEX_SITE_URL`), with an HMAC of them under `PIPELINE_SECRET`, which Convex and
  Modal already share. The relay checks the signature and expiry itself, and reports spend to the URL in the token:
  it is signed, and the Modal secret needs no new value. Defaults: one hour, $5.
- **Long calls.** Modal answers a web request still running after about 150 s with a redirect to poll, and a gloss
  call may take 180 s, a CTC batch on a cold GPU longer. The relay's local client (one small module the provider
  calls go through when `--relay` is on) follows that redirect; the CTC route spawns the call and the client polls
  for its result. Check the limit against Modal's documentation before building on it.
- **Spend.** After each call the relay reports its cost to a new `/pipeline/debug` route (authorised by
  `PIPELINE_SECRET`, like `/pipeline`), which writes a `spend` row with no job, runs `settings.checkSpend` so the
  hourly cap and the alerts count it, and adds it to the grant. The answer says whether to go on: the relay refuses
  the grant's next call once it is over its cap, expired, or `lockAll` is on.
- **Locally.** `--relay` mints a grant and sets the provider base URL and bearer for that run through one function
  in `credentials.py` that the four modules use in place of their `URL` constants. Without `--relay` nothing
  changes: the local key and openrouter.ai directly.
- **What this protects.** The provider key never leaves Modal. A leaked token is worth at most its cap for at most
  its hour, on three endpoints. Minting needs the deploy key, which already has full control of prod.

## Left to the builder

- Where each recorder call goes, and the exact track and matrix names, guided by: every number a log line or a
  check uses should be in the bundle.
- The page's drawing technology (SVG or canvas per lane) and its file layout under `web/src/lib/debug/`.
- Whether inputs reach `job.fetch` as `file://` or over loopback.
- Tests: the schema against a bundle from a tiny fixture run with stubbed providers; the relay's token check and
  path allow-list; the grant's cap in convex-test; a screenshot of the page on the fixture bundle.

## Claude's calls, for the user to check

- The order of the track decisions moves out of the Get page into `track-choice.ts`. It is a change to a
  production page, made so the debugger and the site can't drift apart.
- The debugger reads tracks with ffprobe, not the browser's parser.
- Two sources in one run are separate variants with separate translations, which doubles a run's cost: use clips.
- A hybrid is a function the user (or Claude, asked) writes; the debugger only runs and shows it.

- The page is a Svelte route in admin mode rather than a standalone HTML file served by Python: it follows
  /console's pattern and leaves the site's renderer within reach later.
- Re-running goes through caches of the paid requests, in a fresh job directory each time, not a per-stage resume.
- `transcribe.py` gets a per-chunk request cache. It is the one change to a stage's behaviour, and prod jobs keep
  theirs in their temp directory.
- The Convex address travels in the signed token, so the Modal secret is unchanged.
- Clips (`--from/--to`) are the expected way to debug; whole films work but cost what a job costs.
- The relay also fronts the CTC aligner, since there is no Modal token here.
- Grant defaults of one hour and $5.
- Runs made through the relay appear in /console's spend with no job attached.
