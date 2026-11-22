# The paused view and word glosses: design

2026-11-22. The second of two designs; the first is `2026-11-22-influence-groups-design.md` (word groups), built on
this branch and not yet pushed. This one changes how those groups are shown and adds a gloss of each spoken word.

## Intent

A viewer who stops the film on a line wants to study it: which words go together, and what each spoken word means.
While the film plays there is no time for that, and colour beyond the word being said is a distraction.

So the structure is shown **only when the film is paused**, unless the viewer asks for more. The line on screen then
shows every set of words that go together, each set in a colour of its own on both the spoken line and the
translation, with a short gloss under each spoken word. When the film plays, including while a line repeats, the
subtitles look as they did before groups: the word being said and its linked translation go white, and nothing else
is coloured.

A viewer who wants the structure all the time turns on **Advanced view**, a button of the player: the colours and the
glosses then show while playing too, with the white of the word being said animating over them as it normally does.

## Goals

- Paused, every block on screen shows its sets in colour and its spoken words' glosses.
- Playing or repeating, no group is coloured anywhere: the player, the browser's `.ass` export and the pipeline's
  renderer draw as they did before the groups build.
- With Advanced view on, the player shows the sets and the glosses while playing and repeating too.
- New jobs' translation layers carry a gloss of each spoken word, in the translation's language.
- The paused colours work on every learnsub, old ones included: one without groups is coloured by its pairs, one
  without glosses shows colours alone.

## Non-goals

- Colours or glosses while playing or repeating, unless Advanced view is on.
- Any control but the one Advanced view button: no choice of whether pairs are coloured, no palette setting.
- A panel showing the score matrix or a list of groups.
- Glosses for existing learnsubs, or making the glosses' known fault go away (below).
- Changing how groups are made, stored or judged.

## Anti-goals

- Any site text but the one message the owner asked for: `Advanced view`, the button's label and tooltip. It is added
  in English only; the other languages show the English until a batch of translations is asked for.
- Pausing changing which words are on screen: the paused block shows the words that were showing.
- A job failing, or a translation being skipped, because a gloss could not be made.
- A format version change or an archive rewrite.

## What the viewer sees

The owner has seen a mock of this: `work/eval-sets/groups-demo/groups.html` in the base checkout's scratch (its
"Paused" view with "Pairs too" on; its "Repeating" view was declined).

### Sets

When paused, each block's unit is divided into **sets**, in the player, from what the unit stores:

1. Each of the unit's groups is a set.
2. Among the words in no group: each spoken word, with the translated words whose brightest lit cell is with it, is a
   set, if it has at least one such translated word. "Lit" and "brightest" are of the sharpened matrix the player
   already draws from (cells above 0 after `orderRepeats` and `sharpen`), counting only cells with spoken words that
   are in no group; a tie goes to the earlier spoken word.

A word in no set (a translated word with no lit cell, a spoken word no translated word chose) is in the idle colour.
A unit shown plainly (no links: its translation drawn fully lit, as today) has no sets and keeps that look when
paused.

Sets are numbered by their first spoken word, and set `n` takes colour `n mod 8` of the theme's new key
`pause_colors`: `["#FFC857", "#6FD3FF", "#8EE38E", "#FF9EC4", "#B9A2FF", "#FF8A5B", "#F2E86D", "#7BE0C3"]`. The
numbering starts again in each block.

### The paused look

- Every word of a set is drawn in its set's colour: the spoken word, the reading over it or in its place, its
  romanised form in the line under, and the translated words.
- In a unit that draws its links, nothing is white and nothing is thickened: every word is at its idle weight and
  idle opacity, in its set's colour or the idle colour.
- Under each spoken word that has a gloss, the gloss, in the idle colour, at the size of the readings
  (`above_size`), outlined as the readings are. Glosses show wherever a spoken line shows, in a unit shown plainly
  too: they do not depend on links.
- The view applies when the player is paused and goes when it plays, at once. Repeating a line is playing.
- The paused block shows the same words as before the pause (the same page of a unit drawn over several pages). Its
  lines may break differently and it may grow, because the glosses take room; it keeps its place at its edge of the
  picture. How the room is found (as the readings' widths are counted in line breaking, or otherwise) is the
  builder's.
- Blocks stacked on screen are laid out again with their paused heights, so they do not overlap: a block above one
  that grew moves up.
- In the two-translation layout each block is treated by what it draws. Where the upper translation is drawn plainly
  and still (supplied subtitles over our gloss) it keeps that look. Where it is a full block with its own spoken line
  and links (the other pairings), it takes its own translation's sets and its own glosses, as the lower block takes
  its.

### Advanced view

- A toggle button in the player's control bar, beside the tight-display button and made as it is: an icon, with the
  one message `Advanced view` as its label and its tooltip, pressed while on. Off to begin with; the viewer's choice
  is remembered on their device as their other player choices are. It is each viewer's own: watching together does
  not share it.
- On, and playing or repeating: every block shows its sets' colours and its glosses, laid out with room for the
  glosses the whole time, so nothing moves when the film is paused. A word's colour is
  `lerp(its set's colour or the idle colour, active_color, a)` with `a` its activation as today, and it thickens and
  takes its opacity by `a` as today: the white of the word being said, and of its linked translation, animates over
  the colours. The readings follow their word.
- On, and paused: the paused look above, with nothing white.
- Off: as the rest of this design says, colours and glosses when paused only.
- The `.ass` export and the pipeline's renderer are not affected by it.

### Playing

The drawing of groups while playing, which the groups build added to the three renderers (commits `50feffb9` and
`df4dadd4`: the group activation, the second colour, the group's keytimes, the `.ass` text, the grouped parity
fixtures), is taken out. `themes/default.json` loses `group_color`. The player, `ass.ts` and `learnsubs/render.py`
then draw a unit exactly as they did before that build, whether or not it has groups, and `B_kaworu.ref.ass` is
still unchanged. What the groups build added to storage and loading stays: `groups` on a unit, its validation on both
sides, `keptUnits` and `parseLearnsub` carrying it, the evaluation.

## Word glosses

### Stored data

A translation layer's unit gains one more optional field, as `groups` was added; the format stays 5.

- `glosses`: a list of strings, one for each word of the unit's `src`, `""` for a word with none. Omitted when every
  one is `""`.
- Both validators (`timings.validate_v3`, `validateUnits` in `web/src/lib/learnsub/v3.ts`) refuse a value that is not
  a list of strings as long as the unit's `src`, or one that is all empty. A unit may have glosses whether or not it
  has an influence matrix.
- The player's `Word` gains `gloss?: string` beside `above` and `below`. `keptUnits` gives each kept spoken word its
  gloss and drops those of dropped words; `parseLearnsub` carries a word's `gloss` as it carries its readings.
- A translation stored in a second script (`scripts`, Serbian) keeps its glosses in that script too, converted as its
  lines are: `scripts[<script>].glosses`, one list a unit, present when the translation has glosses; the player shows
  the selected script's.
- `DESIGN.md`'s "One current format" names the field.

### Made by the pipeline

For each translation a job makes, supplied subtitles and our gloss alike, once its units are merged and scored: one
short gloss for each spoken word of each unit, in the translation's language, from the chat model the line gloss uses
(`gloss.MODEL`, the same settings), in batches of 20 units, as the reading aids are asked (`readings.py`: JSON
answers, a cache of its own, a miscounted batch asked again with seeds 1 and 2 and then halved).

The prompt (`{L}` the spoken language's name, `{T}` the translation's, `{n}` the number of lines), as tested:

```
These are lines of a {L} film with their {T} translation, each split into its {L} words. For people learning {L}, write a gloss of every word: what that word means in this line, in {T}, as short as it can be (one to three words).
- A word of grammar with no meaning of its own (a particle, a marker, an auxiliary) gets the role it plays in this line, in square brackets, written in {T} like every other gloss and as short as it can be (in English such labels would be [topic], [object], [question], [completed], [possessive]). The same word can play different roles in different lines: say this line's, not its most common one.
- Gloss the word itself, as it is used here, not the whole phrase it stands in; where the translation words it loosely, give what the word means, not the translation's wording.
- A name is written as the translation writes it.
Answer in JSON: {"lines": [[gloss, gloss, ...], ...]}: {n} lists in order, each with exactly one gloss for each word of its line.

<for each line> i: <the unit's spoken text>
   translation: <the unit's translated text>
   words: <JSON list of the unit's spoken words' cores>
```

- Where the line gloss's prompt names the script to write in (`gloss.py`: "Write the {T} in {S}", for a language
  whose script the model gets wrong), this prompt ends its first sentence's instruction with the same sentence, and
  an answer's glosses are checked as the line gloss's lines are (`langs.wrong_script`); the test above was without
  that sentence.
- An answer that has `{n}` lists is taken line by line: a line whose list has one string for each of its words is
  kept, and the units of the other lines are asked again as a smaller batch of their own (as the reading aids do).
  An answer that cannot be matched to its lines at all is asked again whole (seeds 1 and 2), then its batch is
  halved, the halves asked together, down to a single unit, which then has none.
- An answer in the wrong script is asked again with the seeds and never halved (a short piece passes the script
  check, which judges 20 letters or more). If it is still in the wrong script, the units whose own line is in the
  wrong script get none, and the whole batch gets none if what remains still is.
  (Both rules were settled at the final review: as first written, any miscounted line had its whole batch asked again
  and halved, which made one film's stage take 113 s where its scores took 10.)
- Every unit that has spoken words is asked about, with or without links; one with no translated words has an empty
  translation line.
- Glosses are best effort. A unit that never gets a well-formed answer, a request that fails after its retries or is
  refused, and an offline run that lacks an answer (the debugger's) all leave those units without glosses; the job
  goes on, with a warning in its log.
- None are made for a translation of unknown language (`und`), or one in the spoken language itself.
- It runs within the influence stage, after the scores: no new stage is shown on the site. Its spend is reported
  under the kind `influence`, which is the stage it runs in and the kind whose estimate grows with each translation,
  as the glosses do.
- Written as a file in the translation's folder (`{unit id: [gloss a word]}`), read by the job and passed to
  `timings.export` with the groups; `render.py`'s section render passes it too.
- A layer records what made its glosses: `serve.ENGINES` gains `"glosses": "words-1"`, named in a translation's
  engine with the model as the line gloss is; `tests/events.json` is written again.
- The trace gets one note a translation (units, words, words glossed, cost).

### What is known of them

Tested 2026-11-22 (`work/eval-sets/gloss/wordgloss3.py` has this prompt): about $2 a million spoken words (a
1,300-word film a fifth to a third of a cent a translation; built, the film took 72 s with glosses against 40 s
without, its scores already made); nearly every batch well-formed at the first asking. Read
against the annotators' glosses over 52 English lines, about 96 to 97% were fine. With this prompt the grammar labels
come in the translation's language (German `[Subjekt]`, Spanish `[tema]`, Korean labels in Korean); with only
English examples half of them came in English.

Known fault, not fixed by a sharper prompt: Chinese 了 and 的 get their commonest label (`[completed]`,
`[possessive]`) whatever they do in the line.

## Cost

A third of a cent a translation for the glosses, on a job whose influence stage costs four to five cents a
translation. The estimator is not touched: it over-estimates the influence stage by more than this.

## Approaches considered

1. **Colours and glosses on the subtitles themselves, paused only** (chosen). No new surface, no text, nothing to
   learn; play is undisturbed.
2. **A panel beside or under the picture** with the matrix and a list of groups. Declined by the owner: the matrix
   and the list are not wanted.
3. **The colours while a line repeats too.** Mocked and declined as the default: paused only. The mock's
   "Repeating" view is what Advanced view looks like while playing.
4. **A button choosing whether pairs are coloured.** Considered and declined: pairs are always coloured.
5. **Group colour while playing, for everyone** (what the groups build drew: one colour, only the group being
   spoken). Declined on seeing it beside this: by default no group is coloured while playing; Advanced view is the
   viewer's way to have the colours then.
6. **Sets as the connected lit cells of the matrix.** Older learnsubs' matrices are dense (a quarter of their lit
   cells sit on no link), so connected cells can chain a whole line into one colour. A translated word going with
   its brightest spoken word cannot chain.

## Testing

- Sets: a unit's groups; pairs among the rest; a translated word with two lit cells goes to the brighter, a tie to
  the earlier; a word with no lit cell is in no set; an old unit (no `groups`) coloured by pairs alone; a plain unit
  has none; numbering by first spoken word; the ninth set takes the first colour.
- The player: paused, a set's spoken word, its readings (over, in place, romanised) and its translated words have
  the set's colour, nothing is white or thickened, and the glosses show; playing and repeating, the styles are what
  they were before the groups build, for a unit with groups too; the same words show before and after pausing, for a
  unit drawn over several pages too; the two-translation layout.
- Advanced view: the button toggles and is remembered; on and playing, a set's words have its colour at rest, the
  word being said is the active colour and thickened, and the glosses show; nothing moves between playing and paused;
  off, playing is as before the groups build. The catalogue checker reports no problem for English.
- `ass.ts` and `render.py`: output for a unit with groups equals its output without; `B_kaworu.ref.ass` unchanged;
  the grouped fixtures are gone.
- Glosses stored: written and read back on both sides; each malformed shape refused on both sides; a learnsub
  without the field unchanged byte for byte; the web's dropped words; the second script.
- Glosses made: the request for a batch; a miscounted answer asked again and halved; a failed request and an offline
  run leave no glosses and do not fail the job; `und` and a translation in the spoken language make none; the spend's
  kind.
- `./deploy --test`, `npm run check` and `npm test` pass.
- End to end, one film (chainsmoker-s01e01-ja, both sources, supplied subtitles and gloss): layers carry glosses;
  forty lines' glosses read against the film; and a screenshot of the player paused on a line, from the site's own
  component (as the groups build's screenshot was taken, from the home page's demo with the fields added for the
  moment).

## Left to the builder

- How the paused block finds room for its glosses, and how the gloss is placed under its word.
- The names of new modules, functions and files not named above.
- Whether the renderers' play-time group code is taken out by reverting or by hand, so long as the output is as
  before the groups build.

## Known limits, stated to the owner

- Learnsubs made before this have no glosses; those made before the groups build have no groups, and are coloured by
  pairs alone.
- The glosses' quality was read in English only; in other languages only their shape and their labels' language were
  checked.
- A long line can have more than eight sets, and then colours repeat within it.
