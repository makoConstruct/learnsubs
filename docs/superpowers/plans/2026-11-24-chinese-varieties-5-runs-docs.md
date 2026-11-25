# Chinese varieties, stage 5: the remaining real runs, the Taiwan gloss's names, and the documents

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan
> task-by-task.

**Goal:** Close the design's last stage: the one real run still owed (a Mandarin episode from its traditional subtitle
track, read in both scripts), the Taiwan gloss's names and stray simplified characters settled on measurement, and
`docs/language-support.md`, DESIGN.md and the design itself brought up to date with what was built and measured.

**Architecture:** No new mechanism. Task 1 changes one registry string and, if its free measurement supports it, adds
one per-line conversion to a Taiwan gloss. Task 2 is a real run and its report. Task 3 is documents and the registry's
`checked` notes. Task 4 verifies the whole branch.

**Tech Stack:** as stages 1 to 4 (Python pipeline under `learnsubs/`, the debugger, the SvelteKit site under `web/`).

**Spec:** `docs/superpowers/specs/2026-11-23-chinese-varieties-design.md` ("Testing": a real run through the debugger,
once each; "Order of work" 5; "Chinese glosses: two wordings").

## Global Constraints

- Nothing is merged, pushed or deployed. The branch ships whole: no stage is safe alone.
- Real money: nothing touches prices, balances, ledger rows, admission or settlement. Paid test requests: Task 1 at
  most $0.10, Task 2 at most $0.40; stop at four fifths of each and report. Keys only through
  `uv run --env-file /Users/jmz/git/learnsubs/.env`; never printed.
- No new translatable text; no file under `web/src/lib/i18n/` changes.
- Every language that is not Chinese or Cantonese behaves exactly as before; a mainland (no region) Chinese gloss sends
  the same requests as before.
- The reader of every report reads only English: every Chinese or Cantonese example is glossed.
- A figure is stated with its condition, its base rate and what kind of evidence it is. A list or rule written in this
  plan can be wrong: check it against its source before using it.
- Scratch and reports: `work/chinese-varieties-5/` in the worktree (the coordinator copies it to the base checkout).

## Review Focus

1. A Taiwan gloss line that already holds only traditional characters must come out of any conversion unchanged, byte
   for byte (a conversion that "fixes" 著, 裡, 台 or a name's characters would damage good lines).
2. A mainland gloss and every other language's gloss: request bodies and cache keys unchanged.
3. The traditional source: every stored line keeps its length in its simplified rendering; word positions, readings
   and the vocabulary step agree with the same episode made from its simplified track.
4. Documents state measured figures with their conditions; nothing "by proxy" is written as measured.
5. The estimate and the offer for any job are unchanged by this stage.

---

### Task 1: The Taiwan gloss writes people's names in characters, and no simplified character

**Evidence:** `work/chinese-varieties-5/tw-names/report.md` (21 full runs of one episode, $0.047): with today's phrase
a mean of 5.0 lines of 187 keep a character's name in Latin letters (never 0); with the phrase below 0.5 (0 in five
runs of six); the mainland gloss 0. Taiwan's wording, the script check and meaning held. The same runs found a
simplified character in an otherwise traditional line (难 for 難 "hard", 见 for 見 "see") in 13 of 21 Taiwan runs, under
every wording: the batch check cannot see one character.

**Files:**
- Modify: `learnsubs/langs/languages.json` (`zh.regions.TW.ask`), `learnsubs/langs/__init__.py` (the example in
  `script_name`'s docstring), `learnsubs/gloss.py` (only if Step 2's measurement supports the conversion),
  `learnsubs/serve.py` (a word in the `prompt-2` comment; no version token: no Taiwan gloss has been published),
  `docs/superpowers/specs/2026-11-23-chinese-varieties-design.md` (the phrase, where it is quoted)
- Test: `tests/test_gloss_script.py`, `tests/test_wordgloss.py`, `tests/test_job_seams.py` (each holds its own copy
  of the phrase)

**Interfaces:**
- Produces: `zh.regions.TW.ask == "traditional Chinese characters, with the words used in Taiwan, and every person's
  name written in Chinese characters as Taiwan transliterates it, never in Latin letters"`.
- Produces (only if measured clean, Step 2): a Taiwan gloss line is stored with `han.to_hant` applied to it, as
  `wordgloss._rendered` already does for a Taiwan word-gloss note, so a stray simplified character becomes its
  traditional form.

- [ ] **Step 1: The phrase.** Change the registry string and the three tests' copies; run them and see the prompt
  tests pass with the new phrase. `git log -S'TW' origin/main -- learnsubs/langs/languages.json` must show the region
  is not on `origin/main` (so no published layer was made with the old phrase); if it is, add a token to
  `ENGINES["gloss"]` and `ENGINES["glosses"]` instead of only a comment, and say so.
- [ ] **Step 2: The stray simplified characters, measured free.** A scratch script over the saved Taiwan glosses of
  the 21 runs (`work/chinese-varieties-5/tw-names/out/T*/lines.json`) and the 2b run's Taiwan gloss: apply
  `han.to_hant` to every line; list every line that changes, with the characters changed. Count: lines changed; of
  those, changes that turn a simplified character into its traditional form (wanted) and any other change (unwanted:
  a traditional character or a name's character altered). Build the conversion only if unwanted changes are 0 in the
  whole set (about 4,000 lines); otherwise stop and report the table. If built: the conversion applies only to a gloss
  whose region's script is `Hant` (today only `zh` with `TW`), after the batch passed its checks; a line whose length
  the conversion would change is kept as it was; tests on the two real lines (真的很难過 "really upset" →
  真的很難過; 看不见 "can't see" → 看不見), on a line already traditional (unchanged, byte for byte), on a mainland
  gloss (never converted) and on another language (never touched).
- [ ] **Step 3: The other two slots, measured.** The phrase also lands in the word-gloss prompt and the grammar-labels
  prompt (`learnsubs/wordgloss.py`). One paid word-gloss run of the same excerpt with region `TW` through the real code
  (about $0.004): the prompts read grammatically (print one of each into scratch), every label is in traditional
  characters and as short as before (compare with the 2b run's stored word glosses: counts and ten read side by
  side), no name clause leaks into a label.
- [ ] **Step 4: One real Taiwan gloss through the unpatched product** (about $0.002): the same 187 lines,
  `gloss.gloss_srt(..., region="TW")`, fresh scratch cache: lines with a character's name in Latin letters (expected 0,
  or 3 in the one failing batch), lines holding a simplified-only character (expected 0 if Step 2 built the
  conversion), Taiwan's wording by the 2b method. Then its offline replay: 0 requests, identical output.
- [ ] **Step 5:** `-p 'test_gloss_script.py'`, `-p 'test_wordgloss.py'`, `-p 'test_job_seams.py'`,
  `-p 'test_events.py'`, then `./deploy --test`. Commit: "A Taiwan gloss is asked to write every person's name in
  Chinese characters, never in Latin letters" (and, if built, a second commit for the conversion).

---

### Task 2: A Mandarin episode from its traditional subtitle track, read in both scripts

No product code unless a defect is found (then: a test, the fix, its own commit).

**What the design asks:** "Link Click S01E01 from its traditional track, opened in both scripts. The Link Click run is
the first of a traditional source through the pipeline (every Chinese measurement so far is on simplified text, and
that file carries lyrics in notes and signs in brackets), and is made by picking the traditional track by hand."

**Inputs (read only, in the base checkout):** the episode `/Volumes/aux/test_media/Link Click - S01E01 - Emma.mkv`
(its copy carries English subtitle tracks only); the official tracks as files under
`work/chinese-support/experiments/e6-gloss/data/linkclick/` (`zh-Hant.ass`, `zh-Hans.ass`: confirm which episode they
are before using them; `e3-variety-probe/data/subs/` has the simplified tracks shifted to the copies); the earlier
Mandarin runs of this episode under `work/debug/linkclick-s01e01-zh/` (from its simplified track and from a
transcript: the base rates).

- [ ] **Step 1: Free checks.** The traditional file's timing against the copy (the experiment shifted the simplified
  tracks: find the shift and whether the traditional file needs the same); `han.script_of` on its lines (expected
  `Hant`); every line's simplified rendering keeps its length; how many lines are notes (lyrics) or signs in brackets,
  and what `clean` makes of them.
- [ ] **Step 2: The paid excerpt** through the debugger: five minutes holding dialogue, a song's lyrics in notes and
  at least one sign in brackets; `--lang zh --src-subs <the traditional file> --target en`, `--local-align`; offline
  first to count the requests; at most $0.40. Then the same excerpt from the simplified track if its run is not
  already in `work/debug/` for the same span (to compare like with like; reuse the stored one if it is).
- [ ] **Step 3: Check the run:** every stage done, the bundle valid; the source layer `zh`, `script` `Hant`,
  `scripts.Hans` with every line its stored length; words, pinyin and the vocabulary step's names and verdicts beside
  the simplified run's (the same words at the same positions, each difference listed and read); alignment against the
  simplified run's times; the gloss in English; lyrics and signs handled as in the simplified run.
- [ ] **Step 4: Opened in both scripts.** Through the site's own rendering code on the run's layers (a scratch script
  using `web/src/lib/render` as the rendering tests do): the same cues drawn in traditional (as stored) and in
  simplified (the rendering): line counts, word boundaries and readings identical; ten lines side by side, glossed.
  A screenshot of each from the local player if the debugger's page shows a run's learnsub (its README says how);
  otherwise say plainly that it was checked through the rendering code only.
- [ ] **Step 5: Report** `work/chinese-varieties-5/linkclick/report.md`: the answer first; anything worse than the
  simplified run next; each figure with its base rate; what could not be checked.

---

### Task 3: The documents say what was built and measured

**Files:** `docs/language-support.md` (a dated section for Mandarin and Cantonese in both scripts, and the "Per
language" entries for `zh` and `yue`), `DESIGN.md` (the model: a layer's script and rendering, the reader's script, a
translation's region, the Cantonese path), `docs/superpowers/specs/2026-11-23-chinese-varieties-design.md` (amended
where the build departed from it, each amendment dated and marked "as built"), `learnsubs/langs/languages.json`
(`yue.spoken.checked`, and `zh`'s if a step's evidence changed; `gloss` notes), `web/README.md` and `README.md` only
where they list languages or the debugger's options.

- [ ] **Step 1: Collect the figures** from the stage reports (`work/chinese-varieties-{2a,2b,3,4a,4b,4c,5}/` in the
  base checkout and this worktree): one table, each row a figure, its condition, its base rate, its kind of evidence
  (a real run on film; read speech; a simulation; one non-fluent reader), and the report it comes from. No figure goes
  into a document without a row in this table.
- [ ] **Step 2: `docs/language-support.md`.** In the file's own form (read its "Māori as a spoken language" and
  "Chinese words: a film's own" sections first): what Cantonese's transcription, timing, words, readings, numbers and
  glosses were measured on and what each figure was; what was not checked (no fluent listener or reader; two films;
  the gloss check's false alarms); the departures from the design.
- [ ] **Step 3: The design, amended as built.** At least: the vocabulary step for Cantonese asks about each word alone
  (the neighbours and the re-cut were built, measured on real lines and removed: the figures); names are matched by
  the Hong Kong table and a character's usual reading; the Cantonese gloss check passes `cantonese` and `neutral`;
  timing is "align first, then cut lines"; the Taiwan gloss's phrase; Wikidata's Cantonese entity read by name; a
  track's text decides its script; written Chinese as the default translation excludes partial tracks; Make's check
  before a top-up. The section "What is known only by proxy" is rewritten for what the real runs now show and what is
  still by proxy.
- [ ] **Step 4: The registry's `checked` notes** for `yue` (transcribe: `film`; align: `film`; influence: as measured
  or `set`; aids: `library`), each only if a report's row supports it; run the tests that read the registry.
- [ ] **Step 5:** `./deploy --test`; the site suite; `node --import tsx scripts/check-catalogue.ts zh`, `zh-Hant` and
  `yue` from `web/` (0 problems each). Commit: "The documents say what Mandarin and Cantonese in both scripts were
  built as and measured on".

---

### Task 4: The whole branch, verified

- [ ] `./deploy --test` (OK), the whole site suite, `npm run check` (only the known false errors), both tsc configs,
  the three catalogue checks, and the browser tests of the stages (`e2e/taiwan-gloss.spec.ts`,
  `e2e/traditional-site.spec.ts`, `e2e/cantonese-tracks.spec.ts`, `e2e/library-creation.spec.ts`) against a local
  backend running THIS branch's Convex functions (say how it was made to; the base checkout's script serves the base
  checkout's functions).
- [ ] `./deploy --status` (read only): which targets have changes not on `origin/main`.
- [ ] The count of commits ahead of `origin/main`, and that nothing is pushed.
