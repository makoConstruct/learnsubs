"""The learnsub debugger: runs the job's own code on a local film, keeping every stage's output as a bundle (see
docs/superpowers/specs/2026-11-15-learnsub-debugger-design.md).

    python -m learnsubs.debug FILM [options]    a run: the tracks chosen as the Get page chooses them, with the
                                                options' changes; --confirm prints that choice and stops
    python -m learnsubs.debug serve [--port=N]  the server the /debug page reads runs from (server.py)

A run prints its stages as they change, then its bundle, what validate found wrong with it and what it spent; it exits
0 when it ended done and its bundle is sound, else 1. The paid calls use OPENROUTER_API_KEY from the environment
(uv run --env-file .env python -m learnsubs.debug ...). Runs are kept in work/debug/<run>/; --run=NAME on a run that is
there runs it again, paying only for requests that changed."""
import argparse
import json
import sys
import time
from pathlib import Path

from . import bundle, launch


NONE = "none"


def subtitles(value: str):
    """--src-subs/--tr-subs: a track's number, "none", or a file."""
    if value == NONE:
        return NONE
    if value.isdigit():
        return int(value)
    return str(Path(value).expanduser().resolve())


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="python -m learnsubs.debug", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("film", type=Path, help="the film (any file ffmpeg reads)")
    p.add_argument("--lang", help="the spoken language (default: the chosen audio's)")
    p.add_argument("--native", help="the viewer's own language (default en)")
    p.add_argument("--learning", help="the language being learned (default: --lang)")
    p.add_argument("--originals", type=lambda v: [c for c in v.split(",") if c],
                   help="the languages the work was made in, as ja,en: without them a film with audio in two languages "
                        "may be a dub, and no spoken-language subtitles are chosen")
    p.add_argument("--audio-track", dest="audioTrack", type=int, metavar="N", help="the audio track, from 0")
    p.add_argument("--src-subs", dest="srcSubs", type=subtitles, metavar="N|FILE|none",
                   help="the spoken-language subtitles: a track's number among the film's subtitles, from 0, a file, "
                        "or none")
    p.add_argument("--tr-subs", dest="trSubs", type=subtitles, metavar="N|FILE|none",
                   help="the translation subtitles, likewise")
    p.add_argument("--tr-language", dest="trLanguage",
                   help="the translation subtitles' language (default: its track's, else --native)")
    p.add_argument("--target", help="the gloss's language (default: --native)")
    p.add_argument("--source", choices=launch.SOURCES,
                   help="the source made: from the supplied subtitles, transcribed, or both (default: subtitles when "
                        "spoken-language subtitles are chosen, else transcript)")
    p.add_argument("--from", dest="from_", type=float, metavar="S", help="the clip's start, in seconds")
    p.add_argument("--to", type=float, metavar="S", help="the clip's end, in seconds")
    p.add_argument("--run", help="the run's name (default: the film's name); an existing run is run again")
    p.add_argument("--runs", type=Path, help="where runs are kept (default: work/debug)")
    p.add_argument("--confirm", action="store_true", help="print the choice of tracks as JSON and stop")
    p.add_argument("--local-align", dest="localAlign", action="store_true",
                   help="align the supplied subtitles on this machine's CPU (about half the audio's length). For now "
                        "this is also what happens without it: there is no Modal token here and the relayed aligner "
                        "isn't built yet")
    p.add_argument("--hybrid", metavar="module:function", help="a function making a third source from both (not "
                                                                  "built yet)")
    p.add_argument("--relay", action="store_true", help="make the paid calls through prod's relay (not built yet)")
    p.add_argument("--cap", type=float, metavar="USD", help="the relay grant's cap (with --relay)")
    return p


def asked(args: argparse.Namespace) -> dict:
    """What the flags given ask, by launch's names; what wasn't given is left out."""
    given = {k.rstrip("_"): v for k, v in vars(args).items() if k not in ("film", "runs", "confirm")}
    return {k: None if v == NONE else v for k, v in given.items() if v is not None and v is not False}


class Progress:
    """Each stage's change of state as a line on `out`: when (s from the start), which, its state, spend and error."""

    def __init__(self, out, run_dir: Path):
        self.out, self.run_dir, self.started, self.states = out, run_dir, time.monotonic(), None

    def __call__(self, manifest: dict) -> None:
        if self.states is None:
            self.states = {}
            print(f"run {manifest['run']} {manifest['n']} in {self.run_dir}", file=self.out, flush=True)
        for s in manifest["stages"]:
            key = (s["id"], s["variant"], s["translation"])
            if s["state"] == self.states.get(key, "pending"):
                continue
            self.states[key] = s["state"]
            label = "/".join(p for p in (s["variant"], s["translation"], s["id"]) if p)
            line = f"{time.monotonic() - self.started:7.1f}s  {label:<30} {s['state']}"
            if s["usd"]:
                line += f"  ${s['usd']:.4f}"
            if s["error"]:
                line += f"  {s['error']}"
            print(line, file=self.out, flush=True)


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else list(argv)
    if argv[:1] == ["serve"]:
        from . import server
        return server.main(argv[1:])
    args = parser().parse_args(argv)
    out = sys.stdout  # the terminal's: while the job runs, sys.stdout is its log (report.LogLines)
    runs = (args.runs or launch.default_runs()).resolve()
    want = asked(args)
    try:
        planned = launch.plan(args.film, want, runs)
    except launch.Refused as e:
        if args.confirm and e.select is not None:
            print(json.dumps(e.select, ensure_ascii=False, indent=1), file=out)
        print(f"refused: {e}", file=sys.stderr)
        return 1
    if args.confirm:
        print(json.dumps(planned["select"], ensure_ascii=False, indent=1), file=out)
        return 0
    started = time.monotonic()
    run = launch.Launch(planned, on_build=Progress(out, planned["run_dir"])).start()
    try:
        run.watch()
    except KeyboardInterrupt:
        run.build("failed")
        print("interrupted", file=sys.stderr)
        return 130
    manifest = bundle.load_json(run.bundle / "manifest.json") if run.bundle else None
    problems = bundle.validate(run.bundle) if run.bundle else ["no bundle was made"]
    spent = sum(s["usd"] for s in manifest["stages"]) if manifest else 0.0
    if run.error:
        print(f"error: {run.error}", file=out)
    print(f"bundle {run.bundle}", file=out)
    print("valid" if not problems else "problems:\n" + "\n".join(f"  {p}" for p in problems), file=out)
    print(f"{run.state} in {time.monotonic() - started:.1f}s, spent ${spent:.4f}", file=out, flush=True)
    return 0 if run.state == "done" and not problems else 1


if __name__ == "__main__":
    sys.exit(main())
