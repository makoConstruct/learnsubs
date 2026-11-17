# Making another version: one place, three doors

Design, 2026-11-18. Terms as in `docs/source-selection.md`: a **family** is one recording of a work (an `entries`
row); a **version** is one of its sources with the translations made on it. It follows
`2026-11-17-version-quality-design.md`, which made a version's quality visible (the mark, the panel, the notice).

## Why

Quality is now shown everywhere versions are listed, but the way to make a better one is scattered and hard to
find. An audit of the site on 2026-11-18 found:

- Making a version needs the video open in the browser, so it happens only on `/get` and `/watch`. The library pages
  (title, entry, `/recent`, listings) show marks and offer nothing to do about them.
- The notice (`BetterVersionNotice`) is the only prompt, and it covers one case: a plainly labelled Matroska text
  track, in a family with no version from supplied subtitles. Nothing is said to someone holding an external
  subtitle file, an SDH or oddly named track, or a file for a family whose only version is supplied subtitles that
  don't fit.
- On `/watch` the notice shows once per family per browser. After that, someone who sees the transcript get words
  wrong mid-film has to know to go to `/get` and drop the file again.
- On `/get`'s Found view the general way in is one button, "Make another version", which opens the new-learnsub form
  with nothing said about what this file could add.

## Goals

1. `/get`'s Found view is the one place where a version is chosen to be made: it lists what this file can add to
   the family, one row each, and each row opens the existing form with that spoken text chosen.
2. A row is listed only when it could raise the family's best level.
3. `/watch` and the entry page each have a standing door to that view.
4. The form, the offer and `make()` on `/get` stay the only way a job of kind `source` is made, unchanged.

## Not in this design

- Translations: replacing a gloss or subtitles, carrying translations to a new version, the listings' "Can be
  added" chain. (`jobs.addTranslation` still refuses a second translation of a kind in a language.)
- Suggesting a remake of the same kind because the method has improved. Decided by the user on 2026-11-18: no public
  "made by an older method" flag; same-kind remakes stay unprompted.
- Any change to levels, the order of preference, the panel, or what opens (`source-choice.ts`). Nothing is replaced:
  a new version sits beside the others and the existing order prefers it.
- Doors on the title page, listings, `/recent`, the job page or `/you`.
- Making a version from `/watch` in place, or from a file `/get` can't read text tracks from (an MP4's tx3g).
- Any change to `convex/`, the pipeline, balances or the ledger.

## What would make this a failure

- Prompting a worse or duplicate version: a dub's own subtitle track, or a second version the family already has
  the equal of.
- Anything that generates, and so charges, without the form's own button.
- A mark on a row: three bars on a track before the check has run is a promise about that track. (The notice keeps
  the mark it shipped with, on Found and on `/watch`: it stands for the level, beside a sentence that says "would".)
- An extra click on the way to watching, from the entry page or from Found.
- New on-screen text the user hasn't approved in its exact English (`CLAUDE.md`).

## Approaches

- **A. Grow `/get`'s Found view (chosen by the user).** Found is already this family with the file open: read,
  matched, tracks probed, versions listed. The other pages become doors to it. Reuses `?make=`, the `picked` store
  and the track rules. The centre has no address of its own without a file.
- **B. The entry page as the centre.** Linkable, and already where the library points. But a drop there goes
  straight to `/watch` today: either everyone gets an extra click or the page stops only when there is something to
  add, which is the notice again. It also needs `/get`'s matching and probing ported.
- **C. In place on `/watch`.** No navigation at the moment of noticing, at the price of extracting and uploading
  audio beside a playing film and a second copy of the paid flow.

## The Found view

Under the matched entry and its versions (listed as today, each with its mark and label), the spoken-language
subtitles this file can add a version from. The list is labelled as the form labels the same choice: "{language}
subtitles" (`make.get.subsIn`).

```
Matched entry          0417 · Title
                       ▮▮▯ Transcribed 3 Nov 2026 · English gloss

Japanese subtitles     [ Track 3 · Japanese ]          filled: the default track
                       [ Track 4 · Japanese SDH ]
                       add a file or drop it here

[Watch it]  [Choose another file]
```

### The rows

Each row is a button (the file row a drop zone). The rules, for the family `found` and the audio track selected:

| Row | Listed when | What it opens |
|---|---|---|
| A subtitle track | The family has no version of kind `subtitles` (whatever its level, and one being made counts: `betterVersionTrack`'s condition). One row for each text track `/get` can make a version from (`madeFromTrack`) that is in the family's language (`trackLanguage`) and not partial (`isPartialSubtitle`). None on a likely dub (`chooseSubtitles(...).dub`). | The form in the family, that track chosen as the spoken text |
| A subtitle file | The family has no version of level 3, and it isn't a likely dub. | The form in the family, the dropped file as the spoken text |

- **Order:** the track `chooseSubtitles` takes by default first and drawn filled; the other tracks by number, plain;
  then the file row. With no default track (two plain candidates, say) no row is filled.
- **No mark on a row,** and no line count: the form shows the lines once it has read the tracks.
- **Opening the form** is `makeInFamily` with the spoken text set as a viewer's own choice would be (`setSub`,
  `setSubFile`: `spokenChosen`), so a later re-application of defaults doesn't undo it. The form's selector stays
  free: someone can still change the spoken text there, to transcribing included. Cancel returns to Found with the
  rows.
- **The plain "Make another version" button** stands among the actions as today, and is left out only while a track
  row is listed (a track row opens the same form). The file row alone doesn't take it away: with an MP4, or a file
  with no usable text track, it is the only way into the form without a subtitle file in hand.
- With no row to list, the label isn't shown either.
- All of it needs the selected audio track readable (`audio.some(a => a.number === audioTrack)`), as the button does
  today.

The rules are one pure function beside `betterVersionTrack` in `web/src/lib/learnsub/better-version.ts`, with a
spec: the family's versions with their levels, the file's tracks and the viewer in, the rows out. `betterVersionTrack`
stays the notice's rule.

### The notice on Found

When the notice's condition holds (`betterTrack !== null`), its sentence (`make.get.betterVersion`), with the
three-bar mark it has today, heads the rows; the notice's own button goes, because the filled row is that button.
"Watch it" is drawn outlined then, as today. Showing it still counts as `/watch` having shown the notice
(`markNoticeSeen`).

## The doors

All three land on `/get` with the file `/watch` or the viewer already has in the `picked` store.

1. **`/watch`, standing.** A link reading "Make another version" in the player's foot, beside the report links,
   whenever a learnsub is open on a file (one version or several). It goes to `/get?entry=<no>`. Never for a room's
   guest, and not while the viewer is hosting a room: leaving `/watch` would leave the room.
2. **The entry page.** The same link under the facts list, to `/get?entry=<no>`, clearing the `picked` file as the
   series page's link does, so `/get` asks for the video. The drop zone still goes straight to `/watch`.
3. **The notice on `/watch`.** Unchanged: once per family per browser, to `/get?make=<no>`, which opens the form on
   its track at once.

**`/get?entry=<no>`:** once the file is read and matched, if it is known for that family the view starts on that
family's audio track, so Found shows that family and not another the file also belongs to (a dual-audio file). The
parameter is taken off the address on arrival, as `make` is. A file not known for that family goes on as any file
does. `?make=<no>` starts on the family's track in the same way and then, as today, opens the form at once when
`/get` finds the track too: today a dual-audio file can land on its other family, and the notice's button then
opens nothing.

## Text

No new message. Reused:

- "Make another version" (`make.get.makeAnother`): the button on Found, and both links.
- "{language} subtitles" (`make.get.subsIn`): the rows' label.
- The track rows: `make.get.track`, as the form's selector labels a track.
- The file row: "add a file or drop it here" (`make.get.addFile`).

## Calls made in writing this up

The writer's, open to correction:

- A track row is listed for every full track in the language, SDH and oddly named ones included, not only the
  default: the form already lets a viewer choose them, and Found is where that choice is now made.
- Track rows go by "no version from supplied subtitles", the notice's own condition, so a family whose supplied
  subtitles failed the check isn't offered the same track again; it is offered a file and a transcription.
- The standing link on `/watch` shows even when Found will have no row to list: it is the door, and Found says what
  can be made.
- The entry page's link clears the picked file.
- Rows carry no line counts, so Found doesn't read the file's subtitle text.
- No Transcribe row, though one was sketched to the user for a family whose every version is level 1. It would be
  the only row that isn't subtitles, it needs a label the site doesn't have, and such families are rare (supplied
  subtitles that pass the job's refusal and fail the check). The plain button and the form's selector reach it.
- The rows are labelled "{language} subtitles", not "Make another version" as sketched to the user, so the plain
  button can stand beside them without the same words twice.
- `?make=` also starts on the family's track.
- A version whose job hasn't published its source yet is invisible to these rules, as it is to the notice today:
  for those minutes the same track is offered again. Closing that needs a public query of a family's running jobs,
  which this design doesn't add.

## Left to the builder

- The rows' layout in Found's facts list and how the notice's sentence sits above them; the site's style rules
  (`web/src/app.css`): no colour without meaning, no outlines, lines at least 3 px. A screenshot of each state is the
  test.
- How "hosting a room" is told on `/watch` (`cowatch.session`).
- A track row whose track turns out to have no dialogue once read: the form already refuses it in its selector.
- Tests: a spec for the row rules; `web/e2e/library-creation.spec.ts` pins Found and the form, and
  `better-version.spec.ts` the notice's rule.
- `docs/source-selection.md` section 7 ("A new source is suggested…") brought up to date.

## Found by the audit and left alone

- A new version starts with only its maker's translations, and the order puts "has my language" above level, so
  viewers in other languages keep opening the older version until someone adds a translation to the new one.
- `docs/source-selection.md` section 7 says a newer gloss becomes current; publishing does retire the older one
  (`jobs.ts`), but `addTranslation` refuses to start one, so no viewer can.
- Nothing stops a second version of the same kind being made and paid for from the form.
- A family whose every version is level 1 isn't told that transcribing would be better.
- A version being made is unknown to the browser until its source is published (above).
- The site's words for making vary: "Get a learnsub", "Make one", "Make another version", "Make a version from the
  subtitles", "Add a gloss", "Add translation subtitles from this video".
