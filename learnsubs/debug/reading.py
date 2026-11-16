"""A job of a run as the round's commands read it (score.py, query.py, corpus.py; see
docs/superpowers/specs/2026-11-16-pipeline-rounds-design.md): its bundle (bundle.<n>: the manifest, and every stage
file's tracks, matchings and data) and the job directory beside it (job.<n>: each variant's trace.jsonl, the
comparison's pairs in compare.json), as they are when it is read. Nothing is stored and nothing a later run needs is
written: a bundle or a job recorded before a field existed reads as not having it (None, an empty list), never as an
error.

Standard library only (the runs' default place is asked of launch.py, which loads the pipeline's languages)."""
import os
import re
from pathlib import Path

from .bundle import read_jsonl
from .tracks import load_json


class NoRun(ValueError):
    """A run, or a job of it, that isn't there to read; the message says what was looked for, to the user."""


def runs_root(given=None) -> Path:
    """Where runs are kept: `given`, else the debugger's (launch.default_runs: work/debug of the main checkout)."""
    if given is not None:
        return Path(given).expanduser().resolve()
    from .launch import default_runs
    return default_runs().resolve()


def find(run: str, runs=None) -> Path:
    """A run's directory: `run` as a path when it is one's (it has a bundle or a job), else by its name in `runs`
    (runs_root). Raises NoRun."""
    for d in (Path(run).expanduser(), runs_root(runs) / run):
        if d.is_dir() and (jobs(d) or any(d.glob("job.*"))):
            return d.resolve()
    raise NoRun(f"no run {run!r}: neither a run's directory nor a run in {runs_root(runs)}")


def jobs(run_dir: Path) -> list[int]:
    """The run's jobs that have a bundle (bundle.<n>/manifest.json), in order."""
    return sorted(int(p.name[7:]) for p in Path(run_dir).glob("bundle.*")
                  if p.name[7:].isdigit() and (p / "manifest.json").is_file())


def newest(run_dir: Path) -> int | None:
    """The job `bundle` points at, else the last that has a bundle; None for a run without one."""
    link = Path(run_dir) / "bundle"
    have = jobs(run_dir)
    if link.is_symlink() and (m := re.fullmatch(r"bundle\.(\d+)", os.readlink(link))) and int(m.group(1)) in have:
        return int(m.group(1))
    return have[-1] if have else None


class Reading:
    """One job of a run, read once: `manifest`; `stages`, its entries; `tracks` and `matchings` by id; data(), a
    stage's own; trace(), a variant's trace notes; comparison(), the two sources' pairs. `n` defaults to the run's
    newest job. Raises NoRun for a job without a bundle."""

    def __init__(self, run_dir: Path, n: int | None = None):
        self.run_dir = Path(run_dir)
        self.n = newest(self.run_dir) if n is None else n
        if self.n is None or self.n not in jobs(self.run_dir):
            have = ", ".join(map(str, jobs(self.run_dir))) or "none"
            raise NoRun(f"{self.run_dir.name} has no bundle for job {n if n is not None else '(newest)'}"
                        f" (it has: {have})")
        self.bundle = self.run_dir / f"bundle.{self.n}"
        self.job_dir = self.run_dir / f"job.{self.n}"
        self.manifest = load_json(self.bundle / "manifest.json") or {}
        self.stages = self.manifest.get("stages") or []
        self.variants = list(self.manifest.get("variants") or [])
        self.name = self.manifest.get("run") or self.run_dir.name
        self.tracks, self.matchings, self.files = {}, {}, {}
        for s in self.stages:
            content = load_json(self.bundle / s["file"]) if s.get("file") else None
            if not isinstance(content, dict):
                continue
            self.files[s["id"], s["variant"], s["translation"]] = content
            for t in content.get("tracks") or []:
                self.tracks[t["id"]] = t
            for m in content.get("matchings") or []:
                self.matchings[m["id"]] = m
        self._trace, self._comparison = {}, False

    def stage(self, id: str, variant=None, translation=None) -> dict | None:
        """The manifest's entry for a stage, if it has one."""
        return next((s for s in self.stages if (s["id"], s["variant"], s["translation"]) == (id, variant, translation)),
                    None)

    def data(self, id: str, variant=None, translation=None) -> dict:
        """A stage file's data; {} for a stage without a file."""
        return (self.files.get((id, variant, translation)) or {}).get("data") or {}

    def items(self, track_id: str) -> list[dict]:
        """A track's items; [] for a track that isn't there."""
        return (self.tracks.get(track_id) or {}).get("items") or []

    def units(self, variant: str, translation: str) -> list[dict]:
        """The merged units' matchings of a translation, in order."""
        prefix = f"{variant}.{translation}.unit."
        return [m for id, m in self.matchings.items() if id.startswith(prefix)]

    def trace(self, variant: str) -> list[dict]:
        """The variant's trace notes, in order (job.<n>/<variant>/trace.jsonl); [] when the job directory isn't
        there any more."""
        if variant not in self._trace:
            self._trace[variant] = read_jsonl(self.job_dir / variant / "trace.jsonl")
        return self._trace[variant]

    def notes(self, variant: str, kind: str) -> list[dict]:
        return [r for r in self.trace(variant) if r.get("kind") == kind]

    def comparison(self) -> dict | None:
        """The two sources compared, as compare.compare gave it (job.<n>/compare.json's `comparison`: pairs, lines,
        summary); None for a run that wasn't of both, or whose job directory isn't there."""
        if self._comparison is False:
            record = load_json(self.job_dir / "compare.json")
            self._comparison = record.get("comparison") if isinstance(record, dict) else None
        return self._comparison

    def lang(self) -> str | None:
        return (self.manifest.get("options") or {}).get("lang")


def clock(ms, digits: int = 1) -> str:
    """A time on the audio's timeline as M:SS.s (minutes past 59 go on counting: 75:03.2); "?" for None."""
    if ms is None:
        return "?"
    sign, ms = ("-" if ms < 0 else ""), abs(ms)
    unit = 10 ** (3 - digits)
    ticks = int(round(ms / unit))
    per_minute = 60 * 10 ** digits
    seconds = ticks % per_minute / 10 ** digits
    return f"{sign}{ticks // per_minute}:{seconds:0{3 + digits}.{digits}f}" if digits else \
        f"{sign}{ticks // per_minute}:{int(seconds):02d}"


def span(t0, t1) -> str:
    """A span as 14:03.2-14:05.9."""
    return f"{clock(t0)}-{clock(t1)}"


def parse_clock(text: str) -> int:
    """M:SS[.s], H:MM:SS[.s] or seconds, as ms. ValueError for anything else."""
    parts = text.strip().split(":")
    if not 1 <= len(parts) <= 3 or not all(re.fullmatch(r"\d+(\.\d+)?", p) for p in parts):
        raise ValueError(f"{text!r} isn't a time (M:SS, M:SS.s, H:MM:SS or seconds)")
    seconds = 0.0
    for p in parts:
        seconds = seconds * 60 + float(p)
    return round(seconds * 1000)
