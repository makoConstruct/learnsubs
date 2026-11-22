"""python -m learnsubs.evalsets COMMAND ...: the evaluation sets' commands.

    draw SET...                         draw each set's units into eval/<set>/units.json (--again to redraw)
    sheet SET [--part=P] [--chunk=20]   write annotators' sheets to SCRATCH/sheets/<set>.<part>.<k>.json
    import SET a|b FILE...              merge annotators' chunk files into eval/<set>/passes/<a|b>.json
    compare SET                         write the two passes' differences to SCRATCH/<set>.differences.json
    settle SET DECISIONS.json           settle the two passes, with decisions for their differences, into links.json
    hostsheet SET [--part=P] [--chunk=40]  write host sheets to SCRATCH/sheets/<set>.<part>.hosts.<k>.json
    importhosts SET a|b FILE...         merge host annotators' chunk files into eval/<set>/passes/<a|b>.hosts.json
    settlehosts SET                     settle the two passes of hosts into links.json's host fields
    score SET... [--scores=FILE,...]    print each set's table: the files' methods (else Jev's) and the annotators
    connections SET... [--scores=FILE,...]  print each set's words connected right: the files' methods (else Jev's)
    tiers SET... --scores=FILE,...      print each set's words connected right by tier, for the files that have tiers
    groups SET... [--scores=FILE,...]   print each set's words judged by the files' groups (else its ctx_claims.json)
    baseline SET...                     write Jev's scores to eval/<set>/jev.json: stored ones, or asked afresh (paid)
    ask SET... [--mode=MODE]            write Jev's scores asked afresh in the mode to eval/<set>/<MODE>.json (paid)
    make SET... [--again]               gloss and pair a made set's source lines under SCRATCH/<set>/ (paid)
    page SET [--limit=N]                write the owner's page of the set's annotated units to SCRATCH/<set>.html
"""
import argparse
import json
from collections import Counter
from pathlib import Path

from ..influence import DEFAULT_MODE, FLAGS, REFS
from . import EVAL, SCRATCH, SETS, grouped, load, save, spoken
from .draw import TESTS, draw, sheet
from .glossed import asked, copied, make
from .links import SIDES, check, check_hosts, differences, host_sheet, needs, settle, settle_hosts, shared
from .page import page
from .connections import connection_table, has_hosts, has_tiers, tier_table
from .score import cell, table


def cmd_draw(args):
    """Draw each named set and print its units by part, run and source (a hard set's by test too)."""
    existing = [name for name in args.sets if (EVAL / name / "units.json").exists()]
    if existing and not args.again:
        raise SystemExit(f"{', '.join(existing)} already drawn: --again draws anew, replacing units.json")
    for name in args.sets:
        drawn = draw(name)
        save(name, "units.json", drawn)
        print(f"{name}: {len(drawn['units'])} units -> {EVAL / name / 'units.json'}")
        counts = Counter((u["part"], u["run"], u["job"], u["source"]) for u in drawn["units"])
        for part, p in SETS[name]["parts"].items():
            tests = Counter(u["why"] for u in drawn["units"] if u["part"] == part and "why" in u)
            by_test = "".join(f"  {test} {tests[test]}" for test in TESTS) if SETS[name].get("hard") else ""
            print(f"  {part}: {sum(c for k, c in counts.items() if k[0] == part)} of {p['n']}{by_test}")
            for run in p["runs"]:
                job = next((k[2] for k in counts if k[:2] == (part, run)), "-")
                by_source = "  ".join(f"{s} {counts.get((part, run, job, s), 0)}" for s in ("subtitles", "transcript"))
                print(f"    {run} (job {job}): {by_source}")


def cmd_sheet(args):
    """Write the set's sheets, `chunk` units a file, one series per part, and print their paths. A part's earlier
    sheets go first, so a smaller chunk size leaves no stale chunk behind."""
    parts = SETS[args.set]["parts"]
    if args.part and args.part not in parts:
        raise SystemExit(f"{args.set} has no part {args.part!r}: its parts are {', '.join(parts)}")
    units = load(args.set, "units.json")
    folder = SCRATCH / "sheets"
    folder.mkdir(parents=True, exist_ok=True)
    for part in [args.part] if args.part else parts:
        chunks(folder, f"{args.set}.{part}", sheet(units, part), args.chunk)


def chunks(folder: Path, stem: str, rows: list[dict], size: int):
    """Write the rows `size` a file as <stem>.<k>.json, removing the stem's earlier chunks first (so a smaller chunk
    size leaves no stale chunk behind), and print their paths."""
    for stale in folder.glob(f"{stem}.*.json"):
        if stale.name[len(stem) + 1:-len(".json")].isdigit():
            stale.unlink()
    for k, i in enumerate(range(0, len(rows), size), 1):
        path = folder / f"{stem}.{k}.json"
        path.write_text(json.dumps(rows[i:i + size], ensure_ascii=False, indent=1) + "\n")
        print(path)


def refuse(problems: list[str], what: str):
    """Print the problems and exit non-zero, if there are any."""
    if problems:
        print("\n".join(problems))
        raise SystemExit(f"{what}, for the problems above")


def passes(name: str) -> tuple[dict, dict, set[int]]:
    """The set's two passes and the ids of the units they hold (annotation goes part by part, so these may be some of
    the set's), or an exit naming the passes not yet imported or the units only one of them holds."""
    absent = [f"passes/{w}.json" for w in "ab" if not (EVAL / name / f"passes/{w}.json").exists()]
    if absent:
        raise SystemExit(f"{name} has no {' or '.join(absent)} yet: import both passes first")
    a, b = load(name, "passes/a.json"), load(name, "passes/b.json")
    try:
        ids = {int(k) for k in shared(a, b) if k.isdigit()}
    except ValueError as e:
        raise SystemExit(str(e))
    return a, b, ids


def cmd_import(args):
    """Merge chunk files into the pass, refusing a chunk of another annotator or a unit already there with other
    content; write it only when check finds nothing wrong with what it holds, then say how many units are missing."""
    units, tr = load(args.set, "units.json"), SETS[args.set]["tr"]
    file = f"passes/{args.which}.json"
    merged = load(args.set, file) if (EVAL / args.set / file).exists() else {"annotator": args.which, "units": {}}
    for path in args.files:
        chunk = json.loads(Path(path).read_text())
        if not isinstance(chunk, dict) or not isinstance(chunk.get("units"), dict):
            raise SystemExit(f"{path}: no units: not a chunk of a pass ({{\"annotator\", \"units\": {{...}}}})")
        if chunk.get("annotator") != args.which:
            raise SystemExit(f"{path}: annotator {chunk.get('annotator')!r}, not {args.which!r}")
        for key, annotation in chunk["units"].items():
            if merged["units"].setdefault(key, annotation) != annotation:
                raise SystemExit(f"{path}: unit {key} is already in {file} with other content")
    merged["units"] = dict(sorted(merged["units"].items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else -1))
    refuse(check(units, merged, tr, ids={int(k) for k in merged["units"] if k.isdigit()}), f"{file} not written")
    save(args.set, file, merged)
    missing = len(units["units"]) - len(merged["units"])
    print(f"{EVAL / args.set / file}: {len(merged['units'])} of {len(units['units'])} units, {missing} still missing")


def cmd_compare(args):
    """Write the differences between two sound passes over the units both hold, each beside the unit's sheet entry,
    and count them."""
    units, tr = load(args.set, "units.json"), SETS[args.set]["tr"]
    a, b, ids = passes(args.set)
    refuse([f"a: {p}" for p in check(units, a, tr, ids)] + [f"b: {p}" for p in check(units, b, tr, ids)],
           "not compared")
    sheets = {s["id"]: s for s in sheet(units)}
    found = [{**d, "sheet": sheets[d["id"]]} for d in differences(a, b)]
    path = SCRATCH / f"{args.set}.differences.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(found, ensure_ascii=False, indent=1) + "\n")
    words = [d for d in found if "word" in d]
    by_id = {str(u["id"]): u["unit"] for u in units["units"]}
    compared = sum(len(spoken(by_id[key])) for key in a["units"])
    print(f"{path}: {len(words)} of {compared} translated words differ, in {len({d['id'] for d in words})} of "
          f"{len(a['units'])} units; {sum('unsure' in d for d in found)} units flagged unsure by either pass; "
          f"the passes cover {len(ids)} of the set's {len(units['units'])} units")


def cmd_settle(args):
    """Settle the two passes with the decisions into links.json, over the units both passes hold, written whole only
    if every difference is decided and the result is sound. Run it again as more units are annotated: the decisions
    file accumulates."""
    units, tr = load(args.set, "units.json"), SETS[args.set]["tr"]
    decisions = json.loads(Path(args.decisions).read_text())
    a, b, ids = passes(args.set)
    try:
        settled = settle(a, b, decisions)
    except ValueError as e:
        raise SystemExit(str(e))
    refuse(check(units, settled, tr, ids), "links.json not written")
    save(args.set, "links.json", settled)
    unsure = sum(u["unsure"] is not None for u in settled["units"].values())
    print(f"{EVAL / args.set / 'links.json'}: {len(settled['units'])} of the set's {len(units['units'])} units, "
          f"{unsure} unsure")


def settled_links(name: str) -> dict:
    """The set's links.json, or an exit saying to settle its passes first."""
    if not (EVAL / name / "links.json").exists():
        raise SystemExit(f"{name} has no links.json yet: settle its passes first")
    return load(name, "links.json")


def cmd_hostsheet(args):
    """Write the set's host sheets, `chunk` units a file, one series per part, and print their paths; a part's earlier
    host chunks go first."""
    parts = SETS[args.set]["parts"]
    if args.part and args.part not in parts:
        raise SystemExit(f"{args.set} has no part {args.part!r}: its parts are {', '.join(parts)}")
    units, links = load(args.set, "units.json"), settled_links(args.set)
    folder = SCRATCH / "sheets"
    folder.mkdir(parents=True, exist_ok=True)
    for part in [args.part] if args.part else parts:
        chunks(folder, f"{args.set}.{part}.hosts", host_sheet(units, links, part), args.chunk)


def cmd_importhosts(args):
    """Merge chunk files into the pass of hosts as import does for links: refusing a chunk of another annotator or a
    unit already there with other content, written only when check_hosts finds nothing wrong with what it holds."""
    units, links = load(args.set, "units.json"), settled_links(args.set)
    file = f"passes/{args.which}.hosts.json"
    merged = load(args.set, file) if (EVAL / args.set / file).exists() else {"annotator": args.which, "units": {}}
    for path in args.files:
        chunk = json.loads(Path(path).read_text())
        if not isinstance(chunk, dict) or not isinstance(chunk.get("units"), dict):
            raise SystemExit(f"{path}: no units: not a chunk of a pass of hosts "
                             f"({{\"annotator\", \"units\": {{...}}}})")
        if chunk.get("annotator") != args.which:
            raise SystemExit(f"{path}: annotator {chunk.get('annotator')!r}, not {args.which!r}")
        for key, answer in chunk["units"].items():
            if merged["units"].setdefault(key, answer) != answer:
                raise SystemExit(f"{path}: unit {key} is already in {file} with other content")
    merged["units"] = dict(sorted(merged["units"].items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else -1))
    ids = {int(k) for k in merged["units"] if k.isdigit()}
    refuse(check_hosts(units, links, merged, ids), f"{file} not written")
    save(args.set, file, merged)
    wanted = sum(v["unsure"] is None for v in links["units"].values())
    held = sum(k in merged["units"] for k, v in links["units"].items() if v["unsure"] is None)
    print(f"{EVAL / args.set / file}: {held} of {wanted} units, {wanted - held} still missing")


def cmd_settlehosts(args):
    """Write links.json with host fields for the units both passes of hosts hold (its link fields untouched), once
    both passes are sound, and print, by side, how many words needed a host and on how many the passes agree exactly
    (the same words named, or both alone)."""
    units, links = load(args.set, "units.json"), settled_links(args.set)
    absent = [f"passes/{w}.hosts.json" for w in "ab" if not (EVAL / args.set / f"passes/{w}.hosts.json").exists()]
    if absent:
        raise SystemExit(f"{args.set} has no {' or '.join(absent)} yet: import both passes of hosts first")
    a, b = load(args.set, "passes/a.hosts.json"), load(args.set, "passes/b.hosts.json")
    both = set(a["units"]) & set(b["units"])
    ids = {int(k) for k in both if k.isdigit()}
    refuse([f"a: {p}" for p in check_hosts(units, links, a, ids)] +
           [f"b: {p}" for p in check_hosts(units, links, b, ids)], "links.json not written")
    settled = settle_hosts(a, b, units, links)
    save(args.set, "links.json", settled)
    by_id = {str(u["id"]): u["unit"] for u in units["units"]}
    print(f"{EVAL / args.set / 'links.json'}: hosts for {len(both)} of the set's {len(units['units'])} units")
    for k, (field, side, _) in enumerate(SIDES):
        needed = [(key, w) for key in sorted(both, key=int) for w in needs(by_id[key], links["units"][key])[k]]
        agreed = sum(set(a["units"][key][field][str(w)]) == set(b["units"][key][field][str(w)]) for key, w in needed)
        print(f"  {side} words: {len(needed)} needed a host, the passes agree exactly on {agreed}")


def cmd_score(args):
    """Print the table of every named set that has settled links, for the given score files or else Jev's where the
    set has it; a set without links.json is skipped with a line saying so."""
    rows = []
    for name in args.sets:
        if not (EVAL / name / "links.json").exists():
            print(f"{name}: skipped, no links.json yet")
            continue
        jev = EVAL / name / "jev.json"
        try:
            rows += table(name, args.scores or ([jev] if jev.exists() else []))
        except (OSError, ValueError) as e:
            raise SystemExit(str(e))
    show(rows, 4)


def show(rows: list[dict], left: int, cell=cell):
    """Print the rows as a table under their keys (but `of`, which the units cell carries), each cell as `cell` writes
    it, the first `left` columns left-justified and the rest right-justified; nothing for no rows."""
    if rows:
        keys = [k for k in rows[0] if k != "of"]
        cells = [keys] + [[cell(k, r) for k in keys] for r in rows]
        widths = [max(len(line[i]) for line in cells) for i in range(len(cells[0]))]
        for line in cells:
            print("  ".join(v.ljust(w) if i < left else v.rjust(w) for i, (v, w) in enumerate(zip(line, widths))))


def cmd_connections(args):
    """Print the connection table of every named set whose settled links have host fields, for the given score files
    or else Jev's where the set has it; a set without is skipped with a line saying so."""
    rows = []
    for name in args.sets:
        if not (EVAL / name / "links.json").exists():
            print(f"{name}: skipped, no links.json yet")
            continue
        if not has_hosts(load(name, "links.json")):
            print(f"{name}: skipped, its links have no host fields yet")
            continue
        jev = EVAL / name / "jev.json"
        try:
            rows += connection_table(name, args.scores or ([jev] if jev.exists() else []))
        except (OSError, ValueError) as e:
            raise SystemExit(str(e))
    show(rows, 3)


def cmd_tiers(args):
    """Print the tier table of every named set whose settled links have host fields, for the given score files, with
    a line for each file that has no tiers; a set without is skipped with a line saying so."""
    try:
        for path in args.scores:
            if not has_tiers(path):
                print(f"{path}: no tiers")
    except (OSError, ValueError) as e:
        raise SystemExit(str(e))
    rows = []
    for name in args.sets:
        if not (EVAL / name / "links.json").exists():
            print(f"{name}: skipped, no links.json yet")
            continue
        if not has_hosts(load(name, "links.json")):
            print(f"{name}: skipped, its links have no host fields yet")
            continue
        try:
            rows += tier_table(name, args.scores)
        except (OSError, ValueError) as e:
            raise SystemExit(f"{name}: {e}")
    show(rows, 3)


def cmd_groups(args):
    """Print the groups table of every named set that has settled links, for the given score files or else the set's
    ctx_claims.json; a set without links.json, or without ctx_claims.json where no file is given, is skipped with a
    line saying so. A file without groups is refused, naming it."""
    rows = []
    for name in args.sets:
        if not (EVAL / name / "links.json").exists():
            print(f"{name}: skipped, no links.json yet")
            continue
        claims = EVAL / name / "ctx_claims.json"
        if not args.scores and not claims.exists():
            print(f"{name}: skipped, no ctx_claims.json")
            continue
        try:
            rows += grouped.rows(name, args.scores or [claims])
        except (OSError, ValueError) as e:
            raise SystemExit(str(e))
    show(rows, 3, grouped.cell)


def cmd_baseline(args):
    """Write each set's jev.json, Jev's scores as its jobs stored them for a stored set and asked afresh for a made
    one, and print what they cost (and, for a made set, what was newly spent)."""
    for name in args.sets:
        spent = []
        try:
            units = load(name, "units.json")
            scores = asked(name, units, spent.append) if SETS[name].get("made") else copied(name, units)
        except (OSError, ValueError) as e:
            raise SystemExit(f"{name}: {e}")
        save(name, "jev.json", scores)
        new = f", ${sum(spent):.4f} newly spent" if SETS[name].get("made") else ""
        print(f"{name}: {len(scores['scores'])} units, cost ${scores['cost']:.4f}{new} -> {EVAL / name / 'jev.json'}")


def cmd_ask(args):
    """Write each set's scores asked afresh of Jev in the mode to eval/<set>/<mode>.json, and print what they cost and
    what was newly spent. A mode is one of influence's reference modes (REFS) then any of its flags (FLAGS), each at
    most once, joined by "_"; anything else is refused before anything is asked, so that a mistyped flag is not paid
    for as the plain reference mode, and no mode names one of the set's own files (jev.json, units.json, links.json)
    or a file outside its folder."""
    ref, *flags = args.mode.split("_")
    if ref not in REFS or any(f not in FLAGS for f in flags) or len(set(flags)) < len(flags):
        raise SystemExit(f"{args.mode!r} is not a mode: a mode is one of {', '.join(REFS)}, then any of the flags "
                         f"{', '.join(FLAGS)}, each at most once, joined by _")
    for name in args.sets:
        spent = []
        try:
            scores = asked(name, load(name, "units.json"), spent.append, mode=args.mode)
        except (OSError, ValueError) as e:
            raise SystemExit(f"{name}: {e}")
        file = f"{args.mode}.json"
        save(name, file, scores)
        print(f"{name}: {len(scores['scores'])} units, cost ${scores['cost']:.4f}, ${sum(spent):.4f} newly spent "
              f"-> {EVAL / name / file}")


def cmd_make(args):
    """Make each made set's units and print what its glosses cost. A set already drawn is refused unless --again:
    making it anew changes the scratch its units were drawn from."""
    existing = [name for name in args.sets if (EVAL / name / "units.json").exists()]
    if existing and not args.again:
        raise SystemExit(f"{', '.join(existing)} already drawn: --again makes anew, changing the scratch its units "
                         "were drawn from")
    spent = 0.0
    for name in args.sets:
        try:
            cost = make(name)
        except (OSError, ValueError) as e:
            raise SystemExit(f"{name}: {e}")
        spent += cost
        print(f"{name}: made under {SCRATCH / name}, ${cost:.4f}")
    print(f"spent ${spent:.4f}")


def cmd_page(args):
    """Write the set's page to SCRATCH/<set>.html and print its path."""
    if not (EVAL / args.set / "links.json").exists():
        raise SystemExit(f"{args.set} has no links.json yet: settle its passes first")
    try:
        html = page(args.set, args.limit)
    except (OSError, ValueError) as e:
        raise SystemExit(f"{args.set}: {e}")
    path = SCRATCH / f"{args.set}.html"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(html)
    print(path)


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m learnsubs.evalsets")
    commands = parser.add_subparsers(dest="command", required=True)

    p = commands.add_parser("draw", help="draw sets' units from the stored runs")
    p.add_argument("sets", nargs="+", choices=SETS, metavar="SET")
    p.add_argument("--again", action="store_true", help="replace a units.json already drawn")
    p.set_defaults(run=cmd_draw)

    p = commands.add_parser("sheet", help="write a set's sheets for annotators")
    p.add_argument("set", choices=SETS, metavar="SET")
    p.add_argument("--part")
    p.add_argument("--chunk", type=int, default=20)
    p.set_defaults(run=cmd_sheet)

    p = commands.add_parser("import", help="merge annotators' chunk files into a pass")
    p.add_argument("set", choices=SETS, metavar="SET")
    p.add_argument("which", choices=("a", "b"))
    p.add_argument("files", nargs="+", metavar="FILE")
    p.set_defaults(run=cmd_import)

    p = commands.add_parser("compare", help="write where a set's two passes differ")
    p.add_argument("set", choices=SETS, metavar="SET")
    p.set_defaults(run=cmd_compare)

    p = commands.add_parser("settle", help="settle a set's two passes into links.json")
    p.add_argument("set", choices=SETS, metavar="SET")
    p.add_argument("decisions", metavar="DECISIONS.json")
    p.set_defaults(run=cmd_settle)

    p = commands.add_parser("hostsheet", help="write a set's host sheets for annotators")
    p.add_argument("set", choices=SETS, metavar="SET")
    p.add_argument("--part")
    p.add_argument("--chunk", type=int, default=40)
    p.set_defaults(run=cmd_hostsheet)

    p = commands.add_parser("importhosts", help="merge host annotators' chunk files into a pass of hosts")
    p.add_argument("set", choices=SETS, metavar="SET")
    p.add_argument("which", choices=("a", "b"))
    p.add_argument("files", nargs="+", metavar="FILE")
    p.set_defaults(run=cmd_importhosts)

    p = commands.add_parser("settlehosts", help="settle a set's two passes of hosts into links.json")
    p.add_argument("set", choices=SETS, metavar="SET")
    p.set_defaults(run=cmd_settlehosts)

    p = commands.add_parser("score", help="score methods and the annotators against sets' links")
    p.add_argument("sets", nargs="+", choices=SETS, metavar="SET")
    p.add_argument("--scores", type=lambda s: [Path(f) for f in s.split(",") if f], default=[], metavar="FILE,...",
                   help="score files to judge (default: the set's jev.json)")
    p.set_defaults(run=cmd_score)

    p = commands.add_parser("connections", help="score methods' connections, word by word, against sets' links")
    p.add_argument("sets", nargs="+", choices=SETS, metavar="SET")
    p.add_argument("--scores", type=lambda s: [Path(f) for f in s.split(",") if f], default=[], metavar="FILE,...",
                   help="score files to judge (default: the set's jev.json)")
    p.set_defaults(run=cmd_connections)

    p = commands.add_parser("tiers", help="score methods' connections by tier against sets' links")
    p.add_argument("sets", nargs="+", choices=SETS, metavar="SET")
    p.add_argument("--scores", type=lambda s: [Path(f) for f in s.split(",") if f], required=True, metavar="FILE,...",
                   help="score files with tiers to judge")
    p.set_defaults(run=cmd_tiers)

    p = commands.add_parser("groups", help="score methods' groups, word by word, against sets' links and hosts")
    p.add_argument("sets", nargs="+", choices=SETS, metavar="SET")
    p.add_argument("--scores", type=lambda s: [Path(f) for f in s.split(",") if f], default=[], metavar="FILE,...",
                   help="score files with groups to judge (default: the set's ctx_claims.json)")
    p.set_defaults(run=cmd_groups)

    p = commands.add_parser("baseline", help="write sets' jev.json: Jev's stored scores, or asked afresh (paid)")
    p.add_argument("sets", nargs="+", choices=SETS, metavar="SET")
    p.set_defaults(run=cmd_baseline)

    p = commands.add_parser("ask", help="write sets' scores asked afresh of Jev in a mode (paid)")
    p.add_argument("sets", nargs="+", choices=SETS, metavar="SET")
    p.add_argument("--mode", default=DEFAULT_MODE,
                   help=f"the influence stage's mode to ask in (default: {DEFAULT_MODE})")
    p.set_defaults(run=cmd_ask)

    p = commands.add_parser("make", help="gloss and pair made sets' source lines (paid)")
    p.add_argument("sets", nargs="+", choices=[name for name, s in SETS.items() if s.get("made")], metavar="SET")
    p.add_argument("--again", action="store_true", help="make a set already drawn anew")
    p.set_defaults(run=cmd_make)

    p = commands.add_parser("page", help="write a set's page for its owner to check")
    p.add_argument("set", choices=SETS, metavar="SET")
    p.add_argument("--limit", type=int, help="show the first N units of the order (default: all annotated)")
    p.set_defaults(run=cmd_page)

    args = parser.parse_args(argv)
    args.run(args)


if __name__ == "__main__":
    main()
