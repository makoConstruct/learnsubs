"""What the stages know only in memory or say only in a log line, recorded for the learnsub debugger: a time map, the
chunks sent to the transcriber, why each line or unit starts where it does, scores before they are sharpened, each
check beside its threshold. Stages call note (and keep, for a file a later stage rewrites in place); both do nothing
unless a recording is open, as in a production job, where none is. A recording (the debugger's runner opens one
around a job) appends each note to <directory>/trace.jsonl as a JSON line: {"kind", "at": ms since the recording
opened, **data}. Build large arguments only when active(). Neither ever raises: a recorded job must take the same
course as an unrecorded one, and stages swallow some errors (a translation is skipped). Infinities and NaN are written
as null; a note that can't be written as JSON is written as {"kind": "trace.error", "of": its kind, "error"}.

Standard library only: job.py imports this, and `modal deploy` loads job.py without the pipeline's packages."""
import contextlib
import json
import math
import shutil
import threading
import time
from pathlib import Path

_lock = threading.Lock()
_open = None  # (directory, opened at (time.monotonic)) of the recording notes go to


def active() -> bool:
    """Whether a recording is open: what a stage checks before building what it would note."""
    return _open is not None


def directory() -> Path | None:
    """Where the open recording keeps its files; None without one."""
    return _open[0] if _open is not None else None


def _plain(o):
    """o as JSON has it: numpy's numbers and arrays as lists and numbers, tuples as lists, infinities and NaN as None.
    Anything else JSON lacks is left for json.dumps to refuse."""
    if isinstance(o, float):
        return o if math.isfinite(o) else None
    if isinstance(o, dict):
        return {k: _plain(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_plain(v) for v in o]
    if hasattr(o, "tolist") and not isinstance(o, (str, bytes)):
        return _plain(o.tolist())
    return o


def _write(directory: Path, line: str) -> None:
    with _lock, (directory / "trace.jsonl").open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def note(kind: str, **data) -> None:
    """Appends {"kind", "at", **data} to the open recording's trace.jsonl; nothing without one. Never raises."""
    if (now := _open) is None:
        return
    directory, opened = now
    at = round((time.monotonic() - opened) * 1000)
    try:
        line = json.dumps(_plain({"kind": kind, "at": at, **data}), ensure_ascii=False, allow_nan=False)
    except Exception as e:
        line = json.dumps({"kind": "trace.error", "at": at, "of": kind, "error": f"{type(e).__name__}: {e}"},
                          ensure_ascii=False)
    with contextlib.suppress(Exception):  # nowhere left to say so
        _write(directory, line)


def keep(path: Path, label: str) -> None:
    """The file as it is now, copied to <directory>/kept/<label><its suffix>; nothing without a recording. Never
    raises: a file that can't be kept is a trace.error of kind "keep"."""
    if (now := _open) is None:
        return
    try:
        kept = now[0] / "kept"
        kept.mkdir(exist_ok=True)
        shutil.copyfile(path, kept / f"{label}{Path(path).suffix}")
    except Exception as e:
        note("trace.error", of="keep", label=label, error=f"{type(e).__name__}: {e}")


@contextlib.contextmanager
def silenced():
    """No notes until it ends: a stage's own code run again on the side, whose decisions aren't the job's (the
    transcript cut without the translation, for its gloss: retime.sentences)."""
    global _open
    outer, _open = _open, None
    try:
        yield
    finally:
        _open = outer


@contextlib.contextmanager
def recording(directory: Path):
    """Notes go to directory/trace.jsonl until it ends; a recording opened inside another takes its place until then."""
    global _open
    outer, _open = _open, (Path(directory), time.monotonic())
    try:
        yield
    finally:
        _open = outer
