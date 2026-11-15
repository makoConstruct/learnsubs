"""The pages the player shows of a translation, as the site makes them: paginate (web/src/lib/render/pagination.ts) on
the units the Watch page makes of the layers, with the player's theme and limits, run through
web/scripts/debug-pages.ts; and the bundle's `pages` stage of them (stage).

A page's words are by place in its layer unit's own words (`src`, `tr`), which are the merged unit's words in order
(timings.export writes a unit's words as units_merged.json has them), so they are the unit's matching's rows and
columns. The site drops words with no text: the script says which it kept, and the sharpened influence is given at the
layer unit's full size, 0 for a word dropped.

Standard library only."""
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from .tracks import item, load_json, ms, track

WEB = Path(__file__).resolve().parents[2] / "web"
SCRIPT = "scripts/debug-pages.ts"


class NodeUnavailable(RuntimeError):
    def __init__(self):
        super().__init__("node unavailable")


def available() -> bool:
    """Whether node and the site's packages (tsx among them) are here to run the script."""
    return bool(shutil.which("node")) and (WEB / "node_modules" / "tsx").is_dir()


def paginate(source_layer: dict, translation_layer: dict, limits: dict | None = None) -> dict:
    """The pages of a translation layer on its source layer. `limits`: page limits (pagination.ts PageLimits, any of
    maxSeconds, maxHeight, maxLines, boundary) over DEFAULT_LIMITS, before the player sizes them.

    {"limits": the limits paginated with, "base_limits", "subtitle_size", "theme": the reading aids and spoken words
    shown, "units": for each layer unit, its word counts, the places of the words the site kept and their text, and
    whether the player shows it (`planned`), "pages": [{"unit": the layer unit's index, "part", "t0", "t1" (ms), "text",
    "source_words", "translation_words" (places in the unit), "ending", "warnings", "lines", "height"}] by start,
    "sharp": {unit index: [translation word][source word]} for each unit the player links}. Raises NodeUnavailable
    without node, RuntimeError when the script fails."""
    if not available():
        raise NodeUnavailable()
    request = {"source": source_layer, "translation": translation_layer, "limits": limits}
    run = subprocess.run(["node", "--import", "tsx", SCRIPT], cwd=WEB, input=json.dumps(request, ensure_ascii=False),
                         capture_output=True, text=True, timeout=120)
    if run.returncode:
        raise RuntimeError(f"{SCRIPT} failed: {said(run.stderr)}")
    out = json.loads(run.stdout)
    return {**{k: out[k] for k in ("limits", "base_limits", "subtitle_size", "theme", "units")},
            "pages": [{**p, "t0": ms(p["t0"]), "t1": ms(p["t1"])} for p in out["pages"]],
            "sharp": {k: u["sharp"] for k, u in enumerate(out["units"]) if u["sharp"] is not None}}


def said(stderr: str) -> str:
    """What a failed node process said went wrong: its error's line, else its last."""
    lines = [line.strip() for line in stderr.splitlines() if line.strip()]
    return next((line for line in lines if re.match(r"\w*Error: ", line)), lines[-1] if lines else "no output")


def stage(made, contents: dict, t: str, cache: Path) -> tuple[str, str | None]:
    """The `pages` stage of a translation whose layer is written: its file's contents put in contents[("pages", t)],
    and `sharp` added to each of its merged units' matchings (contents[("influence", t)]). made: the variant's
    tracks.Variant, its stages made. cache: a file where the pages are kept with the layer files' sizes and times, so
    they are made again only when a layer changes. Returns the stage's state and error."""
    if not available():
        return "skipped", "node unavailable"
    files = [made.d / "layers" / "source.json", made.d / "layers" / f"{t}.json"]
    try:
        key = [[f.name, (st := f.stat()).st_mtime_ns, st.st_size] for f in files]
    except OSError:
        return "skipped", f"its layer, layers/{t}.json, isn't there to read"
    kept = load_json(cache)
    if kept and kept.get("key") == key:
        result = {**kept["result"], "sharp": {int(k): x for k, x in kept["result"]["sharp"].items()}}  # JSON's keys
    else:
        layers = [load_json(f) for f in files]
        if None in layers:
            return "skipped", f"its layer, layers/{t}.json, isn't whole yet"
        try:
            result = paginate(*layers)
        except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as e:
            return "failed", str(e)
        cache.parent.mkdir(parents=True, exist_ok=True)
        part = cache.with_name(f".{cache.name}.{os.getpid()}.part")  # whole or not at all
        part.write_text(json.dumps({"key": key, "result": result}, ensure_ascii=False), encoding="utf-8")
        os.replace(part, cache)
    c = contents.setdefault(("pages", t), {"tracks": [], "matchings": [], "data": {}})
    c["data"] = {k: result[k] for k in ("limits", "base_limits", "subtitle_size", "theme")}
    place(made, contents, c, t, result)
    return "done", None


def squeezed(text: str) -> str:
    return "".join(text.split())


def place(made, contents: dict, c: dict, t: str, result: dict) -> None:
    """The pages as tracks of the bundle's items: V.T.pages, each from its merged unit with its words as the unit's
    matching's rows and columns, and V.T.boundaries.pages, why each starts where it does. A layer unit is the merged
    unit at its place, when it has the same words: one that doesn't is said in data.problems and gets no pages."""
    v, problems = made.v, []
    merged = (made.made.get(f"{v}.{t}.merged") or {"items": []})["items"]
    units = result["units"]
    matchings = {m["id"]: m for m in contents.get(("influence", t), {}).get("matchings", [])}
    if len(merged) != len(units):
        c["data"]["problems"] = [f"the layer has {len(units)} units and {v}.{t}.merged {len(merged)}: no pages "
                                 "placed"]
        return
    found = {}  # layer unit index: (merged item, its matching)
    for k, (u, it) in enumerate(zip(units, merged)):
        m = matchings.get(f"{v}.{t}.unit.{it['id']}")
        if m is None:
            problems.append(f"{v}.{t}.merged/{it['id']} has no matching: its pages aren't placed")
            continue
        sizes = (len(m["rows"]), len(m["cols"])), (u["words"]["src"], u["words"]["tr"])
        texts = ([squeezed(m["rows"][j]["text"]) for j in u["kept"]["src"]],
                 [squeezed(m["cols"][i]["text"]) for i in u["kept"]["tr"]]) if sizes[0] == sizes[1] else None
        if texts != ([squeezed(x) for x in u["src_text"]], [squeezed(x) for x in u["tr_text"]]):
            problems.append(f"layer unit {k} isn't {v}.{t}.merged/{it['id']} (its words differ): its pages aren't "
                            "placed")
            continue
        found[k] = it, m
        if k in result["sharp"]:
            m["matrices"]["sharp"] = result["sharp"][k]
    endings = {(p["unit"], p["part"]): p["ending"] for p in result["pages"]}
    pages, points = [], []
    for n, p in enumerate(result["pages"]):
        if p["unit"] not in found:
            continue
        it, m = found[p["unit"]]
        pages.append(item(n, p["t0"], p["t1"], p["text"], {
            "unit": it["id"], "part": p["part"], "ending": p["ending"], "warnings": p["warnings"], "lines": p["lines"],
            "height": round(p["height"], 2), "source_words": [m["rows"][j]["ref"] for j in p["source_words"]],
            "translation_words": [m["cols"][i]["ref"] for i in p["translation_words"]]},
            [f"{v}.{t}.merged/{it['id']}"]))
        # A page starts where its unit does, or where the page before it in its unit ended.
        reason = "Group start" if p["part"] == 0 else endings[p["unit"], p["part"] - 1]
        points.append(item(n, p["t0"], p["t0"], "", {"reason": reason, "unit": it["id"], "part": p["part"]},
                           [f"{v}.{t}.pages/{n}"]))
    if pages:
        c["tracks"] += [track(f"{v}.{t}.pages", "interval", pages), track(f"{v}.{t}.boundaries.pages", "point", points)]
    if problems:
        c["data"]["problems"] = problems
