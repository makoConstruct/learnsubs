# No file names: design

## Why

The legal risk review (2026-11-04) found that the archive publicly shows each uploader's original file name as the
entry's "edition" (library table, entry page, `/get`) and that `jobs.get` returns `fileName`. Release names like
`[SubsPlease] … (1080p).mkv` make the site look built from pirated copies, and they record what individual people
downloaded. The site stops sending, storing and showing other people's file names.

Nobody loses anything by it: matching never used the stored name. Entries match a file by fingerprint and audio
compatibility, and a job's video is checked by fingerprint (`jobs.isFile`). A visitor brings whatever file they have
and the site matches it against the chosen entry, job or session, or plays it as it is.

## Scope

In:

- The server keeps no file names: `jobs.fileName` and `entries.edition` go, and the pipeline no longer receives or
  returns `edition`. Existing values are wiped, not carried over (CLAUDE.md's pre-economic rules).
- No page shows a stored file name: the entry page, the library table, `/get`'s "found" view, match candidates,
  identity picker examples, the job page, and the admin library console.
- Cowatch: the film's file name leaves the wire. Peers see the film's `title`: a learnsub's title for a film with a
  learnsub, and (as now) the unmodified file name for a plain film, whose title it already is.

Out (unchanged):

- A visitor's own file name on their own screen, never sent anywhere: `/get` ("Your file", "{name} · {minutes} min"),
  `/watch` ("Video: …", "Open {name}"), the player's drop, error messages ("Couldn't read {name}"), the cowatch
  source's own reopen prompt.
- Title guessing from the file name in the browser on `/get` (`guessTitle`, `episodeNumbers`); it only pre-fills the
  identity picker.
- The player's download name (`Player.svelte`, from the local file).
- Problem-report attachments (log files the reporter attaches).

## 1. Server and pipeline

Removed:

- `jobs` schema `fileName`; the `fileName` argument of job creation and its `MAX_FILE_NAME` size check
  (`convex/jobs.ts:50-65`); `fileName` in `jobs.get` (`:360`).
- `entries` schema `edition`; the copy into a job from an archive entry (`jobs.ts:172`); `edition` in the pipeline
  inputs (`jobs.ts:397`, `:417`, `:443`) and in the `done` result validator (`:472`) and the entry it writes (`:687`).
- `edition` in `compatibility.ts:107` (match candidates) and `identity.ts:36-41` (examples become `{ no, minutes }`).
- `fileName` in the report job context (`reports.ts:75-77`).
- `learnsubs/serve.py:514` stops echoing `edition`.
- `/get` stops sending `fileName` (`get/+page.svelte:403`).
- Fixtures and specs drop `edition`/`fileName` (`jobs.fixture.ts` and the specs that use them).

Deploy order. Convex refuses a schema that existing documents break, and the pipeline deployed before this change
still sends `edition`. So it ships in two pushes:

1. **Push 1:** `jobs.fileName` and `entries.edition` become `v.optional`, nothing writes or reads them, the `done`
   validator accepts an optional `edition` and ignores it, and `convex/cleanup.ts` (the internal one-off clean-up CI
   already runs on every release, `scripts/deploy-release.ts:86`) unsets both fields: `entries` joins its `TABLES`, and
   its `jobs` branch clears `fileName`. Nothing to run by hand.
2. **Push 2:** both fields, the optional `edition` in the `done` validator and those clean-up branches are deleted.

Tabs open from before push 1 (and the old Worker, still serving while push 1's Convex functions deploy first) send `fileName` to `jobs.create`, which
accepts it and ignores it until push 2 deletes the arg.

## 2. Pages that showed the edition

- **Entry page** (`entry/[no]/+page.svelte`): the Edition row (`:62`) and the "It must be this edition, {edition}, or
  another with the same timing." sentence (`:81`) go. "The archive holds timing, not films. …" (`site.entry.timingOnly`)
  stays. A file that doesn't match fails on `/watch` as it does now.
- **Library table** (`library/[id]/+page.svelte:63-64`): the Edition column goes; the entry number cell becomes the
  link to `/entry/{no}`; the `.edition` style goes.
- **`/get` "found"** (`get/+page.svelte:507`): the Edition row goes. The report context's match list (`:312`) drops
  `edition`.
- **Match candidates** (`MatchCandidates.svelte:35`, `:57`): the link reads `{title} · {entry number}` (`entryNo`).
- **Identity picker examples** (`IdentityPicker.svelte:140`): `#{no} · ` followed by the existing
  `site.entry.minutes` message.
- **Admin library console** (`LibraryAdmin.svelte:53`, `:69`): the edition text and column go.

Messages left unused are deleted from every catalogue and from `messages/sources/`: `site.entry.edition`,
`make.get.edition`, and `site.work.colEdition` (used only by the two places above). No new text.

## 3. Job page

Today the job page finds the video by file name (`recallVideo(j.fileName)`, `picked.file.name === j.fileName`) and
names the `.ass` download `baseName(j.fileName)`.

- When a job starts, the browser keeps that video's file handle under the job, beside the key it already keeps
  (`rememberKey(`job:${jobId}`, …)` in `get/+page.svelte:410` and `watch/+page.svelte:207`, `:273`): a new
  `rememberJobVideo(jobId, handle)` / `recallJobVideo(jobId)` pair in `saveas.ts`, in the same IndexedDB store. Only
  when there is a handle (Chromium's file picker); nothing is sent.
- The job page recalls that handle. It is where the save dialog opens (`saveAs`), it names the download
  (`baseName(handle.name)`), and it's the first video tried for a missing key, checked by fingerprint through
  `jobs.isFile` as now. The visit's own pick is used the same way when `picked.fp` is the job's (checked with
  `jobs.isFile`), instead of comparing names.
- Without a handle (another browser, Firefox, a pick by drop), the download is named after the job's title (`j.title`,
  with characters a file system refuses replaced). A dropped video is checked by fingerprint, as now.
- **Kicker** (`:158`, `make.job.kicker`): the job's title, year and episode, joined with ` · ` as the entry page's
  subtitle line is: `j.title`, `j.year`, and for an episode the existing `site.work.seasonEpisode` message with the
  media's season and episode numbers. No message of its own: `make.job.kicker` is deleted from every catalogue.
- **Locked prompt** (`:192`, `make.job.locked`): the English becomes **"The learnsub is locked with a key only its
  video gives"**, with no placeholder. Every language is rewritten from it, `messages/sources/<code>.json` updated, and
  `check-catalogue` run for each.
- The report `provide` (`:144`) drops `fileName`.

## 4. Cowatch

- The room's film record (`room/wire.ts:9`, `:149`, `:194`; `room/state.ts:7`, `:116`) loses `name`.
  `session.svelte.ts:765` stops publishing it; `FILE_NAME` goes from `session.svelte.ts:57` and `wire.ts:22`.
- The swarm hello's `video` (`protocol.ts:28`, `:75-76`; `swarm.ts:79`, `:213`) loses `name`; `same` compares sizes
  and type.
- Hard cutover: `ROOM_CHANNEL` becomes `room/2` and `CHANNEL` `film/9`, with the e2e expectations
  (`cowatch.spec.ts:153`, `cowatch-calls.spec.ts`) and doc comments that name them. Old tabs need a reload.
- The source's reopen prompt (`CowatchView.svelte:62`, `:121-125`) and `cowatch.reopen.notSameNamed`
  (`session.svelte.ts:787`) take the name from the film this browser kept when it put the film on (`Kept` in
  `rememberFilm`, which gains the local file name; never sent). Without it, the existing unnamed messages show.
- `recallVideo(filmName)` (`CowatchView.svelte:65`) becomes `recallVideo()`: the last handle, whatever its name.
  Reopening already checks the fingerprint.
- The session snapshot for reports (`session.svelte.ts:356`, `CowatchView.svelte:84`) drops `name`.
- CLAUDE.md's cowatch note drops "file name" from what peers may see.

`recallVideo`'s name filter goes once nothing passes a name.

## Testing

- `npm run check` and `npm test` in `web/`, with the Convex specs, wire/protocol/state specs and fixtures updated, and
  a `cleanup.spec.ts` case (strips both fields, leaves the rest).
- `./deploy --test` for `serve.py`.
- `node --import tsx scripts/check-catalogue.ts <code>` for every language: 0 problems.
- e2e, one test each: make a learnsub → job page → download (name from the handle, and from the title without one);
  entry page → drop a file → watch.
- Screenshots: entry page, library table, job page kicker (a film and an episode), job page locked prompt.
- One cowatch test (`E2E_SLOW=1`, one test, about 30 s or more) for the `room/2`/`film/9` cutover and reopen.
- A grep that no page or public query still returns `fileName`/`edition`.
