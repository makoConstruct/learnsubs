"""The debugger's runner: a job's own steps (job.make_source, then job.add_translations) on inputs already extracted
from a local film (inputs.extract, in <run>/inputs), in job directories that are kept, recorded (trace.py), with the
paid answers carried from one run of the film to the next.

A run of a film is a directory: inputs/, paid/ (the answer caches, and the CTC emissions under
paid/emissions/<the audio's>/ (audio_id), kept across its jobs) and
job.<n>/, one for each time it was run, holding a directory for each source variant: "subtitles" (the source is the
supplied subtitles, aligned), "transcript" (it is transcribed) or "hybrid" (made from both by a function the user
names, hybrids.py). A variant's directory is the job's own (`d` in job.py), and beside what the job writes there it has
job.json (the job as it was given), started.json (when it started: `at`, ISO, and `epoch_ms`, the Unix ms the `at` of
its events and trace notes count from), events.jsonl (FileReporter), trace.jsonl and kept/ (trace.py), and
layers/<role>.lse with each layer unsealed beside it as layers/<role>.json. A run of both has job.<n>/compare.json
too (compare_sources)."""
import contextlib
import hashlib
import json
import os
import shutil
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path

from .. import credentials, job, langs, trace
from ..report import Refused, Reporter, error_text
from ..sealed import unseal
from . import compare, hybrids, tracks
from .tracks import load_json

KEY = "00" * 32  # the fixed sealing key: a run doesn't need the film's own
VARIANTS = ("subtitles", "transcript")  # in the order a run of both makes them
HYBRID = "hybrid"  # the variant a hybrid source is made in, after them
# How far ahead of now emissions carried in from paid/ are dated: align.py takes them only when they are newer than the
# audio it aligns, which the job makes after they are carried in.
EMISSIONS_AHEAD_S = 24 * 3600


class FileReporter(Reporter):
    """report.Reporter for a run on this machine: each event appended to <directory>/events.jsonl as a JSON line with
    `at`, ms since `started` (time.monotonic(); by default, when it was made); layers "uploaded" to file:// URLs under
    <directory>/layers; nothing published before."""

    def __init__(self, directory: Path, started: float | None = None):
        self.directory, self.http = Path(directory), None
        self.started = time.monotonic() if started is None else started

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


def run(run_dir: Path, options: dict, *, aligner=None, hybrid=None, local_align: bool = True,
        n: int | None = None, offline: bool = False) -> Path:
    """Runs the job on run_dir/inputs once for each source variant `options["source"]` asks for ("subtitles",
    "transcript" or "both", subtitles first), each in run_dir/job.<n>/<variant>, n one more than the last run's, and
    returns run_dir/job.<n> (n: given, as the launcher that named it says, else next_job's). options: also "lang", and
    "target", "targetRegion" and "trLanguage" as a job takes them.
    A run of both then compares them (compare_sources), and with `hybrid` ("module:function", hybrids.py) makes a third
    source from them in job.<n>/hybrid, a job of its own with the same translations.

    A job that fails ends its events with `failed`, as job.report_job reports it, and the next variant runs: run raises
    only for a run that can't start (a variant's inputs missing, a hybrid without both sources or that names no
    function: hybrids.Unavailable). The hybrid is made only from two sources that were compared: not when either job
    failed. The supplied subtitles, and a transcript with no word times of its own (Cantonese's), are aligned by
    `aligner`, or else on this machine's CPU (local_align), or else as a production job aligns them.

    offline: nothing is paid for. Each job runs with credentials.offline(): an answer in the run's paid/ is used, and
    a request that isn't there is not sent; the stage that needed it fails, saying how many of its requests weren't
    (a transcript's fails its job; a gloss's or a scoring's skips that translation, and the other goes on). The
    supplied subtitles (and such a transcript) are then aligned on this machine's CPU, whatever local_align says: the
    CTC app is a Modal call."""
    source = options.get("source", "both")
    if source not in VARIANTS + ("both",):
        raise ValueError(f"source is {source!r}, not subtitles, transcript or both")
    if hybrid is not None and source != "both":
        raise ValueError(f"a hybrid source is made from both sources (--source=both), not from the {source} alone")
    if hybrid is not None:
        hybrids.check(hybrid)
    run_dir = Path(run_dir).resolve()
    inputs = run_dir / "inputs"
    variants = VARIANTS if source == "both" else (source,)
    for name in ("audio.opus", "audio.wav"):
        if not (inputs / name).exists():
            raise ValueError(f"{inputs} has no {name}")
    if "subtitles" in variants and not (inputs / "src.subs").exists():
        raise ValueError(f"the subtitles source needs {inputs / 'src.subs'}, which isn't there")
    lang = langs.get(options["lang"])

    paid = run_dir / "paid"
    paid.mkdir(exist_ok=True)
    emissions = paid / "emissions" / audio_id(inputs / "audio.wav")
    n = next_job(run_dir) if n is None else n
    out = run_dir / f"job.{n}"
    out.mkdir()
    allowed, job.LOCAL_FILES = job.LOCAL_FILES, True
    failures = {}  # variant: what stopped its job, or None
    try:
        for variant in variants:
            d = out / variant
            d.mkdir()
            spec = job_dict(run_dir, n, variant, options)
            (d / "job.json").write_text(json.dumps(spec, ensure_ascii=False, indent=1))
            failures[variant] = run_variant(spec, d, lang, paid, emissions, aligner=aligner, local_align=local_align,
                                            offline=offline)
        compared = source == "both" and compare_sources(out, lang, failures)
        if hybrid is not None and compared:  # not of a failed job's source
            d = out / HYBRID
            d.mkdir()
            spec = job_dict(run_dir, n, HYBRID, options)
            (d / "job.json").write_text(json.dumps(spec, ensure_ascii=False, indent=1))
            run_variant(spec, d, lang, paid, emissions, make=hybrid_source(hybrid, out), offline=offline)
    finally:
        job.LOCAL_FILES = allowed
    return out


def compare_sources(out: Path, lang, failures: dict) -> bool:
    """out/compare.json: the two variants' sources (their src_aligned.json) compared (compare.compare), the subtitle
    lines that are lyrics (tracks.sung of the texts of the subtitles' source layer, its lines as shown) counted apart,
    as {"started", "ended" (Unix ms), "comparison"}; with "skipped" (why) in place of the comparison when a variant's
    job failed (`failures`: variant: its error, or None; a source refused after it was aligned is no source) or made no
    source, or "error" when comparing failed. Whether they were compared."""
    record = {"started": time.time_ns() // 1_000_000}
    sides = {v: load_json(out / v / "src_aligned.json") for v in VARIANTS}
    if stopped := [f"the {v} job failed ({failures[v]})" for v in VARIANTS if failures.get(v)]:
        record["skipped"] = "; ".join(stopped)
    elif missing := [v for v in VARIANTS if sides[v] is None]:
        record["skipped"] = f"the {' and the '.join(missing)} job made no aligned source"
    else:
        texts = (load_json(out / "subtitles" / "layers" / "source.json") or {}).get("texts") or []
        sung = [i for i, text in enumerate(texts) if tracks.sung(text)] \
            if len(texts) == len(sides["subtitles"]["cues"]) else []
        try:
            record["comparison"] = compare.compare(sides["subtitles"], sides["transcript"], lang, sung)
        except Exception as e:
            traceback.print_exc()
            record["error"] = error_text(e)
    record["ended"] = time.time_ns() // 1_000_000
    (out / "compare.json").write_text(json.dumps(record, ensure_ascii=False))
    return "comparison" in record


def hybrid_source(name: str, out: Path):
    """A job's source maker (run_variant's `make`) for the hybrid named `name`: the function called in a process of its
    own (hybrids.call) on both variants' sources and their comparison (hybrids.py's contract), what it printed put in
    the align stage's log (kind "stderr") and its module's file and SHA-256 noted (trace kind "hybrid.code"), its value
    checked (hybrids.checked), written as the job's src.srt and src_aligned.json (write_source) and published as a job
    publishes a source (job.publish_source, read in the script job.source_script finds), in the align stage. Raises
    for a comparison that isn't there, a hybrid that gave no source (hybrids.HybridError) or raised, and whatever the
    check or the layer raise."""
    def make(spec: dict, rep: Reporter, d: Path, lang) -> dict:
        rep.stage("align")
        trace.note("stage", id="align", state="active")
        compared = load_json(out / "compare.json") or {}
        if "comparison" not in compared:
            raise ValueError("the two sources weren't compared, so no hybrid can be made of them: "
                             + (compared.get("skipped") or compared.get("error") or "compare.json isn't there"))
        sides = [load_json(out / v / "src_aligned.json") for v in VARIANTS]
        try:
            answer, printed = hybrids.call(name, *sides, compared["comparison"], lang.code)
        except hybrids.HybridError as e:
            for line in e.log:
                rep.log("align", line, "stderr")
            raise
        for line in printed:
            rep.log("align", line, "stderr")
        trace.note("hybrid.code", function=name, file=answer.get("file"), sha256=answer.get("sha256"))
        if "error" in answer:
            raise hybrids.HybridError(answer["error"])
        value = hybrids.checked(answer["source"], lang.code)
        write_source({**value, "lang": lang.code}, d)
        rep.log("align", f"{name}: {len(value['cues'])} lines, {sum(len(c['words']) for c in value['cues'])} words")
        # in the script its lines are in, as job.make_source decides a source's, so a Chinese hybrid's layer records it
        lang = langs.in_script(lang, job.source_script(lang, d))
        return job.publish_source(spec, rep, d, lang, json.loads((d / "src_aligned.json").read_text()), HYBRID,
                                  {"hybrid": name})
    return make


def write_source(value: dict, d: Path) -> None:
    """d/src.srt, a line for each of the source's (hybrids.py's contract) at its own times (start and end less its
    offset), and d/src_aligned.json, the value."""
    import pysubs2
    subs = pysubs2.SSAFile()
    for line in value["cues"]:
        own = [round((line[t] - line["offset"]) * 1000) for t in ("start", "end")]
        subs.append(pysubs2.SSAEvent(start=own[0], end=own[1], text=line["text"].replace("\n", "\\N")))
    subs.save(str(d / "src.srt"), format_="srt")
    (d / "src_aligned.json").write_text(json.dumps(value, ensure_ascii=False, indent=1))


def next_job(run_dir: Path) -> int:
    """The n of the run's next job directory, job.<n>: one more than the last's."""
    return 1 + max((int(p.name[4:]) for p in Path(run_dir).glob("job.*") if p.name[4:].isdigit()), default=0)


def job_dict(run_dir: Path, n: int, variant: str, options: dict) -> dict:
    """A new entry's job, as serve.py documents it, on the run's inputs: the supplied source subtitles only in the
    "subtitles" variant, no size claims, not free."""
    inputs = run_dir / "inputs"
    files = {"audio": inputs / "audio.opus", "tr_subs": inputs / "tr.subs"}
    if variant == "subtitles":
        files["src_subs"] = inputs / "src.subs"
    return {"kind": "entry", "formatVersion": job.FORMAT_VERSION, "key": KEY, "job_id": f"{run_dir.name}/job.{n}/{variant}",
            "lang": options["lang"],
            **{k: options[k] for k in ("target", "targetRegion", "trLanguage") if k in options},
            "inputs": {name: path.as_uri() for name, path in files.items() if path.exists()}}


def run_variant(spec: dict, d: Path, lang, paid: Path, emissions: Path, *, aligner=None, local_align=True,
                make=None, offline=False) -> str | None:
    """One job in `d`, recorded, as job.run sequences a new entry's: its source (job.make_source's, or make(spec, rep,
    d, lang)'s: a hybrid's), then its translations (the supplied subtitles' when it has any, and a gloss), then `done`;
    or `failed`, with what stopped it. The CTC emissions are
    carried in from `emissions` and back. What goes wrong after that (keeping the emissions, unsealing the layers) is
    `failed` for a job that hadn't ended, and otherwise a warning in its log; it never stops the run. Returns the error
    of a job that failed, else None. offline: as run takes it."""
    epoch_ns, started = time.time_ns(), time.monotonic()  # one epoch for the events and started.json
    rep, ended, error = FileReporter(d, started), False, None
    # The trace's recording opens just after, so its notes' `at` trail the events' by under a millisecond.
    with trace.recording(d):
        (d / "started.json").write_text(json.dumps({
            "at": datetime.fromtimestamp(epoch_ns / 1e9, timezone.utc).isoformat(timespec="milliseconds"),
            "epoch_ms": epoch_ns // 1_000_000}))
        try:
            # supplied subtitles are aligned, and a transcript with no word times of its own (Lang.times "aligner")
            aligned = "src_subs" in spec["inputs"] or getattr(lang, "times", None) == "aligner"
            if aligned:
                carry_emissions(emissions, d)
            with job.job_caches(d, paid), credentials.offline() if offline else contextlib.nullcontext():
                job.check_format(spec)
                job.job_languages(spec)
                if aligner is None and (local_align or offline) and aligned:
                    from ..align import make_aligner
                    aligner = make_aligner(lang, remote=False)
                wanted = ["subtitles", "gloss"] if spec["inputs"].get("tr_subs") else ["gloss"]
                source = job.make_source(spec, rep, d, lang, aligner=aligner) if make is None else \
                    make(spec, rep, d, lang)
                job.add_translations(spec, rep, d, lang, source, wanted)
            rep.send({"type": "done"}, alone=True)
            ended = True
        except Exception as e:
            traceback.print_exc()
            rep.send(failed(e), alone=True)
            ended, error = True, error_text(e)
        finally:
            for stage, what, step in (("align", "the CTC emissions could not be kept", lambda: keep_emissions(d, emissions)),
                                      ("influence", "the layers could not be unsealed", lambda: unseal_layers(d))):
                try:
                    step()
                except Exception as e:
                    traceback.print_exc()
                    if ended:
                        rep.log(stage, f"{what}: {error_text(e)}", "warn")
                    else:
                        rep.send(failed(e), alone=True)
                        ended, error = True, error_text(e)
    return error


def failed(e: Exception) -> dict:
    """The `failed` event for e, as job.report_job sends it."""
    return {"type": "failed", "error": error_text(e), **({"code": e.code} if isinstance(e, Refused) else {})}


def audio_id(wav: Path) -> str:
    """The audio's own name for what is computed from it: the first 16 hex digits of its SHA-256."""
    digest = hashlib.sha256()
    with wav.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()[:16]


def carry_emissions(emissions: Path, d: Path) -> None:
    """The emissions computed before from this audio (emissions/emissions_*.pt) copied into `d`, dated ahead
    (EMISSIONS_AHEAD_S) so that alignment takes them: align.emissions checks only that they are newer than the audio
    and were made for the same columns, the same cut of the audio for the model and the same layout of the table, not
    which audio they were made from, so they are kept by that audio (audio_id)."""
    ahead = time.time() + EMISSIONS_AHEAD_S
    for kept in emissions.glob("emissions_*.pt"):
        shutil.copyfile(kept, d / kept.name)
        os.utime(d / kept.name, (ahead, ahead))


def keep_emissions(d: Path, emissions: Path) -> None:
    """The emissions alignment left in `d` copied back to `emissions`, for the next run."""
    for kept in d.glob("emissions_*.pt"):
        emissions.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(kept, emissions / kept.name)


def unseal_layers(d: Path) -> None:
    """Each layer the job uploaded, layers/<role>.lse, written unsealed as layers/<role>.json."""
    for sealed in (d / "layers").glob("*.lse"):
        sealed.with_suffix(".json").write_text(json.dumps(unseal(sealed.read_bytes(), KEY), ensure_ascii=False, indent=1))
