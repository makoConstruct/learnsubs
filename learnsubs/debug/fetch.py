"""A job the deployed site ran, as a run the debugger opens: its debug artefact (learnsubs/artefact.py, stored by
job.run when the job ended) fetched and opened with the film's key by web/scripts/debug-artefact.ts (run with the main
checkout's env file, for its deploy key, as relay_client.grant runs debug-grant.ts), unpacked as the run's job
directory, with the audio the job had extracted again from the local film (its track, whole), and a bundle built from
them as a local run's is.

    python -m learnsubs.debug FILM --job=ID     the run work/debug/job-<ID> (or --run=NAME), with one more job.<n>
    python -m learnsubs.debug jobs [N]          the latest N jobs (20), newest first

--env=FILE names another deployment by its PUBLIC_CONVEX_URL and CONVEX_DEPLOY_KEY (a local backend, say).

The film must be the file the job was made from: only its key opens the artefact. The variant is named by the source
the job made or added to: "subtitles" (supplied and aligned) or "transcript"."""
import json
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from .. import artefact
from . import bundle, inputs
from .inputs import WEB
from .launch import main_checkout, slug
from .relay_client import PROD_CONVEX
from .run import next_job

# As relay_client.GRANT_SCRIPT: the env file sourced, then the script run with the arguments.
SCRIPT = ('set -a; . "$1"; set +a; shift; : "${PUBLIC_CONVEX_URL:=' + PROD_CONVEX + '}"; export PUBLIC_CONVEX_URL; '
          'exec node --import tsx scripts/debug-artefact.ts "$@"')


class FetchError(RuntimeError):
    """A job that could not be fetched, saying why."""


def script(*args: str, env_file: Path | None = None) -> str:
    """debug-artefact.ts's output for `args`; FetchError with what it said when it fails."""
    env_file = Path(env_file) if env_file else main_checkout() / "env"
    if not env_file.is_file():
        raise FetchError(f"a job is read with the deploy key in {env_file}, which isn't there")
    try:
        done = subprocess.run(["sh", "-c", SCRIPT, "sh", str(env_file), *args], cwd=WEB, capture_output=True, text=True,
                              timeout=300)
    except (OSError, subprocess.SubprocessError) as e:
        raise FetchError(f"{type(e).__name__}: {e}") from None
    if done.returncode:
        said = [line for line in done.stderr.splitlines() if line.strip()]
        raise FetchError(said[-1][:500] if said else f"debug-artefact.ts exited {done.returncode}")
    return done.stdout


def jobs(limit: int = 20, *, env_file: Path | None = None) -> list[dict]:
    """The deployment's latest jobs, newest first (web/convex/debug.ts `jobs`)."""
    return [json.loads(line) for line in script("list", str(limit), env_file=env_file).splitlines() if line.strip()]


def job_line(j: dict) -> str:
    when = datetime.fromtimestamp(j["created"] / 1000, timezone.utc).strftime("%Y-%m-%d %H:%M")
    return "  ".join(str(p) for p in (j["id"], when, f"{j['status']:<7}", f"{j['kind']:<9}", j.get("lang") or "",
                                       j.get("title") or "", j.get("error") or "") if p != "")


def variant_of(about: dict, spec: dict) -> str:
    """The variant a job's directory is read as: by the source it made or added to, else by whether it was given
    spoken-language subtitles."""
    kind = about.get("sourceKind")
    return kind if kind in ("subtitles", "transcript") else "subtitles" if "src_subs" in (spec.get("inputs") or {}) \
        else "transcript"


def fetch(film: Path, job_id: str, runs: Path, name: str | None = None, *, env_file: Path | None = None,
          say=lambda line: None) -> tuple[Path, int]:
    """Makes job `job_id` a job of the run runs/<name> ("job-<id>" unless named) and builds its bundle; returns the run's
    directory and the job's number. FetchError when the job, its artefact or the film's key isn't there."""
    film = Path(film).expanduser().resolve()
    if not film.is_file():
        raise FetchError(f"{film} isn't a file")
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "artefact.json"
        script(job_id, str(film), str(out), env_file=env_file)
        got = json.loads(out.read_text(encoding="utf-8"))
    about, packed = got["job"], got["artefact"]
    spec = packed.get("job") or {} if isinstance(packed, dict) else {}
    run_dir = Path(runs) / (name or f"job-{slug(job_id)}")
    run_dir.mkdir(parents=True, exist_ok=True)
    # The job's audioTrack is the browser's number for it, from 1 among the film's audio tracks (mediabunny's
    # InputTrack.number); ffmpeg's 0:a:N, which inputs.extract takes, is from 0.
    ins, track = run_dir / "inputs", max(0, (about.get("audioTrack") or 1) - 1)
    st = film.stat()
    stat = {"size": st.st_size, "mtime_ns": st.st_mtime_ns}
    before = bundle.load_json(run_dir / "run.json") or {}
    tracks = bundle.load_json(ins / "tracks.json")
    if not (tracks and before.get("stat") == stat and (ins / "audio.wav").is_file()):
        say(f"extracting audio track {track} of {film.name}")
        tracks = inputs.probe(film)
        try:
            inputs.extract(film, ins, audio_track=track, src_subs=None, tr_subs=None, clip=None)
        except (ValueError, OSError, subprocess.SubprocessError) as e:
            raise FetchError(f"the job's audio could not be extracted from {film.name}: {e}") from None
        bundle.write_json(ins / "tracks.json", tracks)

    n, variant = next_job(run_dir), variant_of(about, spec)
    d = run_dir / f"job.{n}" / variant
    d.mkdir(parents=True)
    try:
        names = artefact.unpack(packed, d)
    except ValueError as e:
        raise FetchError(str(e)) from None
    say(f"job {about['id']} ({about['status']}, {about['kind']}): {len(names)} files in {d}")
    for left in packed.get("left_out") or []:
        say(f"  left out of the artefact (too large): {left}")
    (d / "job.json").write_text(json.dumps(spec, ensure_ascii=False, indent=1), encoding="utf-8")
    options = {**{k: about[k] for k in ("lang", "target", "targetRegion", "trLanguage") if about.get(k)},
               "source": variant, "hybrid": None, "relay": False, "align": None}
    bundle.write_json(run_dir / "run.json", {
        "film": {"path": str(film), "length_ms": tracks.get("duration_ms"), "clip": None}, "stat": stat,
        "options": options, "git": deployed(d),
        "engines": packed.get("engines") or {}, "launch": None, "job": about})
    bundle.build(run_dir, n, state="failed" if about["status"] == "failed" else "done")
    return run_dir, n


def deployed(d: Path) -> dict:
    """The deployed pipeline's commit, as the job's layer events carry it (serve.built), for run.json's `git`: unknown
    for a job from before they did, or one that published nothing."""
    events = d / "events.jsonl"
    lines = events.read_text(encoding="utf-8").splitlines() if events.is_file() else []
    commit = next((e["commit"] for e in map(json.loads, filter(None, lines)) if e.get("commit")), None)
    if not commit:
        return {"commit": None, "dirty": None}
    return {"commit": commit.removesuffix("-dirty"), "dirty": commit.endswith("-dirty")}


def main(film: Path, job_id: str, runs: Path, name: str | None, out=sys.stdout, *, env_file: Path | None = None) -> int:
    try:
        run_dir, n = fetch(film, job_id, runs, name, env_file=env_file, say=lambda line: print(line, file=out, flush=True))
    except FetchError as e:
        print(f"refused: {e}", file=sys.stderr)
        return 1
    made = run_dir / f"bundle.{n}"
    problems = bundle.validate(made)
    print(f"bundle {made}", file=out)
    print("valid" if not problems else "problems:\n" + "\n".join(f"  {p}" for p in problems), file=out, flush=True)
    return 0 if not problems else 1


def list_main(argv: list[str], out=sys.stdout) -> int:
    env = next((Path(a[6:]) for a in argv if a.startswith("--env=")), None)
    argv = [a for a in argv if not a.startswith("--env=")]
    try:
        for j in jobs(int(argv[0]) if argv else 20, env_file=env):
            print(job_line(j), file=out)
    except (FetchError, ValueError) as e:
        print(f"refused: {e}", file=sys.stderr)
        return 1
    return 0
