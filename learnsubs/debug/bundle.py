"""The bundle: a run's job directory (job.<n>, as run.py leaves it) as the machine-readable record the debugger's page
and agents read, and nothing else: bundle.<n>/manifest.json and one file per stage,
bundle.<n>/stages/<id>[.<variant>[.<translation>]].json, shaped as schema.json says. `bundle` points at the newest.

The manifest says what the run was (its film, options, commit, engines) and, for each stage in order, its state, when
it started and ended (Unix ms), what it spent, its log and its checks (the trace's `check` notes, value beside
threshold). A stage file holds tracks (items on the audio's timeline, in ms, each linked to the items it came from)
and word matchings, made by tracks.py, and what fits neither in `data`. The manifest's relations say, for each
source variant, which roles the supplied translation played and which source lines the gloss was written on.

The job's own stages (job.py's `stage` events and notes: fetch, transcribe, align, gloss, pair, influence) are wider
than the bundle's: a stage of the bundle is a phase of the job, found from its events and trace in order, and the
job's pairing and scoring of every translation at once are a stage of each translation's. build reads what is there
when it is called, so it can be called while the job runs: what isn't written yet is pending.

A run of both sources has two stages of its own after the variants': compare, the two sources' words aligned
(compare.py, from job.<n>/compare.json: a matching of kind "compare" for each subtitle line and the tracks
compare.disagreements and compare.minor, spelling and sounds), and hybrid, the making of a hybrid variant's source
(hybrids.py), whose job is a variant like the others, "hybrid", read from job.<n>/hybrid.

Standard library at module level (the pipeline's readers load when a file is read)."""
import json
import os
import re
import subprocess
import threading
from datetime import datetime, timezone
from pathlib import Path

from . import compare, pages, tracks
from .tracks import load_json

SCHEMA = 1
SCHEMA_PATH = Path(__file__).with_name("schema.json")
STATES = ("running", "done", "failed")
VARIANTS = ("subtitles", "transcript")  # run.VARIANTS: the order a run of both makes them
HYBRID = "hybrid"  # run.HYBRID: a source made from both by the user's function, after them
TRANSLATIONS = ("subtitles", "gloss")
VARIANT_STAGES = ("read", "sync", "transcribe", "align", "source")
TRANSLATION_STAGES = ("text", "pair", "influence", "layer", "pages")
# The phases of a variant's job, in the order it goes through them: its variant's stages, then each translation's text
# (subtitles first), then pairing, scoring and the layers of all its translations at once.
PHASES = VARIANT_STAGES + ("text.subtitles", "text.gloss", "pair", "influence", "layer")
SPENT_IN = {"transcribe": ("transcribe", None), "readings": ("align", None), "align": ("align", None),
            "gloss": ("text", "gloss")}  # a spend event's kind: the stage it was spent in


def read_jsonl(path: Path) -> list[dict]:
    """A JSON-lines file's records; a line not (yet) whole is left out (cut mid-character too), and a missing file has
    none."""
    try:
        data = Path(path).read_bytes()
    except OSError:
        return []
    out = []
    for line in data.splitlines():
        try:
            out.append(json.loads(line))
        except ValueError:  # UnicodeDecodeError too
            pass
    return [r for r in out if isinstance(r, dict)]


def stage_file(id: str, variant: str | None, translation: str | None) -> str:
    return "stages/" + ".".join(p for p in (id, variant, translation) if p) + ".json"


def stage_ids(variants) -> list[tuple]:
    """The Bundle's stages, (id, variant, translation), in order."""
    out = [("select", None, None), ("inputs", None, None)]
    for v in variants:
        out += [(s, v, None) for s in VARIANT_STAGES]
        out += [(s, v, t) for t in TRANSLATIONS for s in TRANSLATION_STAGES]
    return out + [("compare", None, None), ("hybrid", None, None)]


# A stage's fields that can hold a value the job has for all its translations at once (or a split of it), named in
# its `shared`.
SHAREABLE = ("started", "ended", "usd", "done", "total")


def entry(id, variant=None, translation=None, **fields) -> dict:
    return {"id": id, "variant": variant, "translation": translation, "state": "pending", "started": None,
            "ended": None, "usd": 0.0, "done": 0, "total": 0, "error": None, "code": None, "log": [], "checks": [],
            "shared": [], "file": None, **fields}


class Job:
    """A variant's job directory, read as it is now: its spec, events and trace, each event and trace note in the
    phase of the job it belongs to, and each of the bundle's stages for it with its state, times, spend, log and
    checks."""

    def __init__(self, d: Path, variant: str, over: bool = False):
        """over: the run has ended, so a job without an end event was interrupted (what it hadn't reached never will
        be)."""
        self.d, self.variant, self.over = Path(d), variant, over
        self.spec = load_json(self.d / "job.json") or {}
        started = load_json(self.d / "started.json") or {}
        self.epoch, self.created = started.get("epoch_ms"), started.get("at")
        given = self.spec.get("inputs") or {}
        self.hybrid = variant == HYBRID  # made by the user's function: never read, synced or transcribed
        self.transcribed = not self.hybrid and ("src_subs" not in given if self.spec else variant != "subtitles")
        self.wanted = list(TRANSLATIONS) if given.get("tr_subs") or not self.spec else ["gloss"]
        self.events = read_jsonl(self.d / "events.jsonl")
        self.end = next((e for e in reversed(self.events) if e.get("type") in ("done", "failed")), None)
        self.starts = {"read": 0}  # each phase entered: when (ms from the job's start; None if it didn't say)
        self.sync_at = None
        self.records = self.phased(read_jsonl(self.d / "trace.jsonl"), self.trace_mark)
        self.sync_at = next((r.get("at") for p, r in self.records if p == "sync"), None)
        self.phased_events = self.phased(self.events, self.event_mark)
        self.current = max(self.starts, key=PHASES.index)
        self.begun = self.epoch is not None or bool(self.events or self.records)  # else none of its stages has
        # by kind: its key is the kind in a local run, and where it is stored in a job the site ran
        self.published = {e.get("kind"): e.get("at") for e in self.events if e.get("type") == "translation"}
        self.skipped, self.failure = {}, None  # {translation: (stage, error, code, at)}; (error, code) of `failed`
        self.logs, self.usd, self.counts, self.checks = {}, {}, {}, {}
        self.shared = {}  # stage: the fields that hold a value shared by translations, or a split of one
        # Stages whose spend holds an estimate: a relayed alignment's, as the relay estimates it (RelayedAligner)
        self.estimated = {("align", None)} if any(r.get("kind") == "align.estimate" for _, r in self.records) else set()
        self.tally()

    # Phases.

    def phased(self, records: list[dict], mark) -> list[tuple[str, dict]]:
        """Each record with the phase it belongs to: the latest one a record before it (or it) started."""
        phase, out = "read", []
        for r in records:
            new = mark(r, phase)
            if new and PHASES.index(new) > PHASES.index(phase):
                phase = new
                at = self.sync_at if new == "sync" and self.sync_at is not None else r.get("at")
                known = self.starts.get(phase)
                self.starts[phase] = at if known is None else known if at is None else min(known, at)
            out.append((phase, r))
        return out

    def stage_mark(self, id, state) -> str | None:
        """The phase a job stage's event or note starts."""
        return {"transcribe": "transcribe", "align": "source" if state == "done" else "align",
                "gloss": "text.gloss" if state == "active" else None, "pair": "pair",
                "influence": "layer" if state == "done" else "influence"}.get(id)

    def trace_mark(self, r: dict, phase: str) -> str | None:
        kind = r.get("kind")
        if kind in ("sync.fit", "sync.map") and phase == "read":
            return "sync"
        if kind == "stage":
            if r.get("id") == "fetch":  # the second: add_translations, once the source is made
                return f"text.{self.wanted[0]}" if PHASES.index(phase) >= PHASES.index("source") else None
            return self.stage_mark(r.get("id"), r.get("state"))
        return None

    def event_mark(self, e: dict, phase: str) -> str | None:
        marks = []
        if e.get("type") == "stage":
            marks.append(self.stage_mark(e.get("id"), e.get("state")))
        elif e.get("type") == "source":
            marks.append(f"text.{self.wanted[0]}")
        if phase == "read" and self.sync_at is not None and (e.get("at") or 0) >= self.sync_at:
            marks.append("sync")  # events don't say when the sync ran: its trace does
        return max((m for m in marks if m), key=PHASES.index, default=None)

    def time(self, at) -> int | None:
        """A time of the job's (ms from its start) as Unix ms."""
        return None if at is None or self.epoch is None else self.epoch + at

    def dir(self, t: str) -> Path | None:
        """The translation's own directory (pairing and influence), once it is made."""
        return next((p for p in sorted((self.d / "translations").glob(f"{t}-*")) if p.is_dir()), None)

    # Events and checks, by stage.

    def tally(self) -> None:
        going, named = list(self.wanted), [None, None]  # named: (phase, the translation its last log line named)

        def targets(phase, text="", dir=None) -> tuple[list[tuple], bool]:
            """The stages a line (or check) of this phase is about, and whether that was guessed: in a phase of all
            the translations, a line that names none goes to the one named last, else to all of them."""
            if phase in VARIANT_STAGES:
                return [(phase, None)], False
            k = "text" if phase.startswith("text.") else phase
            if dir:
                return [(k, dir.split("-")[0])], False
            said = [t for t in TRANSLATIONS if f"{t} (" in text or text.startswith(f"{t}-")]
            if said:
                named[:] = [phase, said[0] if len(said) == 1 else None]
                return [(k, t) for t in said], False
            if phase.startswith("text."):
                return [(k, phase[5:])], False
            if named[0] == phase and named[1]:
                return [(k, named[1])], True
            return [(k, t) for t in going or self.wanted], True

        def share(keys, *fields):
            if len(keys) > 1:
                for key in keys:
                    self.shared.setdefault(key, set()).update(fields)

        questions = {r["dir"].split("-")[0]: r.get("value") or 0 for _, r in self.records
                     if r.get("kind") == "check" and r.get("name") == "questions" and r.get("dir")}
        for phase, e in self.phased_events:
            kind, at = e.get("type"), e.get("at")
            if kind == "log":
                keys, guessed = targets(phase, e.get("text", ""))
                for key in keys:
                    self.logs.setdefault(key, []).append({"at": self.time(at), "text": e.get("text", ""),
                                                          "kind": e.get("kind", ""),
                                                          **({"inferred": True} if guessed else {})})
            elif kind == "spend":
                if e.get("kind") == "influence":  # scoring of every translation at once: shared by their questions
                    weights = {t: questions.get(t, 0) or 1 for t in going or self.wanted}
                    keys = {("influence", t): w / sum(weights.values()) for t, w in weights.items()}
                elif e.get("kind") in SPENT_IN:
                    keys = {SPENT_IN[e["kind"]]: 1.0}
                else:
                    keys = {key: 1.0 / len(ks) for ks in [targets(phase)[0]] for key in ks}
                share(list(keys), "usd")
                for key, part in keys.items():
                    self.usd[key] = self.usd.get(key, 0.0) + (e.get("usd") or 0) * part
            elif kind == "stage" and ("done" in e or "total" in e):
                job_stage = e.get("id")
                keys = ([("text", "gloss")] if job_stage == "gloss" else
                        [(job_stage, t) for t in going] if job_stage in ("pair", "influence") else [(job_stage, None)])
                share(keys, "done", "total")
                for key in keys:
                    self.counts[key] = (e.get("done", 0), e.get("total", 0))
            elif kind == "skipped" and e.get("kind") in going:
                t = e["kind"]
                stage = self.failed_in(phase, t)
                self.skipped[t] = (stage, e.get("error"), e.get("code"), at)
                going.remove(t)
            elif kind == "failed":
                self.failure = (e.get("error"), e.get("code"))
        for phase, r in self.records:
            if r.get("kind") == "check":
                for key in targets(phase, dir=r.get("dir"))[0]:
                    self.checks.setdefault(key, []).append(tracks.bare(r))

    def failed_in(self, phase: str, t: str) -> str:
        """The stage a translation skipped in this phase failed in. Its layer is written in the job's scoring phase,
        which raises a scoring error there too: the layer failed if the scores were written."""
        if phase.startswith("text."):
            return "text"
        if phase == "influence":
            d = self.dir(t)
            scored = d and any(not p.name.endswith(".cost.json") for p in d.glob("influence_jev_*.json"))
            return "layer" if scored else "influence"
        return phase if phase in TRANSLATION_STAGES else "text"

    # The bundle's stages.

    def span(self, phase: str) -> tuple:
        """When a phase started and ended (Unix ms; None for what hasn't)."""
        if phase not in self.starts:
            return None, None
        later = [self.starts[p] for p in PHASES[PHASES.index(phase) + 1:] if self.starts.get(p) is not None]
        end = min(later, default=None)
        if end is None and self.end is not None:
            end = self.end.get("at")
        return self.time(self.starts[phase]), self.time(end)

    def stage(self, id: str, t: str | None = None) -> dict:
        """The manifest's entry for one of the bundle's stages of this job (without its file)."""
        done, total = self.counts.get((id, t), (0, 0))
        shared = set(self.shared.get((id, t), ()))
        if id in ("pair", "influence", "layer") and len(self.reached(id)) > 1:
            shared.add("started")  # the job's phase for all its translations at once
            if id != "layer":  # a layer ends when it is reported
                shared.add("ended")

        def reached(state, phase, ended=None, **more):
            started, end = self.span(phase)
            return entry(id, self.variant, t, state=state, started=started, ended=end if ended is None else ended,
                         usd=round(self.usd.get((id, t), 0.0), 6), done=done or 0, total=total or 0,
                         log=self.logs.get((id, t), []), checks=self.checks.get((id, t), []),
                         shared=[f for f in SHAREABLE if f in shared],
                         **({"estimated": ["usd"]} if (id, t) in self.estimated else {}), **more)

        ended = self.end is not None or self.over
        not_here = entry(id, self.variant, t, state="skipped")  # a stage that doesn't apply: nothing in it
        unreached = entry(id, self.variant, t, state="skipped" if ended else "pending")
        if not self.begun:
            return unreached
        if t is None:
            if id == "transcribe" and not self.transcribed or self.hybrid and id in ("read", "sync"):
                return not_here
            if id == "sync" and "sync" not in self.starts and PHASES.index(self.current) > PHASES.index("sync"):
                return not_here  # nothing was synced
            phase = id
        else:
            if t not in self.wanted:
                return not_here
            phase = f"text.{t}" if id == "text" else id
            if t in self.skipped:
                stage, error, code, at = self.skipped[t]
                if id == stage:
                    return reached("failed", phase, ended=self.time(at), error=error, code=code)
                order = TRANSLATION_STAGES.index
                return not_here if order(id) > order(stage) else reached("done", phase)
            if id == "pages":  # made by build once the layer is (pages.stage), which says how it went
                return unreached
            if id == "layer" and t in self.published:
                return reached("done", phase, ended=self.time(self.published[t]))
        here, now = PHASES.index(phase), PHASES.index(self.current)
        if here != now:
            return reached("done", phase) if here < now else unreached
        if self.end is None:
            # A run over with this job's end unsaid: it was stopped (the runner leaves it so after a KeyboardInterrupt).
            return reached("failed", phase, error="interrupted") if self.over else reached("active", phase)
        if self.end.get("type") == "done":
            return reached("done", phase)
        error, code = self.failure or (None, None)
        return reached("failed", phase, error=error, code=code)

    def reached(self, id: str) -> list[str]:
        """The translations that reached one of the bundle's per-translation stages (not skipped before it)."""
        order = TRANSLATION_STAGES.index
        return [t for t in self.wanted if t not in self.skipped or order(self.skipped[t][0]) >= order(id)]


def compared(job_dir: Path, record: dict | None, both: bool, ended: bool) -> tuple[dict, dict | None]:
    """The compare stage's entry and contents, from job_dir/compare.json (run.compare_sources, `record`): done with its
    checks (compare.checks) and the matchings and track of compare.stage, or skipped (with why as its error: a job
    that failed, or made no source) or failed. A run that isn't of both sources never has it."""
    if record is None:
        return entry("compare", state="skipped" if ended or not both else "pending"), None
    times = {"started": record.get("started"), "ended": record.get("ended")}
    if "comparison" in record:
        sides = [load_json(job_dir / v / "src_aligned.json") for v in VARIANTS]
        c = record["comparison"]
        try:
            content = compare.stage(c, *sides)
        except Exception as e:  # sources changed since, or a shape not foreseen: the bundle is still made
            content = {"data": {"summary": c.get("summary"), "problems": [f"{type(e).__name__}: {e}"]}}
        return entry("compare", state="done", checks=compare.checks(c), **times), content
    if "error" in record:
        return entry("compare", state="failed", error=record["error"], **times), None
    return entry("compare", state="skipped", error=record.get("skipped"), **times), None


def hybrid_stage(job: Job | None, name: str | None, ended: bool, compare_record: dict | None,
                 launch_error: str | None) -> tuple[dict, dict | None]:
    """The hybrid stage's entry, the making of the hybrid variant's source (its job's align and source stages: the
    user's function called, its source checked and published): done once it is, failed with what stopped its job
    before then, active while it is made; skipped for a run without one. Its data: the function and the file and
    SHA-256 of its module as the hybrid's process loaded it (the trace's hybrid.code), the code that made it. A run
    that asked for one and ended without its job: skipped with why when the sources weren't compared (compare.json's
    skipped, or its error), else failed with what stopped the run (launch_error)."""
    if job is None:
        if not name or not ended:
            return entry("hybrid", state="pending" if name else "skipped"), None
        if why := (compare_record or {}).get("skipped"):
            return entry("hybrid", state="skipped", error=f"not made: {why}"), None
        if error := (compare_record or {}).get("error"):
            return entry("hybrid", state="skipped", error=f"not made: comparing failed ({error})"), None
        return entry("hybrid", state="failed", error=launch_error or "the run ended before its hybrid was made"), None
    align, source = job.stage("align"), job.stage("source")
    times = {"started": align["started"], "ended": source["ended"] or align["ended"],
             "log": align["log"] + source["log"]}
    code = next((tracks.bare(r) for _, r in reversed(job.records) if r.get("kind") == "hybrid.code"), None)
    data = {"data": code} if code else {"data": {"function": name}} if name else None
    if source["state"] == "done":
        return entry("hybrid", state="done", **times), data
    if failed := next((s for s in (align, source) if s["state"] == "failed"), None):
        return entry("hybrid", state="failed", error=failed["error"], code=failed["code"], **times), data
    if job.end is not None and job.end.get("type") == "failed" or job.end is None and job.over:
        error, code = job.failure or ("interrupted", None)
        return entry("hybrid", state="failed", error=error, code=code, **times), data
    return entry("hybrid", state="active" if job.begun else "pending", **times), data


def git_state() -> dict:
    """The commit this package is at and whether its tree has changes."""
    repo = Path(__file__).resolve().parents[2]
    try:
        commit = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True,
                                timeout=10, check=True).stdout.strip()
        dirty = bool(subprocess.run(["git", "-C", str(repo), "status", "--porcelain"], capture_output=True, text=True,
                                    timeout=10, check=True).stdout.strip())
        return {"commit": commit, "dirty": dirty}
    except (OSError, subprocess.SubprocessError):
        return {"commit": None, "dirty": None}


def engines() -> dict:
    """serve.ENGINES, what made each stage's output; {} where serve can't be loaded (it needs modal)."""
    try:
        from ..serve import ENGINES
        return dict(ENGINES)
    except Exception:
        return {}


def wav_ms(wav: Path) -> int | None:
    import wave
    try:
        with wave.open(str(wav)) as w:
            return round(w.getnframes() * 1000 / w.getframerate())
    except (OSError, EOFError, wave.Error):
        return None


_levels = {}  # (path, mtime, size): audio.level, made once per audio


def audio_level(wav: Path) -> dict | None:
    try:
        st = wav.stat()
    except OSError:
        return None
    key = (str(wav), st.st_mtime_ns, st.st_size)
    if key not in _levels:
        _levels.clear()
        _levels[key] = tracks.level(wav)
    return _levels[key]


def write_json(path: Path, value) -> None:
    """Whole or not at all: a reader never sees half of it."""
    part = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.part")
    part.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(part, path)


def build(run_dir: Path, n: int, *, state: str) -> Path:
    """Writes run_dir/bundle.<n> from run_dir/job.<n> as it is now (the manifest last, each file whole) and points
    run_dir/bundle at it unless a newer bundle is there; returns bundle.<n>. state: the run's, as its runner knows it
    ("running", "done" or "failed"). Safe to call while the job runs."""
    if state not in STATES:
        raise ValueError(f"state is {state!r}, not one of {', '.join(STATES)}")
    run_dir = Path(run_dir)
    out, job_dir = run_dir / f"bundle.{n}", run_dir / f"job.{n}"
    # What the command line knew: film, options, selection, and the code that made the run (git, engines), which a
    # bundle rebuilt after a commit must still name.
    about = load_json(run_dir / "run.json") or {}
    jobs = {}
    present = [p.name for p in sorted(job_dir.iterdir()) if p.is_dir()] if job_dir.is_dir() else []
    source = (about.get("options") or {}).get("source")
    variants = (list(VARIANTS) if source == "both" else [source] if source else
                [v for v in VARIANTS if v in present] + [v for v in present if v not in VARIANTS])
    if (about.get("options") or {}).get("hybrid") and HYBRID not in variants:
        variants.append(HYBRID)
    variants += [v for v in present if v not in variants]  # a hybrid's, say
    for v in variants:
        if (job_dir / v).is_dir():
            jobs[v] = Job(job_dir / v, v, over=state != "running")

    files, stages = {}, []

    def add(e: dict, content: dict | None) -> None:
        if content and (content.get("tracks") or content.get("matchings") or content.get("data")):
            e["file"] = stage_file(e["id"], e["variant"], e["translation"])
            files[e["file"]] = {"stage": e["id"], "variant": e["variant"], "translation": e["translation"],
                                "tracks": content.get("tracks", []), "matchings": content.get("matchings", []),
                                "data": content.get("data", {})}
        stages.append(e)

    add(entry("select", state="done"), {"data": about["select"]} if about.get("select") else None)
    # How the launcher (launch.py) is going, if one made the run: what is in inputs/ is this run's once it has
    # extracted them; what stopped the run before or outside its jobs is said on the stage it stopped in.
    launched = about.get("launch")
    failed_at, launch_error = (launched or {}).get("failed_at"), (launched or {}).get("error")
    extracted = not launched or launched.get("phase") != "extracting" and failed_at != "inputs"
    inputs = run_dir / "inputs"
    if not extracted:
        add(entry("inputs", state="failed", error=launch_error or "the inputs could not be extracted")
            if failed_at == "inputs" else entry("inputs", state="active"), None)
    else:
        level = audio_level(inputs / "audio.wav")
        add(entry("inputs", state="done"), {
            "tracks": [level] if level else [],
            "data": {"files": {p.name: p.stat().st_size for p in sorted(inputs.iterdir()) if p.is_file()},
                     **({"tracks": load_json(inputs / "tracks.json")} if (inputs / "tracks.json").exists() else {})}
        } if inputs.is_dir() else None)
    relations = {}
    ended = state != "running"
    for v in variants:
        job, contents, relations[v], paged = jobs.get(v), {}, [], {}
        if job:
            made = tracks.Variant(job)
            contents, relations[v] = made.stages(), made.relations()
            paged = {t: pages.stage(made, contents, t, run_dir / "pages-cache" / f"job.{n}.{v}.{t}.json")
                     for t in TRANSLATIONS if job.stage("layer", t)["state"] == "done"}
        for id, _, t in [s for s in stage_ids([v]) if s[1] == v]:
            e = job.stage(id, t) if job else entry(id, v, t, state="skipped" if ended else "pending")
            if id == "pages" and t in paged:
                e["state"], e["error"] = paged[t]
            add(e, contents.get((id, t)))
    asked = about.get("options") or {}
    both = asked["source"] == "both" if "source" in asked else all(v in variants for v in VARIANTS)
    record = load_json(job_dir / "compare.json") if both else None
    add(*compared(job_dir, record, both, ended))
    if failed_at == "hybrid":  # it named no function (run.run's hybrids.Unavailable)
        add(entry("hybrid", state="failed", error=launch_error or "the hybrid source could not be made"), None)
    else:
        add(*hybrid_stage(jobs.get(HYBRID), asked.get("hybrid"), ended, record, launch_error))

    first = next(iter(jobs.values()), None)
    spec = first.spec if first else {}
    options = about.get("options") or {**{k: spec[k] for k in ("lang", "target", "targetRegion", "trLanguage")
                                          if k in spec},
                                       "source": "both" if len(variants) > 1 else (variants or [None])[0],
                                       "hybrid": None, "relay": False, "align": None}
    # duration_ms: the audio's, whose timeline everything is on (the clip's length with one); length_ms: the film's
    film = {"path": None, "clip": None, **(about.get("film") or {}),
            "duration_ms": wav_ms(inputs / "audio.wav") if extracted else None}
    created = next((j.created for j in jobs.values() if j.created), None)
    manifest = {"schema": SCHEMA, "run": run_dir.name, "n": n,
                "created": created or datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
                "state": state, "film": film, "git": about.get("git") or git_state(), "options": options,
                "engines": about.get("engines") or engines(),
                "audio": "audio.opus" if extracted and (inputs / "audio.opus").exists() else None,
                "variants": variants, "stages": stages, "relations": relations, "launch": launched}

    (out / "stages").mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        write_json(out / name, content)
    write_json(out / "manifest.json", manifest)
    for old in (out / "stages").glob("*.json"):  # a file the manifest no longer names
        if f"stages/{old.name}" not in files:
            old.unlink(missing_ok=True)
    newest(run_dir, n)
    return out


def newest(run_dir: Path, n: int) -> None:
    """run_dir/bundle -> bundle.<n>, unless it points at a newer one."""
    link = run_dir / "bundle"
    if link.is_symlink() and (m := re.fullmatch(r"bundle\.(\d+)", os.readlink(link))) and int(m.group(1)) > n:
        return
    part = run_dir / f".bundle.{os.getpid()}.{threading.get_ident()}.part"
    part.unlink(missing_ok=True)
    part.symlink_to(f"bundle.{n}")
    try:
        os.replace(part, link)
    except OSError:  # a directory of that name, not a link: left as it is
        part.unlink(missing_ok=True)


# Validation.

def validate(bundle: Path) -> list[str]:
    """What is wrong with a bundle: its manifest and stage files against schema.json, its stages against the
    contract's order, each stage file against its manifest entry, and every reference (an item's `from`, a matching's
    rows and columns, a relation's items) against the items there are. [] when it is sound."""
    bundle = Path(bundle)
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    manifest = load_json(bundle / "manifest.json")
    if manifest is None:
        return ["manifest.json: missing or not JSON"]
    problems = [f"manifest.json: {p}" for p in conforms(manifest, schema, schema)]
    if problems:
        return problems
    stages = manifest["stages"]
    if [(s["id"], s["variant"], s["translation"]) for s in stages] != stage_ids(manifest["variants"]):
        problems.append("manifest.json: the stages aren't the contract's, in its order, for its variants")
    for s in stages:
        if s["state"] == "failed" and not s["error"]:
            problems.append(f"manifest.json: {s['file'] or s['id']} failed without an error")
    items, ids, refs, shapes = set(), set(), [], []  # refs: (where, ref)
    for s in stages:
        if not s["file"]:
            continue
        name = s["file"]
        data = load_json(bundle / name)
        if data is None:
            problems.append(f"{name}: missing or not JSON")
            continue
        found = conforms(data, {"$ref": "#/$defs/stageFile"}, schema)
        problems += [f"{name}: {p}" for p in found]
        if found:
            continue
        if (data["stage"], data["variant"], data["translation"]) != (s["id"], s["variant"], s["translation"]):
            problems.append(f"{name}: is the file of another stage")
        problems += [f"{name}: could not be made whole: {p}" for p in data["data"].get("problems") or []]
        for t in data["tracks"]:
            if t["id"] in ids:
                problems.append(f"{name}: track {t['id']} is in the bundle twice")
            ids.add(t["id"])
            if t["kind"] == "level":
                if "step_ms" not in t or "values" not in t or "items" in t:
                    problems.append(f"{name}: level track {t['id']} needs step_ms and values and has no items")
                continue
            if "items" not in t:
                problems.append(f"{name}: track {t['id']} has no items")
                continue
            for i in t["items"]:
                ref = f"{t['id']}/{i['id']}"
                if ref in items:
                    problems.append(f"{name}: item {ref} is there twice")
                items.add(ref)
                if i["t0"] > i["t1"] or t["kind"] == "point" and i["t0"] != i["t1"]:
                    problems.append(f"{name}: item {ref} spans {i['t0']} to {i['t1']}")
                refs += [(f"{name}: item {ref}", r) for r in i["from"]]
        for m in data["matchings"]:
            refs += [(f"{name}: matching {m['id']}", cell["ref"]) for cell in m["rows"] + m["cols"]]
            shapes += [(name, m, k, matrix) for k, matrix in m["matrices"].items()]
    for name, m, k, matrix in shapes:
        if len(matrix) != len(m["cols"]) or any(len(col) != len(m["rows"]) for col in matrix):
            problems.append(f"{name}: matching {m['id']}'s {k} isn't {len(m['cols'])} columns of {len(m['rows'])} rows")
    for v, relations in manifest["relations"].items():
        refs += [(f"manifest.json: relation {r['role']} of {v}", ref) for r in relations for ref in r["items"]]
    problems += [f"{where} refers to {ref}, which isn't there" for where, ref in refs if ref not in items]
    return problems


def conforms(value, schema: dict, root: dict, path: str = "") -> list[str]:
    """Where `value` breaks `schema` (the JSON Schema keywords schema.json uses: $ref within the document, type,
    const, enum, pattern, minimum, required, properties, additionalProperties, items, minItems, maxItems)."""
    where = path or "(the document)"
    if "$ref" in schema:
        target = root
        for part in schema["$ref"].removeprefix("#/").split("/"):
            target = target[part]
        problems = conforms(value, target, root, path)
        if problems:
            return problems
    if "type" in schema:
        types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(is_type(value, t) for t in types):
            return [f"{where}: {short(value)} is not {' or '.join(types)}"]
    if "const" in schema and not same(value, schema["const"]):
        return [f"{where}: {short(value)} is not {short(schema['const'])}"]
    if "enum" in schema and not any(same(value, e) for e in schema["enum"]):
        return [f"{where}: {short(value)} is not one of {', '.join(map(short, schema['enum']))}"]
    out = []
    if isinstance(value, str) and "pattern" in schema and not re.search(schema["pattern"], value):
        out.append(f"{where}: {short(value)} doesn't match {schema['pattern']}")
    if is_type(value, "number") and "minimum" in schema and value < schema["minimum"]:
        out.append(f"{where}: {value} is less than {schema['minimum']}")
    if isinstance(value, dict):
        out += [f"{where}: has no {k}" for k in schema.get("required", []) if k not in value]
        props, extra = schema.get("properties", {}), schema.get("additionalProperties", True)
        for k, v in value.items():
            at = f"{path}.{k}" if path else k
            if k in props:
                out += conforms(v, props[k], root, at)
            elif extra is False:
                out.append(f"{where}: has {k}, which it may not")
            elif isinstance(extra, dict):
                out += conforms(v, extra, root, at)
    if isinstance(value, list):
        if len(value) < schema.get("minItems", 0) or len(value) > schema.get("maxItems", len(value)):
            out.append(f"{where}: has {len(value)} items")
        if "items" in schema:
            for k, v in enumerate(value):
                out += conforms(v, schema["items"], root, f"{path}[{k}]")
    return out


def is_type(value, t: str) -> bool:
    if isinstance(value, bool):
        return t == "boolean"
    return {"null": value is None, "string": isinstance(value, str), "integer": isinstance(value, int),
            "number": isinstance(value, (int, float)), "array": isinstance(value, list),
            "object": isinstance(value, dict)}.get(t, False)


def same(a, b) -> bool:
    return a == b and isinstance(a, bool) == isinstance(b, bool)


def short(value) -> str:
    text = json.dumps(value, ensure_ascii=False)
    return text if len(text) <= 60 else text[:57] + "..."
