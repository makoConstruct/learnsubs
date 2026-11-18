# Pipeline rounds: comparative audits of the pipeline, run by an agent

2026-11-16. Follows [the learnsub debugger](2026-11-15-learnsub-debugger-design.md) and
[debug artefacts for every job](2026-11-15-job-debug-artefacts-design.md).

## Intent

Two rounds were run by hand on 2026-11-15/16: films made both ways (transcribed, and from their supplied subtitles),
each run audited by an agent, fixes implemented by agents in worktrees, the films run again, the result deployed. They
found and fixed some twenty defects on four Japanese films. The owner wants this as a routine an orchestrating agent
(Claude Fable) runs as more films, languages and subtitle conventions are supplied, with the owner reviewing each
round's report as before.

Goals: a round is one procedure with known inputs, a known gate and a known report; agents get what they need from
commands, not from scripts each writes again; the validated area (which languages, vendors and formats have been
through a round) is visible. Not goals: judging foreign-language audio (deferred), a store of results that must stay
readable, a dashboard.

Anti-goal, the owner's: brittle artefacts. A run's output is ephemeral: kept while it is useful, read on a best-effort
basis, never something a later round depends on. What must last is in the code: a rule, its test built from the real
lines that decided it, and the comment that says what those lines were.

## Approaches

1. **A corpus of stored baselines and a database of judged cases**, each threshold linked to its cases, checked on
   every change. Strongest memory, but it is exactly the brittle artefact: a schema to migrate, verdicts that go stale
   when a tokenizer changes, files a round fails without.
2. **Commands that compute everything from a run as it is, a small list of films, and the procedure as a skill.**
   Chosen. Nothing stored but the film list; a regression is this job against the one before it in the same run
   directory, which the debugger already keeps side by side; a judged case that matters becomes a test.
3. **Leave it as conversation.** What we had: it worked, and cost forty one-off scripts and reports that live only in
   a chat.

## Design

**The film list** (`corpus.json`, beside the films, outside git: `$LEARNSUBS_MEDIA` or `/Volumes/aux/test_media`). One entry a
film: the run's name, the file, the spoken language, the flags a run of both sources needs, and free notes (vendor,
subtitle format, what it is there to exercise). A film is `held-out` until a round has audited it, then `tuned`: a
rule is tuned on tuned films and must hold on held-out ones, and a new film always arrives held-out. The list is also
the coverage map: language x vendor x format, each cell with the films that have been through a round.

**Commands** (`python -m learnsubs.debug ...`), each reading a run's newest bundle and job directories as they are,
printing text for a reader and `--json` for an agent, with the translation's English beside every source line:

- `score RUN [--against=prev|N]`: the scorecard. Counts and checks from the bundle: lines, words and their lengths per
  source; overlapping lines, split into those the file overlaps and those alignment made; anything left in shown text
  that isn't said (brackets, labels, invisible marks); units and pages per translation (without a translation, without
  a source, longest, shortest); what each rule decided (songs dropped, pieces joined, cuts declined, pause cuts, sound
  lines dropped, repeats joined, lines held by the guard, merges made and refused); the checks the job noted; the two
  sources compared (real disagreements, homophones, words more than 300 ms apart, line starts that agree); spend.
  Invariants (a valid bundle, no failed stage, no line over the limit, nothing unsaid in shown text, no overlap
  alignment made, no dropped song line over a subtitle's dialogue line) fail the score outright; the rest is compared
  with the job before, each number with a tolerance, and the score says which moved the wrong way.
- `show RUN --at=M:SS [--span=S]`: everything at a moment in time order: the file's cues, each source's lines with
  their words and scores, the translation's lines, units, pages, and every decision a rule made there.
- `decisions RUN [--rule=NAME]`: every decision the stages traced, with the values it was made on.
- `disagreements RUN [--kind=...]`: the two sources' real disagreements, with both texts.
- `corpus list | run [NAMES] [--offline] [--budget=USD] | score`: the list; each film run both ways; every film's
  score in one table.
- `--offline` on a run: nothing is paid for. Every paid answer is already cached by its whole request (model, prompt
  and question: 12,000 answers an episode), so a run after a code change asks only what changed; offline, a request
  not in the cache fails its stage, saying how many were missing, and the stages before it are still made. This is
  what an agent validates with; only the orchestrator runs paid.

**Caching.** Already as fine as it can be (one file an answer, keyed by the request), and versioned by construction:
a new prompt or model is a new key. Nothing is added but `--offline`. The cache is as ephemeral as the run it is in.

**The round** (the project skill `pipeline-round`): intake (probe new films, add them held-out, run them both ways);
audit (one agent a film: every decision each rule made, every disagreement classified, recommendations ranked, using
the commands); synthesis (the orchestrator merges the audits into one findings file, partitions fixes by the files
they own); implementation (agents in worktrees, tests first from real lines, validating offline against every film,
no paid calls); integration (merge, both test suites, every film run again, `corpus score`); gate; deploy; report.

**The gate.** Deploy when both suites pass, every film's bundle is valid, no invariant fails on any film, and no
number moved the wrong way past its tolerance without the report saying why it is accepted. The owner has granted
deploying on a passed gate; the report follows either way, in the form of the two rounds so far (what changed per
film, what each rule did on the held-out films, what is still open, what it cost), in English with a translation
beside every foreign line.

**Budget.** A round's paid runs stop at its budget ($3 unless the owner sets another); the orchestrator asks before
going past it.

## Left to the builder

The scorecard's exact numbers and tolerances; the text layouts; how `--offline` reports a missing answer per stage.
