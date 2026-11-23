"""A job's debug artefact: the text files its directory held when it ended (the trace, the events, each stage's
output: what learnsubs/debug/bundle.py reads a run's job directory for), as one JSON object, which job.run seals with
the film's key like a layer and stores under the role "debug", and `python -m learnsubs.debug FILM --job=ID`
(debug/fetch.py) unpacks into a run the debugger opens. Not the audio, the emissions or the answer caches.

  {"version": 1, "job": the job as it was given, without its key, callback and URLs (spec), "engines": serve.ENGINES,
   "files": {path in the job's directory: text}, "same": {path: the path in `files` with the same text},
   "left_out": [paths too large to keep]}

Standard library only: job.py imports this, and `modal deploy` loads job.py without the pipeline's packages."""
import hashlib
from pathlib import Path

VERSION = 1
ROLE = "debug"  # the role it is uploaded under (web/convex/jobs.ts DEBUG_KEY)
SUFFIXES = (".json", ".jsonl", ".srt", ".subs")
SKIPPED = ("cache",)  # directories of the job's that aren't its record: the paid answers (job.job_caches)
MAX_FILE, MAX_TOTAL = 16 << 20, 96 << 20  # bytes of text: a film's whole record is a few MB
SPEC = ("kind", "formatVersion", "job_id", "lang", "target", "targetRegion", "trLanguage", "minutes", "srcChars",
        "trChars", "free", "audioTrack")


def spec(job: dict) -> dict:
    """The job as the bundle needs it: what it asked for and which inputs it had, each named but not located (their
    URLs are signed), and neither its key nor its callback."""
    return {**{k: job[k] for k in SPEC if k in job}, "inputs": {name: True for name in job.get("inputs") or {}}}


def pack(d: Path, job: dict, engines: dict | None = None) -> dict:
    """The artefact of the job in `d` as it is now."""
    d = Path(d)
    files, same, left_out, seen, total = {}, {}, [], {}, 0
    for path in sorted(p for p in d.rglob("*") if p.is_file() and p.suffix in SUFFIXES):
        name = path.relative_to(d).as_posix()
        if name.split("/")[0] in SKIPPED:
            continue
        try:
            if path.stat().st_size > MAX_FILE:
                raise ValueError
            text = path.read_text(encoding="utf-8")
        except (OSError, ValueError):  # UnicodeDecodeError too
            left_out.append(name)
            continue
        digest = hashlib.sha256(text.encode()).digest()
        if digest in seen:
            same[name] = seen[digest]
        elif total + len(text) > MAX_TOTAL:
            left_out.append(name)
        else:
            files[name], seen[digest], total = text, name, total + len(text)
    return {"version": VERSION, "job": spec(job), "engines": engines or {}, "files": files, "same": same,
            "left_out": left_out}


def unpack(artefact: dict, d: Path) -> list[str]:
    """Writes the artefact's files under `d` and returns their paths. ValueError for another version's, or for a path
    that would land outside `d`."""
    if not isinstance(artefact, dict) or artefact.get("version") != VERSION:
        raise ValueError(f"not a version {VERSION} debug artefact")
    d = Path(d).resolve()
    files, same = artefact.get("files") or {}, artefact.get("same") or {}
    texts = {**files, **{name: files[of] for name, of in same.items()}}
    for name, text in texts.items():
        path = (d / name).resolve()
        if not path.is_relative_to(d) or path == d or not isinstance(text, str):
            raise ValueError(f"the artefact names a file outside the job's directory: {name!r}")
    for name, text in texts.items():
        path = d / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    return sorted(texts)
