# Word groups: design

2026-11-22. Follows `2026-11-21-influence-claims-design.md` (the claims mode, `ctx_claims`), which this builds on.
This is the first of two designs. The second, a panel in the player shown while paused or repeating a line (each
spoken word's gloss, the unit's matrix and its groups), comes after and is out of scope here. Word glosses are made
and stored by that second design, with the panel that shows them: see "Word glosses" at the end.

## Intent

Today a translated word lights while the one spoken word it is linked to is said. A phrase that translates as a
whole, and the grammar words that belong to a word (a Japanese particle, "the" before its noun), have nowhere to go:
they light as if they were single links, or stay dark. The viewer should see which words go together.

So a learnsub's units gain **groups**: sets of spoken and translated words that go together. While any word of a
group is being said, the whole group shows in a second colour on both sides; the word being said, and the translated
word linked to it, still go white as today.

## Goals

- New jobs' translation layers carry groups.
- The web player, the browser's `.ass` export and the pipeline's own renderer (`learnsubs/render.py`) draw the group
  colour, the same way.
- A plain pair of one spoken and one translated word looks exactly as it does today. So does every learnsub made
  before this.
- The evaluation package can judge groups against the annotators' links and hosts, and each set holds its groups.

## Non-goals

- The panel and word glosses (second design).
- Changing the claims rule, its thresholds, or the matrix.
- Giving groups to existing learnsubs. They have none and play as today.
- Tiers, labels of confidence shown to the viewer, or more than one group colour.
- Recalibrating the cost estimator (see "Cost").

## Anti-goals

- A function word shown in a group it does not belong to, where leaving it dark was possible. A word joins a group
  only where the method is confident (the rule below); otherwise it is as today.
- Any new site text. This change adds no translatable message.
- A format version change or an archive rewrite (see "Stored data").

## What the viewer sees

A unit has zero or more groups. A group holds at least one spoken word and at least one translated word, at least
three words in all, and a word is in at most one group. Only translated words that take part in influence (those with
a `core`) can be in a group.

- A group is **active** from the start of its earliest spoken word to the end of its latest spoken word, with the
  theme's `attack` and `release` ramps, whether or not its spoken words are next to each other. Its activation `g` is
  `ease(activity(t, start, end))`, the curve a spoken word's own activation uses.
- A word's activation `a` is what it is today (a spoken word while said; a translated word by the sharpened matrix).
- A word's colour is `lerp(lerp(idle_color, group_color, g), active_color, a)`, where `g` is its group's activation
  (0 for a word in no group). Opacity and thickening follow `a` alone, as today: words in the group colour keep their
  normal weight.
- Every drawn form of a spoken word takes the colour with it: the reading over it, the reading in its place, and the
  romanised line under, in the player and in the browser's `.ass` export alike.
- `group_color` is a new key of `themes/default.json`, `"#FFC857"` (amber). It is the owner's to change.
- A unit drawn over several pages keeps its groups: each page colours the group's words it shows, timed by all the
  group's spoken words.
- A unit shown plainly (no links) has no groups drawn.

`work/eval-sets/groups-demo/groups.html` (in the base checkout's scratch, not in the repository) shows this on twelve
real lines; the owner has seen it.

## Stored data

A translation layer's unit gains one optional field. The format stays 5: the field is optional and additive, as
`scripts` (2026-11-11) and `signs` (2026-11-17) were added to format 5, and a reader that does not know it plays the
unit as today (the web's `keptUnits` and `parseLearnsub` drop unit keys they do not know). So there is no version
change, no archive rewrite, and no pause of jobs.

- `groups`: a list of groups, each `[src, tr]`: two lists of ascending, distinct indices into the unit's own `src`
  and `tr` lists. Groups are ordered by their first spoken word. Omitted when the unit has none.

The same field is on a unit of the in-memory learnsub (`learnsub-timings`, version 3, `timings.export`), which is how
it reaches `layers.translation_layer` (it copies unit keys other than `src` and `read`).

Both sides refuse a unit whose `groups` is malformed, with the existing validators (`timings.validate_v3`,
`validateUnits` in `web/src/lib/learnsub/v3.ts`, kept to the same contract): a list of pairs of lists of integers;
every index in range of its side; each list ascending without repeats; no word in two groups; each group at least one
word a side and three in all; not an empty list (omit it); none on a unit whose `influence` is null.

Where the web drops words that have no text (`keptUnits` in `web/src/lib/render/rebuild.ts`, with their influence
rows and columns), group indices are remapped to the kept words, and a group left without a side or with fewer than
three words is dropped. `parseLearnsub` (`web/src/lib/render/learnsub.ts`, what cowatch peers read) carries the field
and checks it the same way.

`DESIGN.md`'s "One current format" names the field as optional, beside `scripts`.

## The pipeline

Only in the claims mode (a mode with the `claims` flag). Pair modes make no groups.

### Hosts

After a unit's matrix is made (`claims.matrix`), a word is **unclaimed** when it shows no cell: a spoken translated
word whose row is all zero, a spoken word whose column is all zero. Each unclaimed word is given a **host**: a word of
its own side it serves, or none.

- By rule, on the spoken side, where the spoken language has one:
  - Japanese: the word before it; none for the first word.
  - Chinese: for a word (its `core`) in `的 了 着 过 吧 吗 呢 啊 得 地 啦 嘛 呀 哦 哈 呗 的话 而已`, the word before it
    (none for the first word); for one in `把 被 在 给 从 对 跟 向 让 都 也 就 还 才 又 再 很 太 不 没 别`, the word after
    it (none for the last word); any other word, by question.
- By question, for every other unclaimed word (translated words; spoken words of other languages; Chinese words in
  neither list). One Jev `choice` question a word, one request for each side of a unit that has words to ask, the two
  sent together once the matrix is known. The request's state is that side's line alone (`{<language key>: text}`,
  the key as the directions use it). The question:
  - `instructions`: `In this {L} line, the {L} word {w} belongs to a phrase. Which word is the head of that phrase:
    the content word it serves? (For a particle, preposition or article: the noun it marks. For an auxiliary, copula
    or subject pronoun: the main verb or predicate word. For a conjunction: the main word of what it introduces.)`
    where `{L}` is the side's language name and `{w}` the word's reference (`word_refs(..., "ctx")`).
  - `criteria`: the side's other words (on the translated side, the other spoken translated words), each by its
    `ctx` reference, under keys `j<index>`; and `none`: `none: it stands alone (an interjection, a filler, or a word
    that serves no other word of the line)`.
  - A side with one word asks nothing: its word has no host.
  - The answer is the option Jev chose (`choice`) and that option's probability.
- A translation whose language is unknown (`und`) asks nothing about its translated words: they have no host. Its
  spoken side is as any other.
- A Chinese word is looked up in the lists in its simplified form (the module's own reading of a line written in
  traditional characters), so 過, 嗎 or 給 follow the rule as 过, 吗 and 给 do. Added at the final review; the sets are
  in simplified characters, so the figures do not cover it.
- A host question that the reply leaves unanswered, or answers with an option it was not offered, gives its word no
  host. Added at the final review: such a reply would otherwise have failed the whole translation, on every retry.

These are the wordings and rules of the investigation (`work/eval-sets/research/hostp.py`, `v5.py`), which the
figures below were measured with. The rules belong to the languages (`learnsubs/langs/ja.py`, `zh.py`); how a
language says it has one is the builder's.

### Which hosts are kept

From an unclaimed word, follow hosts (its host, that word's host if it is unclaimed too, and so on) to the first word
that shows a cell: at most four hops, stopping at none or at a word already visited. If such a word is **reached**,
the unclaimed word joins it when both hold:

- the reached word's own best score is at least `HOST = 0.7`: its largest `S = a + b - ab` over its row (a
  translated word) or its column (a spoken word), over spoken translated words only: the scores the claims rule
  worked from, before any were dropped;
- the unclaimed word's own host (its first hop) was given by rule, or its answer's probability is at least
  `ANSWER = 0.7`. The words between are not tested.

Otherwise the word joins nothing and is as today. A word may so be kept while a word between it and the word it
reached is not: that is as measured, and accepted.

### Groups

Join every pair of words that share a nonzero cell of the stored matrix, and every unclaimed word that was kept to
the word it reached. Each connected set with at least one word a side and at least three words is a group.

The rule is a pure function in a module of its own (as `learnsubs/claims.py` is), with `HOST`, `ANSWER` and the hop
limit as its constants, tested by hand-worked cases.

### Files, limits, trace, labels

- `run_section` writes `groups_jev_<mode>.json` beside `influence_jev_<mode>.json`: `{unit id: groups}` for the units
  that have any. (Not `influence_jev_*`: `debug/bundle.py` globs that name.)
- Host questions are Jev requests of the influence stage: their cost is in the mode's `.cost.json` and their spend
  is reported as `influence`.
- The stage's question limit and its progress stay in word pairs, checked before anything is asked, as today. Host
  questions are not counted: they are at most one a word.
- The job (`job.py`, where it reads the matrix for `export`) and `render.py`'s section render read the file and pass
  it to `timings.export`, which puts each unit's groups on it.
- The trace gets a note for each unit, `influence.hosts`: every unclaimed word with its side, how its host was found
  (rule or question), the host, the probability, the word reached and whether it was kept. The debugger's matching
  for a unit carries the unit's groups in its `attrs`.
- `serve.ENGINES["influence"]` gains `hosts`, so a layer records that it was made with groups; `tests/events.json`
  is written again (`EVENTS=write`).

## The renderers

The three draw alike. The parity fixture (`render.reference()`, `B_kaworu.ref.json`, read by `plan.spec.ts`) is
written again with a unit that has groups, and carries each word's group activation beside its own.

- `learnsubs/render.py`: `plan_unit` gives each word its group's activation beside its own, and the group's start and
  end (with attack and release) join the unit's keytimes; `Look`'s fill colour takes both activations.
- `web/src/lib/render/plan.ts`: a `Block` gains each word's group activation for both sides (0 where none), carried
  through `pagination.ts` as the other activations are.
- `web/src/lib/render/Subtitles.svelte` and `web/src/lib/render/ass.ts`: the colour from both activations, for the
  word and its readings. `render.py` draws no readings, so the web's own tests cover those.
- `themes/default.json` gains `group_color`. The web types the theme from the JSON; fixtures that embed a theme are
  written again or given the key.

## Evaluation

- `python -m learnsubs.evalsets ask` in a claims mode also writes each unit's groups, in the score file, as
  `"groups": {unit id: groups}` (indices of the unit's spoken and translated words). The file's `cost` then includes
  the host questions.
- A new command, `python -m learnsubs.evalsets groups SET... [--scores=FILE]`, judges a score file's groups word by
  word, on both sides, against the settled links and hosts. A word's shown counterparts are the other side's words of
  its group, or of its nonzero cells if it is in no group. The annotators' own groups, read loosely, are the sets
  joined by sure links and by every word's host and alternative hosts. It prints, a part and a side:
  - words with a sure link: the share with a sure link among their shown counterparts; and the share where, besides,
    every shown counterpart is in the word's loose group or is a possible link of it;
  - words without: the share shown any counterpart; and, of those, the share where every one is acceptable (in its
    loose group, a possible link, or a sure link of a host it may have).
- Each of the twelve sets gets its groups in `eval/<set>/ctx_claims.json` (asked again: the directions are cached,
  the host questions are new and cost a few cents in all), and the README's Evaluation section gains the command, the
  unseen figures, and the claims mode's cost rows written again with the host questions in them.

Reference, from the investigation's answers (`work/eval-sets/research/comps4.py`, which applies the rules above),
unseen parts of the main and harder English sets:

| | Japanese translated | Japanese spoken | Chinese translated | Chinese spoken |
|---|---|---|---|---|
| With a sure link: one among its counterparts | 97.6% | 97.9% | 98.6% | 99.1% |
| ... and nothing unacceptable | 91.8% | 94.1% | 92.8% | 96.4% |
| Without: shown a counterpart | 78.4% | 85.0% | 68.1% | 72.5% |
| ... of those, all acceptable | 89.5% | 84.2% | 83.9% | 81.9% |

(As approved, this table held the figures of an earlier script, `comps3.py`, which took a narrower set of words to be
unclaimed than the rule above says: it left out a word whose weak mutual claim the claims rule hides. Its "shown a
counterpart" row read 73.4%, 77.0%, 64.0% and 66.1%, and its last row 90.8%, 85.5%, 86.1% and 83.3%. The build
followed the rule; the gap was found at acceptance and the reference measured again.)

The reference asked hosts of more words in a request than the pipeline will (every word scoring under 0.7), so the
built code is not expected to match it answer for answer. Accepted when each built figure is within two points of its
reference over the same units; a larger gap is investigated before going on. Built, 2026-11-22: within one point on
every figure (README, Evaluation).

## Cost

- Host questions: about 9% of the pair questions' cost in the investigation, on top of the directions' 46% (51% on a
  whole film): about 55 to 60% of the pair questions (measured after the build: 56% over the twelve sets, 61% on a film). A job's influence spend, and so what a person pays for it,
  rises by about a fifth from the claims mode as it is, and stays about two fifths under what the pair questions
  cost.
- The estimator (`web/convex/estimator.ts`) is not touched. Its influence rate was calibrated on the pair questions,
  so it over-estimates, which is the safe side: a person is charged what was spent, never more than the estimate's
  high. It fits itself from finished jobs.

## Approaches considered

1. **Explicit groups beside the matrix, as an optional field of format 5** (chosen). The matrix keeps its meaning;
   groups are what they are; old learnsubs and old readers are untouched; nothing is rewritten.
2. **The same field under a new format version.** What the last format change did: every stored layer rewritten in
   one release, with jobs paused, by tooling written for the release and removed after. Nothing is replaced here, so
   the rewrite would only change a number. `scripts` and `signs` set the precedent for optional fields.
3. **Group membership as faint scores in the matrix** (cells under the theme's floor). No new field, but it ties the
   stored meaning to a theme value and to the renderer's competition, and the evaluation reads the matrix as scores.
4. **Groups derived in the player from the matrix alone.** No pipeline change and it works on every existing
   learnsub, but a word with no cell (a particle) can never join, which is the point of the change.
5. **One combined question a word** (its counterpart, or the word of its own side it serves). Tested 2026-11-22:
   particles stop claiming falsely, but content words lose real claims, its choice of host is worse than the separate
   question's, and it costs 1.6 times the directions. Under a point of gain. Dropped.

## Testing

- The groups rule: hand-worked cases, as `tests/test_claims.py`.
- The host requests: exact request bodies for a unit with words to ask on both sides; the rules for Japanese and
  Chinese; a side with one word; an `und` translation; a chain of hosts; a loop; a host that reaches nothing; each
  half of the keeping rule; a word kept past a word that is not.
- Layers and timings: a unit with groups written and read back on both sides; each malformed shape refused on both
  sides; a learnsub without the field unchanged byte for byte.
- The web's dropped words: indices remapped, a group that loses a side dropped.
- The renderers: the parity fixture; a word in a group and not being said takes the group colour at full group
  activation, with its readings; a unit without groups renders exactly as before.
- `./deploy --test` and the web's `npm run check` and `npm test` pass.
- End to end, one film (chainsmoker-s01e01-ja, both sources, supplied subtitles and gloss): the job finishes, the
  bundle is valid, units and matrices are those of the last run, layers carry groups, and the player shows the group
  colour (a screenshot of a line with a group, mid-group).

## Left to the builder

- How a language declares its host rule, and the names of the new modules, functions and files not named above.
- How the debugger page shows a unit's groups, beyond carrying them.
- The order of work, and how the parity fixture gets its grouped unit.

## Known limits, stated to the owner

- Of the words with no counterpart of their own, two thirds to five sixths are shown with one (68 to 85% by language
  and side), and of those about one in seven sits with words the annotators would not accept (11 to 18%). The spoken
  side is the weaker, Chinese most. The two annotation passes agree with each other only 76 to 81% of the time on
  such words, so this is near what the sets can measure.
- All the Chinese evidence is one show (Link Click); the Japanese tune part is nearly one show.
- Both annotators are Claude-family, so the ceiling is inflated.

## Word glosses (for the second design)

Decided with the owner 2026-11-22: a short gloss of each spoken word, in the translation's language, shown only in
the panel. It needs no format version either, so it is built with the panel that shows it, and people are not charged
for glosses nothing displays. What is known, for that design:

- Tested on the tune parts of four sets (`work/eval-sets/gloss/wordgloss.py`, the prompt is in it): the line gloss's
  model, the line and its translation given, batches of 20 units. 1,352 words for $0.0032 (a 1,300-word film about a
  third of a cent a translation), every batch well-formed. Read against the annotators' glosses over 52 lines, about
  96 to 97% were fine; Chinese 了 and 的 get their commonest label (`[past]`, `[possessive]`) whatever they do in the
  line.
- Open for it: which spend kind and estimator term the glosses fall under (they are made for each translation, the
  line gloss once); where in a job they run and what a failed request does; `und` translations; the stored field's
  name (a unit of `units_merged.json` already has a `gloss` key, a flag).
