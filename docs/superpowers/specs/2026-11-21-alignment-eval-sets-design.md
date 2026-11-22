# Alignment evaluation sets: hand-annotated word links to judge the influence stage by

2026-11-21. The first of two projects. The second, which this one exists for, is finding scaffolding that lets a
cheaper decision model match Jev's word alignment; it gets its own design once these sets exist.

## Intent

The influence stage (`learnsubs/influence.py`) asks Jev one question for every translated word x spoken word pair of a
unit. It is nearly all of a job's cost: the estimator's reference episode (23 minutes, Japanese) spent $0.38 on
influence and $0.002 on its gloss. Jev is cheap per token ($0.042 a million input tokens) but each pair is a question
of about 226 tokens, about $9.50 a million pairs, and of the 912,000 pairs asked in the 20 runs stored on jmzmac, 79%
came back under the 0.2 floor the renderer drops.

The owner wants that cost down, mostly, and says of quality: alignment is good against gloss translations and
understandably variable against supplied ones, where "good" is vague because the translation is not literal.

Nothing can be tried until there is something to judge it by. The old hand-annotated set (`eval/A`, `eval/B_kaworu`,
139 Japanese-to-English units from one film) lived in a gitignored folder and is not on this machine; it covered one
language pair and one kind of translation, and its cells were graded 0 to 3, which forces a number onto every free
translation. The owner asked for new hand-annotated sets: Japanese to English, Chinese to English, and a small
selection of glosses into other languages, from the films in `/Volumes/aux/test_media`.

## Goals, non-goals, anti-goals

Goals:

- Sets that say, for any method that fills a unit's translated-word x spoken-word matrix, how often it lights the
  right spoken word, how often it lights something for a word that has no source, and what it cost.
- A definition of "right" that stays meaningful on non-literal supplied translations.
- A measured ceiling: how far two careful, independent annotators agree, by the same scorer.
- Jev's current scores on every set, as the baseline to match.
- Something the owner, who reads only English, can check a sample of.
- The sets live in the repository, so they cannot be lost the way the old one was.

Non-goals:

- Trying cheaper models, pruning or new prompts. That is the next project.
- Judging pairing, merging, segmentation or timing. The sets take units as the pipeline made them and test only the
  scoring of word pairs within a unit.
- Recovering or re-creating the old `eval/A` and `eval/B_kaworu`. `learnsubs/evaluate.py` stays as it is.
- Changing anything a job does.

Anti-goals:

- A set built with sight of Jev's answers. It would measure agreement with Jev, and a cheaper method that is right
  where Jev is wrong would lose.
- A set tuned on and tested on the same units.
- Units chosen by eye. They are drawn at random, with the seed recorded.
- Machinery around the sets: no database, no review history beyond the two passes and the settled result, no
  provenance records. The owner's standing dislike of brittle stored artefacts applies; this is one deliberate
  exception and it stays small.

## Constraints

- The owner reads only English. Annotation is done by Claude; every non-English word shown to the owner carries a
  literal English gloss.
- Annotators say plainly where their command of a language is weak, and flag lines they would otherwise guess.
- The repository is private; the sets hold subtitle lines from commercial films. They go in the repository on the
  owner's word.
- Spending: under $1 for testing is approved and reported after; more is asked first.
- Adding a module under `learnsubs/` or a test under `tests/` makes CI redeploy the pipeline on the next push to main
  (the whole package ships). That is harmless here and expected; `eval/` itself is in no deploy target's sources.

## Approaches

A. **Frozen units, links between the pipeline's own words.** Chosen by the owner. Units are copied exactly as stored
   runs paired and merged them; each translated word is linked to spoken words of the same unit. Any method that
   fills the same matrix is scored on identical inputs, which is the comparison wanted. The set is tied to today's
   word splitting and pairing: if those change it still tests the influence stage alone, not the pipeline end to end.

B. **Links between character spans of the subtitle text**, through the existing `learnsubs.quality` reference
   workflow (independent passes, comparison, review records, freezing). Survives changes to segmentation and pairing
   and could test merging. But the annotator also chooses where each expression starts and ends, which adds
   disagreement that has nothing to do with the model; projecting spans onto words needs partial-overlap rules; its
   schema knows only `english` and `gloss` targets.

C. **A, with each word's position in its cue recorded** so the set could be re-projected after a segmentation
   change. Not built: the need is not real yet. (The frozen units already carry `runs` and `cue` for spoken words, as
   the pipeline wrote them; nothing is added.)

## Design

### The sets

| set | spoken | translation | units | parts |
|---|---|---|---|---|
| `ja-en-gloss` | Japanese | English gloss | about 100 | tune, unseen |
| `ja-en-supplied` | Japanese | supplied English subtitles | about 100 | tune, unseen |
| `zh-en-gloss` | Chinese | English gloss | about 100 | tune, unseen |
| `zh-en-supplied` | Chinese | supplied English subtitles | about 100 | tune, unseen |
| `ja-de-gloss` | Japanese | German gloss | about 30 | check only |
| `ja-es-gloss` | Japanese | Spanish gloss | about 30 | check only |
| `ja-ko-gloss` | Japanese | Korean gloss | about 30 | check only |
| `en-zh-gloss` | English | Chinese gloss | about 30 | check only |

The four small sets were Claude's choice, accepted without comment: German and Spanish are targets Claude commands
best, Korean is the pair far from English (Claude's Korean is a step below the others: more lines will be flagged),
and English to Chinese is a real viewer's case already in the corpus (Alice and Steve).

Parts are split by film, never within one:

- **tune**: what the next project may look at and fit to. About 60 units of each main set.
- **unseen**: scored only to confirm a result. About 40 units of each main set.
- **check only**: the small sets. Never fitted to; they say whether a result holds outside English.

Chinese has one show: tune is Link Click E01 and E02, unseen is E03 (already the corpus's held-out film). Japanese
tune is Ghost in the Shell S01E01 and S01E02 and Hanamaru Morning Radio E01; unseen is Chainsmoker Cat S01E01, another
show from another vendor (Claude's call). The films with no stored run (The Apothecary Diaries, Violet Evergarden)
carry no Japanese subtitles, so an unseen part from them could only be drawn from the transcript source and would not
be like the tune part. "Unseen" means unseen by the next project's fitting, not by the pipeline: the stored runs
were used to tune text and pairing rules, never the influence questions, which were fitted on Evangelion. So no new
paid film run is needed. The cost is that Japanese tune is one show and a 1.6-minute clip.

### Where units come from

A stored debugger run keeps, for each source (`subtitles`, `transcript`) and translation, the merged units and Jev's
scores: `work/debug/<run>/job.<n>/<source>/translations/<kind>-<lang>/units_merged.json` and
`influence_jev_ctx_srconly_aligned.json` (the base checkout's `work/`, on jmzmac). A unit there is the whole input the
influence stage scores: `src_text`, `tr_text`, `src_words`, `tr_words`, `allowed`, times, `gloss`, `merged`.

- Units are drawn at random from the newest job of each run, with a recorded seed, among units that have words on
  both sides. Both sources are drawn from, about half each, and each unit records which. Nothing else is filtered:
  long and merged units are where the cost and the errors are.
- Gloss text is taken as stored. The gloss model's wording varies between askings, so a gloss is never regenerated
  for a set.
- The German, Spanish and Korean glosses have no stored runs. They need the gloss and pairing of a Japanese film in
  each target, not its influence: a gloss costs a fraction of a cent, and a gloss's units are never merged, so no Jev
  question is needed to make them. Jev is then asked only about the sampled units, for the baseline (a few cents).
- Translated words that are not spoken (an empty `core`: a dialogue dash, "[door slams]") are never asked about by
  the pipeline and are not annotated.

### What an annotation is

For each translated word of a unit, the spoken words of that unit it comes from, each link **sure** or **possible**:

```
我 昨天 没 去 学校  ->  "I skipped school yesterday."
I           sure: 我
skipped     sure: 没, 去
school      sure: 学校
yesterday.  sure: 昨天
```

- **sure**: any careful reader would draw it.
- **possible**: defensible, and a careful reader could differ.
- A word with no link has **no source**: the translator added it.

A freely translated line comes out mostly possible links and no-source words, so it tests whether a method holds back
rather than whether it shares one reader's taste. A whole unit the annotator cannot judge (slang or wordplay beyond
their command, a translation of something else entirely) is flagged **unsure** with a reason: kept, shown, not scored.

Each spoken word, and each translated word that is not English, also gets a short literal English gloss, written by
the annotator, for the owner's page.

The annotation is the truth about the unit, not about what the pipeline asks. A unit's `allowed` mask (pairs whose
cues do not overlap in time, never asked: about 1% of pairs in supplied units, none in a gloss's) is not shown to
annotators and does not limit links. The scorer says how many sure links sit on masked pairs, so that what a mask
costs is visible: the next project's likeliest saving is asking about fewer pairs, which is a change to that mask.

### The guidelines

Written before any annotating, in `eval/GUIDELINES.md`, and given whole to both annotators. They fix the conventions
two readers would otherwise differ on. Claude's calls, for the owner to correct when reading the first page of
results:

- A word the spoken language leaves unsaid but implies (a dropped subject, "I" where Japanese has only the verb):
  possible to the word that implies it, never sure.
- Articles and other words the spoken language has no counterpart for ("the", "a", dummy "it"): no source, or
  possible to their noun; never sure.
- Particles and grammatical endings: a translated function word is sure to the particle or ending that carries the
  same function ("to" and に), when one does.
- An idiom or fixed phrase translated by another: each translated word of it is possible to each spoken word of it,
  and sure only where a word-for-word correspondence exists inside it.
- A repeated word links to the occurrence it translates, by position and sense, not to every copy.
- Names: sure to the name, whatever the romanisation.
- One translated word from several spoken words (没 去, "skipped"): sure to each.

### How it is annotated

1. A script draws the units and writes each set's frozen `units.json` and an annotation sheet per set: the unit's two
   texts and its numbered words, and nothing from Jev.
2. Two passes, independent and blind: Claude (the session's model) and a fresh Opus subagent, each given the
   guidelines and the sheets only. Neither sees Jev's scores or the other's pass. Whoever annotates does not open the
   stored influence files.
3. The scorer compares the two passes (below): that is the ceiling.
4. Claude settles each disagreement into the final links. Both passes stay in the repository beside the result, so
   the ceiling can be recomputed and a settled link traced to what each pass said.
5. Jev's stored scores for the sampled units are copied in as the baseline (asked afresh only for the three targets
   with no stored run), with what those answers cost.
6. A page is generated for the owner (below). What the owner corrects is changed in the final links and, where it is
   a convention, in the guidelines, and then applied across the sets.

The order is tune parts first, one set at a time starting with `ja-en-gloss`, the owner's page after the first set so
conventions are corrected before the rest are annotated by them.

### In the repository

`eval/` leaves `.gitignore`.

```
eval/
  GUIDELINES.md
  <set>/
    units.json     the frozen units, each with: its unit as stored, the run, source and unit id it came from, its part
    links.json     the final annotation: per unit, per translated word, sure and possible spoken-word indices;
                   unsure flags with reasons; the literal glosses
    passes/a.json  the two blind passes, in the links format
    passes/b.json
    jev.json       Jev's scores for these units, as influence_jev_<mode>.json holds them ({unit id: matrix[tr][src]}),
                   and their cost
```

A method under test writes its own `{unit id: matrix[tr][src]}` file with scores in 0..1, as every influence file is
today, and is scored from that.

### The scorer

A new module beside `learnsubs/evaluate.py` (which is left alone), run as a command over one or more sets and one or
more score files, printing one row per method, set and part. It applies what the renderer applies before judging
(competition, the 0.2 floor, ease: `evaluate.py`'s `sharpen` and `ease`, the theme's values), because that is what a
viewer sees, and reports the raw scores' numbers beside them.

For a method's matrix on a unit, over scored (not unsure) units:

- **top-1**: of translated words with a sure link, the share whose brightest spoken word is a sure link; and beside
  it the share whose brightest is only a possible link. A word whose brightest is neither is wrong.
- **sure links found**: of all sure links, the share lit (at or over the floor after rendering). This is what top-1
  misses when a word has two sources.
- **false light**: of translated words with no source, the share with any spoken word lit; and of all lit cells, the
  share that are neither sure nor possible.
- **cost**: what the method's answers cost for the set, cached answers included, and per thousand word pairs.
- Possible links never count for or against, except as named in top-1.

Every method gets two rows, because the settled links are made from both passes and a pass would agree with them
more than with the other pass:

- **against the settled links**: the headline, what the method gets right.
- **against one annotator**: the method scored against pass a and against pass b, averaged. The ceiling is measured
  the same way: pass a scored against pass b and b against a, averaged, as if each were a method, its links lit
  (its brightest for a word being its sure links, or its possible ones where it has no sure: a hit if any of them is
  sure in the other pass). Only this row reads against the ceiling.

A known limit, recorded with the results: both passes are Claude's family (the session's model and Opus). Their
shared habits raise the ceiling, and a Claude-family candidate in the next project would be favoured for agreeing
with them; its numbers are reported with that said. To push against it, the owner's page draws units where the two
passes disagreed, and units where the settled links and Jev disagree most, ahead of the rest.

Tests hold the scorer to hand-worked matrices: a perfect method, one that lights everything, one that lights nothing,
a word with two sure sources, an unsure unit left out.

### The owner's page

A script renders a set (or a random sample of it) to one HTML file under `/Users/jmz/git/learnsubs/work/<task>/`: each
unit with the spoken line, the literal gloss under every non-English word, the translation, and the links drawn (sure
solid, possible dashed, no-source words marked), with the unit's film and time so a line can be found. Where the two
passes disagreed, the page says so and shows both. It fits a browser about 1280 px wide. It is a rendering, kept only
while useful; nothing reads it back.

## Left to the builder

- File and function names, the exact JSON shapes within what is described, the command's flags.
- The sampling script's details (how the seed is recorded, how units are apportioned among a part's films).
- Which Japanese film the German, Spanish and Korean glosses are made from, and how: the debugger has no way to stop
  before influence, so a small script that glosses and pairs a film, or part of one, is expected.
- How the sheets are worded and how a pass is validated on import (every word answered, indices in range).
- The page's look.
- Whether the README's evaluation section is rewritten now or when the next project has numbers to put in it.

## What done looks like

Eight sets in `eval/`, each with frozen units, two blind passes, settled links and Jev's baseline; a scorer with tests
that prints, per set and part, Jev's row beside the ceiling; the guidelines as corrected by the owner after the first
page; and a short report of those numbers, of what was spent, and of where the annotators were least sure.
