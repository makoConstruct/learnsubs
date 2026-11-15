"""The films a pipeline round runs, and the commands over all of them (see
docs/superpowers/specs/2026-11-16-pipeline-rounds-design.md):

    python -m learnsubs.debug corpus list                                      the films, and the coverage map
    python -m learnsubs.debug corpus run [NAMES...] [--offline] [--budget=USD]  each film made from both sources
    python -m learnsubs.debug corpus score [NAMES...]                           every film's scorecard, a row a film

each with --runs=DIR and (list, score) --json.

The list is corpus.json in the films' directory ($LEARNSUBS_MEDIA, else ~/test_media), outside git: {"films": [...]},
one entry a film: "name" (its run's), "film" (the file, from that directory), "lang" (the spoken language), "state"
("held-out": no round has audited it yet, as a new film always is; "tuned": one has, and rules may have been tuned on
it), and optionally "vendor" and "format" (who made its spoken-language subtitles and how they are written: with
"lang", the coverage map's three sides), "notes" (free: what it is there to exercise), and whatever a run of it needs
to be told, by launch.py's names (RUN_OPTIONS: "originals", "srcSubs", "trSubs", "audioTrack", "target", "native",
...; a subtitle file is named from the films' directory). It is the only thing a round keeps, and these commands
never write it: marking a film tuned is the orchestrator's edit.

`run` makes each film named (default: all) from both sources into its run, a new job in the run's directory that
reuses its paid answers, one after another, printing as the single-run command does; it starts no film once the films
before it have spent the budget (--budget; a paid round's is $3 unless it says another, as the design has it), and
says which it didn't run; it ends with `score`'s table. `score`
prints a row a film: its invariants, its headline numbers and what moved the wrong way against the job before, and
exits as `score RUN` does, with the worst of the films (1: an invariant failed, or a film has no run to score; else 2:
a number moved the wrong way past its tolerance; else 0).

Standard library only (a run loads the pipeline, as the single-run command does)."""
import argparse
import json
import os
import sys
from pathlib import Path

from . import reading, score

STATES = ("held-out", "tuned")
ROUND_BUDGET_USD = 3.0  # what a round's paid runs may spend unless the owner sets another (the design's "Budget")
# What an entry may tell its run, by launch.py's names. Not the run's name, its source (both), nor how it is paid.
RUN_OPTIONS = ("lang", "native", "learning", "originals", "audioTrack", "srcSubs", "trSubs", "trLanguage", "target",
               "from", "to", "localAlign")
FIELDS = ("name", "film", "state", "vendor", "format", "notes", *RUN_OPTIONS)


class BadList(ValueError):
    """A film list that can't be read, or isn't one; the message says what is wrong, to the user."""


def media_dir() -> Path:
    """Where the films and their list are: $LEARNSUBS_MEDIA, else ~/test_media."""
    return Path(os.environ.get("LEARNSUBS_MEDIA") or "~/test_media").expanduser()


def load(media: Path | None = None) -> list[dict]:
    """The film list's entries, in order, each checked: a name that can be a run's, a film, a language, a state.
    Raises BadList."""
    path = (media or media_dir()) / "corpus.json"
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except OSError as e:
        raise BadList(f"no film list at {path} ({type(e).__name__}): it is {{\"films\": [...]}}, an entry a film "
                      "(python -m learnsubs.debug corpus --help)") from None
    except ValueError as e:
        raise BadList(f"{path} isn't JSON: {e}") from None
    films = value.get("films") if isinstance(value, dict) else value
    if not isinstance(films, list):
        raise BadList(f"{path} has no list of films")
    seen = set()
    for k, f in enumerate(films):
        where = f"{path}: film {k + 1}" + (f" ({f['name']})" if isinstance(f, dict) and isinstance(f.get("name"), str) else "")
        if not isinstance(f, dict):
            raise BadList(f"{where} isn't an object")
        for key in ("name", "film", "lang"):
            if not isinstance(f.get(key), str) or not f[key]:
                raise BadList(f"{where} has no {key}")
        if f.get("state") not in STATES:
            raise BadList(f"{where}: its state is {f.get('state')!r}, not {' or '.join(STATES)}")
        if unknown := sorted(set(f) - set(FIELDS)):
            raise BadList(f"{where} has {', '.join(unknown)}, which no run takes (it takes: {', '.join(RUN_OPTIONS)})")
        if f["name"] in seen:
            raise BadList(f"{where} is in the list twice")
        seen.add(f["name"])
    return films


def named(films: list[dict], names: list[str]) -> list[dict]:
    """The entries named, in the list's order (all of them, with no names). Raises BadList for a name not in it."""
    if unknown := [n for n in names if n not in {f["name"] for f in films}]:
        raise BadList(f"not in the film list: {', '.join(unknown)} (it has: {', '.join(f['name'] for f in films)})")
    return [f for f in films if not names or f["name"] in names]


def film_path(entry: dict, media: Path) -> Path:
    return media / entry["film"]


def asked(entry: dict, media: Path, offline: bool = False) -> dict:
    """What a run of the entry's film is asked (launch.plan's `asked`): both sources, in its own run, with what the
    entry says of it; a subtitle file it names is in the films' directory."""
    out = {"run": entry["name"], "source": "both", **{k: entry[k] for k in RUN_OPTIONS if k in entry}}
    for k in ("srcSubs", "trSubs"):
        if isinstance(out.get(k), str):
            out[k] = str(media / out[k])
    return {**out, **({"offline": True} if offline else {})}


def newest_job(runs: Path, name: str) -> int | None:
    return reading.newest(runs / name) if (runs / name).is_dir() else None


# list.

def listing(films: list[dict], media: Path, runs: Path) -> dict:
    """The films as `list` says them: each with whether its file is there (`missing`) and its run's newest job
    (`job`, None before its first), and the coverage map: [{"lang", "vendor", "format", "tuned": [names],
    "held-out": [names]}], a row for each language, vendor and format a film has."""
    rows = [{**f, "missing": not film_path(f, media).is_file(), "job": newest_job(runs, f["name"])} for f in films]
    cells = {}
    for f in films:
        cell = cells.setdefault((f["lang"], f.get("vendor") or "?", f.get("format") or "?"),
                                {state: [] for state in STATES})
        cell[f["state"]].append(f["name"])
    coverage = [{"lang": lang, "vendor": vendor, "format": format, **cell}
                for (lang, vendor, format), cell in sorted(cells.items())]
    return {"media": str(media), "runs": str(runs), "films": rows, "coverage": coverage}


def listing_text(found: dict) -> str:
    out = [f"{len(found['films'])} films in {found['media']} (runs in {found['runs']})", "",
           f"{'name':<28} {'state':<9} {'lang':<5} {'vendor':<14} {'format':<12} {'job':<5} film"]
    for f in found["films"]:
        file = Path(f["film"]).name
        out.append(f"{f['name']:<28} {f['state']:<9} {f['lang']:<5} {f.get('vendor') or '?':<14} "
                   f"{f.get('format') or '?':<12} {f['job'] if f['job'] is not None else '-':<5} "
                   + ("MISSING: " if f["missing"] else "") + (file if len(file) <= 40 else file[:37] + "..."))
        if f.get("notes"):
            out += score.wrapped(" " * 29, f["notes"].split(" "), sep=" ")
    out += ["", "COVERAGE (language, vendor and subtitle format: the films a round has audited, and those waiting)",
            f"{'lang':<5} {'vendor':<14} {'format':<12} tuned / held-out"]
    for c in found["coverage"]:
        out.append(f"{c['lang']:<5} {c['vendor']:<14} {c['format']:<12} "
                   f"{len(c['tuned'])} tuned{': ' + ', '.join(c['tuned']) if c['tuned'] else ''}; "
                   f"{len(c['held-out'])} held-out{': ' + ', '.join(c['held-out']) if c['held-out'] else ''}")
    if missing := [f["name"] for f in found["films"] if f["missing"]]:
        out += ["", f"MISSING film files: {', '.join(missing)}"]
    return "\n".join(out)


# score.

def scores(films: list[dict], runs: Path) -> dict:
    """Every film's scorecard against its job before: {"films": [{"name", "state", "status", "card" (score.scored's;
    None for a film with no run to score), "error" (why there is none)}], "status": the worst of them}."""
    rows = []
    for f in films:
        try:
            card = score.scored(reading.find(f["name"], runs))
            rows.append({"name": f["name"], "state": f["state"], "status": card["status"], "card": card, "error": None})
        except reading.NoRun as e:
            rows.append({"name": f["name"], "state": f["state"], "status": 1, "card": None, "error": str(e)})
    statuses = [r["status"] for r in rows]
    return {"films": rows, "status": 1 if 1 in statuses else 2 if 2 in statuses else 0}


def pair(c: dict, part: str, name: str, keys=("subtitles", "transcript"), share=False) -> str:
    """A number of both sources (or of both sources' supplied translation) as S/T; "-" where a source hasn't it."""
    values = [(c[part].get(k) or {}).get(name) for k in keys]
    said = [("-" if v is None else f"{100 * v:.0f}" if share else f"{v:g}") for v in values]
    return "/".join(said) + ("%" if share and any(v is not None for v in values) else "")


def scores_text(found: dict) -> str:
    """A row a film, about 120 columns: its invariants, headline numbers (S/T: the subtitles source and the
    transcript), spend, and what moved against the job before; under it, each invariant it fails and each number
    that moved the wrong way past its tolerance."""
    head = (f"{'film':<22} {'state':<8} {'job':>6} {'inv.':<6} {'lines':>7} {'<0.5 s':>6} {'no en':>5} "
            f"{'differ':>6} {'heard':>6} {'p90':>4} {'starts':>7} {'spent':>6}  vs the job before")
    out = [head, f"{'':<22} {'':<8} {'(prev)':>6} {'':<6} {'S/T':>7} {'S/T':>6} {'S/T':>5} {'':>6} {'':>6} {'ms':>4} "
                 f"{'S/T':>7}"]
    for row in found["films"]:
        c = row["card"]
        if c is None:
            out.append(f"{row['name'][:22]:<22} {row['state']:<8} {'-':>6} no run: nothing to score")
            continue
        versus, cmp = c.get("against"), c["compare"] or {}
        failed = [i for i in c["invariants"] if not i["pass"]]
        agree = cmp.get("starts_agree") or {}
        moved = "no job before" if not versus else "not compared" if not versus["comparable"] else \
            f"{len(versus['worse'])} worse, {len(versus['better'])} better" if versus["worse"] or versus["better"] else "same"
        heard = "-" if cmp.get("heard_frac") is None else f"{100 * cmp['heard_frac']:.1f}%"
        starts = "/".join("-" if not agree.get(v) else f"{100 * agree[v]['share']:.0f}" for v in ("subtitles", "transcript"))
        out.append(
            f"{row['name'][:22]:<22} {row['state']:<8} {str(c['job']) + (' (' + str(versus['job']) + ')' if versus else ''):>6} "
            f"{'pass' if not failed else 'FAIL ' + str(len(failed)):<6} {pair(c, 'sources', 'lines'):>7} "
            f"{pair(c, 'sources', 'under_short'):>6} "
            f"{pair(c, 'translations', 'no_translation', ('subtitles/subtitles', 'transcript/subtitles')):>5} "
            f"{score.number(cmp.get('disagreements')) if cmp else '-':>6} {heard:>6} "
            f"{score.number(cmp.get('dt_abs_p90_ms')) if cmp else '-':>4} {starts:>7} "
            f"{'$' + format(c['spend']['total'], '.2f'):>6}  {moved}")
        for i in failed:
            out.append(f"    FAIL  {i['name']} ({len(i['detail'])}): {i['detail'][0] if i['detail'] else ''}"[:160])
        for w in (versus or {}).get("worse") or []:
            out.append(f"    worse {w['key']} {score.number(w['before'])} -> {score.number(w['now'])} "
                       f"({w['better']} is better, tolerance {score.number(w['tolerance'])})")
        for why in ((versus or {}).get("why") or []) if versus and not versus["comparable"] else []:
            out.append(f"    not compared: {why}")
    worst = {0: "ok", 1: "an invariant failed, or a film has no run", 2: "a number moved the wrong way past its tolerance"}
    out += ["", "columns: inv., the invariants; lines, lines under "
                f"{score.SHORT_LINE_S:g} s and units with no English (S/T: the subtitles source and",
            "         the transcript); differ, the sources' disagreements; heard, the share of the subtitles heard; "
            "p90, how far",
            f"         apart same-word starts are (90th percentile); starts, line starts within {score.APART_MS} ms of "
            "the other source's",
            "         (S/T, %). `score RUN` has the whole card.", f"worst: {worst[found['status']]}"]
    return "\n".join(out)


# run.

def make(entry: dict, media: Path, runs: Path, offline: bool, out) -> tuple[int, float]:
    """One film made from both sources into its run, printed as the single-run command prints it: the exit status
    (1 for a run that was refused, saying why) and what it spent."""
    from . import __main__ as cli
    from . import launch
    try:
        planned = launch.plan(film_path(entry, media), asked(entry, media, offline), runs)
    except launch.Refused as e:
        print(f"refused: {e}", file=out, flush=True)
        return 1, 0.0
    print(f"{planned['film']}:", *cli.choice_lines(planned["select"]), sep="\n", file=out, flush=True)
    return cli.made(planned, out)


def run(films: list[dict], media: Path, runs: Path, *, offline=False, budget=None, out=None) -> dict:
    """Each film made, one after another; none is started once those before it have spent `budget` dollars (None: no
    limit). {"made": {name: exit status}, "not_run": [names], "spent": dollars}."""
    out = out or sys.stdout
    done, spent, not_run = {}, 0.0, []
    for k, f in enumerate(films):
        if budget is not None and spent >= budget:
            not_run = [x["name"] for x in films[k:]]
            print(f"\nthe budget of ${budget:.2f} is spent (${spent:.4f}): not run: {', '.join(not_run)}", file=out,
                  flush=True)
            break
        print(f"\n=== {f['name']} ({k + 1} of {len(films)}){', offline' if offline else ''}", file=out, flush=True)
        done[f["name"]], cost = make(f, media, runs, offline, out)
        spent += cost
        if done[f["name"]] == 130:  # interrupted: the films after it aren't run either
            not_run = [x["name"] for x in films[k + 1:]]
            break
    return {"made": done, "not_run": not_run, "spent": spent}


def main(argv) -> int:
    p = argparse.ArgumentParser(prog="python -m learnsubs.debug corpus", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=("list", "run", "score"))
    p.add_argument("names", nargs="*", help="run, score: only these films (default: all of the list)")
    p.add_argument("--runs", metavar="DIR", help="where runs are kept (default: work/debug)")
    p.add_argument("--json", action="store_true", help="list, score: print JSON")
    p.add_argument("--offline", action="store_true", help="run: pay for nothing (the single-run command's --offline)")
    p.add_argument("--budget", type=float, metavar="USD",
                   help="run: start no film once the films before it have spent this much (default: "
                        f"{ROUND_BUDGET_USD:g} for a paid run)")
    args = p.parse_args(argv)
    media, runs = media_dir(), reading.runs_root(args.runs)
    try:
        films = named(load(media), args.names if args.command != "list" else [])
    except BadList as e:
        print(e, file=sys.stderr)
        return 1
    if args.command == "list":
        found = listing(films, media, runs)
        print(json.dumps(found, ensure_ascii=False, indent=1) if args.json else listing_text(found))
        return 0
    if args.command == "run":
        out = sys.stdout  # the terminal's: while a job runs, sys.stdout is its log
        budget = args.budget if args.budget is not None else None if args.offline else ROUND_BUDGET_USD
        ran = run(films, media, runs, offline=args.offline, budget=budget, out=out)
        found = scores(films, runs)
        print(f"\n=== {len(ran['made'])} of {len(films)} films run, ${ran['spent']:.4f} spent"
              + (f"; not run: {', '.join(ran['not_run'])}" if ran["not_run"] else ""), file=out)
        if failed := [name for name, code in ran["made"].items() if code]:
            print(f"did not end done with a sound bundle: {', '.join(failed)}", file=out)
        print(scores_text(found), file=out, flush=True)
        return 1 if any(ran["made"].values()) or ran["not_run"] else found["status"]
    found = scores(films, runs)
    print(json.dumps(found, ensure_ascii=False, indent=1) if args.json else scores_text(found))
    return found["status"]
