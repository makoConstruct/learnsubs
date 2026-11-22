"""The groups measure: a method's groups judged word by word, on both sides, against the settled links and their host
fields (links.py).

A claims mode's score file (score.py) has, beside its scores, each unit's groups, a group being the spoken words and
the translated words that go together (indices of the unit's `src_words` and `tr_words`):

    "groups": {"<unit id>": [[[spoken indices], [translated indices]], ...]}

The judged words are a unit's spoken translated words ("tr") and all its spoken words ("src"). A word's shown
counterparts are the other side's words of its group; for a word in no group, the other side's words it has a cell
above 0 with (for a spoken word, only rows of spoken translated words). The annotators' groups, read loosely, are
the sets made by joining each spoken translated word to its sure links and each word with a host field to every word
of its `host` and `host_alt`. A shown counterpart is acceptable when `connections.accepted` accepts it, it is in the
word's loose set, or the two words have a possible link.

A word with a sure counterpart counts in `<side>_with`; in `<side>_found` when a sure counterpart is among those
shown; in `<side>_only` when found and every shown counterpart is acceptable. A word without counts in
`<side>_without`; in `<side>_shown` when it is shown any counterpart; in `<side>_right` when shown and every one is
acceptable. Units the settled links don't hold or flag unsure are skipped. See
docs/superpowers/specs/2026-11-22-influence-groups-design.md, "Evaluation".
"""
from collections import Counter
from pathlib import Path

import numpy as np

from . import load, spoken
from .connections import _scope, accepted
from .score import _read, _shape, _share, matrix

SIDES = ("tr", "src")
COUNTS = ("with", "found", "only", "without", "shown", "right")
RATES = {"found%": ("found", "with"), "only%": ("only", "with"), "shown%": ("shown", "without"),
         "right%": ("right", "shown")}


def shown(unit: dict, m, groups: list) -> dict:
    """Each judged word's shown counterparts, {"tr": {i: spoken indices}, "src": {k: translated indices}}, for the
    unit's spoken translated words and all its spoken words: the other side's words of the word's group, or, for a
    word in no group, of its cells above 0 (a spoken word's of spoken translated rows only)."""
    said, lit = spoken(unit), np.asarray(m, float) > 0
    tr, src = {}, {}
    for spoken_words, translated in groups:
        tr |= {i: set(spoken_words) for i in translated}
        src |= {k: set(translated) for k in spoken_words}
    return {"tr": {i: tr[i] if i in tr else set(np.flatnonzero(lit[i]).tolist()) for i in said},
            "src": {k: src[k] if k in src else {i for i in said if lit[i][k]} for k in range(len(unit["src_words"]))}}


def loose(unit: dict, settled: dict):
    """`same(side, w, y)`: whether word w of `side` and word y of the other side are in one of the annotators' loose
    sets, made by joining each spoken translated word to its sure links and each word with a host field (`src_host`,
    `tr_host`) to every word of its `host` and `host_alt`."""
    parent = {}

    def find(x):
        while parent.setdefault(x, x) != x:
            x = parent[x]
        return x

    def join(x, y):
        parent[find(x)] = find(y)

    for i in spoken(unit):
        for j in settled["links"][i]["sure"]:
            join(("tr", i), ("src", j))
    for side in SIDES:
        for w, field in (settled.get(f"{side}_host") or {}).items():
            for y in field["host"] + field["host_alt"]:
                join((side, int(w)), (side, y))
    return lambda side, w, y: find((side, w)) == find(("src" if side == "tr" else "tr", y))


def _possible(settled: dict, side: str, w: int, y: int) -> bool:
    """Whether word w of `side` and word y of the other side have a possible link."""
    return y in settled["links"][w]["possible"] if side == "tr" else w in settled["links"][y]["possible"]


def _groups(key: str, given, shape: tuple[int, int]) -> list:
    """A unit's groups, refused (ValueError naming the unit) unless a list of [spoken indices, translated indices]
    pairs, each index one of its side's words."""
    if not isinstance(given, list):
        raise ValueError(f"unit {key}: groups are not [[[spoken indices], [translated indices]], ...]")
    for group in given:
        if not (isinstance(group, list) and len(group) == 2 and all(isinstance(side, list) for side in group)
                and all(isinstance(k, int) and not isinstance(k, bool) for side in group for k in side)):
            raise ValueError(f"unit {key}: group {group!r} is not [[spoken indices], [translated indices]]")
        for side, size, name in ((group[0], shape[1], "spoken"), (group[1], shape[0], "translated")):
            out_of = [k for k in side if not 0 <= k < size]
            if out_of:
                raise ValueError(f"unit {key}: group {group!r} holds {out_of[0]}, not one of its {size} {name} words")
    return given


def count(units: dict, links: dict, file: dict, part: str | None = None) -> Counter:
    """The counts of a score file's groups against settled links (module docstring), by side, over the set's units of
    `part` (default all) that the links hold and don't flag unsure; `units` counts the units. A unit the file doesn't
    score has no lit cell, and one it gives no groups is in none. Raises ValueError naming a unit whose scores
    (score.matrix) or groups are malformed, or a key of the groups that is no unit of the set."""
    ids = {str(drawn["id"]) for drawn in units["units"]}
    for key in file["groups"]:
        if key not in ids:
            raise ValueError(f"unit {key}: not one of the set's units")
    c = Counter(dict.fromkeys(["units"] + [f"{side}_{k}" for side in SIDES for k in COUNTS], 0))
    for drawn in units["units"]:
        key, unit = str(drawn["id"]), drawn["unit"]
        settled = links["units"].get(key)
        if part not in (None, drawn["part"]) or settled is None or settled["unsure"] is not None:
            continue
        c["units"] += 1
        shape = _shape(unit)
        m = matrix(key, file["scores"][key], shape) if key in file["scores"] else np.zeros(shape)
        same = loose(unit, settled)
        for side, words in shown(unit, m, _groups(key, file["groups"].get(key, []), shape)).items():
            for w, ys in words.items():
                sure, acceptable, _ = accepted(unit, settled, side, w)
                fit = all(y in acceptable or same(side, w, y) or _possible(settled, side, w, y) for y in ys)
                if sure:
                    found = bool(ys & sure)
                    c[f"{side}_with"] += 1
                    c[f"{side}_found"] += found
                    c[f"{side}_only"] += found and fit
                else:
                    c[f"{side}_without"] += 1
                    c[f"{side}_shown"] += bool(ys)
                    c[f"{side}_right"] += bool(ys) and fit
    return c


def read(path: Path) -> dict:
    """A score file with groups, refused (ValueError naming it) unless score.py reads it and it has "groups",
    {"<unit id>": groups}."""
    data = _read(path)
    if not isinstance(data.get("groups"), dict):
        raise ValueError(f'{path}: no groups: not a claims mode\'s score file ({{"groups": {{"<unit id>": '
                         f'[[[spoken], [translated]], ...]}}}})')
    return data


def rows(name: str, files: list[Path]) -> list[dict]:
    """The set's groups rows, for each part and (where the set has more than one) all parts together: one row a file
    (`read`), holding the units counted, `of` the part's units in units.json, the six counts of each side (`count`)
    and its four rates, `found%` and `only%` of those with, `shown%` of those without, `right%` of those shown (None
    where there are none). The counts are there for pooling across sets."""
    units, settled = load(name, "units.json"), load(name, "links.json")
    parts, of = _scope(units)
    methods = [read(path) for path in files]
    out = []
    for part in parts:
        for method in methods:
            try:
                c = count(units, settled, method, None if part == "all" else part)
            except ValueError as e:
                raise ValueError(f"{method['path']}: {e}") from None
            row = {"set": name, "part": part, "method": method["method"], "units": c["units"], "of": of[part]}
            for side in SIDES:
                row |= {f"{side}_{k}": c[f"{side}_{k}"] for k in COUNTS}
                row |= {f"{side}_{rate}": _share(c[f"{side}_{n}"], c[f"{side}_{d}"]) for rate, (n, d) in RATES.items()}
            out.append(row)
    return out


def cell(key: str, row: dict) -> str:
    """A cell of the groups table: text as it is, units as "counted of N", a rate as a percentage, a count as it is,
    None as "-"."""
    value = row[key]
    if key == "units":
        return f"{value} of {row['of']}"
    if value is None or isinstance(value, str):
        return value or "-"
    return f"{100 * value:.1f}%" if key.endswith("%") else str(value)
