"""Jev's baseline for a set, and the made sets' units: a stored source glossed into a language no run translated to.

copied gives a stored set Jev's scores as its jobs stored them; asked asks Jev afresh about a set's units in a mode (a
made set's baseline, which no job scored, or any set's scores in a mode the stored jobs don't hold). make glosses and
pairs a made set's stored source lines as a job would, under SCRATCH/<set>/<source>/, for draw to read. Scores go in
the score file format score.py reads.
"""
import asyncio
import json
import shutil
from pathlib import Path

from .. import langs
from ..gloss import gloss_srt
from ..influence import score_units, score_units_grouped
from ..jev import Jev
from ..pair import pair_section
from . import RUNS, SCRATCH, SETS
from .draw import SOURCES, newest

STORED = "ctx_srconly_aligned"  # the mode whose scores the stored jobs hold (influence_jev_<mode>.json)


def pairs(unit: dict) -> int:
    """The word pairs Jev scores for a unit."""
    return len(unit["src_words"]) * len(unit["tr_words"])


def _checked(m, unit: dict, key: str) -> list[list[float]]:
    """m, if it is a matrix[translated word][source word] of the unit's shape; else a ValueError naming the unit."""
    if m is None:
        raise ValueError(f"unit {key}: no matrix")
    if len(m) != len(unit["tr_words"]) or any(len(row) != len(unit["src_words"]) for row in m):
        raise ValueError(f"unit {key}: a matrix of {len(m)} rows (of {[len(row) for row in m]}) is not the unit's "
                         f"{len(unit['tr_words'])} translated by {len(unit['src_words'])} source words")
    return m


def copied(name: str, units: dict, runs: Path = RUNS) -> dict:
    """A stored set's score file: each drawn unit's matrix as its job stored it (influence_jev_<STORED>.json, under its
    unit_id, in its run's job, source and translation), and as cost, for each job folder drawn from, its stored cost
    times the drawn units' share of the pairs of all its units (units_merged.json)."""
    s = SETS[name]
    folders = {}
    for u in units["units"]:
        folders.setdefault((u["run"], u["job"], u["source"]), []).append(u)
    scores, cost = {}, 0.0
    for (run, job, source), drawn in folders.items():
        d = runs / run / f"job.{job}" / source / "translations" / f"{s['kind']}-{s['tr']}"
        stored = json.loads((d / f"influence_jev_{STORED}.json").read_text())
        for u in drawn:
            scores[u["id"]] = _checked(stored.get(str(u["unit_id"])), u["unit"], str(u["id"]))
        total = sum(pairs(u) for u in json.loads((d / "units_merged.json").read_text()))
        job_cost = json.loads((d / f"influence_jev_{STORED}.cost.json").read_text())["cost"]
        cost += job_cost * sum(pairs(u["unit"]) for u in drawn) / total
    return {"method": f"jev {STORED}", "cost": cost, "scores": {str(i): m for i, m in sorted(scores.items())}}


def asked(name: str, units: dict, spend=lambda usd: None, mode: str = STORED) -> dict:
    """A set's score file from asking Jev afresh about its units, in the set's languages and in the mode, named as the
    file's method; by default the mode the stored jobs hold (STORED), so that every set's baseline is the same
    method. In a mode with the claims flag the file also has "groups", {unit id: groups} for the units that have any
    (score_units_grouped). cost is what Jev's client says everything cost, host questions and cached answers
    included. spend: called with each new request's cost as it is paid."""
    s = SETS[name]
    claims = "claims" in mode.split("_")[1:]
    # the set's ids, not the units' own: units drawn from several runs may share an id, and groups come back by id
    bare = [u["unit"] | {"id": u["id"]} if claims else u["unit"] for u in units["units"]]

    async def ask():
        jev = Jev(spend=spend)
        try:
            lang, tr = langs.get(s["lang"]), langs.translation(s["tr"])
            if claims:
                mats, groups = await score_units_grouped(jev, bare, lang, mode, tr=tr)
            else:
                mats, groups = await score_units(jev, bare, lang, mode, tr=tr), None
            return mats, groups, jev.cost_all
        finally:
            await jev.close()

    mats, groups, cost = asyncio.run(ask())
    scores = {str(u["id"]): _checked(m, u["unit"], str(u["id"])) for u, m in zip(units["units"], mats)}
    out = {"method": f"jev {mode}", "cost": cost, "scores": scores}
    if groups is not None:
        out["groups"] = {str(key): groups[key] for key in sorted(groups)}
    return out


def make(name: str, runs: Path = RUNS, scratch: Path = SCRATCH) -> float:
    """Make a made set's units, for each source: its run's newest stored src.srt and src_aligned.json copied into
    scratch/<set>/<source>/, glossed into the set's translation (gloss.srt, copied to tr.srt) and paired as a gloss
    into units.json, each unit given an id if it has none. Returns what the glosses cost."""
    s = SETS[name]
    if not s.get("made"):
        raise ValueError(f"{name} is drawn from stored runs: only a made set is made")
    run, *others = sorted({r for p in s["parts"].values() for r in p["runs"]})
    if others:
        raise ValueError(f"{name} names runs {run}, {', '.join(others)}: a made set is made from one run")
    lang, tr = langs.get(s["lang"]), langs.translation(s["tr"])
    job = newest(run, runs)
    spent = 0.0
    for source in SOURCES:
        d = scratch / name / source
        d.mkdir(parents=True, exist_ok=True)
        for file in ("src.srt", "src_aligned.json"):
            shutil.copyfile(runs / run / f"job.{job}" / source / "translations" / file, d / file)
        spent += asyncio.run(gloss_srt(d, lang, target=s["tr"]))
        shutil.copyfile(d / "gloss.srt", d / "tr.srt")
        pair_section(d, lang, tr=tr, gloss=True)
        units = json.loads((d / "units.json").read_text())
        for k, u in enumerate(units):
            u.setdefault("id", k)
        (d / "units.json").write_text(json.dumps(units, ensure_ascii=False, indent=1))
    return spent
