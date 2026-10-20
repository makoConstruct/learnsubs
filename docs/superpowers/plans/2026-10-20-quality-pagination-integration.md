# Quality methods and pagination integration

> **For agentic workers:** Use superpowers:executing-plans. The user approved the design and complete merge; execute natively with a final independent review.

**Goal:** Adopt display pagination in production and retain reusable quality methods as a separate development path.

**Architecture:** Selectively port from checkpoint `27591af` onto `1160ac8` or newer main. Production keeps main's transcription/alignment flow. Offline quality tools retain exact occurrence references, immutable artifacts, provider-neutral ASR timing and optional bounded alignment, with language-specific enrichment adapters.

**Tech Stack:** Python 3.12/uv, Svelte/TypeScript, Vitest/Playwright.

**Spec:** The user's approved six refinements in this conversation, recorded below.

## Global constraints

- Production gains pagination, established SDH repeat fixes and safe credentials.
- No production imports of quality methods; native-context enrichment remains experimental.
- ASR timings unchanged is the experimental default. Bounded alignment requires explicit shift and confidence limits.
- MAI and Scribe use the same timing contract; preserve original word IDs/intervals, model and request provenance. Invalid or missing intervals are explicit errors, never invented.
- Japanese reading/normalization rules live in an experimental Japanese language adapter using existing language utilities. Other languages retain original ASR output when enrichment is unsupported.
- Player and ASS exports share pagination; stored word indices, timestamps and associations remain unchanged.
- Pagination uses soft limits and preserves cross-page translation links, overlapping groups, RTL and reading aids.
- Exclude ad-hoc runners/viewers, concrete generations, private audio and listening results. Preserve checkpoint branch.
- No paid model calls or local production deployment. Complete integration via main and CI.

## Review focus

1. A translation word linked to multiple source pages must remain visible on every relevant page.
2. Missing/overlapping word timing must not create artificial page boundaries.
3. Scribe event metadata and invalid timestamps must not become invented speech times.
4. Unsupported enrichment languages must retain ASR text/times; Japanese rules must not run.
5. Native subtitle text must not alter baseline timestamps or create speech occurrences.

## Tasks

### 1. Reusable reference workflow and production fixes

Files: `learnsubs/credentials.py`, `learnsubs/quality/{schema,corpus,requests,review,evaluate,parsing,ablation,audio,provider,__main__}.py`, associated unit tests; `learnsubs/{serve,text,transcribe,gloss,jev}.py`, `learnsubs/langs/ja.py`.

- [x] Port existing regression tests and verify the SDH/credential failures on main.
- [x] Port safe credentials, SDH normalization and exact repeat handling, preserving main's v3/language interfaces.
- [x] Retain immutable reference, annotation review/freeze, evaluation, audio/provider methods and CLI; omit one-off pilots and HTML reports.
- [x] Verify focused tests and commit.

### 2. Provider-neutral experimental timing

Files: `learnsubs/quality/{context,timing_cli}.py`, `learnsubs/quality/langs/{__init__,ja}.py`, reusable prompt and focused tests.

Interfaces: `prepare_inputs(sample, transcript, native=...)`; `validate_answer(data, answer)`; `choose_timings(..., max_shift, min_score)`; explicit CLI request preparation and timing application.

- [x] Add tests for both MAI/Scribe identity preservation, ASR default without aligner/model loading, unsupported-language fallback, invalid timestamps, native-only text, and bounded proposals.
- [x] Extract generic occurrence/timing policy from MAI experiment; move kana, reading agreement and pronunciation targets into Japanese adapter.
- [x] Expose reusable file-based CLI with immutable provenance; bounded mode is opt-in and validates explicit thresholds, using audio matching transcript provenance.
- [x] Verify tests and commit.

### 3. Production pagination

Files: `web/src/lib/render/{pagination,plan,build}.ts`, `Player.svelte`, renderer unit/browser tests.

Interfaces: `displayPlan(units, theme): Block[]` shared by player and export; `paginate` retains original arrays/matrices and returns display-only blocks.

- [x] Port existing pagination tests; add v3 export, page-navigation, reading-aid and RTL cases.
- [x] Promote pagination into shared rendering with existing soft defaults (7 seconds, 180 reference pixels, 6 lines, natural boundaries).
- [x] Ensure current source cue boundaries are available without restoring v2 assumptions; keep unsplittable groups intact.
- [x] Verify focused unit tests, type checks and browser behavior; commit.

### 4. Verification and delivery

- [x] Document reusable CLI and production pagination; remove old ad-hoc references from integrated docs.
- [x] Update CI to cover production and development contracts with declared uv dependencies.
- [x] Run Python and web suites, type/build checks, relevant browser tests.
- [x] Independent review, fix material findings and verify.
- [ ] Fast-forward main, push and inspect CI (latest main verified unchanged at `1160ac8`).

## Execution notes

The main checkout is clean on a dedicated integration branch; the historical branch and ignored private artifacts remain available. This avoids moving the existing local `.env` and private media/report paths. All product edits stay on the integration branch until verification.

Implementation verified before integration: 148 Python tests using the same lightweight
uv dependency set as CI; web unit, type/build and browser checks recorded in the
merge report. Production has no imports of `learnsubs.quality`.

Independent review found and verified fixes for three cases: translation cue breaks
when their first word is on another page; word-only Scribe expression grouping;
and native sample provenance in experimental timing requests/results. The reviewer
rechecked all fixes with focused tests and reported no remaining findings.

Selected changes are delivered in one reviewed integration commit, preserving
checkpoint `27591af` and excluding the ad-hoc pages/runners/results.
