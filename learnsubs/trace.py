"""What the stages know only in memory or say only in a log line, recorded for the learnsub debugger: a time map, the
chunks sent to the transcriber, why each line or unit starts where it does, scores before they are sharpened, each
check beside its threshold. Stages call note (and keep, for a file a later stage rewrites in place); both do nothing
unless a recording is open, as in a production job, where none is. A recording (the debugger's runner opens one
around a job) appends each note to <directory>/trace.jsonl as a JSON line: {"kind", "at": ms since the recording
opened, **data}. Build large arguments only when active().

Standard library only: job.py imports this, and `modal deploy` loads job.py without the pipeline's packages."""
import contextlib
import json
import shutil
import threading
import time
from pathlib import Path

_lock = threading.Lock()
_open = None  # (directory, opened at (time.monotonic)) of the recording notes go to


def active() -> bool:
    """Whether a recording is open: what a stage checks before building what it would note."""
    return _open is not None


def _plain(o):
    """numpy's numbers and arrays, as JSON has them."""
    if hasattr(o, "tolist"):
        return o.tolist()
    raise TypeError(f"{type(o).__name__} can't be traced")


def note(kind: str, **data) -> None:
    """Appends {"kind", "at", **data} to the open recording's trace.jsonl; nothing without one."""
    if (now := _open) is None:
        return
    directory, opened = now
    line = json.dumps({"kind": kind, "at": round((time.monotonic() - opened) * 1000), **data}, ensure_ascii=False,
                      default=_plain, allow_nan=False)
    with _lock, (directory / "trace.jsonl").open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def keep(path: Path, label: str) -> None:
    """The file as it is now, copied to <directory>/kept/<label><its suffix>; nothing without a recording."""
    if (now := _open) is None:
        return
    kept = now[0] / "kept"
    kept.mkdir(exist_ok=True)
    shutil.copyfile(path, kept / f"{label}{Path(path).suffix}")


@contextlib.contextmanager
def recording(directory: Path):
    """Notes go to directory/trace.jsonl until it ends; a recording opened inside another takes its place until then."""
    global _open
    outer, _open = _open, (Path(directory), time.monotonic())
    try:
        yield
    finally:
        _open = outer
