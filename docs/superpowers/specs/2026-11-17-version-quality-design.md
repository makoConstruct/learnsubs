# Version quality: the mark, the panel, the notice

Design, 2026-11-17. Terms as in `docs/source-selection.md`: a **family** is one recording of a work (an `entries`
row); a **version** is one of its sources (a `sources` row) with the translations made on it. Viewers see "version".

## Why

Someone has a video whose file carries spoken-language subtitles. The archive already has a learnsub for that
recording, but it was made by transcribing. A version made from their subtitles would be better: the transcript gets
roughly 2 to 14% of its words wrong or different (measured below). Today nothing tells them so, and nothing tells any
viewer which of two versions is the better one. They see kind and date, in words.

Making the better version already works and already leaves the old one in place (`/get`, "Make another version",
a job of kind `source`). What is missing is noticing, judging and choosing.

## Goals

1. Every version shows a **quality mark**: one of three levels, with no words.
2. When a video is matched to a family with more than one version, a **panel** offers the versions, best first, one
   click each. A version the viewer made themselves says so.
3. A viewer can choose to **always open the best version** and never see the panel.
4. A viewer whose file could make a better version than the family has is **told so**, on `/get` and on `/watch`, with a
   button that leads to making it.
5. Making a version never interrupts access to the earlier ones. (True today; keep it true.)

## Not in this design

- Replacing a translation on a version that already has one in that language (a newer gloss, better translation
  subtitles). `jobs.addTranslation` still refuses it.
- Carrying a version's translations over to a new version. A new version starts with what its own job made.
- Regenerating anything from the console, or automatically.
- Any number shown to viewers: no score, no "matches on 93% of words".
- Hiding or retiring old versions.
- The translation affecting the level, or a version's signs (the text in the picture, kept on its layers since
  2026-11-17: `docs/superpowers/specs/2026-11-17-film-signs-design.md`). A version made now carries signs and one
  from before doesn't; the mark doesn't say so.
- Showing the engine or commit. A version made later by a better method is preferred by the "newest among equals"
  rule below, and that is all.

## What would make this a failure

- Prompting people to make a worse version: a dub's own subtitle track is a translation, not what is said.
- Interrupting someone who has already chosen a version, when nothing better has appeared.
- A mark that looks more exact than what we can measure.
- New on-screen text beyond the four messages listed under "New text".
- Anything that generates, and so charges, without the viewer pressing a button.

## Constraints

- **Text.** Every message is written in 77 languages in the end (`CLAUDE.md`). English only in this change; the exact
  English needs the user's approval before it is added. Prefer no text.
- **What public queries give away.** They return the level, never the measured numbers, `engine` or `commit`. They
  tell a viewer which versions are their own and never who made anyone else's.
- **Layers are immutable.** Nothing here rewrites a stored layer. Versions made before this have no measurement.
- **Real money.** Making a version is a paid job. This design adds no charge and changes no balance or ledger row.
- **Site style** (`web/src/app.css`): no colour without a special meaning, no outlines, lines at least 3 px.
- **Watching together.** A room's version is the room's. The panel is for a viewer matching a video alone; it never
  shows where the room has decided the version.

## What was measured

A throwaway measurement on the debugger's runs of seven films, each with a subtitles version and a transcript version
of the same audio (scripts and tables in `work/quality-score/` of the main checkout; not in git).

| Measured | Good subtitles | Transcript, same film | A dub's own subtitle track | Subtitles of the wrong episode |
|---|---|---|---|---|
| Aligner confidence, mean per word | 0.56 to 0.70 | 0.62 to 0.69 | 0.36 | 0.13 to 0.14 |
| Share of words scoring 0.1 or more | 0.75 to 0.91 | 0.80 to 0.89 | 0.56 | 0.37 to 0.40 |
| Lines within 0.3 s of their speech (`fit`) | 0.85 to 0.97 | | 0.48 | 0.20 to 0.21 |

- The transcript column is the three Chinese episodes (0.65 to 0.69) and the dub below (0.62), each aligned from
  cached emissions; the Japanese caches lacked tokens the transcripts use. The wrong-episode column is the Chinese
  episodes only. Good subtitles are all seven films: Japanese 0.56 to 0.69, Chinese 0.64 to 0.70.
- **The dub** is *The Ghost in the Shell* S01E01's English audio against the file's own English subtitle track, which
  translates the Japanese (2026-11-17, aligned on this machine; the transcription for the baseline cost $0.04). The
  track scores 0.36. A transcript of that same audio, aligned on the same model, scores 0.62: correct English text
  on that audio is in the range of good subtitles, and the dub's track is well under it. The job accepts the track
  today (it refuses only under 0.30 confidence with under 0.25 fit).
- Word by word, the aligner's score does tell text that is in the audio from text that isn't: words both versions
  agree on average 0.69; words the subtitles have and the transcriber didn't hear average 0.09.
- In aggregate it can't rank a transcript against good subtitles: they score the same.
- The two versions agree on 86 to 98% of words. That difference is the subtitles' advantage, and it shows only by
  comparing two versions, never from one.
- Link strength between source and translation words follows the kind of translation (a gloss 0.77 to 0.88, human
  subtitles 0.54 to 0.69, on either version), not the version's quality.
- Timing is the same on both: about 30 ms apart at the median, 1% of words more than 0.3 s apart.

One dub and one model is thin: it shows the check can tell this dub's track apart, not that it always will. The
numbers are stored (below), so the threshold can be moved as more are seen.

## Approaches to the score

- **A. Rule plus check (chosen).** The subtitles' advantage is put in by rule, and a measurement confirms or cancels
  it. Three levels. Chosen by the user: no number we have is robust or meaningful enough to stand as a score.
- **B. One blended number, 0 to 100.** Among sound versions the measured parts barely move, so the number would be
  the subtitles bonus plus noise, and would look exact.
- **C. Always measure both.** Every subtitles job also transcribes, so every version gets a real word-agreement
  figure. The most informative, at a transcription's cost on every subtitles job.

## The level

A version's level is its source's, and nothing else's:

| Level | Mark | What it is |
|---|---|---|
| 3 | three bars filled | Supplied subtitles that pass the check, or that were made before the check was recorded |
| 2 | two bars filled | A transcript |
| 1 | one bar filled | Supplied subtitles that fail the check |

**The check** is `fit`, at or above a threshold. For each line, the aligner finds the shift at which the audio best
explains the line's own text; `fit` is the share of lines whose shift is within 0.3 s of their neighbours'
(`CtcAligner.estimate_offsets`, `within_0.3s`). A line whose text isn't said finds no steady place, so its shift
strays. It is measured against the neighbours, so a file that is late, early or drifting still fits. The pipeline
already computes it in every subtitles job, beside `confidence` (the mean of the words' scores), reads both in
`job.check_alignment` and throws them away after the job: the check adds no model call and no spend.

`fit` decides, not `confidence`, because it separates more widely on what was measured (good subtitles 0.85 and up,
the dub's track 0.48; confidence 0.56 and up against 0.36) and doesn't depend on which model is listening: the
Japanese model leaves 22 to 41% of the words of subtitles that fit unwritten. Where fewer than 20 lines could be
judged (`ENOUGH_LINES`, as the job's own refusal), the check doesn't apply and the version is level 3.

**Stored, then derived.** The pipeline sends both numbers on the `source` event of a subtitles source, and Convex
keeps them on the row (`sources.check: { fit, confidence }`, optional, as `commit` was added). One function in Convex
turns a source into its level, so the threshold can change without touching a row. Existing rows have no `check`:
their level comes from their kind alone (subtitles 3, transcript 2). A transcript has no check.

**Order of preference**, used wherever a best version is needed: versions with a translation in the viewer's
language before those without; then the higher level; then the newer. This replaces rules 2 to 4 of `defaultSource`
(`web/src/lib/learnsub/source-choice.ts`). The viewer's remembered choice still comes first, except as "The panel"
says.

Among versions the viewer has a translation for, the mark and the order never disagree: the order judges a source
by its level and nothing else. The present
rule 3 prefers supplied subtitles only where the family's language is the work's original, because elsewhere the
subtitles may be a dub's translation. The check now says that of the version itself, so the condition goes: a dub's
track that fails the check is level 1, under any transcript, and subtitles that follow the dub and pass it are level
3.

Known limit: a subtitles version made before the check was recorded is level 3 whatever it was made from. One made
from a dub's track against the warning would show three bars. Such a version can be taken out by hand
(`entries:removeSource`).

### The threshold

**0.65** of the lines, for both aligner models: between the dub's track (0.48) and the lowest good subtitles
measured (0.85). It is one constant beside the level function.

## The mark

Three ascending bars, as in mockup 1A (`work/version-quality-mockups/1-mark.png` in the main checkout): filled bars
in `--ink`, unfilled in `--rule`. Grey at every level; no colour. It carries no text of its own and sits before the
version's existing label ("Supplied subtitles {date}", "Transcribed {date}").

It appears wherever a version is listed:

- the film's page in the library (`web/src/routes/library/[id]`), before each version's kind and date;
- the entry page (`web/src/routes/entry/[no]`);
- the panel;
- the version dropdown above the player on `/watch`;
- the "Found in the archive" page on `/get`.

## The panel

Layout as mockup 2A (`2-panel.png`): the film's title and the file's name, then one row per version, each row a
button. A row shows the mark, the version's existing label, and its translations ("English subtitles, English
gloss"). Rows are in the order of preference; the first is filled, the rest plain. One click opens that version and
remembers it for the family, as choosing from the dropdown does today. A version the viewer made says "Made by you"
after its label, there and wherever else versions are listed. Below the rows, a checkbox: "Always open the best
version".

**When it shows.** On `/watch`, when a video is matched to a family (dropped on the player, chosen, reopened, or
arriving with an entry already named), the family has more than one version, and:

- "Always open the best version" is off; and
- the viewer has no remembered choice for this family, or a version of a higher level than the one they chose has
  been made since they chose. Only one that is ready asks: its job has ended (a source is published before its
  translations), and it ranks above the chosen one in the order of preference, so one with no translation in the
  viewer's language doesn't ask over a choice that has one. A choice is dated no earlier than the newest version it was
  made among, so a browser clock running behind doesn't bring the panel back.

Otherwise the film opens as today: on the remembered version, or with the preference on, on the first in the order of
preference. A viewer who chose a version and has the preference on gets the best version, not the remembered one.

**Made by you.** A version is the viewer's when the job that made its source was started from their account
(`sources.jobId`, `jobs.userId`). The queries that list versions say so for the caller alone. A version made while
signed out has no account on its job and isn't marked. Adding a translation to someone else's version doesn't make
the version theirs.

**The preference** is kept in the browser, as the site's other viewer settings are (`localStorage`; `signsOn` and
`keepSigns` in `web/src/lib/picked.svelte.ts` are the newest example of one that is on or off). The same
checkbox also sits beside the version dropdown above the player, so it can be turned off again once the panel no
longer shows.

## The notice

Layout as mockup 4 (`4-notice.png`): a filled box with the three-bar mark, one sentence and one button.

**When it shows.** A video is matched to a family, and:

- the family has no version made from supplied subtitles; and
- the file has a subtitle track that a new job would use as the spoken text by default for this family's language
  and audio track: the decision `chooseSubtitles` makes (`web/src/lib/render/track-choice.ts`), with its rules for
  plain labels, partial tracks and likely dubs. A track a viewer could only choose against a warning doesn't count.

**Where and how often.** On `/get`'s "Found in the archive" page, above the existing buttons (which stay, "Make
another version" included), every time the conditions hold: that page is where the choice is made. On `/watch`, with
the player, once per family per browser and then not again, with no control to dismiss it; a family it hasn't been
shown for still shows it. Having seen it on `/get` counts, so pressing Watch there doesn't show it again. `/watch`
already reads the file's text tracks, to offer adding translation subtitles.

**What the button does.** It opens the existing form for a new version in this family (`makeInFamily` on `/get`),
with that track chosen as the spoken text. From `/watch` it goes to `/get` with the same file (the `picked` store
both pages share) and straight to that form. The form shows the cost and starts nothing by itself.

## New text

Four messages, English only for now. Each needs the user's approval of its exact wording:

1. The notice: "Your video has {language} subtitles. A version made from them would be more accurate than the
   transcribed one."
2. Its button: "Make a version from the subtitles"
3. The preference: "Always open the best version"
4. On a version the viewer made: "Made by you"

Everything else on screen is wording the site already has.

## Calls made in writing this up

These are the writer's, not the user's, and are open to correction:

- Both numbers are stored, though only `fit` decides the level: `confidence` is the other half of the job's own
  refusal, and keeping it costs nothing.
- The level is derived when read, not stored.
- The order of preference puts "has a translation in the viewer's language" above the level, as today's rule 2 does:
  a better version the viewer can't read yet isn't the best one for them.
- The notice needs the family to have no supplied-subtitles version at all, whatever its level.
- The mark is hidden from screen readers (`aria-hidden`): naming the levels would be new text. The label beside it
  still says the kind.
- One threshold for both aligner models, at 0.65 of the lines.
- Versions from before the check are level 3 by their kind, in any family (the user agreed to level 3; that it holds
  outside the original language is the writer's).
- "Made by you" goes by the source's job, not by a translation's.

## Left to the builder

- How the mark is drawn inside the native dropdown (characters, or a control of the site's own).
- Recording when a choice was remembered, so "made since they chose" can be told.
- Where exactly the notice sits on `/watch`, what happens to it while a job is already making a version in the
  family, and how "shown for this family" is kept in the browser.
- How watching together picks its version today, and keeping the panel out of it.
- Tests: `source-choice` has its own spec; `web/e2e/library-creation.spec.ts` and `track-choice.spec.ts` pin the
  track decisions, and `web/e2e/library-ui.spec.ts` the library's pages; `tests/events.json` is the pipeline's event
  contract with Convex.
- Bringing `docs/source-selection.md` (sections 7 and 8) and the layers spec's schema up to date.
