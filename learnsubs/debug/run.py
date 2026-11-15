"""The debugger's runner: a job's own steps (job.make_source, then job.add_translations) on inputs already extracted
from a local film (inputs.extract, in <run>/inputs), in job directories that are kept, recorded (trace.py), with the
paid answers carried from one run of the film to the next.

A run of a film is a directory: inputs/, paid/ (the answer caches and the CTC emissions, kept across its jobs) and
job.<n>/, one for each time it was run, holding a directory for each source variant: "subtitles" (the source is the
supplied subtitles, aligned) or "transcript" (it is transcribed). A variant's directory is the job's own (`d` in
job.py), and beside what the job writes there it has job.json (the job as it was given), started.json (when it started:
`at`, ISO, and `epoch_ms`, the Unix ms the `at` of its events and trace notes count from), events.jsonl (FileReporter),
trace.jsonl and kept/ (trace.py), and layers/<role>.lse with each layer unsealed beside it as layers/<role>.json."""
import json
import os
import shutil
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path

from .. import job, langs, trace
from ..report import Refused, Reporter, error_text
from ..sealed import unseal

KEY = "00" * 32  # the fixed sealing key: a run doesn't need the film's own
VARIANTS = ("subtitles", "transcript")  # in the order a run of both makes them
# How far ahead of now emissions carried in from paid/ are dated: align.py takes them only when they are newer than the
# audio it aligns, which the job makes after they are carried in.
EMISSIONS_AHEAD_S = 24 * 3600


class FileReporter(Reporter):
    """report.Reporter for a run on this machine: each event appended to <directory>/events.jsonl as a JSON line with
    `at`, ms since it was made; layers "uploaded" to file:// URLs under <directory>/layers; nothing published before."""

    def __init__(self, directory: Path):
        self.directory, self.started, self.http = Path(directory), time.monotonic(), None

    def send(self, *events, now=False, alone=False) -> bool:
        at = round((time.monotonic() - self.started) * 1000)
        with (self.directory / "events.jsonl").open("a", encoding="utf-8") as f:
            for e in events:
                f.write(json.dumps({**e, "at": at}, ensure_ascii=False) + "\n")
        return True

    def flush(self) -> bool:
        return True

    def upload_urls(self, roles):
        return {role: {"key": role, "url": (self.directory / "layers" / f"{role}.lse").as_uri()} for role in roles}

    def published(self):
        return {"source": None, "translations": []}


def run(run_dir: Path, options: dict, *, aligner=None, hybrid=None, local_align: bool = True) -> Path:
    """Runs the job on run_dir/inputs once for each source variant `options["source"]` asks for ("subtitles",
    "transcript" or "both", subtitles first), each in run_dir/job.<n>/<variant>, n one more than the last run's, and
    returns run_dir/job.<n>. options: also "lang", and "target" and "trLanguage" as a job takes them.

    A job that fails ends its events with `failed`, as job.report_job reports it, and the next variant runs: run raises
    only for a run that can't start (a variant's inputs missing). The supplied subtitles are aligned by `aligner`, or
    else on this machine's CPU (local_align), or else as a production job aligns them."""
    if hybrid is not None:
        raise NotImplementedError("hybrid sources are not made yet")
    run_dir = Path(run_dir).resolve()
    inputs = run_dir / "inputs"
    source = options.get("source", "both")
    if source not in VARIANTS + ("both",):
        raise ValueError(f"source is {source!r}, not subtitles, transcript or both")
    variants = VARIANTS if source == "both" else (source,)
    if not (inputs / "audio.opus").exists():
        raise ValueError(f"{inputs} has no audio.opus")
    if "subtitles" in variants and not (inputs / "src.subs").exists():
        raise ValueError(f"the subtitles source needs {inputs / 'src.subs'}, which isn't there")
    lang = langs.get(options["lang"])

    paid = run_dir / "paid"
    paid.mkdir(exist_ok=True)
    n = 1 + max((int(p.name[4:]) for p in run_dir.glob("job.*") if p.name[4:].isdigit()), default=0)
    out = run_dir / f"job.{n}"
    out.mkdir()
    allowed, job.LOCAL_FILES = job.LOCAL_FILES, True
    try:
        for variant in variants:
            d = out / variant
            d.mkdir()
            spec = job_dict(run_dir, n, variant, options)
            (d / "job.json").write_text(json.dumps(spec, ensure_ascii=False, indent=1))
            run_variant(spec, d, lang, paid, aligner=aligner, local_align=local_align)
    finally:
        job.LOCAL_FILES = allowed
    return out


def job_dict(run_dir: Path, n: int, variant: str, options: dict) -> dict:
    """A new entry's job, as serve.py documents it, on the run's inputs: the supplied source subtitles only in the
    "subtitles" variant, no size claims, not free."""
    inputs = run_dir / "inputs"
    files = {"audio": inputs / "audio.opus", "tr_subs": inputs / "tr.subs"}
    if variant == "subtitles":
        files["src_subs"] = inputs / "src.subs"
    return {"kind": "entry", "formatVersion": job.FORMAT_VERSION, "key": KEY, "job_id": f"{run_dir.name}/job.{n}/{variant}",
            "lang": options["lang"], **{k: options[k] for k in ("target", "trLanguage") if k in options},
            "inputs": {name: path.as_uri() for name, path in files.items() if path.exists()}}


def run_variant(spec: dict, d: Path, lang, paid: Path, *, aligner=None, local_align=True) -> None:
    """One job in `d`, recorded, as job.run sequences a new entry's: its source, then its translations (the supplied
    subtitles' when it has any, and a gloss), then `done`; or `failed`, with what stopped it."""
    with trace.recording(d):
        rep = FileReporter(d)
        (d / "started.json").write_text(json.dumps({"at": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
                                                    "epoch_ms": time.time_ns() // 1_000_000}))
        try:
            if "src_subs" in spec["inputs"]:  # only supplied subtitles are aligned
                carry_emissions(paid, d)
            with job.job_caches(d, paid):
                job.check_format(spec)
                job.job_languages(spec)
                if aligner is None and local_align and "src_subs" in spec["inputs"]:
                    from ..align import make_aligner
                    aligner = make_aligner(lang, remote=False)
                wanted = ["subtitles", "gloss"] if spec["inputs"].get("tr_subs") else ["gloss"]
                source = job.make_source(spec, rep, d, lang, aligner=aligner)
                job.add_translations(spec, rep, d, lang, source, wanted)
            rep.send({"type": "done"}, alone=True)
        except Exception as e:
            traceback.print_exc()
            rep.send({"type": "failed", "error": error_text(e), **({"code": e.code} if isinstance(e, Refused) else {})},
                     alone=True)
        finally:
            for kept in d.glob("emissions_*.pt"):
                shutil.copyfile(kept, paid / kept.name)
            unseal_layers(d)


def carry_emissions(paid: Path, d: Path) -> None:
    """paid/emissions_*.pt copied into `d`, dated ahead (EMISSIONS_AHEAD_S) so that alignment takes them."""
    ahead = time.time() + EMISSIONS_AHEAD_S
    for kept in paid.glob("emissions_*.pt"):
        shutil.copyfile(kept, d / kept.name)
        os.utime(d / kept.name, (ahead, ahead))


def unseal_layers(d: Path) -> None:
    """Each layer the job uploaded, layers/<role>.lse, written unsealed as layers/<role>.json."""
    for sealed in (d / "layers").glob("*.lse"):
        sealed.with_suffix(".json").write_text(json.dumps(unseal(sealed.read_bytes(), KEY), ensure_ascii=False, indent=1))
