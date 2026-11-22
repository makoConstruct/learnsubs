"""The connection measure: each word of a unit, on both sides, judged by whether a method shows it connected to a right
counterpart, against the settled links and their host fields (links.py).

A method's connections show every word, on both sides, connected to words of the other side by one of KINDS:

    "connections": {"<unit id>": {"tr": {"<i>": {"kind": K, "to": [j, ...]}},
                                  "src": {"<j>": {"kind": K, "to": [i, ...]}}}}

in a score file (score.py) beside or instead of its scores (from which a file without them has them `derived`); `to`
holds indices of the other side's words, empty for alone, and a word left out is alone. Each word is judged by
whether it is connected to a right counterpart (`accepted`, `connection_count`), the headline measure. See
docs/superpowers/specs/2026-11-21-alignment-eval-hosts-design.md.

A method may also say how sure each connection is: the file names its tiers in order, and a word's connection may
give one of them and a second route shown beside `to` (indices of the other side's words, as `to` holds):

    "tiers": ["firm", "loose", ...],
    "connections": {"<unit id>": {"tr": {"<i>": {"kind": K, "to": [j, ...], "tier": "loose", "also": [j, ...]}}, ...}}

A word left out, or one that gives no tier, is untiered. Tiers and second routes change nothing the connection
count reads; `tier_count` counts the words of each tier and those connected right (`either`: by `to` or by `also`).
"""
import json
from collections import Counter
from pathlib import Path

import numpy as np

from . import load, spoken
from .score import _shape, _share, matrix, rendered

KINDS = ("lexical", "attached", "hosted", "alone")
CONNECTION_RATES = ("tr_with", "tr_without", "src_with", "src_without")
TIER_COUNTS = ("words", "right", "either", "with", "with_right", "without", "without_right", "tr", "tr_right", "src",
               "src_right")
RESERVED_TIERS = ("all", "untiered")  # the names of the table's own rows


def _counterparts(unit: dict, settled: dict, side: str, w: int, field: str) -> set[int]:
    """Word w's counterparts by the settled links' `field` ("sure" or "possible"): a translated word's own list, or
    for a spoken word the spoken translated words whose list holds it."""
    if side == "tr":
        return set(settled["links"][w][field])
    return {i for i in spoken(unit) if w in settled["links"][i][field]}


def accepted(unit: dict, settled: dict, side: str, w: int) -> tuple[set[int], set[int], bool]:
    """For word w of `side` ("tr" or "src") of a settled unit: (its sure counterparts, the counterparts it may be
    connected to, whether alone is right). A word with sure counterparts accepts exactly them and is never right
    alone. One without accepts its possible counterparts and the sure counterparts of every word reached through the
    side's host field: from w, each word in an entry's `host` and `host_alt`; a reached word with an entry of its own
    is followed in turn (no word twice), one without gives its sure counterparts. Alone is right when an entry on the
    way (w's own included) has `alone_ok` or names no word at all."""
    sure = _counterparts(unit, settled, side, w, "sure")
    if sure:
        return sure, set(sure), False
    acceptable, alone = _counterparts(unit, settled, side, w, "possible"), False
    hosts = settled.get(f"{side}_host") or {}
    seen, todo = {w}, [w]
    while todo:
        x = todo.pop()
        field = hosts.get(str(x))
        if field is None:
            acceptable |= _counterparts(unit, settled, side, x, "sure")
            continue
        alone = alone or field["alone_ok"] or not (field["host"] or field["host_alt"])
        for y in field["host"] + field["host_alt"]:
            if y not in seen:
                seen.add(y)
                todo.append(y)
    return sure, acceptable, alone


def derived(unit: dict, m) -> dict:
    """A unit's connections from a score matrix as a viewer sees it (`rendered`): each spoken translated word to the
    spoken words lit in its row, each spoken word to the spoken translated words lit in its column; "lexical" where
    any is lit, else "alone" with nothing."""
    lit = rendered(m, unit) > 0
    said = spoken(unit)

    def joined(to: list[int]) -> dict:
        return {"kind": "lexical" if to else "alone", "to": to}

    return {"tr": {str(i): joined(np.flatnonzero(lit[i]).tolist()) for i in said},
            "src": {str(j): joined([i for i in said if lit[i][j]]) for j in range(len(unit["src_words"]))}}


def _connections(key: str, given, shape: tuple[int, int]) -> dict[str, dict[int, tuple[str, set[int]]]]:
    """A unit's connections from a method, {"tr": {word: (kind, to)}, "src": ...}, refused (ValueError naming the
    unit) unless each side is {"<word>": {"kind": one of KINDS, "to": [indices of the other side]}} over the side's
    words (each a plain decimal index: no sign, no leading zero, ASCII digits), with nothing to an alone word."""
    if not isinstance(given, dict):
        raise ValueError(f"unit {key}: connections are not {{\"tr\": {{...}}, \"src\": {{...}}}}")
    out = {}
    for side, size, other in (("tr", shape[0], shape[1]), ("src", shape[1], shape[0])):
        words = given.get(side, {})
        if not isinstance(words, dict):
            raise ValueError(f"unit {key}: {side} connections are not {{\"<word>\": {{\"kind\", \"to\"}}}}")
        out[side] = {}
        for word, joined in words.items():
            if not (_index(word) and int(word) < size):
                raise ValueError(f"unit {key}: {side} word {word!r} is not one of its {size} words")
            if not (isinstance(joined, dict) and joined.get("kind") in KINDS and isinstance(joined.get("to"), list)
                    and all(isinstance(k, int) and not isinstance(k, bool) for k in joined["to"])):
                raise ValueError(f"unit {key}: {side} word {word}: {joined!r} is not {{\"kind\": one of "
                                 f"{', '.join(KINDS)}, \"to\": [<indices>]}}")
            out_of = [k for k in joined["to"] if not 0 <= k < other]
            if out_of:
                raise ValueError(f"unit {key}: {side} word {word} is connected to {out_of[0]}, not one of the other "
                                 f"side's {other} words")
            if joined["kind"] == "alone" and joined["to"]:
                raise ValueError(f"unit {key}: {side} word {word} is alone yet connected to {joined['to']}")
            out[side][int(word)] = joined["kind"], set(joined["to"])
    return out


def _tiered(key: str, given: dict, shape: tuple[int, int], tiers: list[str]) -> dict[str, dict[int, tuple]]:
    """A unit's tiers and second routes from connections `_connections` accepts, {"tr": {word: (tier or None,
    also)}, "src": ...}, refused (ValueError naming the unit) unless each word's `tier`, where given, is one of
    `tiers` (refused outright where the file has none) and its `also`, where given, is a list of indices of the other
    side's words. An alone word may have a second route."""
    out = {}
    for side, other in (("tr", shape[1]), ("src", shape[0])):
        out[side] = {}
        for word, joined in given.get(side, {}).items():
            tier, also = joined.get("tier"), joined.get("also", [])
            if "tier" in joined and not tiers:
                raise ValueError(f"unit {key}: {side} word {word} gives the tier {tier!r}, but the file has no tiers "
                                 "list")
            if "tier" in joined and not (isinstance(tier, str) and tier in tiers):
                raise ValueError(f"unit {key}: {side} word {word}: tier {tier!r} is not one of the file's tiers "
                                 f"({', '.join(tiers)})")
            if not (isinstance(also, list) and all(isinstance(k, int) and not isinstance(k, bool) for k in also)):
                raise ValueError(f"unit {key}: {side} word {word}: also {also!r} is not [<indices>]")
            out_of = [k for k in also if not 0 <= k < other]
            if out_of:
                raise ValueError(f"unit {key}: {side} word {word} also shows {out_of[0]}, not one of the other side's "
                                 f"{other} words")
            out[side][int(word)] = tier, set(also)
    return out


def _index(key: str) -> bool:
    """Whether a key is a plain decimal index, as str(int) writes it."""
    return key.isdigit() and str(int(key)) == key


def _hosted(reference: dict | None) -> bool:
    """Whether settled links hold the unit with host fields and don't flag it unsure."""
    return reference is not None and reference["unsure"] is None and "tr_host" in reference


def _counted(units: dict, links: dict, connections: dict, part: str | None):
    """The units counted, each as (key, unit, its settled links, its words as [(side, word)]): units of `part`
    (default all) that the links hold with host fields and don't flag unsure, their spoken translated words and all
    their spoken words. Raises ValueError naming a key of the connections that is no unit of the set."""
    ids = {str(drawn["id"]) for drawn in units["units"]}
    for key in connections:
        if key not in ids:
            raise ValueError(f"unit {key}: not one of the set's units")
    for drawn in units["units"]:
        key, unit = str(drawn["id"]), drawn["unit"]
        reference = links["units"].get(key)
        if part in (None, drawn["part"]) and _hosted(reference):
            words = [("tr", i) for i in spoken(unit)] + [("src", j) for j in range(len(unit["src_words"]))]
            yield key, unit, reference, words


def _right(unit: dict, reference: dict, side: str, w: int, to: set[int]) -> tuple[bool, bool]:
    """Whether word w has sure counterparts (`accepted`), and whether it is right connected to `to`: one with is when
    `to` holds at least one of them; one without when `to` is empty where alone is right or nothing is acceptable,
    or holds something, every word of it acceptable."""
    sure, acceptable, alone = accepted(unit, reference, side, w)
    if sure:
        return True, bool(to & sure)
    return False, not to and (alone or not acceptable) or bool(to) and to <= acceptable


def connection_count(units: dict, links: dict, connections: dict, part: str | None = None) -> dict:
    """The counts of a method's connections against settled links, over the set's units of `part` (default all) that
    the links hold with host fields and don't flag unsure, and over their spoken translated words ("tr") and all
    their spoken words ("src"). Each word is "with" a counterpart (it has sure ones, `accepted`) or "without", and
    counts in `{side}_{with|without}` and `{side}_{with|without}_{kind}`, and in the same with `_right` when:

    - with: it is connected to at least one of its sure counterparts;
    - without: it is connected to nothing where alone is right or nothing is acceptable, or to something, every word
      of it acceptable.

    The stricter reading of a word with a counterpart: `{side}_with_only` counts those connected to a sure
    counterpart and to nothing that is not a sure or possible counterpart (a translated word's own lists, or for a
    spoken word the spoken translated words whose lists hold it), and `{side}_with_shown` the distinct words of their
    `to`, in all.

    `units` counts the units. A unit the connections lack has every word alone, as has a word they leave out. Raises
    ValueError naming a unit whose connections are not `_connections`', or a key of the connections that is no unit
    of the set (the set's units of other parts, unsure or without host fields may be there, and are skipped)."""
    c = dict.fromkeys(["units"] + [f"{side}_{cls}{kind}{right}" for side in ("tr", "src") for cls in ("with", "without")
                                   for kind in [""] + [f"_{k}" for k in KINDS] for right in ("", "_right")]
                       + [f"{side}_with_{k}" for side in ("tr", "src") for k in ("only", "shown")], 0)
    for key, unit, reference, words in _counted(units, links, connections, part):
        c["units"] += 1
        given = _connections(key, connections.get(key, {}), _shape(unit))
        for side, w in words:
            kind, to = given[side].get(w, ("alone", set()))
            sure, right = _right(unit, reference, side, w, to)
            cls = "with" if sure else "without"
            if sure:
                linked = (_counterparts(unit, reference, side, w, "sure")
                          | _counterparts(unit, reference, side, w, "possible"))
                c[f"{side}_with_only"] += right and to <= linked
                c[f"{side}_with_shown"] += len(to)
            for name in (f"{side}_{cls}", f"{side}_{cls}_{kind}"):
                c[name] += 1
                c[f"{name}_right"] += right
    return c


def connection_rates(c: dict) -> dict:
    """The words connected right, of those with a counterpart and those without, by side, as shares; then, of those
    with, the share right by the stricter reading (`_only`) and the distinct words shown each on average (`_shown`);
    None where there are no such words."""
    return ({name: _share(c[f"{name}_right"], c[name]) for name in CONNECTION_RATES}
            | {f"{side}_with_{k}": _share(c[f"{side}_with_{k}"], c[f"{side}_with"])
               for k in ("only", "shown") for side in ("tr", "src")})


def tier_count(units: dict, links: dict, connections: dict, tiers: list[str], part: str | None = None) -> dict:
    """The counts of a method's connections by tier, over the units and words `connection_count` counts: for each of
    `tiers` in order, then "untiered" where a counted word gave no tier (a word or unit the connections leave out is
    alone and untiered), its `words` and those connected right (`right`, as `connection_count` judges them); `either`,
    those right, or with a second route (`also`) that is right in place of `to`; and both by whether the word has
    a sure counterpart (`with`, `without`) and by side (`tr`, `src`), each with its `_right`. `units` counts the
    units, `words` the words. Raises ValueError naming a unit whose connections `_connections` or `_tiered` refuse,
    or a key of the connections that is no unit of the set."""
    c = {"units": 0, "words": 0, "tiers": {name: dict.fromkeys(TIER_COUNTS, 0) for name in tiers}}
    untiered = dict.fromkeys(TIER_COUNTS, 0)
    for key, unit, reference, words in _counted(units, links, connections, part):
        c["units"] += 1
        given = connections.get(key, {})
        shape = _shape(unit)
        joined, marks = _connections(key, given, shape), _tiered(key, given, shape, tiers)
        for side, w in words:
            _, to = joined[side].get(w, ("alone", set()))
            tier, also = marks[side].get(w, (None, set()))
            sure, right = _right(unit, reference, side, w, to)
            either = right or bool(also) and _right(unit, reference, side, w, also)[1]
            n = c["tiers"][tier] if tier is not None else untiered
            cls = "with" if sure else "without"
            for name in ("words", cls, side):
                n[name] += 1
            for name in ("right", f"{cls}_right", f"{side}_right"):
                n[name] += right
            n["either"] += either
            c["words"] += 1
    if untiered["words"]:
        c["tiers"]["untiered"] = untiered
    return c


def tier_rates(c: dict) -> list[dict]:
    """One row a tier of a tier count, in order, then one for "all", their sums: the tier's share of the counted
    words (`of_words`); of its words, the shares right and right `either` way; the words with a counterpart and
    without, each with the share right; and the shares right on each side. A share is None where there are no such
    words."""
    total = {k: sum(n[k] for n in c["tiers"].values()) for k in TIER_COUNTS}
    return [{"tier": name, "of_words": _share(n["words"], c["words"]), "right": _share(n["right"], n["words"]),
             "either": _share(n["either"], n["words"]), "with": n["with"],
             "with_right": _share(n["with_right"], n["with"]), "without": n["without"],
             "without_right": _share(n["without_right"], n["without"]), "tr_right": _share(n["tr_right"], n["tr"]),
             "src_right": _share(n["src_right"], n["src"])}
            for name, n in [*c["tiers"].items(), ("all", total)]]


def _read_connections(path: Path) -> dict:
    """A score file for the connection table, refused (ValueError naming it) unless it has a method's name, a cost or
    null, and connections or scores (or both), and, where it names tiers, a list of distinct non-empty names, none of
    them RESERVED_TIERS."""
    try:
        data = json.loads(Path(path).read_text())
    except ValueError as e:
        raise ValueError(f"{path}: {e}") from None
    if not (isinstance(data, dict) and isinstance(data.get("method"), str)
            and (data.get("cost") is None or isinstance(data["cost"], (int, float)))
            and ("scores" in data or "connections" in data)
            and all(isinstance(data.get(k, {}), dict) for k in ("scores", "connections"))):
        raise ValueError(f'{path}: not a score file ({{"method": str, "cost": number | null, "connections": {{...}} '
                         f'or "scores": {{...}}}})')
    tiers = data.get("tiers")
    if "tiers" in data and not (isinstance(tiers, list) and all(isinstance(t, str) and t for t in tiers)
                                and len(set(tiers)) == len(tiers) and not set(tiers) & set(RESERVED_TIERS)):
        raise ValueError(f"{path}: tiers {tiers!r} are not a list of distinct non-empty names, none of them "
                         f"{' or '.join(RESERVED_TIERS)}")
    return data | {"path": path}


def has_hosts(links: dict) -> bool:
    """Whether settled links hold any unit with host fields that they don't flag unsure."""
    return any(_hosted(reference) for reference in links["units"].values())


def has_tiers(path: Path) -> bool:
    """Whether a score file names tiers (refused as `_read_connections` refuses)."""
    return bool(_read_connections(path).get("tiers"))


def _scope(units: dict) -> tuple[list[str], Counter]:
    """The parts a table shows, the set's own in order and "all" where it has more than one, and `of`, each one's
    units in units.json."""
    parts = list(dict.fromkeys(u["part"] for u in units["units"]))
    of = Counter(u["part"] for u in units["units"])
    of["all"] = len(units["units"])
    return parts + (["all"] if len(parts) > 1 else []), of


def _methods(units: dict, files: list[Path]) -> list[tuple[dict, dict]]:
    """Each file read (`_read_connections`) with its connections: its own where it has them, else `derived` from its
    scores (a unit it doesn't score has every word alone). Raises ValueError naming the file."""
    by_id = {str(u["id"]): u["unit"] for u in units["units"]}
    methods = []
    for path in files:
        method = _read_connections(path)
        try:
            connections = method.get("connections")
            if connections is None:
                connections = {key: derived(by_id[key], matrix(key, m, _shape(by_id[key])))
                               for key, m in method["scores"].items() if key in by_id}
        except ValueError as e:
            raise ValueError(f"{path}: {e}") from None
        methods.append((method, connections))
    return methods


def connection_table(name: str, files: list[Path]) -> list[dict]:
    """The set's connection rows, for each part and (where the set has more than one) all parts together: one row a
    file, its method's connections (`connection_count`) against the settled links, the file's own where it has them,
    else `derived` from its scores (a unit it doesn't score has every word alone). A row holds the units counted, `of`
    the part's units in units.json, and `connection_rates` (the stricter reading after the four rates). No rows for a
    set whose links have no host fields.

    There is no annotators' row: the passes of hosts were settled into the very fields a pass would be judged
    against, so a pass of links and hosts as a method against the settled links would measure nothing meaningful,
    and no ceiling is made up in its place."""
    units, settled = load(name, "units.json"), load(name, "links.json")
    if not has_hosts(settled):
        return []
    parts, of = _scope(units)
    methods = _methods(units, files)
    rows = []
    for part in parts:
        for method, connections in methods:
            try:
                c = connection_count(units, settled, connections, None if part == "all" else part)
            except ValueError as e:
                raise ValueError(f"{method['path']}: {e}") from None
            rows.append({"set": name, "part": part, "method": method["method"], "units": c["units"],
                         "of": of[part]} | connection_rates(c))
    return rows


def tier_table(name: str, files: list[Path]) -> list[dict]:
    """The set's tier rows, for each part and (where the set has more than one) all parts together: for each file
    that names tiers, one row a tier and then all (`tier_rates` of `tier_count`), each holding the units counted and
    `of` the part's units in units.json. A file without tiers gives no rows, and is refused (naming it and the unit)
    where a word of its gives a tier. No rows for a set whose links have no host fields."""
    units, settled = load(name, "units.json"), load(name, "links.json")
    if not has_hosts(settled):
        return []
    parts, of = _scope(units)
    shapes = {str(u["id"]): _shape(u["unit"]) for u in units["units"]}
    methods = []
    for method, connections in _methods(units, files):
        if method.get("tiers"):
            methods.append((method, connections))
            continue
        try:
            for key, given in connections.items():
                if key in shapes:
                    _connections(key, given, shapes[key])
                    _tiered(key, given, shapes[key], [])
        except ValueError as e:
            raise ValueError(f"{method['path']}: {e}") from None
    rows = []
    for part in parts:
        for method, connections in methods:
            try:
                c = tier_count(units, settled, connections, method["tiers"], None if part == "all" else part)
            except ValueError as e:
                raise ValueError(f"{method['path']}: {e}") from None
            rows += [{"set": name, "part": part, "method": method["method"], "units": c["units"], "of": of[part]} | r
                     for r in tier_rates(c)]
    return rows
