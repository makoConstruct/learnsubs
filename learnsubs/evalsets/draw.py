"""Draw a set's units at random from stored debugger runs, and write the sheets annotators work from.

Each part of a set shares its number of units among its runs in proportion to their eligible subtitle-source units
(largest remainder). Within a run, half its share (rounded up) is drawn from the subtitles source, then the rest from
the transcript source; no two units of a run overlap in time, so the two sources never show one line twice. A source
with too few gives what it has and the shortfall is offered to the run's other source, then dropped. The draw is
seeded by the set, its part and SEED, so it can be redone exactly. A made set's units are read from what
glossed.make wrote under SCRATCH/<set>/<source>/ instead (as job 0).

A hard set's parts are drawn by `why`'s tests instead: half a part's units (rounded up) among units passing
"particles", the rest among units passing "tuples" and not already taken, each test seeded apart and its share split
among the runs as above; a test with too few gives what it has and the shortfall is offered to the other test, then
dropped. Only units overlapping in time no unit of the base set's units.json from the same run are drawn, and no two
drawn units of a run overlap. Each records the test it was drawn by (`why`). See
docs/superpowers/specs/2026-11-21-alignment-eval-hosts-design.md.
"""
import json
import random
import re
import unicodedata
from pathlib import Path

from . import RUNS, SCRATCH, SEED, SETS, load, spoken

SOURCES = ("subtitles", "transcript")
TESTS = ("particles", "tuples")
PARTICLES = {"ja": ("は", "が", "を", "に", "で", "と", "も", "の", "へ", "か", "ね", "よ", "な", "ぞ", "わ", "から",
                    "まで", "より", "って"),
             "zh": ("的", "了", "着", "过", "吧", "吗", "呢", "啊", "把", "被", "在", "个", "得", "地")}
LEAST_PARTICLES = {"ja": 3, "zh": 2}  # spoken words that are particles, for a unit to pass "particles"
ADVERBS = ("up", "out", "off", "down", "away", "over", "back", "through")
SURU = ("する", "した", "して", "します", "しました", "しない", "される", "させる", "できる", "できない", "しとる",
        "している", "してる", "してた")
_PHRASAL = re.compile(rf"\b[a-z']+\s+(?:{'|'.join(ADVERBS)})\b", re.IGNORECASE)


def _han(ch: str) -> bool:
    """Whether the character is a Han character: a letter (Lo) in the CJK Unified Ideographs block."""
    return "\u4e00" <= ch <= "\u9fff" and unicodedata.category(ch) == "Lo"


def why(unit: dict, lang: str) -> list[str]:
    """Which of the tests (TESTS) the unit passes, by its spoken words' cores and its translation's text alone:
    "particles" when at least LEAST_PARTICLES of its spoken words are PARTICLES of its language; "tuples" when the
    translation holds a word followed by one of ADVERBS (as whole words, in any case), or a spoken word is four or more
    Han characters, or (Japanese) a spoken word is followed by a form of する (SURU)."""
    cores = [w["core"] for w in unit["src_words"] if w.get("core")]
    passed = []
    if sum(c in PARTICLES.get(lang, ()) for c in cores) >= LEAST_PARTICLES.get(lang, 1):
        passed.append("particles")
    han = any(len(c) >= 4 and all(map(_han, c)) for c in cores)
    suru = lang == "ja" and any(c.startswith(("し", "す", "さ", "でき")) and c in SURU for c in cores[1:])
    if han or suru or _PHRASAL.search(unit["tr_text"]):
        passed.append("tuples")
    return passed


def newest(run: str, runs: Path = RUNS) -> int:
    """The run's newest job number (by number, not name)."""
    jobs = [int(p.name[4:]) for p in (runs / run).glob("job.*") if p.name[4:].isdigit()]
    if not jobs:
        raise FileNotFoundError(f"no job.<n> under {runs / run}")
    return max(jobs)


def stored(run: str, source: str, kind: str, tr: str, runs: Path = RUNS) -> tuple[int, list[dict]]:
    """The run's newest job number and that job's merged units for one source and translation."""
    n = newest(run, runs)
    path = runs / run / f"job.{n}" / source / "translations" / f"{kind}-{tr}" / "units_merged.json"
    return n, json.loads(path.read_text())


def eligible(unit: dict) -> bool:
    """Whether the unit can be annotated: it has source words and at least one spoken translated word."""
    return bool(unit.get("src_words")) and bool(spoken(unit))


def overlaps(a: dict, b: dict) -> bool:
    return a["start"] < b["end"] and b["start"] < a["end"]


def shares(n: int, counts: list[int]) -> list[int]:
    """n split in proportion to counts, by largest remainder (ties to the earlier)."""
    total = sum(counts)
    if not total:
        return [0] * len(counts)
    out = [n * c // total for c in counts]
    by_remainder = sorted(range(len(counts)), key=lambda i: -(n * counts[i] % total))
    for i in by_remainder[:n - sum(out)]:
        out[i] += 1
    return out


def pick(rng: random.Random, units: list[dict], k: int, taken: list[dict]) -> list[dict]:
    """Up to k units at random, none of them taken already or overlapping in time one that is (or each other)."""
    got = []
    for u in rng.sample(units, len(units)):
        if len(got) >= k:
            break
        if not any(u is t or overlaps(u, t) for t in taken + got):
            got.append(u)
    return got


def from_run(rng: random.Random, pools: dict[str, list[dict]], share: int,
             before: list[dict] = ()) -> list[tuple[str, dict]]:
    """[(source, unit)] drawn from one run's eligible units by source, `share` of them if it has that many, none of
    them one of `before` (the run's units drawn already) or overlapping one in time."""
    taken = []
    for source, k in (("subtitles", -(-share // 2)), ("transcript", None), ("subtitles", None)):
        k = share - len(taken) if k is None else k
        taken += [(source, u) for u in pick(rng, pools[source], k, list(before) + [u for _, u in taken])]
    return taken


def hard(name: str, part: str, pools: dict[str, dict[str, list[dict]]], seed: int) -> dict[str, list[tuple]]:
    """A hard set's part drawn by test from the runs' eligible units (pools[run][source]): {run: [(source, unit,
    test)]}, half the part's n (rounded up) by "particles", the rest by "tuples", a shortfall offered to the other
    test, then dropped; only units overlapping no unit of the base set's units.json from the same run."""
    s = SETS[name]
    runs, n = s["parts"][part]["runs"], s["parts"][part]["n"]
    base = {}
    for drawn in load(s["base"], "units.json")["units"]:
        base.setdefault(drawn["run"], []).append(drawn["unit"])
    passing = {test: {run: {source: [u for u in units if test in why(u, s["lang"])
                                     and not any(overlaps(u, b) for b in base.get(run, []))]
                            for source, units in pools[run].items()} for run in runs} for test in TESTS}
    rngs = {test: random.Random(f"{seed}:{name}:{part}:{test}") for test in TESTS}
    taken = {run: [] for run in runs}

    def take(test: str, k: int) -> int:
        counts = [len(passing[test][run]["subtitles"]) for run in runs]
        got = 0
        for run, share in zip(runs, shares(k, counts)):
            new = from_run(rngs[test], passing[test][run], share, [u for _, u, _ in taken[run]])
            taken[run] += [(source, u, test) for source, u in new]
            got += len(new)
        return got

    first = take("particles", -(-n // 2))
    second = take("tuples", n - first)
    take("particles", n - first - second)
    return taken


def made(name: str, source: str, scratch: Path = SCRATCH) -> tuple[int, list[dict]]:
    """A made set's units for one source, as glossed.make paired them, with 0 for their job; or an error saying to
    make the set first."""
    path = scratch / name / source / "units.json"
    if not path.exists():
        raise FileNotFoundError(f"no {path}: make {name} first (python -m learnsubs.evalsets make {name})")
    return 0, json.loads(path.read_text())


def draw(name: str, runs: Path = RUNS, seed: int = SEED, scratch: Path = SCRATCH) -> dict:
    """The set's units.json: its units drawn from the newest job of each run (a made set's from its units made under
    scratch, as job 0; a hard set's by `hard`, each with its `why`), listed by part, run and start."""
    s = SETS[name]
    units = []
    for part, p in s["parts"].items():
        rng = random.Random(f"{seed}:{name}:{part}")
        jobs, pools = {}, {}
        for run in p["runs"]:
            for source in SOURCES:
                jobs[run], stored_units = (made(name, source, scratch) if s.get("made") else
                                           stored(run, source, s["kind"], s["tr"], runs))
                pools.setdefault(run, {})[source] = [u for u in stored_units if eligible(u)]
        if s.get("hard"):
            for run, drawn in hard(name, part, pools, seed).items():
                units += [{"part": part, "run": run, "job": jobs[run], "source": source, "unit_id": u["id"],
                           "why": test, "unit": u} for source, u, test in sorted(drawn, key=lambda d: d[1]["start"])]
            continue
        counts = [len(pools[run]["subtitles"]) for run in p["runs"]]
        for run, share in zip(p["runs"], shares(p["n"], counts)):
            drawn = sorted(from_run(rng, pools[run], share), key=lambda su: su[1]["start"])
            units += [{"part": part, "run": run, "job": jobs[run], "source": source, "unit_id": u["id"], "unit": u}
                      for source, u in drawn]
    return {"set": name, "seed": seed, "units": [{"id": i, **u} for i, u in enumerate(units)]}


def numbered(words: list[dict]) -> list[str]:
    """Each word as "<index>: <core>", or "<index>: <surface> (not spoken)" where it has no core."""
    return [f"{i}: {w['core']}" if w.get("core") else f"{i}: {w['surface']} (not spoken)" for i, w in enumerate(words)]


def sheet(units: dict, part: str | None = None) -> list[dict]:
    """What an annotator sees of a set's units (of one part, or all): the two texts and the numbered words, nothing
    else of the unit (no times, no allowed mask, no run)."""
    return [{"id": u["id"], "src_text": u["unit"]["src_text"], "tr_text": u["unit"]["tr_text"],
             "src": numbered(u["unit"]["src_words"]), "tr": numbered(u["unit"]["tr_words"])}
            for u in units["units"] if part is None or u["part"] == part]
