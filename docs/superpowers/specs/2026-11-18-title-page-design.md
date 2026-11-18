# The title page: one page for a piece of media, with your copy

Design, 2026-11-18. Terms as in `docs/source-selection.md`: a **title** is a work (a `works` row: a film, an episode,
another video; a series has its own page of episodes); a **recording** is one audio recording of it (an `entries` row,
the "family": each dub is its own); a **version** is one of a recording's sources with the translations made on it.
It follows `2026-11-18-make-another-version-design.md`, shipped the same day.

## Why

The archive has two pages for one piece of media. The title page (`/library/<id>`) describes it and lists its
recordings and versions, and can do nothing with a video. The entry page (`/entry/<no>`) is one recording's page: the
same facts again, and the only "put your copy of this video here" in the library. For most titles, which have one
recording, they show nearly the same thing.

The link added to the entry page yesterday, "Make another version", made the gap plain: with no video open it can only
lead to `/get`'s ordinary drop zone, which says nothing of the entry, and forgets it if the file dropped isn't already
known for that recording. The page that shows the versions is not a page where one can be made, or watched.

## Goals

1. A title's page takes the viewer's copy of the video ("Put your copy of this video here"), finds which of the
   title's recordings it fits, and stays, showing for each recording it fits what `/get`'s Found view shows: Watch, and
   what this file can add a version from.
2. `/entry/<no>` for a recording that has a title goes to that title's page, at the recording.
3. Making a version from the title page opens `/get`'s form for that recording, on the choice made, with the file.
4. The series page shows, for each episode, the highest level among its versions, as the mark alone.

## Not in this design

- `/get`'s Found view: untouched, for files dropped on `/get` and for recordings with no title. Sending `/get`'s
  recognised files to their title page instead (one Found, approach B below) is a later step.
- A file input on a series page.
- "This doesn't match my video" (`make.get.notMyVideo`), which Found offers for a match made by comparing audio: a
  wrong match is still set aside on `/get` (Make another version, Cancel, then Found's link), and reported from the
  player.
- Translations (adding a gloss stays on `/watch`), levels, the order of preference, the panel, what `/watch` opens.
- Opening a particular version from its row: Watch goes to `/watch?entry=<no>`, which chooses as it does today.
- The words for these things. The series page's "Versions" column and "{n} versions" count recordings, and a version
  elsewhere is a source: left as it is.
- Changing the links to `/entry/<no>` elsewhere (the home page, `/recent`, the player's header, the job page, `/you`,
  `/get`): they keep working through goal 2.
- Anything in the pipeline, the ledger or balances. `make()` and the offer are not changed.

## What would make this a failure

- A link to `/entry/<no>` anywhere, old or new, that stops leading to that recording.
- A recording with no title losing its page, or its way to be watched.
- A job that starts, or anything charged, without the form's own button on `/get`.
- New on-screen text the user hasn't approved in its exact English (`CLAUDE.md`).
- The title page reading a video nobody dropped, or looking a file up before one is chosen.
- A second, diverging set of rules for what a file can add: the title page uses `versionRows` and
  `betterVersionTrack`, as Found does.

## Approaches

- **A. The title page gets its own view, on the same rules (chosen by the user).** It reads the file, looks it up
  and compares it as `/get` does, and lays the result out per recording. `/get` keeps its Found view. Two views of
  "your file matched", one set of rules; a dual-audio file shows both its recordings at once where `/get` needs a
  track selector.
- **B. One Found, on the title page.** `/get` sends a recognised file to its title page. The cleanest concept, but it
  rewrites flows about thirty e2e tests pin, and recordings with no title still need a Found somewhere.
- **C. One shared Found component.** `/get`'s Found is built around one file and one selected audio track, with the
  form's state threaded through it; the title page wants the per-recording shape.

The user also chose, of what the page does once it has matched a file: **stop and show**, not going straight to the
player (the entry page's way today) and not "to the player unless the file can add something". It costs someone who
only wants to watch from the library one click; `/watch`'s own remembered video stays the way with none.

## The title page

For a film, an episode or another video (`work.kind !== 'series'`). A series' page changes only as "The series page"
says.

```
時光代理人 · S01E01                                   (title, other titles, facts, description: as today)

Put your copy of this video here                     (the entry page's heading, sentences and drop zone)
[ Choose your copy of the video · or drop it here ]

Available versions
No     Language   Version                              Translation               Minutes  Words
0045   Chinese    ▮▮▯ Transcribed Nov 12, 2026         English, English gloss         23  1,797
```

With a file that fits recording 0045:

```
Your file   Link.Click.S01E01.mkv · change

Available versions
0045   Chinese    ▮▮▯ Transcribed Nov 12, 2026         English, English gloss         23  1,797
                  [ Watch it ]
                  Chinese subtitles   [ #3 · chi · Chinese ]  add a file or drop it here
```

### Taking the file

The input is the entry page's own: its heading (`site.entry.putHere`), its two sentences (`site.entry.timingOnly`,
`site.entry.whatFits`) and its drop zone (`site.entry.choose`, `site.entry.drop`), above the table. Nothing is read
until a file is chosen here, with one exception: a file already held in the `picked` store on arrival, with its
fingerprint, is taken up when `entries.byFile` says it is known for one of this title's recordings. So coming back
from the player or from `/get`, and arriving from the player's link to its entry, show the page with that file; a
file held for something else leaves the drop zone as it is.

Once chosen, the file goes in `picked` (so `/watch` and `/get` find it), and the page reads what `/get` reads: its
fingerprint and key id, its audio tracks, and, from a file `/get` reads text tracks from (`readsTextTracks`), its
subtitle tracks' headers. In the input's place the page then says which file it holds ("Your file", `make.get.yourFile`)
with a way to change it (`watch.change`). A file that can't be read goes back to the drop zone with the reason
(`site.entry.readError`, as the entry page).

### Finding its recordings

1. **Known.** `entries.byFile` for the fingerprint and key id, as `/get`: each row names a recording and the file's
   audio track for it. A recording of this title with a row is matched, whatever the track.
2. **A copy not seen before.** The file's audio is compared with this title's recordings it isn't known for, as
   `/get` does once a title is chosen: one run for the file, each recording against the file's first track tagged
   with the recording's language that isn't a commentary or description track (a file whose one track is untagged is
   compared with each). A match is recorded by the server and so arrives through `entries.byFile`. This is
   `MatchCandidates`, given what this page needs through new optional properties, with its behaviour on `/get` and
   `/watch` unchanged: no list of the recordings of its own (the table is that list, and its links to `/entry/<no>`
   would lead back here), and a track for each recording's language in the one run. It still says in its own words
   what it is doing and what it found, and stays until its answer has arrived, as `/get` keeps it.
3. **Known for another title only.** The page says so with what Found says of a match: "Matched entry"
   (`make.get.matchedEntry`) and a link to that recording (`/entry/<no>`, which leads to its title). Nothing is offered
   to be made for this title from a file the archive holds as something else.
4. **Known for nothing.** A link reading "Get a learnsub" (`nav.get`) leads to `/get?work=<id>` with the file, where
   the title is already chosen (`IdentityPicker`'s initial values, as `?series=` gives a series) and the form is the
   ordinary one for a new recording. It stands whenever a file is held and `entries.byFile` has no row for it,
   comparison running or not.

### A matched recording

Under the recording's versions in the table, in a row of its own spanning the version and translation columns:

- **Watch it** (`make.get.watch`), to `/watch?entry=<no>` (with `gloss` carried, as the page carries it today).
  Filled, or outlined where the notice holds, as on Found.
- **What the file can add** (`versionRows`, with the recording's language and originals, its versions with their
  levels, the file's audio and text tracks): the rows as on Found, labelled "{language} subtitles", or headed by the
  notice's sentence where `betterVersionTrack` gives a track (`BetterVersionNotice` with the rows as its children;
  showing it marks the notice seen for the recording, as Found does).
- **Make another version** (`make.get.makeAnother`), plain, except while a track's row is listed, as on Found.

Rows and the plain button need the recording's audio track readable in the file, as on Found. A recording the file
doesn't fit shows nothing more than it does today.

### To the form

A row, or the plain button, goes to `/get` with the file and with what was chosen, kept in the `picked` store beside
the file: the recording's number, and the spoken text (a track's number, a subtitle file, or nothing for the plain
button). `/get` takes it once, on arrival: it starts the file on that recording's audio track (as `?entry=` does)
and, when Found for that recording is reached, opens the form in the family on that choice (`makeFrom`, or
`makeInFamily` for the plain button). Cancel there returns to `/get`'s Found. A reload of `/get` has lost the file, as
always, and the choice with it. The file row takes only subtitle files, as on Found.

### What the entry page showed that this page doesn't

Cue counts for the spoken text and each translation, and the line saying a transcript came from speech recognition.
The version's label says it was transcribed, and its date; the table has minutes and words.

## `/entry/<no>`

- A recording with a title (`entry.workId`): the page goes to `/library/<workId>#entry-<no>`, replacing itself in
  history, with `gloss` carried. The title page gives each recording's first table row that id and, once its
  recordings have loaded, brings the one named into view itself (they load after the browser would have).
- A recording with no title: the page stays as it is today, its drop zone and its "Make another version" link
  included.
- An entry that doesn't exist, or fails to load: as today.

The title page's own links from a recording's number to `/entry/<no>` go: the number is plain text.

## The series page

Each episode's row shows, after its title, the mark of the highest level among all its versions, in any of its
recordings, in a column with no heading (built and tested on 2026-11-18, ahead of this design: `library.work` returns
`level` on each episode).

## Text

No new message. Reused: the entry page's input (`site.entry.putHere`, `timingOnly`, `whatFits`, `choose`, `drop`,
`readError`); "Your file" and "change"; "Watch it"; "Make another version"; "{language} subtitles", the track label
and "add a file or drop it here"; the notice's sentence; "Get a learnsub"; `MatchCandidates`' own messages.

`site.entry.whatFits` ends "The player checks when you open it." On this page the comparison happens before the
player, which then checks again: still true, a little off. Rewording it is a new message and needs the user's yes.

## Calls made in writing this up

The writer's, open to correction:

- A file held from elsewhere is taken up without being chosen here only when it is already known for one of this
  title's recordings.
- A file known only for another title is pointed to that recording, and offered nothing here.
- "This doesn't match my video" isn't on this page.
- The "Get a learnsub" link shows as soon as a file is held that is known for nothing, comparison running or not.
- The choice travels to `/get` in the `picked` store, not in the address: a subtitle file can't go in an address.
- `MatchCandidates` is extended by optional properties, not copied.
- Cue counts and the speech-recognition line are dropped for recordings with a title.
- Links to `/entry/<no>` elsewhere are left to go through the redirect.
- The recording's number on the title page stops being a link.

## Left to the builder

- The matched recording's row in the table: its layout at 1280 and 375 px, in both themes; a screenshot of each
  state is the test (no file; a file matched with the notice; matched with only the file row; matched with nothing
  to add; no match).
- Which module holds the file's reading so the page and `/get` don't each keep their own copy of the same few calls,
  if sharing it is small; `/get`'s behaviour must not change.
- How `/get?work=<id>` hands the title to `IdentityPicker` (an episode goes as its series with its season and
  episode numbers: the identity check accepts a top-level title), and that a series can't be given (`jobs.create`
  refuses one).
- The e2e harness for the title page with a file (`web/e2e/library-ui.spec.ts` mounts the library's pages;
  `web/e2e/library-creation.spec.ts` has the fixtures for a file's tracks and the comparison).
- `docs/source-selection.md` section 7 brought up to date.
