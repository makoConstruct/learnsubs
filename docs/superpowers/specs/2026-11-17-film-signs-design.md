# Film signs in learnsubs

## Intent

Typeset subtitle tracks translate the text in the picture: shop signs, phone messages, newscast captions, episode titles.
Today a learnsub loses all of it. `ingest.as_srt` (`learnsubs/ingest.py`) takes sign styles out of both sides before
anything else, the learnsub format has nowhere to put them, and the player draws only its own subtitles, never the file's.
On Link Click S01E01 with Mai's English track, a viewer of the learnsub never sees "Darling, are you home yet? …" on Mom's
phone, or "FEMALE BODY FOUND IN RIVER" under the newscast.

The user wants every set of signs available when a learnsub is made to be stored in it, in whatever language, without
anyone choosing a track, so a later viewer needs nothing particular in their own file. Signs come only from when a
learnsub is made: the player never reads them from the file being played. Adding signs to a learnsub that has none
belongs to the separate investigation of how learnsubs are augmented and replaced.

Signs are kept as text and timing only, and shown in an area of their own, not where the file placed them.

## Goals

- When a learnsub is made, or a translation added from subtitles, the signs of every text subtitle track the browser can
  read in the file are reduced to text and timing and stored in the learnsub, one set per language.
- The player shows signs in the language being watched (the shown translation's language), whether that translation is
  supplied subtitles or our gloss.
- Signs show in the bar above the film when there is one and the group fits; otherwise in a corner card at the top left.
- A "Signs" chip in the row of text toggles under the player, on by default, remembered per browser.

## Non-goals

- Song lyrics and karaoke stay dropped, as today (`song_styles`).
- Image subtitles (PGS, VobSub, DVB) stay unsupported: their signs would need text recognition.
- SRT lines in capitals that `text.on_screen` takes for on-screen text stay translation lines, as today.
- Signs aren't aligned, glossed, linked to source words or read aloud. They are plain text.
- No position, rotation or styling from the file is kept, beyond the reading order it gives (below).
- The `.ass` export (`web/src/lib/render/ass.ts`) doesn't include signs in this round.
- Films played with only their own subtitles (no learnsub) are unchanged.
- The player doesn't read signs from the file being played. Learnsubs made before this change, and learnsubs whose inputs
  had no signs in a language, show none in it; adding signs to them is part of the separate investigation of augmenting
  and replacing learnsubs.
- Signs-only tracks get no special handling: they still can't be chosen as a source (`isPartialSubtitle`), and in
  practice a file with one also has the same signs in its full track.

## Anti-goals

- A learnsub that grows by megabytes: songs, drawings and frame-by-frame repeats must not reach storage (Apothecary
  Diaries' opening and ending are 7.4 MB of karaoke; Link Click's 1,438 sign lines are 24 entries once reduced).
- Signs that hide the dialogue, or that cover the source-language text in the picture the learner is reading. That is
  why they don't go where the file placed them.
- Any new text on the site beyond the one approved label (below).

## Constraints

- Money (CLAUDE.md): this touches no balance, ledger or price. Signs don't count toward a job's characters
  (`dialogue_chars`, `srcChars`/`trChars`) and don't change estimates.
- Translations: the one new message is `watch.player.signs`, English "Signs", approved by the user. English only in this
  change; the other catalogues show English until a translation batch (`check-catalogue.ts --behind`). Context for that
  batch, also as a comment beside the chip: text in the picture translated (signs, captions, screens, titles), as
  subtitlers call it; not road signs, signatures or sign language. Each language uses its subtitling term, or a plain
  "text on screen".
- Stored learnsubs are layers, format 5 (`learnsubs/layers.py`, `web/src/lib/learnsub/layers.ts`). Layers already stored
  have no signs and must stay valid as they are.
- Pipeline and web deploy from `main` together (`.github/workflows/deploy.yml`).

## Approaches considered

1. **Signs only in a supplied subtitle translation.** A translation made from a subtitle track carries that track's
   signs. Smallest, but stores signs only in the language someone supplies a track in.
2. **Signs as a learnsub part of their own, added per language.** Any language can have them, but it is a new kind of
   addition with its own flow, price and wording.
3. **Keep the original typeset lines and draw them with libass.** Ruled out: the user wants text and timing in an area of
   their own, and songs would bring the size back.

**Chosen (the user's direction): every sign set found is stored with what the job makes.** It takes approach 2's reach
(every track with signs in it, no choice to make) without a new kind of addition, by riding on the jobs that already
run. One extractor, in TypeScript, runs in the browser when a job's inputs are read.

## Design

### Which lines are signs

The sign styles of an ASS track are `sign_styles(...)[0]` less `song_styles`, as `learnsubs/ingest.py` decides today, with
the styles `song_styles` reports as captions (twinned, mostly in capitals, like Link Click's "News") counted as signs. The
browser port is `web/src/lib/subs/analyse.ts` (`signStyles`, `songStyles`, `rubyStyles`), which must keep agreeing with
the pipeline. Furigana styles and typeset dialogue are not signs. SRT and WebVTT tracks have no styles and give no signs.

### Reducing them (one TypeScript module, run when a job's inputs are read)

A new extractor beside `analyse.ts`, `signsOf(assText) → Sign[]`, where `Sign = [startMs, endMs, text]`:

1. Keep events of sign styles that aren't comments.
2. Drop drawings: an event in drawing mode (`\p1` or higher) has no text.
3. Text is the event's plain text (tags out, `\h` a space, `\N`/`\n` a line break), trimmed; drop empty.
4. Merge repeats: the same text in events that overlap or touch (gap up to 100 ms) is one sign from the first start to
   the last end. Motion-tracked signs are written once per frame; this is what collapses them.
5. Reading order: signs that start together (within 100 ms of the first, which typesetters stagger by a frame or two;
   they then all start with the first) are ordered by their placement (`\pos`/`\move` start point, else the style's
   alignment and margins), top to bottom, then left to right. "Mom" comes before Mom's messages.
6. Sort by start, then reading order.
7. Cap: at most 2,000 signs and 200 KB of text per language; past that the set is dropped whole and the trace says so (a
   pathological track, not a film). (Builder may tune the numbers; the point is a bound.)

**Dialogue typeset like signs (our call).** `signStyles` tells typeset dialogue from signs partly by the other side's
line starts (`otherStarts`), which `ingest.py` only has for the job's two sides. For every other track the extractor takes the
chosen source track's line starts, when the source is subtitles. With no source lines to compare (a transcribed
source), the baseline test alone decides. As a guard either way, a track whose would-be signs number more than half the
source's lines, or cover more than a third of the film's dialogue time, is taken for a dialogue track and gives no signs.
Parity with `ingest.py` is required for the same inputs: given the same other starts, the same styles are signs.

Each track's language is the one the make flow already gives it (container tag, or `text-language.ts` for a file without
one), as a BCP 47 primary subtag like translations use.

When several tracks have signs in one language, keep one set: the track supplied as the translation, if any; else the
track with the most signs.

### Make route

The browser runs the extractor over every supported text track in the file (`readEmbedded` already extracts them all in
one pass) and over any subtitle file the person supplies, and uploads the result as a new job input, role `signs`:

```json
{ "<lang>": { "from": "audio" | "src_subs" | "tr_subs", "signs": [[startMs, endMs, "text"], ...] } }
```

`from` names whose timeline the signs are on: `audio` for an embedded track of the file whose audio was extracted, or the
input whose file they came from. Small: a bound like 2 MB in `UPLOAD_BYTES`. No input when no signs are found.

- `web/convex/jobs.ts`: `ROLES` gains `signs`; an addition may upload `tr_subs` and `signs` (today only `tr_subs`). An
  added gloss uploads nothing and gets no signs.
- `learnsubs/job.py`: fetches `signs` when present, and puts each set on the timeline its layer uses:
  - a source job: `audio` signs as they are and `src_subs` signs through the same `coarse_sync` the source subtitles get,
    both onto the **source layer** (step 1). `tr_subs` signs go with the supplied translation (our call): they are
    stored on **that translation's layer**, put on the source's timeline in step 2 by the same map `sync_translation`
    finds for the translation's lines (`sync_translation` returns that map; today it returns none). If that translation
    is left out, its signs go with it (also when the source is transcribed and the supplied subtitles served as its
    evidence);
  - an addition: signs from the added subtitles' file, onto its translation layer through that translation's
    `sync_translation` map; other origins aren't accepted.
  A signs input that can't be read or placed is left out with a warning in the job log; it never fails a job.
  Signs cut by a time map behave as the song windows do (`song_windows` handling of cuts): a sign whose middle falls
  before 0 is dropped, others clamped.
- The trace notes per language: track, count in, count out, dropped and why.

### Storage

Each layer the job writes gains an optional `signs` field: `{ "<lang>": [[startMs, endMs, "text"], ...] }`. Signs go on the layer
whose timeline they were put on (Make route, above): the source layer, or a supplied translation's layer. Layers without it (all of today's) are unchanged.

- `learnsubs/layers.py` validates it (languages as translations', times finite with end ≥ start, text a non-empty string,
  sorted) and includes it in `source_layer`/`translation_layer`; `_known` field lists gain it.
- `web/src/lib/learnsub/layers.ts`: types gain it; `assembleTimings` gathers one set per language, taking the source
  layer's first, then translations' in their stored order, first come first kept.
- `Timings` (`v3.ts`) gains `signs?: Record<string, Cue[]>`, validated in `validateV3` and `timings.validate_v3` with
  parity, and `splitTimings` puts it back on the source layer (test tooling only).
- No version bump: the field is optional, every reader that enforces known fields ships in the same deploy, and the web
  assembler already ignores fields it doesn't know. (Builder: confirm nothing else reads stored layers strictly, such as
  `sealed`, `rebuild`, cowatch.)

Cowatch: peers get the film's render learnsub in its meta (`cowatch/meta.ts` `parseMeta` → `parseLearnsub`), which
gains the same optional `signs`. No protocol version bump: a peer from before ignores the field and shows no signs until
it reloads.

### Watch route

The language watched is the shown (lower) translation's language. With no translation shown, no signs.

If the learnsub has signs in that language, they show, on the learnsub's timeline like its subtitles
(`subtitleOffsetSeconds` applies as it does to the translation). Otherwise none, and the chip is hidden. The file being
played is never read for signs, so the watch page reads no more of it than today, and cowatch guests see the same signs
as the host because they come with the layers.

### Display

Groups: consecutive signs whose display times overlap form a group (after the hold below). A brief sign is held on screen
until at least 1.5 s after its start, unless the next group starts first.

- **Bar:** when the film leaves a bar above it (Tight display off, or a film wider than the window), the group shows in
  that bar: signs side by side, each wrapping inside its own column, short ones not broken mid-phrase, a thin line between
  them (the user liked the dividers), warm colour, a little smaller than the dialogue, sized in the subtitle unit (`--u`).
- **Fit:** per group, measured in the DOM: if the group is taller than the bar, it shows in the card instead for as long
  as it is up; the next group tries the bar again.
- **Card:** top-left of the picture, translucent dark panel, thin accent edge, one row per sign with the same thin lines
  between rows, at most about a third of the picture's width, as tall as the group needs. In dual mode (both translations
  shown, the second at the top: `Player.svelte` `topBlocks`), the card sits below the top translation's block.
- Signs never move the dialogue.

The mockups that were agreed: `work/sign-mockups/index.html` ("Chosen" tab) and `work/sign-icon/index.html` (option E).

### The chip

In the row of line chips under the player, after the reading aids: a `LineChip` with a checkbox, `LineIcon name="signs"`,
and `t('watch.player.signs')`. Shown only when there are signs for the language watched. On by default, the choice kept in
`localStorage` like `readings` (`web/src/lib/picked.svelte.ts`). No size control.

The icon (option E): in `LineIcon.svelte`'s 18×16 box, the picture as a rounded outline at 30% (stroke 1.5, rx 2) and a
lit card in its top-left corner as two short bars, 7.5×2 and 5×2, rx 1, at (3, 3) and (3, 6.2).

## Testing

- Extractor (vitest): Link Click S01E01 Mai English (24 signs, no drawings, phone group in reading order), Evangelion 1.0
  NoKaraoke (pieces of one sign ordered by position), Apothecary Diaries (OP/ED karaoke gives no signs; episode title and
  "Next Time" do), a plain dialogue track (none). Trimmed fixtures, not whole files. Parity with `ingest.py`'s style
  decisions on the same files.
- Pipeline (pytest, offline): signs input placed on each timeline origin; left out with a warning when unreadable; layer
  validation; a layer without signs unchanged.
- Layers and `Timings`: assembly picks per language as specified; v5 fixtures without signs assemble as before.
- Player: screenshots of the bar (16:9 window, Tight off) and the card (Tight on), the phone group and the newscast group,
  and of dual mode with the card; the chip on and off.
- One end-to-end make of Link Click S01E01 on the dev backend, then watching it: signs shown with the English
  translation, none with a language the inputs had no signs in, and an older learnsub unchanged.

## Left to the builder

- Module and function names, and where the extractor lives under `web/src/lib/subs/`.
- Exact sizes, colour and spacing within the agreed look, and the 100 ms / 1.5 s / caps values if real files argue for
  others.
- How the player measures fit (a hidden measuring copy, or measuring in place).
- Order of work.
