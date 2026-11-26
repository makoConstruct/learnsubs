---
name: pipeline-round
description: Use when asked to run a pipeline round, audit learnsub generation on films, compare the transcribed and subtitle sources, validate the pipeline on new languages or subtitle files, or find and fix pipeline defects from real runs.
---

# Pipeline round

A round runs films through the pipeline both ways (transcribed, and from their supplied subtitles), audits each run,
fixes what the audits find, runs the films again, and deploys if nothing got worse. You are the orchestrator: you run
what costs money, you decide between agents, you merge, you report. Design:
`docs/superpowers/specs/2026-11-16-pipeline-rounds-design.md`.

**Run output is ephemeral.** Never make a later step depend on a file from an earlier round. What must last goes in
the code: the rule, a test built from the real lines that decided it, a comment naming them.

## The commands (`uv run python -m learnsubs.debug ...`; `--json` on each for agents)

| command | for |
|---|---|
| `corpus list` | the films (`corpus.json` in `$LEARNSUBS_MEDIA`, default `/Volumes/aux/test_media`), `held-out` or `tuned`, and the coverage map |
| `corpus run [NAMES] [--offline] [--budget=USD]` | each film made both ways; paid unless `--offline` |
| `corpus score` | every film's scorecard in one table, against the job before |
| `score RUN [--against=prev\|N]` | one run's scorecard: invariants, each rule's decisions, the sources compared, what moved |
| `show RUN --at=M:SS [--span=S]` | everything at a moment, in time order, with English |
| `decisions RUN [--rule=NAME]` | every decision the stages traced |
| `decisions RUN --against=prev [--rule=NAME]` | what a job decides that the job before didn't (made), and no longer does (unmade) |
| `corpus decisions [--rule=NAME] [--against=prev]` | the same over every film, held-out first; without `--rule`, each rule's count by film |
| `disagreements RUN [--kind=...]` | the two sources' real disagreements |
| `FILM --confirm` | the tracks the site would choose, and why (free) |
| `FILM --source=both --run=NAME [--offline]` | one run |

Paid runs need `--env-file /Volumes/aux/git/learnsubs/.env` on `uv run`. `--offline` pays nothing: a request not in the
run's cache fails its stage and says how many were missing.

## The round

1. **Intake.** For each new film: `--confirm` (if the site would not choose its spoken-language subtitles, that is a
   finding: note the rule and label), add it to `corpus.json` as `held-out` with its language, vendor and subtitle
   format, and run it both ways. State the budget before the first paid run ($3 a round unless the owner set another;
   ask before passing it).
2. **Audit.** One agent a film (or two small films), analysis only. Give it the audit brief below. Held-out films are
   the test of every rule tuned on other films: the audit checks every decision, not a sample.
3. **Synthesis.** Merge the audits into one findings file in `work/pipeline-rounds/<date>/findings.md`: what held,
   defects in existing rules, new problems, each with counts and example lines. Decide what to fix this round: a fix
   needs evidence on at least one film and no counter-evidence on another. Partition fixes by the files they own so
   agents don't collide (reader: `ingest.py`, `text.py`, `langs/<code>.py`; transcript: `transcribe.py`; alignment:
   `align.py`, `ctc/`, `frames.py`; pairing and merging: `pair.py`, `influence.py`; comparison and commands:
   `debug/`; track choice: `web/src/lib/render/track-choice.ts`).
4. **Implementation.** One agent a partition, each in its own worktree (`isolation: "worktree"`), with the
   implementation brief below. They validate with `--offline` and never pay.
5. **Integration.** Merge the branches here. Expect conflicts in `learnsubs/serve.py` ENGINES and
   `tests/events.json` (regenerate: `EVENTS=write ./deploy --test`, then run again without), and semantic ones where
   two agents changed one step: read both, combine, add a test for the combination. Then `./deploy --test`, and in
   `web/` `npm test` (take `PUBLIC_CONVEX_URL` from the base checkout's `web/.env.local`). Then `corpus run` (paid:
   only what changed is asked again) and `corpus score`.
6. **Gate.** Deploy when: both suites pass; every film's bundle is valid; no invariant fails on any film; no number
   moved the wrong way past its tolerance, or the report says why that is accepted. The owner has granted deploying on
   a passed gate: fetch and merge `origin/main`, run the suites again if it brought pipeline or web changes, push
   `HEAD:main`, wait for the deploy workflow to finish (`gh run list --branch main`), and say if it failed. If a
   change touches how the deployed services talk to each other (the CTC app, the relay, Convex), verify it with one
   real relayed run (`--relay --cap=1`) after deploying and revert that commit if it fails. If the gate does not pass,
   do not deploy: report what failed and what you propose.
7. **Mark and report.** Films audited this round become `tuned`. Report to the owner as below.

## What every agent is told (put this in each brief, with the film list and the findings file's path)

- The owner reads only English: an English translation beside every foreign line quoted, and say where your judgement
  of a line is uncertain.
- No paid calls: no run without `--offline`, nothing that calls OpenRouter or Modal. The local CPU aligner is free.
- Run directories are read-only evidence; scratch goes in `work/pipeline-rounds/<date>/<your-name>/`.
- Return the report as your final message (a summary first, at most 60 lines, then the detail); do not rely on
  writing a report file.
- The reference for how speech should be cut into lines is the same film's supplied subtitles, as their authors cut
  them; the transcript is a second opinion on when a word was said. Neither is ground truth for the other's text:
  classify a disagreement by cause before counting it against either.
- A threshold is chosen from the cases on each side of it: say what they are, and how thin the margin is.

**Audit brief** (analysis only): for each rule the pipeline traces (`decisions RUN`), is every decision right on this
film? What should have been decided and wasn't (lines over or under plausible lengths, overlaps, units without a
translation, pages too short or long: `score RUN`)? Classify every disagreement between the sources by cause
(`disagreements RUN`): the transcript's error, the subtitles', the comparison's, or neither. For this film's language
and vendor: every convention the subtitle file uses for speakers, sounds, music, readings and on-screen text, with
counts, and whether the reader handles it. End with recommendations ranked by evidence: the rule in plain words, where
it would go, what could go wrong, how to validate it offline.

**Implementation brief**: the findings you own, with their example lines; the files you own and the ones you must not
touch; tests first, from real lines copied in as literals; everything dropped, joined, moved or declined is traced
with why (`trace.note`) so `decisions` shows it; no layer format change (`layers.VERSION`) and no new translatable
site text; what changes a stage's output bumps its engine in `learnsubs/serve.py` ENGINES; validate on EVERY film in
the corpus with `--offline` and `score --against=prev`, and list each decision the change makes or unmakes, with
English, from `decisions RUN --against=prev` (`corpus decisions --rule=NAME --against=prev` for one rule on every
film); one commit per finding, the message a full sentence saying what now happens and why, no attribution lines,
not pushed.

## The report

In the form of the rounds so far: one table of each film before and after (from `corpus score`); what each rule did
on the held-out films (`corpus decisions`); what was fixed, in plain words with one example each in English; what is still open and what
rests on thin evidence; what the round cost; what was deployed (commit, workflow result) or why not. Lead with the
outcome. Do not paste agents' reports.

## Mistakes already made once

- A rule tuned on one vendor's files failed on another's for a reason nobody looked for (invisible characters at the
  start of every row). On a new vendor or language, look at the raw file first.
- A measure was shipped as a warning before anyone checked it measured what it claimed (alignment scores are not
  timing confidence). Check a new measure against a second opinion on every film before it warns.
- A proposed limit (no merge over 7.5 s) fitted the one film it came from and would have been wrong on the others.
  Tabulate every case on every film before choosing between rules.
- Offline tests passed with tests skipped (no `node_modules` in a worktree). A green run says how many were skipped.
