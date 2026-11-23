"""The learnsub debugger: runs the job's own code on a local film, keeping every stage's output as a bundle (see
docs/superpowers/specs/2026-11-15-learnsub-debugger-design.md).

    python -m learnsubs.debug FILM [options]    a run: the tracks chosen as the Get page chooses them, with the
                                                options' changes; --confirm prints that choice and stops
    python -m learnsubs.debug serve [--port=N]  the server the /debug page reads runs from (server.py)
    python -m learnsubs.debug FILM --job=ID     a job the deployed site ran, from the debug artefact it stored, as a
                                                run (fetch.py); FILM is the file the job was made from
    python -m learnsubs.debug jobs [N]          the site's latest N jobs (20) and their IDs

and what a pipeline round reads a run with (docs/superpowers/specs/2026-11-16-pipeline-rounds-design.md), each from
the run's bundle and job directory as they are, as text or --json:

    python -m learnsubs.debug score RUN [--against=prev|N|none]      the scorecard of a job: invariants, what moved
                                                                     against the job before, every number (score.py)
    python -m learnsubs.debug decisions RUN [--rule=NAME]            every decision the stages traced (query.py)
    python -m learnsubs.debug decisions RUN --against=prev|N         those the job makes that an earlier job of the run
                                                                     didn't, and those it no longer makes
    python -m learnsubs.debug disagreements RUN [--kind=K]           the two sources' pairs that aren't equal
    python -m learnsubs.debug show RUN --at=M:SS [--span=S]          everything at a moment, in time order
    python -m learnsubs.debug corpus list | run [NAMES] | score | decisions
                                                                     the film list (corpus.json beside the films), each
                                                                     film run from both sources, every film's score,
                                                                     and the rules' decisions film by film (corpus.py)

A run first prints the choice it will start on (each decision, its rule, and whether a flag changed it) and, at a
terminal, asks before it starts (--yes doesn't). It prints its stages as they change, then its bundle, what validate found wrong with it and what it spent; it exits
0 when it ended done and its bundle is sound, else 1. The paid calls use OPENROUTER_API_KEY from the environment
(uv run --env-file .env python -m learnsubs.debug ...), or with --relay the deployed site's key, through the relay on
the pipeline's Modal app, under a grant minted with the deploy key in the main checkout's env file (relay_client.py).
Runs are kept in work/debug/<run>/; --run=NAME on a run that is there runs it again, paying only for requests that
changed. With --offline nothing is paid for: a request whose answer isn't in the run's cache is not sent, and the
stage that needed it fails, saying how many weren't there (run.run's offline)."""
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
    p.add_argument("--stated", type=lambda v: [c for c in v.split(",") if c],
                   help="the languages Wikidata states the work was made in (its original languages), as yue: they "
                        "decide over --originals whether the audio is a dub")
    p.add_argument("--made-in", dest="madeIn", type=lambda v: [c for c in v.split(",") if c], metavar="QIDS",
                   help="the work's countries of origin, by Wikidata id, as Q8646 (Hong Kong): they choose between a "
                        "simplified and a traditional Chinese track")
    p.add_argument("--audio-track", dest="audioTrack", type=int, metavar="N", help="the audio track, from 0")
    p.add_argument("--src-subs", dest="srcSubs", type=subtitles, metavar="N|FILE|none",
                   help="the spoken-language subtitles: a track's number among the film's subtitles, from 0, a file, "
                        "or none")
    p.add_argument("--tr-subs", dest="trSubs", type=subtitles, metavar="N|FILE|none",
                   help="the translation subtitles, likewise")
    p.add_argument("--tr-language", dest="trLanguage",
                   help="the translation subtitles' language (default: its track's, else --native)")
    p.add_argument("--target", help="the gloss's language (default: --native)")
    p.add_argument("--target-region", dest="targetRegion",
                   help="the region in whose words the gloss is written, one of --target's (TW, of zh; default: none, "
                        "the language's own)")
    p.add_argument("--source", choices=launch.SOURCES,
                   help="the source made: from the supplied subtitles, transcribed, or both (default: subtitles when "
                        "spoken-language subtitles are chosen, else transcript)")
    p.add_argument("--from", dest="from_", type=float, metavar="S", help="the clip's start, in seconds")
    p.add_argument("--to", type=float, metavar="S", help="the clip's end, in seconds")
    p.add_argument("--run", help="the run's name (default: the film's name); an existing run is run again")
    p.add_argument("--runs", type=Path, help="where runs are kept (default: work/debug)")
    p.add_argument("--job", metavar="ID",
                   help="open a job the deployed site ran, from the debug artefact it stored, and run nothing: FILM is "
                        "the file it was made from, whose key opens it; read with the deploy key in the main "
                        "checkout's env file")
    p.add_argument("--env", type=Path, metavar="FILE",
                   help="with --job: the env file whose PUBLIC_CONVEX_URL and CONVEX_DEPLOY_KEY name the deployment "
                        "(default: the main checkout's env, the deployed site's)")
    p.add_argument("--confirm", action="store_true", help="print the choice of tracks as JSON and stop")
    p.add_argument("--yes", action="store_true", help="start without asking (it never asks when stdin isn't a terminal)")
    p.add_argument("--local-align", dest="localAlign", action="store_true",
                   help="with --relay, align the supplied subtitles on this machine's CPU (about half the audio's "
                        "length) rather than on the CTC app through the relay; without --relay they always are, as "
                        "there is no Modal token here")
    p.add_argument("--hybrid", metavar="module:function",
                   help="with --source=both: a function making a third source from both and their comparison, run "
                        "as a third variant with its own translations (its contract: learnsubs/debug/hybrids.py; "
                        "learnsubs.debug.hybrids:trivial is an example)")
    p.add_argument("--relay", action="store_true",
                   help="make the paid calls with the deployed site's key, through the relay on the pipeline's Modal "
                        "app, under a grant minted with the deploy key in the main checkout's env file; its spend "
                        "counts toward the site's hourly cap")
    p.add_argument("--offline", action="store_true",
                   help="pay for nothing: a paid answer that isn't in the run's cache (paid/) is not asked for, and the "
                        "stage that needed it fails, saying how many weren't there; supplied subtitles are aligned on "
                        "this machine's CPU. Not with --relay")
    p.add_argument("--cap", type=float, metavar="USD", help="with --relay: the grant's cap (default 5, at most 50)")
    p.add_argument("--minutes", type=float, metavar="N",
                   help="with --relay: how long the grant lasts (default 60, at most 240)")
    return p


def asked(args: argparse.Namespace) -> dict:
    """What the flags given ask, by launch's names; what wasn't given is left out."""
    given = {k.rstrip("_"): v for k, v in vars(args).items() if k not in ("film", "runs", "confirm", "yes", "job", "env")}
    return {k: None if v == NONE else v for k, v in given.items() if v is not None and v is not False}


# The decisions a run starts on: what the line calls each, its key in select's data and the flag that changes it.
SHOWN = (("language", "lang", "--lang"), ("audio track", "audioTrack", "--audio-track"),
         ("spoken-language subtitles", "srcSubs", "--src-subs"), ("translation subtitles", "trSubs", "--tr-subs"),
         ("source", "source", "--source"))


def shown(sel: dict, key: str, value) -> str:
    """A decision's value as the user would name it: a track by its number, language and name; a file by its path."""
    if value is None:
        return "none"
    kind = {"audioTrack": "audio", "srcSubs": "text", "trSubs": "text"}.get(key)
    if kind and isinstance(value, int):
        t = sel["tracks"][kind][value]
        return " ".join(p for p in (str(value), t["language"] or "untagged", t["name"] and repr(t["name"])) if p)
    return str(value)


def choice_lines(sel: dict) -> list[str]:
    """One line per decision the run starts on: its value, and the rule that decided it or the flag that changed it
    (with what the site would have taken)."""
    d, changed, chosen = sel["decisions"], sel["overrides"], sel["chosen"]
    out = []
    for label, key, flag in SHOWN:
        value = shown(sel, key, chosen[key])
        if key == "source":
            site = "subtitles" if chosen["srcSubs"] is not None else "transcript"
            why = f"changed by {flag}; the default: {site}" if key in changed else \
                f"default: {'spoken-language subtitles chosen' if site == 'subtitles' else 'no spoken-language subtitles'}"
        elif key in changed:
            why = f"changed by {flag}" + ("" if key == "lang" else
                                          f"; the site's: {shown(sel, key, d[key]['value'])} by {d[key]['rule']}")
        else:
            why = f"rule {d[key]['rule']}"
        out.append(f"  {label:<26} {value}  ({why})")
    return out


def agreed(args) -> bool:
    """Whether to start: yes with --yes or when stdin isn't a terminal (an agent, a pipe), else as the user answers."""
    if args.yes or not sys.stdin.isatty():
        return True
    try:
        return input("Start? [y/N] ").strip().lower() in ("y", "yes")
    except EOFError:
        return False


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
    if argv[:1] == ["jobs"]:
        from . import fetch
        return fetch.list_main(argv[1:])  # jobs [N] [--env=FILE]
    if argv[:1] == ["score"]:
        from . import score
        return score.main(argv[1:])
    if argv and argv[0] in ("show", "decisions", "disagreements"):
        from . import query
        return {"show": query.main_show, "decisions": query.main_decisions,
                "disagreements": query.main_disagreements}[argv[0]](argv[1:])
    if argv[:1] == ["corpus"]:
        from . import corpus
        return corpus.main(argv[1:])
    args = parser().parse_args(argv)
    out = sys.stdout  # the terminal's: while the job runs, sys.stdout is its log (report.LogLines)
    runs = (args.runs or launch.default_runs()).resolve()
    if args.job:
        from . import fetch
        return fetch.main(args.film, args.job, runs, args.run, out, env_file=args.env)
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
    print(f"{planned['film']}:", *choice_lines(planned["select"]), sep="\n", file=out, flush=True)
    if not agreed(args):
        print("not started", file=out)
        return 1
    return made(planned, out)[0]


def made(planned: dict, out) -> tuple[int, float]:
    """A planned run (launch.plan's) made, its stages printed on `out` as they change, then its bundle, what validate
    found wrong with it and what it spent. Returns the command's exit status (0: it ended done and its bundle is
    sound; 130: interrupted; else 1) and what it spent, in dollars. (corpus.py makes each film with this.)"""
    started = time.monotonic()
    try:
        run = launch.Launch(planned, on_build=Progress(out, planned["run_dir"])).start()
    except launch.Refused as e:  # the relay's grant could not be minted
        print(f"refused: {e}", file=sys.stderr)
        return 1, 0.0
    if planned["options"]["relay"]:
        o = planned["options"]
        print(f"relayed, under a grant of ${o['capUsd']:g} until {o['expires']}; alignment {o['align']}", file=out,
              flush=True)
    try:
        run.watch()
    except KeyboardInterrupt:  # watch has ended the bundle as failed
        print("interrupted", file=sys.stderr)
        return 130, 0.0
    manifest = bundle.load_json(run.bundle / "manifest.json") if run.bundle else None
    problems = bundle.validate(run.bundle) if run.bundle else ["no bundle was made"]
    spent = sum(s["usd"] for s in manifest["stages"]) if manifest else 0.0
    if run.error:
        print(f"error: {run.error}", file=out)
    print(f"bundle {run.bundle}", file=out)
    print("valid" if not problems else "problems:\n" + "\n".join(f"  {p}" for p in problems), file=out)
    print(f"{run.state} in {time.monotonic() - started:.1f}s, spent ${spent:.4f}", file=out, flush=True)
    return (0 if run.state == "done" and not problems else 1), spent


if __name__ == "__main__":
    sys.exit(main())
