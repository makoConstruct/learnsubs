# The influence stage asks each word for its counterpart

2026-11-21. Follows the [alignment evaluation sets](2026-11-21-alignment-eval-sets-design.md) and their
[second part](2026-11-21-alignment-eval-hosts-design.md), which measured the method this document puts into the
pipeline.

## Why

The influence stage is most of a job's cost. Today it asks Jev one Score question for every translated word × spoken
word pair. The owner asked for a cheaper stage that lights fewer words wrongly. On the evaluation sets, asking each
word once which word of the other side it is aligned with, in both directions, and keeping the pairs the answers
agree on, costs 46% of today's stage and puts far less stray light on screen, for a few points of true links that
stay dark. As a viewer of today's player would see it, on the unseen parts of the eight main and harder sets:

| | Today | This design |
|---|---|---|
| Sure links lit | 97.8% | 94.7% |
| Translated words with no source that light up | 38.9% | 8.9% |
| Lit cells that are no link | 24.5% | 6.7% |
| Words with a counterpart that light for it and nothing else | 80.2% | 93.9% |
| Cost (Jev, same units) | 100% | 46% |

The owner chose what goes on screen: firm links and looser ones ("links + loose"), no groupings.

## Goals

- A new mode of the influence stage, the default for every new job, that produces the same thing the stage produces
  now: for each unit, a matrix `[translated word][spoken word]` of scores in 0 to 1, in the same files, read by the
  same export. Nothing downstream of the stage changes: not the stored learnsub format, not the player, not the
  subtitle-file export, not watch-together.
- The evaluation package can ask any mode about a set's units and write a score file, so the new default and later
  modes are judged by committed code.

## Not in this design

- Hosts (which word of its own line a word without a counterpart belongs with), tiers stored with a learnsub, and
  any display of groupings. With only links on screen the host questions change nothing a viewer sees (measured:
  the same figures with and without them), and a learnsub has nowhere to keep them until its format changes. They
  come with that format change, a project of its own with its own design.
- The cost estimator, prices, limits by word pairs, and every site message. Progress is still counted in word pairs.
  The stage will cost less than the estimator assumes; recalibrating is the owner's to ask for.
- Removing the pair-question modes. They stay selectable (`--modes`), and the stored jobs and `eval/<set>/jev.json`
  hold their scores.

## What must not happen

- An existing learnsub showing anything different.
- A change to an English site message, or to anything that handles money.
- A subagent making paid calls. Tests answer Jev's requests themselves, as `tests/test_influence.py` does.

## Approaches considered

1. **Carry the whole tiered method in today's matrix** (links, loose links, and groupings as dimmer cells). Rejected:
   a grouping drawn as a cell is indistinguishable from a link, and the screen then looks like today's (translated
   words with no source lit 84.7%, lit cells on no link 29.2%).
2. **Change the stored format now** so a connection carries its kind, and draw kinds differently. Deferred: it means a
   format version bump, a rewrite of every stored learnsub, changes to the player, export and watch-together, and a
   display the owner has not yet designed.
3. **Links only, in today's matrix, with host questions asked anyway.** Rejected: 15 points of cost for no visible
   difference, and nowhere to store the answers.
4. **Links only, in today's matrix, two question directions and nothing else.** Chosen.

## The method

For a unit with spoken words `src` and translated words `tr` (as `influence._cores` gives them), and the names and
references the pair questions already use (`labels`, `word_refs(..., "ctx")`, `_key`).

Indices and references are over the **whole unit**: `word_refs` is given every translated word, unspoken ones
included (a dialogue dash is quoted among its neighbours), and `i` is a word's index in `unit["tr_words"]`. This is
unlike the pair modes, which take the unspoken words out first (`unit_influence`), and it is what the evaluation ran.

A `choice` question (no code in the repository sends one yet) and its answer:

```json
{"type": "choice", "instructions": "<text>", "criteria": {"j0": "<src_ref[0]>", "j1": "<src_ref[1]>", "none": "none: it aligns with ..."}}
{"type": "choice", "choice": "j0", "probabilities": {"j0": 0.93, "j1": 0.02, "none": 0.05}, "confidence": 0.9}
```

`criteria` is an object, key to option text, the words in order and the no-word option last; `probabilities` has one
number for each key. Only `probabilities` is used.

**Two requests a unit**, sent together, with `state = {_key(L): unit["src_text"], _key(T): unit["tr_text"]}`:

- *Translated side*: one `choice` question for each translated word `i` that is spoken (non-empty core) and has at
  least one allowed spoken word. Key `en{i}`. Instructions:
  `In a word-by-word alignment of this translation, which {L} word is the {T} word {tr_ref[i]} aligned with?`
  Criteria: key `j{k}` with text `src_ref[k]` for each spoken word `k` allowed for `i`, then key `none` with text
  `none: it aligns with no {L} word (the translator added it, or it is grammar the {L} does not say)`.
- *Spoken side*: one `choice` question for each spoken word `k` with at least one allowed spoken translated word. Key
  `s{k}`. Instructions:
  `In a word-by-word alignment of this translation, which {T} word is the {L} word {src_ref[k]} aligned with?`
  Criteria: key `e{i}` with text `tr_ref[i]` for each spoken translated word `i` allowed for `k`, then key `none`
  with text `none: no {T} word translates it (the translation leaves it out, or it is grammar the {T} does not say)`.

(The no-word option's text itself begins with the word "none:".) "Allowed" is the unit's `allowed` mask, as the
pair questions use it; a unit without one allows every pair. These texts are exact: the evaluation was run on them,
and Jev's answers move with the wording of the no-word option.

`a[i][k]` is the probability translated word `i`
gave spoken word `k`; `b[i][k]` the probability spoken word `k` gave translated word `i`; 0 where not asked.

Request size needs no handling beyond what `Jev.ask` does (it splits a request of more than 200 questions): the
largest unit of 49,852 stored ones is 35 × 35 words, and Jev answered a request of 71 questions with 69 options each
(215,000 characters), three of the largest units joined, when tried on 2026-11-21.

**Scores.** `S[i][k] = a + b - a*b`.

**Claims** (constants `CLAIM = 0.3`, `TUPLE = 0.8`, `MUTUAL = 0.5`):

1. Each asked word lists its claims over the words it was offered: its best-scoring one if that scores at least
   `CLAIM`, and the next best too if it scores at least `CLAIM` and at least `TUPLE` times the best. Never more than
   two. Equal scores: the earlier word first.
2. A pair is mutual when each word lists the other.
3. A word's connection is its mutual pairs if its best claim is among them; otherwise its best claim alone (a
   one-sided claim); a word with no claim has none.
4. A word shows its connection, unless the connection is mutual pairs and the word's best score is under `MUTUAL`
   (two leftover words that only chose each other, weakly).
5. The matrix: `m[i][k] = S[i][k]`, rounded to 3 places, where translated word `i` shows `k` or spoken word `k` shows
   `i`; 0 elsewhere, and 0 in the row of a translated word that is not spoken.

## In the pipeline

- **Mode** `ctx_claims` (reference mode `ctx`, flag `claims`), the new `influence.DEFAULT_MODE`. `score_units`
  dispatches on the flag; the unit's matrix comes back from one function as the pair modes' does, so `run_section`,
  its files (`influence_jev_ctx_claims.json` and `.cost.json`), `job.py` and `timings.export` work unchanged.
- **The claims rule is pure code in its own module** (`learnsubs/claims.py`): `a`, `b` and which words were asked
  in, the matrix out, with the constants. The asking stays in `influence.py`.
- **Progress, limits, spend**: a unit still counts its word pairs when its matrix comes back; `max_questions` is
  still checked against word pairs; each request's cost is still reported as it is paid.
- **Trace**: `influence.raw` carries the unit's matrix as now; one more note, `influence.directions`, carries `a` and
  `b` for the debugger.
- **What names the method**: `themes/default.json` `method` (`jev_ctx_claims`: `render.py` picks the scores file by
  it), `serve.ENGINES["influence"]` (`jev-latest ctx_claims merge-3`, with a comment line as its neighbours have),
  the README's pipeline table row, and in its Evaluation section the `ask` command (the section's table of figures
  gains the new default's rows afterwards, from the controller's run below, not in the build). `evalsets/glossed.STORED` stays
  `ctx_srconly_aligned`: it names what the stored jobs hold.
- **Evaluation**: `python -m learnsubs.evalsets ask SET... --mode=MODE` writes `eval/<set>/<MODE>.json`, a score file
  (`{"method": "jev <MODE>", "cost", "scores"}`) made by asking Jev about the set's units through
  `influence.score_units`, printing what it cost and what was newly spent. `jev.json` is not touched.

## Checked how

- Unit tests of the claims rule on hand-worked matrices: a plain mutual pair; a near-tie giving a word two
  counterparts; a one-sided claim onto a word that is mutually paired elsewhere; a weak mutual pair dropped while a
  weak one-sided claim stays; a word offered nothing; an unspoken translated word's row; equal scores.
- Tests of the asking with Jev's requests answered in the test: the exact request bodies for a small unit (both
  directions, the `allowed` mask respected, an unspoken translated word never asked), two requests a unit sent
  together, and `run_section` in the new default mode writing its files and reporting progress in word pairs.
- The whole offline suite (`./deploy --test`).
- By the controller, after the build, with Jev's cache pointed at the investigation's so nothing is paid twice:
  `ask` for the twelve sets, each matrix compared cell by cell with the reference score files
  (`/Users/jmz/git/learnsubs/work/eval-sets/research/out/<set>.claims.json`; equal but for ties), and the committed
  `score` command's figures against the table above.
- Before the owner pushes: one film end to end through a job run locally, looked at in the player. That spends real
  money on Jev and needs the owner's go-ahead for the amount.

## Left to the builder

Names of helpers, how `score_units` branches, the shape of the tests beyond the cases listed, and the wording of
docstrings and the README lines, in the style of the files they sit in.

## Rollout

No format change and no migration. The new mode takes effect for new jobs when the owner pushes to `main` (CI
deploys the pipeline). Going back is setting `DEFAULT_MODE` to `ctx_srconly_aligned` again.
