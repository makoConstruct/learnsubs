# Cowatch: changing the film in a session

After the swarm map (main `1f2a5b4`).

## Why

A session's film is put on once, from `/watch`. Sharing another film there (`share()` in
`src/routes/watch/+page.svelte`) leaves the session and starts a new one, with a new link to send everyone. The server
already lets a controller put a film on in a room that has one (`putOn` in `convex/cowatch.ts` overwrites `room.film`),
and every client already follows a change of film (`changeFilm` in `src/lib/cowatch/session.svelte.ts`). What's
missing is a way, inside the session, to pick the next film.

## In the session

- Only a controller can change the film (`putOn` already insists). For anyone else the video area doesn't react to a
  drag and there is no button.
- For a controller, the video area is a drop zone: it highlights while a file is dragged over it. A **Choose the video**
  button under the player does the same where there's no dragging (phones). A room with no film on gets the same
  drop zone.
- Once a file is picked, the video area shows **[Play the file] [Search the archive] [Cancel]**. The film that's on
  keeps playing for everyone meanwhile; nothing reaches the room until the new film is put on.
  - **Play the file** puts it on as a plain video, as `/watch` does: the default audio track, and the file's embedded
    subtitles.
  - **Search the archive** runs the matcher (below) with a progress line. On a match the film goes on with its
    learnsub, in the translation `defaultTranslation` picks for the dropper's native language (as sharing does today).
    With none, it says so and leaves **[Play the file] [Cancel]**.
  - **Cancel** forgets the file.
- There's no learnsub creation here: a file is matched to an existing learnsub, or it plays as a plain video.
- The new film starts at 0, paused; a controller presses play once people have it.
- Picking the film that's already on (same fingerprint, same source) does nothing.
- Failures show under the video area with the existing `watch.fail.putOn`. The room gets no chat line: the player's title
  changing is the announcement.

## The matcher

`src/lib/media/archive-match.ts`:

```ts
findArchiveMatch(client, file, fp, { signal, onProgress }): Promise<ArchiveMatch | null>
```

where `ArchiveMatch` names the entry (`_id`, `no`). Inside, an ordered list of strategies, each
`(ctx) => Promise<ArchiveMatch | null>`, is tried until one finds a match. New techniques (faster, or with fewer
server reads) are added to or reordered in that list without touching its callers. `signal` aborts the search;
`onProgress` reports the audio check's percentage.

The first version is `/get`'s matching without the person choosing the work:

1. **Exact copy.** `entries.byFile({ fp, keyId })`: one indexed query, finding the file an entry was made from or a
   copy already matched to one.
2. **Same title, same audio.**
   - Titles from the file name (`guessTitle`) and the container's title tags (`mediaTitles`, cleaned with
     `guessTitleText`), as `/get` does. A guessed season and episode make it a series.
   - Each title looked up with `identity.suggest` (the archive's own search index). For a series,
     `identity.playable` picks the episode.
   - `compatibility.candidates({ workId })` for each work found, those registered with reference audio, ordered by how
     close their runtime is to the file's.
   - The audio check, as `MatchCandidates.svelte` does it: `probeMedia`, `fingerprintAudio` over the candidate's
     windows (at most 6 × 30 s), `fileKey`, then `compatibility.assess`. At most 3 candidates, stopping at the first
     `compatible`.

It never calls `metadata.request`: that is `/get`'s Wikidata lookup, which reaches an outside service and writes rows.

**One server change.** `compatibility.candidates` requires the spoken language, which `/get` asks the person for.
`lang` becomes optional; without it every entry of the work is a candidate. The audio comparison rules out entries in
another language.

**Where the server reads are**, for improving it later: `suggest` reads up to 50 search rows per title, and their
works; `candidates` is a query per work; each `assess` is an action, which on a match writes a `files` row (the
existing compatible-copy record, which a later `byFile` finds in one step).

`/get` keeps its own picker and `MatchCandidates` for now; it can move to the matcher later.

## Opening the matched entry

`/watch`'s entry loading (the `timingsSource` effect: `fileKey`, `compatibility.fileAccess` and `unwrapKey`,
`entries.timingsUrl`, `loadLearnsub`, the matched audio track and subtitle offset) moves to one shared function,
`openEntry(client, entry, file, fp)`, in `src/lib/learnsub/`. `/watch` and the session both call it. The session then
builds the meta the same way `share()` does: `rebuild` with `defaultTranslation`, at the matched audio track's subtitle
timing.

## Session

`Session.putOn` is unchanged; `CowatchView.svelte` calls it with the new file, its meta, and
`{ duration, paused: true, pos: 0, rate: 1 }`. The film-change path has so far only run when a source reopened the
same film, so changing it mid-session needs checking:

- the old film's network closes, and its late signals and pieces are dropped (`retiredFilms`);
- a peer that was source of the old film stops being one;
- the player resets its subtitles, audio track and position for the new film;
- a source reopening after a reload still only reopens the film that's on.

## Text

Reused: "Choose the video" (`cowatch.view.choose`), "Search the archive" (`site.listings.searchLabel`), "Cancel"
(`site.picker.cancel`), "Checking audio in your browser… {progress}%" (`site.match.checking`),
"Couldn't put the film on: {reason}" (`watch.fail.putOn`).

New, in all 77 catalogues with their sources (`check-catalogue.ts` reporting 0 problems for each):

- `cowatch.view.playFile`: "Play the file"
- `cowatch.view.noMatch`: "No learnsub in the archive matches this file."

## Testing

- The matcher: a unit test per strategy and for their order (exact first, stop at the first match, at most 3 audio
  checks, abort), against a fake client.
- `compatibility.candidates` without `lang`.
- Backend: a second `putOn` replaces the film and clears the old film's seed and tree fields.
- One two-peer browser run that changes the film mid-session, from plain to plain and plain to learnsub. Once, not
  repeated.

## Not now

- Making a learnsub from inside a session.
- Dropping subtitle files with the video.
- Wikidata lookups, or any matching that needs the person to choose the work.
- Moving `/get` onto the matcher.
