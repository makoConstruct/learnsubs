# Learnsub Debugger Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the job's own pipeline code on a local film, keep every stage's output as a machine-readable bundle,
and draw it in a local admin-only page as timelines and word matchings; optionally pay with prod's provider key
through a relay.

**Architecture:** Stages call a no-op-by-default tracer (`learnsubs/trace.py`). A runner (`learnsubs/debug/`) calls
`job.make_source` and `job.add_translations` in kept directories with a file-writing reporter, then builds a bundle
(`manifest.json` + one JSON per stage, all in two generic shapes: tracks and matchings). A loopback server serves
bundles to a Svelte route that exists only in `vite --mode admin`. The site's own track-choice and pagination code
is run from Python through small node scripts. The relay is three routes on the Modal endpoint and one Convex
table.

**Tech Stack:** Python 3.12 (stdlib `http.server`, httpx, pysubs2, pytest), ffmpeg/ffprobe, node + tsx, SvelteKit 3 /
Svelte 5, Convex, Modal, FastAPI.

**Spec:** `docs/superpowers/specs/2026-11-15-learnsub-debugger-design.md`. Read it first; this plan argues from it.

## Global Constraints

- The runner calls the pipeline's functions. It never reimplements a stage. Seams added to stages are a parameter or
  a `trace.note` call, nothing else.
- `learnsubs/job.py`, `learnsubs/serve.py` and `learnsubs/trace.py` import only the standard library and light local
  modules at module level (`modal deploy` loads them without the pipeline's packages).
- The page exists only when `import.meta.env.MODE === 'admin'`, as `web/src/routes/console/+page.ts` does it. No
  public Convex function does debugger work.
- The page is English only: no `t()` calls, no catalogue messages, nothing added under `web/src/lib/i18n/messages`.
- Runs live in `/Users/jmz/git/learnsubs/work/debug/<run>/` (absolute, also from a worktree). Tests use `tmp_path`.
- Times in the bundle are integer ms on the audio's timeline.
- No test makes a paid or network call. Provider calls are stubbed.
- Never push, never run `./deploy`. Commit to the current branch only, messages in the repository's style (one
  descriptive sentence of what now holds), no attribution lines.
- Checks: `uv run pytest tests/<file> -q` for Python; in `web/`, `npm run check` and `npx vitest run <file>`. A
  worktree lacks `web/.env.local`: take `PUBLIC_CONVEX_URL` from `/Users/jmz/git/learnsubs/web/.env.local` when
  vitest or the dev server needs it. A layout change is tested by a screenshot.
- Anything that will take more than two minutes or spend more than $1: stop and report instead.

## Review Focus

1. **A second run in a used run folder** must not show an earlier run's results: every run gets a fresh job
   directory, and only `paid/` carries over. (Task 5 test: edit a stub's answer cache key, run twice, second
   bundle differs.)
2. **A film with no subtitle tracks, or untagged audio**: selection returns nulls with reasons, the run transcribes,
   nothing raises. (Tasks 1 and 4.)
3. **A stage that fails or a translation that is skipped**: the manifest marks it with its error and code, later
   stages are `skipped`, and the bundle still validates. (Task 6.)
4. **A clip range** (`--from/--to`): subtitles are cut and shifted with the audio so times start at 0. (Task 4.)
5. **A relay token that is expired, over its cap, or for another path** is refused before the provider is called.
   (Tasks 14 and 15.)

## Bundle (the contract tasks 6 to 12 share)

`work/debug/<run>/`: `inputs/` (audio.opus, audio.wav, src.subs?, tr.subs?, tracks.json), `paid/` (caches),
`job.<n>/<variant>/` (a job directory), `bundle.<n>/`, and `bundle` -> the newest.

`bundle/manifest.json`:

```json
{"schema": 1, "run": "name", "n": 3, "created": "ISO", "state": "running|done|failed",
 "film": {"path": "...", "duration_ms": 0, "clip": [0, 0]},
 "git": {"commit": "sha", "dirty": true},
 "options": {"lang": "ja", "target": "en", "trLanguage": "en", "source": "both", "hybrid": null, "relay": false},
 "engines": {},
 "audio": "audio.opus",
 "variants": ["subtitles", "transcript"],
 "stages": [{"id": "select", "variant": null, "translation": null, "state": "pending|active|done|failed|skipped",
             "started": 0, "ended": 0, "usd": 0.0, "done": 0, "total": 0, "error": null, "code": null,
             "log": [{"at": 0, "text": "", "kind": ""}],
             "checks": [{"name": "coverage", "value": 0.62, "op": ">=", "threshold": 0.5, "pass": true}],
             "file": "stages/select.json"}],
 "relations": {"transcript": [{"by": "tr_subs", "role": "cuts", "detail": "", "items": ["track/item"]}]}}
```

Stage ids, in order: `select`, `inputs` (variant null); per variant `read`, `sync`, `transcribe`, `align`, `source`;
per variant and translation (`subtitles`, `gloss`) `text`, `pair`, `influence`, `layer`, `pages`; then `compare`,
`hybrid` (variant null). A stage's file is `stages/<id>[.<variant>[.<translation>]].json`:

```json
{"stage": "pair", "variant": "transcript", "translation": "gloss",
 "tracks": [{"id": "transcript.gloss.units", "name": "units", "kind": "interval|point|level",
             "step_ms": 20, "values": [0.1],
             "items": [{"id": "17", "t0": 0, "t1": 0, "text": "", "attrs": {}, "from": ["transcript.src.lines/4"]}]}],
 "matchings": [{"id": "transcript.gloss.unit.17", "kind": "unit|compare", "t0": 0, "t1": 0,
                "rows": [{"ref": "transcript.src.words/203", "text": "僕"}],
                "cols": [{"ref": "transcript.gloss.words/88", "text": "I"}],
                "matrices": {"allowed": [[1]], "raw": [[0.9]], "sharp": [[1.0]]}, "attrs": {}}],
 "data": {}}
```

A track id is `<variant>.<side>.<what>`; an item reference is `<track id>/<item id>`. `kind: "level"` uses
`step_ms` + `values` and no items (audio activity). Boundary tracks are `kind: "point"` with `attrs.reason`.
`matrices` are `[col][row]`: `[translation word][source word]`, as the pipeline's influence is.
`relations` roles: `signs`, `songs`, `speech`, `cuts`, `layer-moved`, `layer-kept`, `skipped`, `gloss-lines`.

---

## Part 0: track choice in one place

### Task 1: `chooseTracks`

**Files:**
- Modify: `web/src/lib/render/track-choice.ts`, `web/src/routes/get/+page.svelte:245-290`
- Test: `web/src/lib/render/track-choice.spec.ts`

**Interfaces:**
- Produces:

```ts
export type AudioChoice = { number: number; language: string; name?: string };
export type Considered = { number: number; score: number | null; note: string };  // note: English, debugger-only
export type Decision<T> = { value: T; rule: string; considered: Considered[] };
export type TrackDecisions<L extends string> = {
	lang: Decision<L | null>; audioTrack: Decision<number | null>;
	trSubs: Decision<number | null>; srcSubs: Decision<number | null>; dub: boolean;
};
export function chooseTracks<L extends string>(input: {
	audio: readonly AudioChoice[]; text: readonly TrackChoice[];
	spoken: readonly L[]; native: string; learning: string | null;
	preferred?: readonly L[];        // a series' languages
	originals?: readonly string[];   // the work's original languages
	lang?: L | null;                 // given: the viewer's choice, and `lang.rule` is "given"
}): TrackDecisions<L>;
export function chooseSubtitles<L extends string>(input: /* same, with lang required */): Pick<TrackDecisions<L>, 'trSubs' | 'srcSubs' | 'dub'>;
```

`rule` values: `series`, `learning`, `first-foreign`, `native`, `untagged-learning`, `none`, `given` (lang);
`in-language`, `first`, `none` (audio); `fullest`, `native-spoken`, `none` (trSubs); `only-plain`, `simplified`,
`dub`, `ambiguous`, `none` (srcSubs). The existing scoring functions stay exported and unchanged; `chooseTracks`
calls them, and gets scores by exposing the score closures of `defaultSubtitles` (a small internal refactor: the
scoring function is lifted out so both use it).

- [ ] **Step 1: Failing tests** in `track-choice.spec.ts`, describing the Get page's present behaviour:
  - dual audio `ja`,`en`, native `en`, learning `ja` → `lang.value 'ja'`, rule `learning`; `audioTrack` the `ja` one.
  - audio untagged, learning `ja` → rule `untagged-learning`; learning null → `lang.value null`, rule `none`, and
    `audioTrack.value` is the first track, rule `first`.
  - no audio and no text tracks → every value null, nothing throws.
  - `lang === native` → `trSubs.value null`, rule `native-spoken`.
  - `originals: ['ja']`, lang `en` → `dub true`, `srcSubs.value null`, rule `dub`.
  - two plain `ja` text tracks → `srcSubs.value null`, rule `ambiguous`, both in `considered`.
  - `zh` Hans + Hant → the Hans one, rule `simplified`.
  - `Signs & Songs` beside a full track → full chosen; the signs track's `considered` entry has a negative score.
- [ ] **Step 2:** `cd web && npx vitest run src/lib/render/track-choice.spec.ts` → the new tests fail.
- [ ] **Step 3:** Implement. Then in `+page.svelte` replace the bodies of `spokenDefault`, `pickDefaults`,
  `pickSubtitles`, `pickSpokenSubtitles` with calls to `chooseTracks` / `chooseSubtitles`; `followTrack`,
  `followLanguage` and the `$effect` on `dub` keep their triggers. No markup or message changes.
- [ ] **Step 4:** `npx vitest run src/lib/render/track-choice.spec.ts` passes; `npm run check` passes; then
  `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e -g "track|subtitles|language"` against a
  running dev server passes as before (list the matching specs first; skip any marked slow).
- [ ] **Step 5:** Update `docs/source-selection.md` sections 1 to 3 to name `chooseTracks`. Commit.

## Part A: runner and bundle

### Task 2: the tracer and its calls

**Files:**
- Create: `learnsubs/trace.py`, `tests/test_trace.py`
- Modify: `learnsubs/ingest.py`, `learnsubs/sync.py`, `learnsubs/transcribe.py`, `learnsubs/align.py`,
  `learnsubs/source_timing.py`, `learnsubs/pair.py`, `learnsubs/influence.py`, `learnsubs/job.py`

**Interfaces:**
- Produces, in `learnsubs/trace.py` (stdlib only):

```python
def note(kind: str, **data) -> None      # does nothing unless recording; appends {"kind", "at", **data} as a JSON line
def keep(path: Path, label: str) -> None # does nothing unless recording; copies the file to <dir>/kept/<label><suffix>
def recording(directory: Path)           # context manager; writes <directory>/trace.jsonl; nests by replacing, restores on exit
```

- Kinds and their fields (ms unless said; every later task reads these names):

| kind | from | fields |
|---|---|---|
| `ingest.read` | `ingest.as_srt` | `side` ("src"/"tr", from the output file's stem), `lines`, `sign_styles`, `song_styles`, `ruby_styles`, `joined` (count), `songs` [[t0,t1]], `dropped` [{t0,t1,text,why}] |
| `sync.map` | `sync.sync_srt` | `side`, `reference` ("audio"/"source"), `moved` (bool), `segments` [{t0,t1,lag_s,rate,z}], `z0` |
| `transcribe.sound` | `transcribe.transcribe_section` | `sound` [[t0,t1]], `chunks` [[t0,t1]], `subtitle_support` [[t0,t1]], `songs` |
| `transcribe.dropped` | `filter_silence`, `transcript_srt` | `t0`,`t1`,`text`,`why` ("silence"/"hallucination"/"unsupported") |
| `transcribe.boundary` | `transcribe.sentence_cues` | `t`, `why` ("translation"/"punctuation"/"gap"/"hard"/"segment") |
| `align.offsets` | `align.align_section` | `stats`, `offsets_s` (per line) |
| `check` | `job.py`'s checks | `name`, `value`, `op`, `threshold`, `pass` (for `coverage`, `chars`, `minutes`, `alignment.fit`, `alignment.confidence`, `questions`) |
| `pair.placement` | `pair.choose_placement` caller | `moved` (bool chosen), `z_moved`, `z_kept` |
| `pair.units` | `pair.pair_section` | `units` [{id, src_cues, tr_cues}] (the components) |
| `influence.merge` | `influence.merge_crossed` | `into` (unit id), `from` [ids], `why` ("crossed") ; and `stopped` records {a, b, why: "gap"/"length"} |
| `influence.raw` | `influence.score_units` | `unit` id, `scores` [[..]] as returned before any sharpening |
| `stage` | `job.py` at each `stage[0] = ...` and `rep.stage(...)` | `id`, `state` |

- [ ] **Step 1: Failing tests** `tests/test_trace.py`: `note` outside `recording` writes nothing and returns None;
  inside, one JSON line per call with `kind` and `at`; `keep` copies; nested `recording` restores the outer one.
  Then one test per stage hook that can run offline on existing fixtures (`tests/fixtures`, as `test_pipeline.py`
  and `test_placement.py` build theirs): `sentence_cues` with a translation cut records a `transcribe.boundary`
  with `why == "translation"` and, for a segment longer than `MAX_CUE_S` with no punctuation, `why == "hard"`;
  `pair_section` records `pair.units` and, with `choose=True`, `pair.placement`; `job.check_coverage` records a
  `check` with `threshold == 0.5`.
- [ ] **Step 2:** `uv run pytest tests/test_trace.py -q` fails.
- [ ] **Step 3:** Implement `trace.py` and add the calls. No stage's return value or output file changes.
  `trace.keep(root / "tr.srt", "tr.before-sync")` goes before `sync_translation` in `job.add_translations`, and
  `trace.keep(d / "src.srt", "src.before-sync")` before `coarse_sync` in `make_source`.
- [ ] **Step 4:** `uv run pytest tests -q -x` (the whole offline suite, `./deploy --test` runs the same) passes.
- [ ] **Step 5:** Commit.

### Task 3: seams in the job: aligner, transcription cache, cache location

**Files:**
- Modify: `learnsubs/job.py`, `learnsubs/transcribe.py`, `learnsubs/credentials.py`
- Test: `tests/test_pipeline.py` (or a new `tests/test_job_seams.py`)

**Interfaces:**
- Produces:
  - `job.make_source(job, rep, d, lang, *, aligner=None)`: `aligner` given is used instead of
    `make_aligner(lang, remote=True)`.
  - `job.job_caches(d: Path, paid: Path | None = None)`: the caches go under `paid` when given, else `d / "cache"`.
    It now also sets `transcribe.CACHE`.
  - `transcribe.CACHE: Path | None = None`. When set, `transcribe_clip` answers from
    `CACHE / <sha256(model, language, prompt or "", clip bytes)>.json` and writes there after a paid call; the
    cached answer's `usage.cost` is reported as 0 to `spend`. When None, as today.
  - `job.fetch(url, path, limit=None)` also accepts `file://` URLs (copied with the same limit check).
  - `credentials.endpoint(path: str) -> str` and `credentials.bearer() -> str`: `https://openrouter.ai/api/v1/<path>`
    and `api_key()`, unless `LEARNSUBS_RELAY_URL` and `LEARNSUBS_RELAY_TOKEN` are both set, then
    `<LEARNSUBS_RELAY_URL>/relay/<path>` and the token. `gloss.py`, `readings.py`, `jev.py`, `transcribe.py`,
    `llm_influence.py` use them in place of their `URL` constants and `api_key()`.

- [ ] **Step 1: Failing tests:** a stubbed `httpx` post counts calls: with `transcribe.CACHE` set, the same clip
  twice posts once and the second `spend` is 0; a different `prompt` posts again. `fetch("file://…")` copies and
  raises `ValueError` past `limit`. `endpoint("systemone")` is the openrouter URL with no env, the relay URL with
  both variables, and `bearer()` follows (extend `tests/test_credentials.py`). `job_caches(d, paid)` points
  `gloss.CACHE`, `jev.CACHE`, `readings.CACHE`, `transcribe.CACHE` under `paid` and restores them.
- [ ] **Step 2:** run them, fail. **Step 3:** implement. **Step 4:** `uv run pytest tests -q -x` passes.
- [ ] **Step 5:** Commit.

### Task 4: probing, choosing and extracting inputs

**Files:**
- Create: `learnsubs/debug/__init__.py`, `learnsubs/debug/inputs.py`, `web/scripts/choose-tracks.ts`,
  `tests/test_debug_inputs.py`
- Modify: `web/tsconfig.scripts.json` if the script isn't covered

**Interfaces:**
- Consumes: `chooseTracks` (Task 1).
- Produces, in `learnsubs/debug/inputs.py`:

```python
def probe(film: Path) -> dict
# {"duration_ms", "audio": [{"number", "language", "name", "isDefault", "original", "commentary", "description", "codec"}],
#  "text": [{"number", "language", "name", "isDefault", "isForced", "commentary", "description", "codec", "supported"}]}
# number: the 0-based index among streams of its type (ffmpeg's 0:a:N / 0:s:N). supported: a text codec (subrip, ass, ssa, webvtt, mov_text).
def choose(tracks: dict, *, native: str, learning: str | None, lang: str | None = None) -> dict
# runs `node --import tsx scripts/choose-tracks.ts` in web/ with JSON on stdin; returns TrackDecisions as JSON
def extract(film: Path, out: Path, *, audio_track: int, src_subs: int | Path | None, tr_subs: int | Path | None,
            clip: tuple[float, float] | None) -> dict
# writes out/audio.opus (24 kbps mono Opus), out/audio.wav (16 kHz mono, for the page's level track and the job),
# out/src.subs, out/tr.subs (track copied in its own format, or the file); with clip, audio is cut and subtitles are
# cut and shifted so the clip starts at 0 (pysubs2). Returns {"audio", "src_subs", "tr_subs", "duration_ms"} paths.
```

`web/scripts/choose-tracks.ts` reads `{audio, text, native, learning, lang}` on stdin, uses the site's `SPOKEN`
list (`web/src/lib/languages.ts`), prints `TrackDecisions`.

- [ ] **Step 1: Failing tests:** build a 6 s film in `tmp_path` with ffmpeg (`lavfi` sine, two audio streams tagged
  `jpn` and `eng`, two SRT streams tagged `jpn` and `eng`, one titled "Signs"); `probe` returns them with numbers
  0..n and languages; `choose(..., native="en", learning="ja")` picks `ja`, the `jpn` audio and both subtitle
  defaults; `extract` with `clip=(2, 5)` gives 3 s of audio and subtitles whose first cue starts at
  `original - 2000` ms, with cues outside the clip gone. A film with one untagged audio stream and no subtitles:
  `choose` returns null subtitle values and `extract` writes no `.subs`. (Skip with a reason if ffmpeg or node is
  missing.)
- [ ] **Step 2 to 4:** fail, implement, pass (`uv run pytest tests/test_debug_inputs.py -q`).
- [ ] **Step 5:** Commit.

### Task 5: the runner

**Files:**
- Create: `learnsubs/debug/run.py`, `tests/test_debug_run.py`, `tests/debug_stubs.py`

**Interfaces:**
- Consumes: `trace.recording`, `job.make_source(..., aligner=)`, `job.add_translations`, `job.job_caches(d, paid)`,
  `inputs.extract`.
- Produces:

```python
class FileReporter:  # stands in for report.Reporter; same methods job.py calls: send, flush, stage, log, spend, upload_urls, published
    def __init__(self, directory: Path): ...   # appends every event to directory/events.jsonl with "at" (ms since start)
    # upload_urls(roles) -> {role: {"key": role, "url": "file://<directory>/layers/<role>.lse"}}; published() -> {"source": None, "translations": []}
    # .http = None-safe close; job.upload_layers PUTs with httpx: add `put(url, body)` support for file:// in job.upload_layers
def run(run_dir: Path, options: dict, *, aligner=None, hybrid=None) -> Path
# options: {"lang", "target", "trLanguage", "source": "subtitles"|"transcript"|"both"}; inputs already in run_dir/inputs.
# Makes job.<n>/<variant>/ for each variant (n = 1 + the highest existing), runs make_source then add_translations in it
# inside trace.recording(variant dir) and job_caches(variant dir, run_dir/"paid"), copies paid/emissions_*.pt in before
# and out after (touching them newer than the audio), writes each layer unsealed as layers/<role>.json too, and never
# raises for a job failure: the failure is the last event. Returns job.<n>.
KEY = "00" * 32   # the fixed sealing key
```

`tests/debug_stubs.py`: `stub_providers(monkeypatch)`, which replaces `transcribe.transcribe_clip`,
`gloss.post`, the Jev client's request method and `readings`' client with deterministic fakes (a transcript of two
segments with word times; a gloss that returns "word1 word2" per line; scores of 1.0 on the diagonal), and
`FakeAligner` with `plan_columns`, `emissions`, `estimate_offsets`, `align_cue`, `set_columns`, `gpu_seconds`,
`usd_per_s`, `spec.key` giving evenly spaced words. Reused by Tasks 6, 8, 12.

- [ ] **Step 1: Failing tests:** on a 20 s `tmp_path` film with stubbed providers: `source="transcript"` leaves
  `job.1/transcript/` with `events.jsonl` ending in `done`, `trace.jsonl`, `layers/source.json`,
  `layers/gloss.json`; `source="both"` with supplied subtitles makes both variant directories; a second `run` makes
  `job.2` and leaves `job.1` untouched, and a stub that counts provider calls counts none the second time (answers
  came from `paid/`); a stub that raises in the gloss leaves a `failed` event and `run` returns normally.
- [ ] **Step 2 to 4:** fail, implement, pass.
- [ ] **Step 5:** Commit.

### Task 6: the bundle

**Files:**
- Create: `learnsubs/debug/bundle.py`, `learnsubs/debug/schema.json`, `tests/test_debug_bundle.py`

**Interfaces:**
- Consumes: a `job.<n>` directory as Task 5 leaves it; trace kinds (Task 2); the Bundle section above.
- Produces:

```python
SCHEMA = 1
def build(run_dir: Path, n: int, *, state: str) -> Path   # writes bundle.<n>/ atomically (manifest last), repoints `bundle`; safe to call while a job runs
def validate(bundle: Path) -> list[str]                    # problems against schema.json and reference integrity; [] when sound
```

Tracks to produce (ids; `V` is the variant, `T` the translation):
`audio.level` (20 ms RMS of inputs/audio.wav), `V.src.raw` (kept `src.before-sync`), `V.src.lines` (source layer
lines at own time + shift, `from` the raw line), `V.src.words` (attrs: `score`, `read`), `V.sound`, `V.chunks`,
`V.songs`, `V.dropped`, `V.boundaries.lines` (points with `reason`), `V.T.raw` (kept `tr.before-sync`), `V.T.lines`
(the layer's cues, `from` raw), `V.T.words`, `V.T.units` (from `units.json`, `from` their lines),
`V.T.merged` (from `units_merged.json`, `from` units, attrs `why`), `V.T.boundaries.units`,
`V.T.boundaries.merged`. Matchings: one per merged unit, matrices `allowed` (`pair.allowed_mask`), `raw`
(`influence.raw` trace). Stage states come from `events.jsonl` (`stage`, `failed`, `skipped`, `done`), `usd` from
`spend` events by kind, `log` from `log` events, `checks` from `check` traces. `relations` from the traces and
layers, as the spec's "supplied translation and the gloss" paragraph lists them.

- [ ] **Step 1: Failing tests** (stubbed run from Task 5, `source="both"` with supplied subtitles):
  `validate(bundle) == []`; the manifest lists both variants and every stage id of the Bundle section in order;
  every `from` and every matching `ref` resolves to an item that exists; `transcript.boundaries.lines` has a point
  with `reason == "translation"`; `relations["transcript"]` has roles `cuts` and `gloss-lines`;
  `relations["subtitles"]` has `layer-moved` or `layer-kept` with both z scores in `detail`; for the failing-gloss
  run the gloss's `text` stage is `failed` with its error, its later stages are `skipped`, and `validate` is still
  `[]`; `build` called mid-run (events truncated) gives `state == "running"` with pending stages.
- [ ] **Step 2 to 4:** fail, implement, pass.
- [ ] **Step 5:** Commit.

### Task 7: pages from the site's own pagination

**Files:**
- Create: `web/scripts/debug-pages.ts`, `learnsubs/debug/pages.py`, `tests/test_debug_pages.py`
- Modify: `learnsubs/debug/bundle.py` (call it; add `sharp` to matchings)

**Interfaces:**
- Consumes: `paginate`, `DEFAULT_LIMITS` (`web/src/lib/render/pagination.ts`), `planUnit` (`plan.ts`), the layer
  reader (`web/src/lib/learnsub/layers.ts`) and the default theme (`web/src/lib/render/learnsub.ts`).
- Produces: `pages.paginate(source_layer: dict, translation_layer: dict, limits: dict | None = None) -> dict`
  returning `{"limits", "pages": [{"unit", "part", "t0", "t1", "source_words": [..], "translation_words": [..],
  "ending", "warnings", "lines", "height"}], "sharp": {unit: [[..]]}}`, by running
  `node --import tsx scripts/debug-pages.ts` in `web/` with the two layers and limits on stdin. The bundle gains a
  `pages` stage per translation: track `V.T.pages` (intervals, `from` the merged unit, attrs `ending`, `warnings`,
  `lines`, `height`), track `V.T.boundaries.pages`, and `sharp` in each unit's matrices.

- [ ] **Step 1: Failing test:** the stubbed bundle has a `pages` stage whose pages cover every merged unit; a unit
  made 20 s long in the stub yields more than one page with `DEFAULT_LIMITS.maxSeconds == 7`; passing
  `{"maxSeconds": 30}` yields one. A vitest spec isn't needed: the script only adapts.
- [ ] **Step 2 to 4:** fail, implement, pass. If `paginate` can't run under node, stop and report (the spec's
  fallback is the page computing pages; that would move this task into Task 11).
- [ ] **Step 5:** Commit.

### Task 8: command line and server

**Files:**
- Create: `learnsubs/debug/__main__.py`, `learnsubs/debug/server.py`, `tests/test_debug_server.py`
- Modify: `README.md` (a "Debugger" section: the commands below)

**Interfaces:**
- Consumes: Tasks 4 to 7.
- Produces:
  - `python -m learnsubs.debug FILM [--lang=] [--native=en] [--learning=] [--audio-track=N] [--src-subs=N|FILE|none]
    [--tr-subs=N|FILE|none] [--tr-language=] [--target=] [--source=subtitles|transcript|both] [--from=S --to=S]
    [--run=NAME] [--confirm] [--local-align] [--hybrid=module:function] [--relay]`. Without `--run`, the name is the
    film's stem, slugged. `--confirm` prints the `select` stage as JSON and exits 0 without extracting. The `select`
    stage file holds `{"tracks", "decisions", "overrides", "chosen"}`.
  - `python -m learnsubs.debug serve [--port=3298]`, on 127.0.0.1 only:
    `GET /runs` → `[{"run", "n", "state", "created"}]`; `GET /runs/<run>/bundle[.<n>]/<path>`;
    `GET /runs/<run>/audio` (Range supported); `POST /probe {"film"}` → `{"tracks", "decisions"}`;
    `POST /runs {"film", "run"?, options…}` → 202 `{"run", "n"}`, or 409 while a run is going;
    `POST /runs/<run>/pages {"variant", "translation", "limits"}` → `pages.paginate`'s result.
    CORS `*` as `local_runner.py`; paths resolved inside the runs root only, as `local_runner.object_path` does.
  - During a run the bundle is rebuilt whenever `events.jsonl` grows, at most once a second.

- [ ] **Step 1: Failing tests:** server on an ephemeral port over a `tmp_path` runs root with one stubbed bundle:
  `/runs` lists it; a bundle file is served; `../` escapes are 404; a `Range: bytes=0-99` audio request answers 206
  with 100 bytes; `POST /runs` while one is going answers 409. CLI: `--confirm` on the Task 4 film prints decisions
  and writes nothing.
- [ ] **Step 2 to 4:** fail, implement, pass. Then one real run by hand on a short clip of a file from
  `/Volumes/aux/test_media` (see its `catalog.md`), `--source=transcript --from=60 --to=120`, with the local key:
  expected spend a few cents. Report the bundle's `validate` result and its spend.
- [ ] **Step 5:** Commit.

## Part B: the page

### Task 9: route, runs, stage rail, new-run form

**Files:**
- Create: `web/src/routes/debug/+page.ts`, `web/src/routes/debug/+page.svelte`, `web/src/lib/debug/Debug.svelte`,
  `web/src/lib/debug/bundle.ts`, `web/src/lib/debug/StageRail.svelte`, `web/src/lib/debug/NewRun.svelte`,
  `web/src/lib/debug/bundle.spec.ts`
- Modify: `web/package.json` (script `debug`)

**Interfaces:**
- Produces, in `bundle.ts`: types `Manifest`, `Stage`, `StageFile`, `Track`, `Item`, `Matching` mirroring the
  Bundle section; `const SERVER = 'http://127.0.0.1:3298'`; `loadManifest(run, n?)`, `loadStage(run, n, file)`,
  `resolve(stages: StageFile[], ref: string): Item | undefined`, `watch(run, onManifest)` (polls every second while
  `state === 'running'`).
- `npm run debug`: starts `uv run --env-file ../.env python -m learnsubs.debug serve` and
  `vite dev --mode admin --host 127.0.0.1 --strictPort --open /debug`, stopping both together.
- `+page.ts` as the console's: the component is imported only when `MODE === 'admin'`, else 404.

Layout as the spec's sketch: a header (run picker, language pair, commit, spend, "run again"), a left rail, a main
area that Tasks 10 and 11 fill. The rail lists stages grouped by variant with state, duration and spend; selecting
one shows its log and its checks as `value op threshold`. `NewRun` takes a film path, calls `/probe`, lists audio,
spoken-language subtitle and translation subtitle tracks with the default marked and each track's `considered`
score and note, lets each be changed (including "none" and "a file…" by path), source mode, clip range, then posts
`/runs`.

- [ ] **Step 1: Failing test** `bundle.spec.ts`: `resolve` finds `transcript.src.words/3` across stage files and
  returns undefined for a missing one.
- [ ] **Step 2 to 4:** fail, implement, pass; `npm run check`; open the page on the stubbed bundle (generate one
  into `work/debug/fixture/` with a small script kept in `tests/debug_stubs.py`) and take a screenshot of the rail
  with a failed stage selected and of the new-run form on a real film from `/Volumes/aux/test_media`. Verify
  `npm run build` output has no `debug` chunk (`grep -r "learnsubs.debug\|/runs/" .svelte-kit/output` is empty).
- [ ] **Step 5:** Commit.

### Task 10: timeline

**Files:**
- Create: `web/src/lib/debug/Timeline.svelte`, `web/src/lib/debug/view.ts`, `web/src/lib/debug/view.spec.ts`,
  `web/src/lib/debug/Inspector.svelte`

**Interfaces:**
- Consumes: `bundle.ts` types.
- Produces, in `view.ts`: `type View = { t0: number; t1: number; width: number }`; `x(view, ms): number`;
  `zoom(view, factor, atMs): View` (clamped to 1 s .. the film); `visible<T extends {t0: number; t1: number}>(items: T[], view): T[]`
  (binary search; items are sorted by `t0`); `lanes(stages: StageFile[]): Track[]` in stage order grouped by variant.
  `Timeline` props: `stages`, `view` (bindable), `selected` (bindable item ref), `boundaries: boolean`,
  `cursor` (bindable ms).

One canvas per lane (a film has tens of thousands of words; SVG per item is too slow), redrawn on view change.
Intervals are boxes with their text when it fits; `level` tracks are bars; `point` tracks are ticks coloured by
`attrs.reason`; an item's `from` links are lines to the lane above that holds the target. Words are shaded by
`attrs.score`. Wheel zooms at the pointer, drag pans, click selects and the `Inspector` shows the item's JSON and
its reference. Space plays `GET /runs/<run>/audio` from the cursor; the playhead follows `currentTime`.

- [ ] **Step 1: Failing tests** `view.spec.ts`: `zoom` keeps `atMs` under the same x and clamps; `visible` returns
  exactly the overlapping items of a 10,000-item track; `lanes` puts `V.src.raw` above `V.src.lines`.
- [ ] **Step 2 to 4:** fail, implement, pass; `npm run check`; screenshots at whole-run zoom and at 5 s zoom on the
  real bundle from Task 8, at 1280 px wide, with link lines visible between a raw and a synced lane.
- [ ] **Step 5:** Commit.

### Task 11: matching, boundaries, pages, two translations

**Files:**
- Create: `web/src/lib/debug/Matching.svelte`, `web/src/lib/debug/Pages.svelte`
- Modify: `web/src/lib/debug/Debug.svelte`, `Timeline.svelte`

**Interfaces:**
- Consumes: `Matching` type; `POST /runs/<run>/pages`; `paginate`, `DEFAULT_LIMITS`, `planUnit` imported directly
  from `#lib/render/pagination.ts` and `plan.ts` for the page preview.

`Matching`: for the selected unit (clicking a unit or one of its words on the timeline selects it), rows above,
columns below, one line per pair with stroke width and opacity from the chosen matrix (`allowed`, `raw`, `sharp`),
and the same matrix as a heatmap beside it; hovering a word dims the others' lines; a merged unit lists the units
it was merged from. With two translations of the variant, a toggle puts the second one's words in a row below the
source and draws its lines too. `Pages`: the limits as four inputs (seconds, height, lines, boundary); changing
them posts to `/pages` and draws the new pages as brackets under the bundle's, differences highlighted; clicking a
page shows its lines as `planUnit` lays them out. The boundaries toggle (header) turns the `boundaries.*` lanes'
ticks into full-height lines with a legend of reasons. Lines join a `transcribe.boundary` of reason `translation`
to the translation line it came from.

- [ ] **Step 1 to 4:** `npm run check`; screenshots: a unit's matching in each of the three matrices; the pages
  panel before and after changing `maxSeconds` from 7 to 4 on a long unit; boundaries on at 10 s zoom.
- [ ] **Step 5:** Commit.

## Part D: source bench

### Task 12: compare, hybrid, and their view

**Files:**
- Create: `learnsubs/debug/compare.py`, `learnsubs/debug/hybrids.py`, `tests/test_debug_compare.py`
- Modify: `learnsubs/debug/run.py`, `learnsubs/debug/bundle.py`, `web/src/lib/debug/Matching.svelte`,
  `Timeline.svelte`

**Interfaces:**
- Produces:

```python
def compare(subtitles: dict, transcript: dict, lang) -> dict
# both: src_aligned.json values. Returns {"pairs": [{"sub": i|None, "heard": j|None, "kind": "equal"|"different"|"only-written"|"only-heard"}],
# "lines": [{"line", "heard_frac"}], "summary": {...}}: words flattened in order, sequence-aligned on lang.compare_key of each word.
def trivial(subtitles: dict, transcript: dict, comparison: dict, lang) -> dict
# hybrids.trivial: the subtitles' lines and words, each "equal" word taking the transcript word's start and end. Returns a src_aligned.json value.
```

`run(..., hybrid="module:function")`: after both variants' sources, calls it, writes `job.<n>/hybrid/` with
`src.srt` and `src_aligned.json`, builds its layer with `layers.source_layer`, runs `job.rebuilt` and
`add_translations`. A hybrid that fails those checks is a failed `hybrid` stage, not a crash. The bundle gains a
`compare` stage: matchings of `kind: "compare"`, one per subtitle line (rows the subtitle words, columns the
transcript words aligned to them, matrix `equal` of 0/1), and a track `compare.disagreements`. In the page, a
compare matching draws source over source, and the timeline draws its pairs as lines between the two variants'
word lanes, red where `different`.

- [ ] **Step 1: Failing tests:** `compare` on two hand-made sources where one word differs and one is missing gives
  one `different`, one `only-written`, the rest `equal`, and `heard_frac` below 1 only on that line; `trivial`
  returns the subtitle text with transcript times on equal words and its own on the rest, and passes
  `layers.source_layer`; a stubbed `both` run with `hybrid="learnsubs.debug.hybrids:trivial"` has three variants and
  a valid bundle; a hybrid returning lines that aren't the file's fails only its own stage.
- [ ] **Step 2 to 4:** fail, implement, pass; `npm run check`; screenshot of a compare matching and of the pair
  lines on the timeline (stubbed bundle).
- [ ] **Step 5:** Commit.

## Part C: the relay

### Task 13: grants and spend in Convex

**Files:**
- Create: `web/convex/debug.ts`, `web/convex/debug.spec.ts`
- Modify: `web/convex/schema.ts`, `web/convex/http.ts`, `web/convex/admin-surface.spec.ts` if it lists modules

**Interfaces:**
- Produces:
  - table `debugGrants: { capUsd: number, usd: number, expires: number }`.
  - `internal.debug.grant({ capUsd?: number, minutes?: number })` (defaults 5 and 60; maxima 50 and 240) →
    `{ token, expires, capUsd }`. Token: `base64url(JSON {g: grantId, e: expires, u: CONVEX_SITE_URL}) + "." +
    hex(HMAC-SHA256(PIPELINE_SECRET, that base64url string))`.
  - `internal.debug.spend({ grantId, kind, usd })` → `{ go: boolean, usd, capUsd }`: inserts a `spend` row with no
    job (`generated: false`), calls `settings.checkSpend(ctx, usd)`, adds to the grant; `go` is false when the grant
    is missing, expired, at or over its cap, or `lockAll` is on. `usd: 0` is a pure check.
  - `POST /pipeline/debug {grant, kind, usd}`, authorised by `PIPELINE_SECRET` as `/pipeline` is (`fromPipeline`),
    → 200 with `spend`'s result.
- [ ] **Step 1: Failing tests** (convex-test, as `economy.spec.ts`): a grant's token verifies with the secret and
  carries the site URL; `spend` adds a `spend` row and a `spendMinutes` amount; the call that reaches the cap
  returns `go: false`, as does one after `expires` and one with `lockAll` on; `/pipeline/debug` without the secret
  is 401; `debug.grant` is not in the public API (`admin-surface.spec.ts`).
- [ ] **Step 2 to 4:** fail, implement, `npx vitest run convex/debug.spec.ts convex/admin-surface.spec.ts`,
  `npm run check`.
- [ ] **Step 5:** Commit.

### Task 14: relay routes on the Modal endpoint

**Files:**
- Create: `learnsubs/relay.py`, `tests/test_relay.py`
- Modify: `learnsubs/serve.py`

**Interfaces:**
- Produces, in `learnsubs/relay.py` (stdlib at module level):

```python
PATHS = ("chat/completions", "audio/transcriptions", "systemone")
def verify(token: str, secret: str, now: float) -> dict   # {"g", "e", "u"}; raises PermissionError for a bad signature or an expired token
def cost(path: str, response_json: dict) -> float          # usage.cost or 0
def kind(path: str) -> str                                 # "gloss" | "transcribe" | "influence" for the three paths, in that order
def router(secret: str, provider_key: str, *, post, report)  # a FastAPI APIRouter; `post` and `report` injectable for tests
```

Routes: `POST /relay/{path:path}`: 401 without a valid token, 404 for a path not in `PATHS`; before forwarding,
`report(u, g, kind, 0)` must answer `go` (else 402); the request body and content type are forwarded unchanged to
`https://openrouter.ai/api/v1/<path>` with the provider key; the provider's status and body are returned unchanged;
then `report(u, g, kind, cost)`. `u` must equal the callback host the deployment was configured with when
`CONVEX_SITE_URL` is in the environment, else it is taken from the token (signed). `POST /relay/ctc/{model}`:
spawns the CTC call as `ctc/remote.py`'s client does and returns `{"call": id}`; `GET /relay/ctc/call/{id}` → 202
while running, else the result bytes; cost reported as kind `align`. `serve.web` includes the router.

Before building the CTC part and the long-call handling, read Modal's current documentation on web endpoint
timeouts and on `FunctionCall.from_id`, and note what it says at the top of `relay.py`. If Modal's limit is not
what the spec assumes, follow the documentation and say so in the commit.

- [ ] **Step 1: Failing tests** (FastAPI `TestClient`, fake `post`/`report`): a token signed with another secret
  → 401; an expired one → 401; `/relay/models` → 404; `report` answering `go: false` → 402 and `post` is never
  called; a good call forwards body and content type, returns the provider's body, and reports its `usage.cost`
  with the right kind. `verify` round-trips a token made the way Task 13's test vector is (copy one fixed vector
  into both tests).
- [ ] **Step 2 to 4:** fail, implement, `uv run pytest tests/test_relay.py tests/test_pins.py -q`.
- [ ] **Step 5:** Commit.

### Task 15: `--relay` on this machine

**Files:**
- Create: `learnsubs/debug/relay_client.py`, `web/scripts/debug-grant.ts`, `tests/test_relay_client.py`
- Modify: `learnsubs/debug/__main__.py`, `learnsubs/debug/server.py`, `learnsubs/align.py` (`make_aligner` gains a
  relayed aligner when `LEARNSUBS_RELAY_URL` is set and `remote=True`), `README.md`, `DESIGN.md` (a short "Debugger"
  section pointing at the spec, with the relay's security properties)

**Interfaces:**
- Consumes: `credentials.endpoint/bearer` (Task 3), Tasks 13 and 14.
- Produces: `web/scripts/debug-grant.ts` (run with `../env`, as `watch-job:prod` is): calls
  `internal.debug.grant` through `admin()` and prints `{token, expires, capUsd, relay}` where `relay` is the
  deployment's `PIPELINE_URL` (read with `internal.settings`-style internal query added to `debug.ts`:
  `internal.debug.relayUrl`). `relay_client.grant(cap_usd=5, minutes=60) -> dict` runs it; `--relay [--cap=USD]`
  sets `LEARNSUBS_RELAY_URL` and `LEARNSUBS_RELAY_TOKEN` for the run and records `options.relay` and the grant's cap
  in the manifest (never the token). The relayed aligner posts pieces to `/relay/ctc/<model>` and polls the call.
- [ ] **Step 1: Failing tests:** with both variables set, a stubbed transport sees the gloss request go to
  `<relay>/relay/chat/completions` with the token as bearer; the manifest of a `--relay` run has `relay: true` and
  no string equal to the token anywhere in the bundle.
- [ ] **Step 2 to 4:** fail, implement, pass; `uv run pytest tests -q -x`; `npm run check`.
- [ ] **Step 5:** Commit. Then tell the user: this part needs a push to deploy (Convex functions and the Modal
  app), no new secrets or env vars, and one real relayed run to verify afterwards.
