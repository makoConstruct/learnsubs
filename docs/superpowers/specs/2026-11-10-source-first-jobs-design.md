# Source-first jobs: a source, then each translation as its own step

Status: for review. Nothing here is built.

## Why

A new job and an added translation are two orchestrations of the same stages (`serve.run` and `serve.run_addition`).
The new job builds one learnsub with every translation in memory and splits it into layers at the end, so:

- a failure late in the job discards the transcription and alignment already paid for;
- subtitles added later skip the coarse sync a new job gives them, and pair without the per-line shift the aligner
  found, because the stored source doesn't keep it;
- the pipeline still builds the format before layers and splits it, though layers are the only stored format.

A translation is moved like its nearest source line, which assumes it shares the source subtitles' timing. Where it
doesn't, the lines are paired with the wrong speech. A test on one clip (2026-11-10,
`work/project-eval/chooser/`) showed 4–6 of 105 lines paired correctly in that case, and 80–92% when the better of
the two placements is kept.

## Decided (2026-11-10)

- The source layer stores each line's shift. This is a format change, so a hard cutover.
- A job makes the source first, then its translations. An added translation runs the same translation step.
- One container per job.
- A gloss is always made, and goes ahead whatever happens to supplied subtitles.
- A job that published its source and at least one translation is done and charged, whichever of its translations
  failed: the supplied subtitles, or the gloss.
- A job whose source is stored but which published no translation fails and isn't charged. Its source stays, alone.
- Translations list subtitles first.
- Included: progress during influence, concurrent merge questions, stage start and end times, and moving the subtitle
  heuristics out of `serve.py` first, as a pure move.

## What a job does

**Step 1, the source.** Read the uploads, transcribe or align, write the source layer, upload it, report it. Convex
publishes the entry (or the new source in its family) then.

The source step may read supplied translation subtitles as evidence, as now: their line starts tell typeset dialogue
from signs, and their song styles keep lyrics out of the transcription. It never fails because of them.

**Step 2, the translations.** Each starts from the source layer, not from what step 1 had in memory: a new job
rebuilds the timed source from the layer it just wrote, exactly as an added translation does from the stored one.

1. Prepare each translation in turn, subtitles before the gloss: read and clean the supplied subtitles, or write the
   gloss; put supplied subtitles on the source's timeline (below); pair.
2. Score the influences of all of the job's translations at once.
3. Write, upload and report each layer, subtitles first.

A translation that fails, at any point, is reported as skipped with its code, and the others go on. A job that
published none of its translations fails, with the last one's error.

| Job kind | Step 1 | Step 2 | Done when |
|---|---|---|---|
| New entry | yes | gloss, and subtitles if supplied | the source and at least one translation are published |
| New source in a family | yes | the same | the same |
| Added gloss | no | gloss | it is published |
| Added subtitles | no | subtitles | they are published |

## Format 5

Source layer:

```
{ format: 'learnsub-source', version: 5, lang,
  cues:   [[start ms, end ms, crc], ...],   // each line's own times, after the source's coarse sync, as now
  shifts: [seconds, ...],                    // one per line: where the aligner found its speech, less its own time
  texts:  [...],
  words:  [{ cue, runs, start, end, read?, core? }, ...] }
```

- `shifts` is 0 for every line of a transcript. For a source of supplied subtitles from before format 5, the cutover
  works each line's shift out from its stored word times (Cutover).
- `core` is written only for a word whose core the rebuild would get wrong from its text (today's rebuild strips
  punctuation, and keeps a bare symbol such as ％ as its own core). With it, a new job asks Jev exactly the questions
  it asks today.
- Words are stored in line order. Every word of the source is stored, whether or not a translation refers to it.

Translation layer: version 5, without `provenance`, which repeats `kind` and which nothing reads.

The browser reads format 5 and makes no use of `shifts` or `core`: the player and the `.ass` export draw from unit and
word times.

Not added: a script on a translation's language. The Serbian design isn't specified enough to fix a field for it, and
rewriting the archive again is cheap at its size.

## The translation step

**Rebuilding the source.** From a source layer: `src.srt` at the lines' own times, and the aligned source with each
line at its own times plus its shift and `offset` set to the shift. That is what alignment writes today, so pairing
sees the same spans. A line is not widened to cover its words: on saved alignments a third to two thirds of lines
have a word outside their span, by up to 0.6 s (the aligner's padding), and widening would merge neighbouring lines'
units. An added translation widens today, having no shift to go by; a transcript's lines were widened too, and stop
being (Testing counts how many that touches).

**Putting supplied subtitles on the source's timeline.** In order:

1. From the Watch page, the browser moves the track by the copy's offset before uploading it, as now.
2. Coarse sync against the source's own line starts (`sync.sync_srt`, `onsets=True`): a lag of 2.5 s or more, a frame
   rate, drift, cuts. It needs no audio. A new job does this today; an added translation doesn't, and now will.
3. The coverage check: subtitles covering under half of the source's dialogue are refused. Added subtitles have
   this now; a new job's supplied subtitles gain it, and are skipped where today they would be paired.
4. Placement. Two candidates: every line moved by its nearest source line's shift (today's rule), or left where it
   is. Keep the one whose line starts match the spoken source lines' better: `sync.coarse_offset`'s z at zero lag
   between the two onset masks. Equal scores keep the moved one. Both scores go in the job's log. Skipped when every
   shift is 0.

A gloss is written on the source's own lines, so it is always moved with them.

**Not covered.** Supplied subtitles that are themselves off the audio by less than 2.5 s, beside a source that is on
it: neither placement is right. In the test both scores were low there (z at most 1.2, against 4.3 or more for every
correct pick), which could become a warning once more clips say where the line is.

## Pipeline modules

- `ingest.py`: reading and cleaning subtitle files (`as_srt`, the sign, song, furigana and typeset heuristics, coarse
  sync and its log notes). Moved from `serve.py` unchanged, as the first commit.
- `report.py`: `Reporter`, `LogLines`, `retrying`. Moved unchanged.
- `job.py`: the limits and checks, `make_source`, `add_translations`, and `run`.
- `serve.py`: the Modal app, its image and endpoint, `ENGINES`.
- `layers.py`: `source_layer` writes a source layer from the aligned source; `translation_layer` stays. `split` goes.
  The browser's `splitTimings` stays as test tooling: the browser tests build their fake entries with it. `timings.export` stays as the translation step's
  intermediate and as the file the CLI renders from.

## Pipeline and Convex

**Events.** Today's `done` carries everything. It becomes:

| Event | Carries | Convex does |
|---|---|---|
| `source` | format version, key, kind, engine, cues, words | publishes the entry and source (or the source in its family), and attaches the retained key and media registration to the entry |
| `translation` | key, kind, language, engine, cues, units | publishes it; a gloss replaces the current one for its language |
| `skipped` | kind (`subtitles` or `gloss`), language, code, English detail | records it on the job |
| `done` | nothing | ends the job as done, if what its kind needs is published; else fails it |
| `failed` | error, code | ends the job as failed; what it published stays |

`source`, `translation` and `done` each go in a batch of their own and must be delivered, as `done` must now.

**Stored objects** are named for what they are: `learnsubs/jobs/<id>/source.lse`, `subtitles.lse`, `gloss.lse`. A
failed job's cleanup deletes only those it didn't publish.

**A job's kind** is explicit: `entry`, `source`, `gloss` or `subtitles`, set when the job is made. The inferences from
`sourceId`, `entryId`, `generateGloss`, `anchorOffsetSeconds` and `baseEntry` go, with the `generateGloss` argument.

**A rerun.** Modal reruns a preempted job from the start. It must not make a second source: transcription isn't
repeatable, and translations refer to a source's words by index. So a job begins by asking its callback what it has
published. If its source is there, it opens that layer and makes only the translations still missing.

**While a job is still making a source's translations,** no other job can add a gloss or subtitles to that source:
the Watch page would otherwise offer "Add a gloss" for the one on its way.

**The charge.** `settle` keeps its rule: done is charged (cost with margin, capped at the estimate's high), failed
isn't. What changes is which jobs are done: one with a source and at least one translation. A source left without
its gloss has it on offer on the Watch page, as any entry lacking a language does.

**Stage times.** Convex stamps each stage with when it first became active and when it was done.

**Contract check.** A Python test writes the events a fake job reports to a fixture file in the repository and fails
when the file is stale. A vitest validates that file against Convex's event validator. The file joins both deploy
path filters.

## The site

- **A source with no translation** is valid. `/watch` opens it as the plain video with the existing offer
  ("This learnsub has no {language} translation yet", "Add a gloss in {language}"). The three places that refuse a
  learnsub without a translation change: `validateV3`, `render/learnsub.ts`, and Convex's publish check.
- **Listings and the entry page** show it, with no translation languages.
- **The job page.** A failed job already links to its entry. A done job whose subtitles were skipped says why with
  the existing reason for the code ("These subtitles don't match the audio…", "…cover too little…", and so on). A
  skipped gloss has no words of its own on the job page: the entry's page offers it.
- **No new text is planned.** If any turns out to be needed, the exact English is shown and asked for first.

## Speed and feedback

- **Merge questions.** `merge_crossed` asks about each adjacent pair of units in turn. It first asks about every
  original adjacent pair at once; the answers are cached, so the loop only asks again for a pair that follows a merge.
- **Influence progress.** The stage reports word pairs scored out of the total, over all of the job's translations.
- **Translations scored together,** in one event loop.

## Cutover

One release, with jobs paused and drained (`library:release`), deploying functions, pipeline and site together.

For each entry: open it with its retained key; rewrite each source layer as format 5, and each translation layer,
current or not, as format 5 without `provenance`; seal with the same key under new object names;
point the rows at them. The release's existing check then opens every entry from its layers, and only after that are
the format 4 objects deleted.

A transcript's shifts are 0. A source of supplied subtitles gets, for each line, the median over its nine nearest
lines of how far the middle of a line's words is from the middle of the line. On 30 saved alignments that was within
0.09–0.22 s of the aligner's own shift at the median, and up to 1 s off where the alignment fitted poorly. Shifts of
0 would not do without the widening: a line whose subtitles were 1.5 s off would show before its words.

On 2026-11-10 production had 33 entries, each with layers and a retained key (`upgrades:inventory`). An entry without
a key couldn't be rewritten and would stop the release.

`FORMAT_VERSION`, `LAYERS_VERSION` and the `PIPELINE_FORMAT_VERSION` variable become 5 in that release.

## Testing

- **Equivalence.** On the repository's fixtures, the units and translation layers a job makes through the rebuilt
  source equal what it makes today, apart from the new fields and the placement where the chooser picks otherwise.
  No model is called: pairing and export only.
- **Rebuild:** shifts and cores round-trip; an aligned source rebuilds to the spans alignment wrote.
- **Chooser:** synthetic lines for both timings, both ways. The real-clip test stays in `work/`: its subtitles can't
  be committed.
- **Convex:** each event; a failed job keeps what it published; done needs a translation; a rerun's second `source` is
  never published; the charge for done with skipped subtitles.
- **Browser:** one test of a source-only entry on `/watch`, and one of a done job with skipped subtitles.
- **Once, end to end,** on the local backend with a short clip, a few cents.
- **Cutover:** the rewrite on a copy of a real sealed entry, then opened by the browser's loader.

## Order of work

1. Move `ingest.py` and `report.py` out of `serve.py`, unchanged.
2. Format 5 in both languages, `source_layer`, the rebuild with shifts and cores, and the equivalence check.
3. `job.py`: `make_source`, `add_translations`, coarse sync for added subtitles, the chooser.
4. Events, object names, job kind, publishing as it goes, rerun, contract fixture.
5. The site: source-only entries, skipped subtitles on the job page.
6. Merge questions, influence progress, stage times.
7. The cutover tool, then the release.

## Not in this design

- Showing a source-only entry's spoken words in the player.
- A script on a translation's language, and the Serbian and Chinese script designs.
- Removing the in-memory v3 `Timings` from the browser.
- The CLI path, the per-language record, the `kana`/`romaji` names, the gloss script check, the spend guards.
- Moving `syncGroup` out of the publish transaction. It will now run up to three times a job.
- A fine sync for subtitles that are themselves a little off the audio.

## Open

- **A rerun resumes from its published source,** as written above. The alternative is to fail the rerun, leaving a
  source-only entry: simpler, with one endpoint fewer, but it turns a preemption into a failed job.
