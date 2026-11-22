"""The scorer: a method's influence scores judged against a set's links, and how far its two annotators agree.

A score file, Jev's (eval/<set>/jev.json) or any method's:

    {"method": "<name>", "cost": <dollars for the whole file> | null,
     "scores": {"<unit id>": matrix[translated word][spoken word]},      scores in 0..1
     "hosts": {"<unit id>": {"src": {"<j>": k | null}, "tr": {"<i>": k | null}}}}     optional

Each matrix is judged as a viewer sees it (rendered: repeated words paired in order, the theme's competition, its
floor and ease, by the renderer's own functions) and raw. Only spoken translated words of units the reference holds
and doesn't flag unsure are counted; a matrix that is not finite numbers in 0..1 of the unit's shape is refused.
See docs/superpowers/specs/2026-11-21-alignment-eval-sets-design.md, "The scorer".

A method's hosts name, for a word, the word of its own side it attaches to (k, an index of that side) or that it is
alone (null); they are judged against the host fields of the settled links (links.py) and light sure links through
groups. See docs/superpowers/specs/2026-11-21-alignment-eval-hosts-design.md. A method's connections, word by word,
are judged in connections.py.
"""
import json
from collections import Counter
from pathlib import Path

import numpy as np

from .. import render as renderer
from . import load, spoken

_THEME = renderer.load_theme()
FLOOR = _THEME["min_influence"]
COMPETITION = _THEME["competition"]
REPEAT_DAMP = _THEME["repeat_damp"]
SURE, POSSIBLE = 1.0, 0.1  # a pass as a method: possible is under the floor, never lit, yet a word's brightest
TIE = 1e-9  # cells within this of their row's maximum are all its brightest

KEYS = ("units", "unsure", "missing", "words", "top1_sure", "top1_possible", "top1_tied", "sure_links", "sure_found",
        "sure_masked", "nosource_words", "nosource_lit", "lit_cells", "lit_false", "pairs")
GROUP_KEYS = ("sure_found_group", "sure_links_one", "sure_found_one", "sure_links_many", "sure_found_many",
              "sure_links_shared", "sure_found_shared")
HOST_KEYS = ("src_need", "src_right", "tr_need", "tr_right", "units")
# the counts a row carries beside its rates
COUNTS = ("unsure", "missing", "sure_masked", "top1_tied", "with", "without")


def rendered(m, unit: dict) -> np.ndarray:
    """A unit's matrix as the renderer shows it, by the renderer's own functions and the theme (with FLOOR,
    COMPETITION and REPEAT_DAMP): a repeated translated word's occurrences paired in order with alike spoken words
    (the others damped), competition between rows and columns, cells under the floor dropped to 0, then ease. A
    cell is lit exactly where this is not 0. Every word takes part, spoken or not, as in the renderer."""
    theme = _THEME | {"min_influence": FLOOR, "competition": COMPETITION, "repeat_damp": REPEAT_DAMP}
    tr, src = [w["core"] or w["surface"] for w in unit["tr_words"]], [w["core"] for w in unit["src_words"]]
    paired = renderer.order_repeats(np.asarray(m, float).tolist(), tr, src, theme)
    return renderer.ease(np.asarray(renderer.sharpen(paired, theme), float), theme)


def matrix(key: str, value, shape: tuple[int, int]) -> np.ndarray:
    """A unit's scores as an array, refused (ValueError naming the unit) unless they are rows of finite numbers in
    0..1, as many as the unit's translated words, each as long as its spoken words."""
    if isinstance(value, np.ndarray):
        value = value.tolist()
    if not (isinstance(value, list) and all(isinstance(row, list) for row in value)):
        raise ValueError(f"unit {key}: scores are not a matrix (a list of rows of numbers)")
    if len({len(row) for row in value}) > 1:
        raise ValueError(f"unit {key}: scores are ragged, rows of {', '.join(str(len(row)) for row in value)} cells")
    odd = [x for row in value for x in row if isinstance(x, bool) or not isinstance(x, (int, float))]
    if odd:
        raise ValueError(f"unit {key}: scores hold {odd[0]!r}, not a number")
    m = np.array(value, float) if value else np.zeros((0, 0))
    if m.shape != shape:
        raise ValueError(f"unit {key}: scores of shape {m.shape}, for {shape[0]} translated and "
                         f"{shape[1]} spoken words")
    if not np.isfinite(m).all():
        raise ValueError(f"unit {key}: scores hold NaN or infinity")
    if m.size and not (0 <= m.min() and m.max() <= 1):
        raise ValueError(f"unit {key}: scores from {m.min():g} to {m.max():g}, not in 0..1")
    return m


def _shape(unit: dict) -> tuple[int, int]:
    return len(unit["tr_words"]), len(unit["src_words"])


def as_scores(units: dict, links: dict) -> dict:
    """A pass (or the settled links) as a method's scores, one matrix a unit it holds: SURE on its sure links,
    POSSIBLE on its possible ones, 0 elsewhere."""
    shapes = {str(u["id"]): _shape(u["unit"]) for u in units["units"]}
    scores = {}
    for key, annotation in links["units"].items():
        m = np.zeros(shapes[key])
        for t, entry in enumerate(annotation["links"]):
            m[t, entry["possible"]] = POSSIBLE
            m[t, entry["sure"]] = SURE
        scores[key] = m.tolist()
    return scores


def _hosts(key: str, side: str, given, size: int) -> dict[int, int | None]:
    """One side of a unit's hosts from a method, {word: host index or None}, refused (ValueError naming the unit)
    unless each is null or an index of that side's `size` words."""
    if not isinstance(given, dict):
        raise ValueError(f"unit {key}: {side} hosts are not {{\"<word>\": <index> | null}}")
    for word, k in given.items():
        if k is not None and (isinstance(k, bool) or not isinstance(k, int) or not 0 <= k < size):
            raise ValueError(f"unit {key}: {side} word {word}'s host {k!r} is not null or one of its {size} words")
    return {int(word): k for word, k in given.items() if word.isdigit()}


def _unit_hosts(key: str, hosts: dict | None, shape: tuple[int, int]) -> tuple[dict, dict]:
    """A unit's hosts from a method, (spoken side, translated side), each as `_hosts`; empty without hosts."""
    mine = (hosts or {}).get(key, {})
    if not isinstance(mine, dict):
        raise ValueError(f"unit {key}: hosts are not {{\"src\": {{...}}, \"tr\": {{...}}}}")
    return _hosts(key, "src", mine.get("src", {}), shape[1]), _hosts(key, "tr", mine.get("tr", {}), shape[0])


def count(units: dict, links: dict, scores: dict, part: str | None = None, render: bool = True,
          hosts: dict | None = None) -> dict:
    """The counts (KEYS and GROUP_KEYS) of a method's scores against reference links, over the set's units of `part`
    (default all) that the reference holds. A unit the reference flags unsure counts only in `unsure`; one the scores
    lack counts in `missing` and as all zero. Over each spoken translated word, a cell is lit at or over FLOOR (after
    `rendered` when `render`, else raw):

    - a word with a sure link counts in `words`; it is a `top1_sure` hit when any of its brightest cells (TIE) is a
      sure link, and also `top1_tied` when its brightest cells hold a cell that is not a sure link too (the hit came
      through a tie); else `top1_possible` when any is possible; all zero is neither. Its sure links count in
      `sure_links`, those lit in `sure_found`, those on a pair whose `allowed` is 0 in `sure_masked`.
    - a word with no sure and no possible link counts in `nosource_words`, and in `nosource_lit` if any cell is lit.
    - every lit cell counts in `lit_cells`, and in `lit_false` when it is neither sure nor possible.
    - a sure link (t, s) counts in `sure_found_group` when it is lit, or lit through the method's `hosts` (as in the
      score file): the host k of spoken word s is lit for t, or t's host h is lit for s; without hosts it is
      `sure_found`. Sure links of words with one sure source count in `sure_links_one`, of words with several in
      `sure_links_many`, and those whose spoken word is a sure source of several translated words in
      `sure_links_shared`; each of them lit in `sure_found_one`, `_many`, `_shared`.

    `pairs` counts the cells of the counted units. Raises ValueError naming a unit whose matrix is not `matrix`'s, or
    whose hosts are not `_hosts`'."""
    c = dict.fromkeys(KEYS + GROUP_KEYS, 0)
    for drawn in units["units"]:
        key, unit = str(drawn["id"]), drawn["unit"]
        if part is not None and drawn["part"] != part or key not in links["units"]:
            continue
        reference = links["units"][key]
        if reference["unsure"] is not None:
            c["unsure"] += 1
            continue
        shape = _shape(unit)
        c["units"] += 1
        c["pairs"] += shape[0] * shape[1]
        if key in scores:
            m = matrix(key, scores[key], shape)
        else:
            c["missing"] += 1
            m = np.zeros(shape)
        shown = rendered(m, unit) if render else m
        lit = shown > 0 if render else shown >= FLOOR
        allowed = np.asarray(unit["allowed"]) if "allowed" in unit else np.ones(shape)
        src_host, tr_host = _unit_hosts(key, hosts, shape)
        sources = Counter(s for t in spoken(unit) for s in set(reference["links"][t]["sure"]))
        for t in spoken(unit):
            sure, possible = set(reference["links"][t]["sure"]), set(reference["links"][t]["possible"])
            lighted = set(np.flatnonzero(lit[t]).tolist())
            c["lit_cells"] += len(lighted)
            c["lit_false"] += len(lighted - sure - possible)
            if sure:
                c["words"] += 1
                c["sure_links"] += len(sure)
                c["sure_found"] += len(sure & lighted)
                c["sure_masked"] += sum(not allowed[t][s] for s in sure)
                h = tr_host.get(t)
                c["sure_found_group"] += sum(bool(lit[t][s] or src_host.get(s) is not None and lit[t][src_host[s]]
                                                  or h is not None and lit[h][s]) for s in sure)
                split = "one" if len(sure) == 1 else "many"
                c[f"sure_links_{split}"] += len(sure)
                c[f"sure_found_{split}"] += len(sure & lighted)
                c["sure_links_shared"] += sum(sources[s] > 1 for s in sure)
                c["sure_found_shared"] += sum(sources[s] > 1 for s in sure & lighted)
                top = shown[t].max()
                brightest = set(np.flatnonzero(shown[t] >= top - TIE).tolist()) if top > 0 else set()
                if brightest & sure:
                    c["top1_sure"] += 1
                    c["top1_tied"] += bool(brightest - sure)
                elif brightest & possible:
                    c["top1_possible"] += 1
            elif not possible:
                c["nosource_words"] += 1
                c["nosource_lit"] += bool(lighted)
    return c


def _share(n: int, of: int) -> float | None:
    return n / of if of else None


def rates(c: dict) -> dict:
    """The counts as shares, each None when nothing is there to share: top-1 hits and brightest-only-possible of the
    words with a sure link, sure links found, words with no source lit, and lit cells on no link."""
    return {"top1": _share(c["top1_sure"], c["words"]), "top1_possible": _share(c["top1_possible"], c["words"]),
            "found": _share(c["sure_found"], c["sure_links"]),
            "nosource_lit": _share(c["nosource_lit"], c["nosource_words"]),
            "lit_false": _share(c["lit_false"], c["lit_cells"])}


def group_rates(c: dict) -> dict:
    """The sure links found directly or through a group, and found of words with one sure source, of several, and of
    spoken words shared by several translated words, as shares (None when there is nothing to share)."""
    return {"found_group": _share(c["sure_found_group"], c["sure_links"]),
            "found_one": _share(c["sure_found_one"], c["sure_links_one"]),
            "found_many": _share(c["sure_found_many"], c["sure_links_many"]),
            "found_shared": _share(c["sure_found_shared"], c["sure_links_shared"])}


def host_count(units: dict, links: dict, hosts: dict, part: str | None = None) -> dict:
    """The counts (HOST_KEYS) of a method's hosts against the host fields of reference links, over the set's units of
    `part` (default all) that have host fields and aren't flagged unsure: each word of src_host and tr_host needs a
    host, and the method's is right when it is in `host` or `host_alt`, or is null where `alone_ok`; a word the method
    leaves out is wrong. Raises ValueError naming a unit whose hosts are not `_hosts`'."""
    c = dict.fromkeys(HOST_KEYS, 0)
    for drawn in units["units"]:
        key, unit = str(drawn["id"]), drawn["unit"]
        reference = links["units"].get(key)
        if part not in (None, drawn["part"]) or reference is None or reference["unsure"] is not None or not (
                "src_host" in reference or "tr_host" in reference):
            continue
        c["units"] += 1
        for side, given in zip(("src", "tr"), _unit_hosts(key, hosts, _shape(unit))):
            for word, field in reference.get(f"{side}_host", {}).items():
                k = given.get(int(word), "left out")
                c[f"{side}_need"] += 1
                c[f"{side}_right"] += field["alone_ok"] if k is None else k in field["host"] + field["host_alt"]
    return c


def host_rates(c: dict) -> dict:
    """The hosts right of the words needing one, by side, as shares (None when no word needs one)."""
    return {"host_src": _share(c["src_right"], c["src_need"]), "host_tr": _share(c["tr_right"], c["tr_need"])}


def pass_hosts(pass_hosts: dict) -> dict:
    """A pass of hosts as a method's hosts: each word's first named host, or null where it is alone."""
    return {key: {side: {word: named[0] if named else None for word, named in answer[f"{side}_host"].items()}
                  for side in ("src", "tr")} for key, answer in pass_hosts["units"].items()}


def _from_pass(links: dict, host_pass: dict) -> dict:
    """The links with their host fields as one pass of hosts answered them: `host` what it named, `host_alt` nothing,
    `alone_ok` where it said alone; a unit the pass doesn't hold loses its host fields."""
    out = {}
    for key, reference in links["units"].items():
        out[key] = {k: v for k, v in reference.items() if not k.endswith("_host")}
        if key in host_pass["units"] and ("src_host" in reference or "tr_host" in reference):
            for field in ("src_host", "tr_host"):
                answers = host_pass["units"][key][field]
                out[key][field] = {w: {"host": sorted(set(answers[w])), "host_alt": [], "alone_ok": not answers[w]}
                                   for w in reference.get(field, {})}
    return links | {"units": out}


def _mean(values: list):
    """The mean of the values that are not None (one value as it is), None when none is."""
    present = [v for v in values if v is not None]
    return None if not present else present[0] if len(present) == 1 else sum(present) / len(present)


def _read(path: Path) -> dict:
    """A score file, refused (ValueError naming it) unless it has a method's name, a cost or null, and scores."""
    try:
        data = json.loads(Path(path).read_text())
    except ValueError as e:
        raise ValueError(f"{path}: {e}") from None
    if not (isinstance(data, dict) and isinstance(data.get("method"), str) and isinstance(data.get("scores"), dict)
            and (data.get("cost") is None or isinstance(data["cost"], (int, float)))
            and isinstance(data.get("hosts", {}), dict)):
        raise ValueError(f'{path}: not a score file ({{"method": str, "cost": number | null, "scores": {{...}}, '
                         f'"hosts": {{...}} if any}})')
    return data | {"path": path}


def _passes(name: str) -> tuple[dict, dict] | None:
    """The set's passes a and b, or None while either is not yet imported."""
    try:
        return load(name, "passes/a.json"), load(name, "passes/b.json")
    except FileNotFoundError:
        return None


def _host_passes(name: str) -> tuple[dict, dict] | None:
    """The set's passes of hosts a and b, or None while either is not yet imported."""
    try:
        return load(name, "passes/a.hosts.json"), load(name, "passes/b.hosts.json")
    except FileNotFoundError:
        return None


def table(name: str, files: list[Path]) -> list[dict]:
    """The set's rows, for each part and (where the set has more than one) all parts together: each file's method
    against the settled links rendered ("settled") and raw ("settled, raw"), then against pass a and pass b rendered,
    the two averaged ("one annotator"), then the annotators' ceiling: as_scores of pass a against b and of b against
    a, raw, averaged. The last two need both passes and leave out (as unsure) a unit either pass flags unsure.

    Every row counts the same units: those links.json and both passes hold (links.json's alone while a pass is
    missing), so a pass ahead of the other adds nothing. A row holds the rates; the units counted, `of` the part's
    units in units.json, those `unsure` and those `missing` from the scores; the counts `sure_masked` and `top1_tied`
    (averaged where the row averages two); and the cost: the file's cost times the share, of the pairs of every unit
    the file scores, that the row's units (unsure or not) hold, and per 1000 pairs.

    A row also holds the group rates (`group_rates`, by the file's hosts where it has them) and, for a file with
    hosts, `host_src` and `host_tr`: its hosts against the settled links' host fields (in the settled rows) or against
    each pass of hosts (one annotator, averaged, when both exist); the annotators' are each pass of hosts as a method
    (`pass_hosts`) against the other, averaged. Each is None where no word needs a host, and for a file without
    hosts."""
    units, settled, passes = load(name, "units.json"), load(name, "links.json"), _passes(name)
    host_passes = _host_passes(name)
    methods = [_read(path) for path in files]
    keys = set(settled["units"]).intersection(*(p["units"] for p in passes or ()))

    def held(links: dict, doubt=frozenset()) -> dict:
        """The links of the counted units, those in `doubt` flagged unsure if they aren't."""
        return {"units": {k: v | {"unsure": v["unsure"] or "unsure in the other pass"} if k in doubt else v
                          for k, v in links["units"].items() if k in keys}}

    settled, doubt = held(settled), frozenset()
    if passes:
        doubt = {k for k in keys if any(p["units"][k]["unsure"] is not None for p in passes)}
        a, b = (held(p, doubt) for p in passes)
    doubted = held(settled, doubt)  # the settled host fields, over the units the annotator rows count
    cells = {str(u["id"]): int(np.prod(_shape(u["unit"]))) for u in units["units"]}
    parts = list(dict.fromkeys(u["part"] for u in units["units"]))
    of = Counter(u["part"] for u in units["units"])
    of["all"] = len(units["units"])

    def judged(method: dict, reference: dict, part: str | None, render: bool = True) -> dict:
        try:
            return count(units, reference, method["scores"], part, render, method.get("hosts"))
        except ValueError as e:
            raise ValueError(f"{method['path']}: {e}") from None

    def hosted(method: dict, references: list[dict], part: str | None) -> list[dict] | None:
        """The file's host counts against each reference, None for a file without hosts or with no reference."""
        if "hosts" not in method or not references:
            return None
        try:
            return [host_count(units, reference, method["hosts"], part) for reference in references]
        except ValueError as e:
            raise ValueError(f"{method['path']}: {e}") from None

    def priced(method: dict, part: str | None) -> tuple[float | None, float | None]:
        """The file's cost for the part's counted units, and per 1000 pairs."""
        scored = sum(cells.get(k, 0) for k in method["scores"])
        if method["cost"] is None or not scored:
            return None, None
        mine = sum(cells[str(u["id"])] for u in units["units"]
                   if str(u["id"]) in keys and str(u["id"]) in method["scores"] and part in (None, u["part"]))
        return method["cost"] * mine / scored, method["cost"] * 1000 / scored

    def row(part: str, method: str, against: str, counts: list[dict], cost=(None, None), hosts=None) -> dict:
        """A row from one count or two averaged (the two count the same units, so their units, unsure and missing
        are the first's; sure_masked and top1_tied, which differ with the reference's links, are averaged), and
        host rates from one host count or two averaged (None without)."""
        shares = [rates(c) | group_rates(c) for c in counts]
        host_shares = [host_rates(h) for h in hosts or ()]
        host = {k: _mean([h[k] for h in host_shares]) for k in ("host_src", "host_tr")}
        share = {k: _mean([s[k] for s in shares]) for k in shares[0]}
        count_of = {k: _mean([c[k] for c in counts]) for k in ("sure_masked", "top1_tied")}
        return {"set": name, "part": part, "method": method, "against": against, "units": counts[0]["units"],
                "of": of[part], "unsure": counts[0]["unsure"], "missing": counts[0]["missing"],
                "sure_masked": count_of["sure_masked"], "top1": share["top1"], "top1_possible": share["top1_possible"],
                "top1_tied": count_of["top1_tied"], "found": share["found"], "nosource_lit": share["nosource_lit"],
                "lit_false": share["lit_false"], "found_group": share["found_group"], "found_one": share["found_one"],
                "found_many": share["found_many"], "found_shared": share["found_shared"], "host_src": host["host_src"],
                "host_tr": host["host_tr"], "cost": cost[0], "cost_per_1000_pairs": cost[1]}

    rows = []
    for part in parts + (["all"] if len(parts) > 1 else []):
        only = None if part == "all" else part
        by_pass = [_from_pass(doubted, h) for h in host_passes] if host_passes else []
        against = [("settled", [settled], True, [settled]), ("settled, raw", [settled], False, [settled])]
        if passes:
            against.append(("one annotator", [a, b], True, by_pass))
        for label, references, render, host_references in against:
            rows += [row(part, m["method"], label, [judged(m, r, only, render) for r in references], priced(m, only),
                         hosted(m, host_references, only)) for m in methods]
        if passes:
            ceiling = None
            if host_passes:
                (ha, hb), (fa, fb) = host_passes, by_pass
                ceiling = [host_count(units, fb, pass_hosts(ha), only), host_count(units, fa, pass_hosts(hb), only)]
            rows.append(row(part, "annotators", "one annotator", [count(units, b, as_scores(units, a), only, False),
                                                                  count(units, a, as_scores(units, b), only, False)],
                            hosts=ceiling))
    return rows


def cell(key: str, row: dict) -> str:
    """A table cell: text as it is, units as "counted of N", a cost to four places, a count as it is (an average of
    two to one place where it is not whole), words shown each (`_shown`) to two places, a share as a percentage, None
    as "-"."""
    value = row[key]
    if key == "units":
        return f"{value} of {row['of']}"
    if value is None or isinstance(value, str):
        return value or "-"
    if key.startswith("cost"):
        return f"{value:.4f}"
    if key in COUNTS:
        return str(int(value)) if float(value).is_integer() else f"{value:.1f}"
    if key.endswith("_shown"):
        return f"{value:.2f}"
    return f"{100 * value:.1f}%"
