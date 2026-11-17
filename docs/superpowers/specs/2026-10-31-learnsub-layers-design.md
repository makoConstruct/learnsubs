# Learnsub layers: families, sources and translations

Status: for review. Nothing here is built.

## Why

An entry is one learnsub: one sealed file holding the spoken text, the word timings and every translation. Adding a
language rewrites that file, so additions run one at a time and fail if the file changed underneath them. Every
translation repeats every source word's timing. Nothing records which engine made what. One entry can't hold both a
transcript and someone's spoken-language subtitles, and a file with two audio tracks can't have a learnsub for each.

The shape the data wants is a family of compatible files, with separate, immutable layers under it.

## Model

```
work                the film or episode, as now
└─ family           one audio recording: an `entries` row, keeping its public number
   ├─ members       files that match the recording: `files` rows, with track, offset and wrapped key
   └─ source        spoken-language text and word timings: a transcript or provided subtitles
      └─ translation  a gloss or provided subtitles, with its pairing and influences
```

- **A family is one audio recording, not a film.** Each dub is its own family under the same work. The `work` is the
  nominal piece of media.
- **The audio fingerprint decides membership.** Filenames and tags only narrow which families to compare, and
  comparison is limited to families under the chosen work.
- **A file can be in several families**, one per audio track. Its `files` row for each records the track.
- **A family can have several sources**, with one chosen by default. "Canonical" means designated: generation isn't
  repeatable, and a source may be someone's subtitles rather than a transcription.
- **A translation belongs to one source**, because its pairing and influences are built on that source's words. French
  under source A says nothing about source B.
- **Layers are immutable.** Each has its own R2 object, sealed with the family key.

### What existing tables become

| Today | After |
|---|---|
| `entries` | The family. Keeps `no`, `workId`, `media`, `title`, `titleSrc`, `year`, `lang`, `edition` (the anchor's file name), `minutes`. Loses `timingsKey`, `translations`, `srcCues`, `enCues`, `words`, `units`, `formatVersion`, `sealed`, `generated`, which move to layers or go |
| `files` | Members, unchanged |
| `entryMedia` | The anchor's reference, unchanged |
| `entryKeys` | The family key, unchanged |
| `entryRevisions`, `upgradeAttempts` | Dropped after migration: immutable layers replace them |

### New tables

```
sources:      entryId, kind: 'transcript' | 'subtitles', object (R2 key), engine, commit?, check?,
              anchorOffsetSeconds, cues, words, jobId?
translations: sourceId, entryId, kind: 'gloss' | 'subtitles', language, object (R2 key), engine, commit?,
              cues, units, current: boolean, jobId?
```

`_creationTime` is the generation time shown to viewers. `jobId` is what ties a charge to a layer. `engine` is a small
object of strings per stage (see Versioning). Migrated layers have `engine: { unknown: 'migrated' }`.

### Objects

Both are gzipped JSON under AES-256-GCM with the family key (LSE1, as now).

- **Source object:** language, cues (start, end, crc), texts, and each word's cue, character runs, times and readings.
- **Translation object:** kind, language, cues, texts, and units referring to source words by index, with influences.

`anchorOffsetSeconds` matters because a second source can be made from a member whose timing differs from the anchor's.
Its times stay as made, and the player's offset is the member's offset less the source's.

Provided subtitle text lives in its translation object, not in a table shared across sources. Adding the same subtitles
to a second source means uploading them again. A shared text layer can come later if that turns out to matter.

### In memory

The loader assembles a source and its translations into today's v3 `Timings`. The player, `.ass` export and cowatch
don't change. All of the selected source's translations load when it opens, so switching translation stays instant;
loading them on demand is left for later, if file sizes call for it.

## Sealing and keys

The family key is the first file's existing key, so nothing is re-keyed and that file still opens its family directly.
Members unwrap it from their `files` row, as compatible copies do now. The pipeline receives it from the browser, as
`addTranslation` does now.

Matching rests on evidence from the browser. It isn't proof of having the film, and nothing can be revoked once opened.
A false match therefore exposes the family as it stands and everything added later. Today it exposes one learnsub.

## Joining a family

The first file with reference audio is the anchor. Every copy is compared directly with it, never through another
member, because the ±5 s lag allowance would add up along a chain. Speed changes and edits aren't handled: a PAL speed-up
or a director's cut is its own family.

Registering reference audio becomes automatic whenever the exact file opens a family that has none. The first
registration stays, as now.

| The file | Result |
|---|---|
| Fingerprint and track already known | Open it |
| Same work and language, audio matches the anchor | Becomes a member and opens |
| Same work, audio doesn't match | Can make a new family |
| No such work yet | Can make a new family |

**Checking is automatic.** Once identity and language are set on `/get`, the browser fingerprints the audio and compares
it with each family of that work and language. A match goes straight to watching, with the existing wrong-match report
available. Checks run in the browser, so they cost no provider spend.

**Language rule.** If both tracks are tagged, the languages must agree, as now. If a track is untagged, the fingerprint
decides, using the language the viewer selected. Only `/get`, and `/watch` for the entry being opened, have a language to
use. The search that takes no language (`/watch`'s, and a cowatch session's next film) tries tagged tracks only. No path
checks a track whose name or disposition marks it commentary or description.

**Gate.** Automatic joining doesn't ship until the matcher has been tested on a real dual-audio film, with the language
check bypassed in the test (`web/e2e/match-real-media.spec.ts`). The fingerprint ignores language, so the film's two tracks
show how two same-language dubs would look. Pairs: the two tracks; a true re-encode as the control; original against
commentary if the film has one. `docs/library-validation.md` measured an English dub against Japanese (9.7–14.7 bits per
hash against a limit of 2.5, though shared music can match locally), and lists wrong dubs as still to test. If the matcher
can't separate them, its thresholds change before this ships.

`entries.byFile` becomes a per-track lookup, returning each family the file belongs to. `/get` can then offer Watch for one
track and Make for another. That removes the dead end where a known file can't make anything.

## Choosing a source

The chooser appears only when a family has more than one source, and shows the kind and date. It never shows an uploader
or a file name. Default, first that applies:

1. The viewer's earlier choice for this family, remembered in the browser.
2. A source with a translation in the viewer's language.
3. Provided subtitles over a transcript.
4. The newest.

## Versioning

- **Format version:** how a layer is stored. Moving to a new one is free and automatic.
- **Engine version:** what produced the content. Changing it means paid generation, so migration never does it.

Each stage keeps a hand-updated version string beside its code (model, prompt revision, parameters). The pipeline
reports them with each layer's event, and they're written once, to the layer's row, with `commit`: the commit the
deployed pipeline was made from, which the deploy writes beside the code (`learnsubs/build.json`, not in git; "-dirty"
after it when the package shipped differs from it). The strings say what changed; the commit says exactly what ran,
including what no string was bumped for. CI deploys the pipeline only when its sources change, so layers made between
two pipeline deploys share a commit. Layers from before 2026-11-16 have none.

Nothing regenerates automatically, so an engine change can't cause spend. An improved engine applies to new layers; old
ones keep working. Regenerating an existing layer is internal-only at first, from the console.

One gloss per source and language is `current`. A newer one becomes current, and the older stays stored but isn't shown.
Viewers never choose between glosses.

## Jobs

One flow, three results:

| Job | Stages | Publishes |
|---|---|---|
| New family | All | Family, source, translations |
| New source in a family | All | Source, translations |
| Add a translation | Gloss, pair, influence | One translation |

A source is no use without a translation, so a new source costs about what a new family does. The estimator doesn't
change. `baseEntry` and `baseKey` give way to `entryId` and `sourceId` on the job.

Publishing inserts rows, so it can't conflict with another job's layer. Two jobs for the same source and language can't
run at once. Different languages can. A job that fails publishes nothing and charges nothing, as now.

## Removing JSON learnsubs

Goes completely:

- Upload on `/watch` and the "Backup for Learnsubs (.json)" download on `/watch` and `/job`.
- `withMedia`, `backup.spec.ts`, the `media` field on `Timings`.
- Rebuilding text from a viewer's subtitles: the matching in `rebuild`, `withTexts`, `hasTexts`, `videoSubs`,
  `rememberSubs`, `recallSubs`, and the subtitle prompts on `/watch` and `/job`.
- `plain` becomes "no entry", so `/watch` has two modes: entry or plain video.

`.ass` export stays. The CLI still writes `out/<name>.timings.json` for its own rendering, but the site can't open it.

**Manual subtitle offset.** A viewer's adjustment on a learnsub is kept only through the backup file, or by cowatch during
a session: `Player.svelte` stores an offset in the browser under `plain-subs:`, but only for plain videos. Learnsubs get
the same treatment, per fingerprint.

**Tests.** About 15 browser tests load a JSON file to reach the player. They move to a fake archive entry.

## Migration

Hard cutover, in a release that paused and drained jobs and required the archive to be current. Later releases do neither.

For each entry: unseal with the retained key, split into a source and translations, seal each with the same key, and
publish. Kind comes from `generated`: `src` there means a transcript, otherwise provided subtitles. No paid generation.

**Retired, permanently.** These can't be split:

- Unsealed entries, which have no retained text.
- Sealed entries with no retained key, which the server can't open.
- Any other entry missing its text.

Retiring removes the entry, the rows pointing at it and its R2 objects, and its library row. Its number isn't reused. A job
that made one then says "No such job", as a removed entry's job does now.

Before anything is deleted, the migration tool prints a dry-run list of what it would retire, and the release stops for a
go-ahead. Everything else must migrate, or the release is blocked, as now.

The v1, v2 and v3 migrations were needed only by this migration. They went afterwards, with `entryRevisions` and
`learnsubs/timings.py`'s `to_v2` and `legacy_v1` writers. `versions.ts` keeps the current format's version and checks.

## Public data

Kinds, languages, dates, counts and alignment offsets are public, as translation summaries are now. Text, timings and influences stay sealed.
No uploader or file name appears on a layer. The anchor's file name remains the family's `edition`, as now.

## Messages

Every message below goes to the user as exact English before it's added.

**Removed, in all 77 languages:** `site.downloadBackup`, `watch.learnsub.choose`, `watch.learnsub.chooseHint`,
`watch.fail.saveTimings`, `watch.subs.choose`, `watch.subs.hint`, `watch.subs.noMatch`, `make.job.chooseVideoOrSubs`,
`make.job.orBothSubs`, and `watch.fail.fileProblem` if nothing else uses it.

**New, approved:** the chooser's two labels, with `{date}`:

- `Transcribed {date}`
- `Supplied subtitles {date}`

The kind labels should also appear on the entry page's facts, where `site.entry.transcript` says something similar.

## Order of work

Each step ships on its own.

1. **Paid gloss**, on today's structure, as a separate small change. Its pricing carries over, and "add your language to
   this learnsub" stays true.
2. **Remove JSON and retire unopenable entries.** Independent, and it shrinks everything after it.
3. **Layers:** tables, objects, pipeline, loader and migration, with one source per family in the interface.
4. **Same-language dub test**, then per-track lookup and automatic joining.
5. **New source in a family**, with the chooser.

## Testing

- **Unit:** splitting and assembling round-trips an existing v3 fixture exactly. Publishing rules, including concurrent
  languages and the one-per-language rule. Offset arithmetic with a source made from a non-anchor member. Default source
  rules. The dry run lists unopenable entries and deletes nothing.
- **Browser:** opening a family, switching source and translation, a dual-audio file with one known track, and
  automatic joining, against a fake backend.
- **Real media:** the dub and commentary test above.
- **Migration:** on a copy of real sealed entries, before prod, comparing assembled output with the original.

## Not in this design

- Merging two families that turn out to match. Each keeps its key and sources.
- Viewer-facing regeneration, and choosing between gloss versions.
- Correcting speed changes or edits between copies.
- A shared layer for provided subtitle text.
- Revoking a member.

## Open

- The count of entries to retire, from the dry run.
