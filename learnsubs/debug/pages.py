"""The pages the player shows of a translation, as the site makes them: paginate (web/src/lib/render/pagination.ts) on
the units the Watch page makes of the layers, with the player's theme and limits, run through
web/scripts/debug-pages.ts; and the bundle's `pages` stage of them (stage).

A page's words are by place in its layer unit's own words (`src`, `tr`), which are the merged unit's words in order
(timings.export writes a unit's words as units_merged.json has them), so they are the unit's matching's rows and
columns. The site drops words with no text: the script says which it kept, and the sharpened influence is given at the
layer unit's full size, 0 for a word dropped.

Standard library only."""
import json
import re
import shutil
import subprocess
from pathlib import Path

from .tracks import item, load_json, ms, track

REPO = Path(__file__).resolve().parents[2]
WEB = REPO / "web"
SCRIPT = "scripts/debug-pages.ts"
DATA = ("limits", "base_limits", "subtitle_size", "theme", "assumes")  # what the stage's data says of how it paged


class NodeUnavailable(RuntimeError):
    def __init__(self):
        super().__init__("node unavailable")


def code_files() -> list[Path]:
    """The files the pages are made by: the script, the site's render and layer code, its languages and the theme."""
    lib = WEB / "src" / "lib"
    found = [WEB / SCRIPT, lib / "languages.ts", REPO / "learnsubs" / "langs" / "languages.json",
             REPO / "themes" / "default.json"]
    for d in (lib / "render", lib / "learnsub"):
        found += sorted(p for p in d.rglob("*") if p.is_file())
    return found


def stamp(f: Path) -> list:
    """A file as a cache key has it: its path, time and size (None for both when it isn't there)."""
    try:
        st = f.stat()
        return [str(f), st.st_mtime_ns, st.st_size]
    except OSError:
        return [str(f), None, None]


def available() -> bool:
    """Whether node and the site's packages (tsx among them) are here to run the script."""
    return bool(shutil.which("node")) and (WEB / "node_modules" / "tsx").is_dir()


def paginate(source_layer: dict, translation_layer: dict, limits: dict | None = None) -> dict:
    """The pages of a translation layer on its source layer. `limits`: page limits (pagination.ts PageLimits, any of
    maxSeconds, maxHeight, maxLines, boundary) over DEFAULT_LIMITS, before the player sizes them.

    {"limits": the limits paginated with, "base_limits", "subtitle_size", "theme": the reading aids and spoken words
    shown, "assumes": what the script takes the player's viewer to be ("native", their language: the translation's;
    "readings": whether their reading aids are on, readingsFor's default for them), "units": for each layer unit, its
    word counts, the places of the words the site kept and their text, and whether the player shows it (`planned`),
    "pages": [{"unit": the layer unit's index, "part", "t0", "t1" (ms), "text", "source_words", "translation_words"
    (places in the unit), "ending", "warnings", "lines", "height"}] by start, "sharp": {unit index: [translation
    word][source word]} for each unit the player links}. Raises NodeUnavailable without node, RuntimeError when the
    script fails."""
    if not available():
        raise NodeUnavailable()
    request = {"source": source_layer, "translation": translation_layer, "limits": limits}
    run = subprocess.run(["node", "--import", "tsx", SCRIPT], cwd=WEB, input=json.dumps(request, ensure_ascii=False),
                         capture_output=True, text=True, timeout=120)
    if run.returncode:
        raise RuntimeError(f"{SCRIPT} failed: {said(run.stderr)}")
    out = json.loads(run.stdout)
    return {**{k: out[k] for k in (*DATA, "units")},
            "pages": [{**p, "t0": ms(p["t0"]), "t1": ms(p["t1"])} for p in out["pages"]],
            "sharp": {k: u["sharp"] for k, u in enumerate(out["units"]) if u["sharp"] is not None}}


def said(stderr: str) -> str:
    """What a failed node process said went wrong: its error's line, else its last."""
    lines = [line.strip() for line in stderr.splitlines() if line.strip()]
    return next((line for line in lines if re.match(r"\w*Error: ", line)), lines[-1] if lines else "no output")


def stage(made, contents: dict, t: str, cache: Path) -> tuple[str, str | None]:
    """The `pages` stage of a translation whose layer is written: its file's contents put in contents[("pages", t)],
    and `sharp` added to each of its merged units' matchings (contents[("influence", t)]). made: the variant's
    tracks.Variant, its stages made. cache: a file where the pages are kept with the sizes and times of the layers and
    of the code that pages them (code_files), so they are made again only when one changes. Returns the stage's state
    and error; a script answer not as this expects is also said in data.problems."""
    from .bundle import write_json  # bundle imports this module
    if not available():
        return "skipped", "node unavailable"
    layers = [made.d / "layers" / "source.json", made.d / "layers" / f"{t}.json"]
    key = [stamp(f) for f in layers + code_files()]
    if any(None in k for k in key[:2]):
        return "skipped", f"its layers, layers/source.json and layers/{t}.json, aren't there to read"
    c = contents.setdefault(("pages", t), {"tracks": [], "matchings": [], "data": {}})
    try:
        kept = load_json(cache)
        if kept and kept.get("key") == key:
            result = {**kept["result"], "sharp": {int(k): x for k, x in kept["result"]["sharp"].items()}}  # JSON keys
        else:
            values = [load_json(f) for f in layers]
            if None in values:
                return "skipped", f"its layer, layers/{t}.json, isn't whole yet"
            try:
                result = paginate(*values)
            except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as e:
                return "failed", str(e)
            try:
                cache.parent.mkdir(parents=True, exist_ok=True)
                write_json(cache, {"key": key, "result": result})
            except OSError:
                pass  # made again next time
        c["data"] = {k: result[k] for k in DATA}
        place(made, contents, c, t, result)
    except (KeyError, TypeError, IndexError, AttributeError) as e:
        problem = f"{SCRIPT}'s answer isn't as pages.py expects: {type(e).__name__}: {e}"
        c["tracks"], c["data"] = [], {"problems": [problem]}
        return "failed", problem
    return "done", None


def squeezed(text: str) -> str:
    return "".join(text.split())


def placement(merged: list[dict], matchings: dict, units: list[dict], v: str, t: str) -> list[dict]:
    """For each layer unit of a paginate result (`units`), the merged unit it is: {"merged": its id, "reason": None}, the
    merged unit at its place in V.T.merged (`merged`, its items in order) when that unit's matching (`matchings`, by id)
    has the same words, else {"merged": None, "reason": why not}."""
    if len(merged) != len(units):
        why = f"the layer has {len(units)} units and {v}.{t}.merged {len(merged)}"
        return [{"merged": None, "reason": why} for _ in units]
    out = []
    for k, (u, it) in enumerate(zip(units, merged)):
        m = matchings.get(f"{v}.{t}.unit.{it['id']}")
        sizes = (m and (len(m["rows"]), len(m["cols"])), (u["words"]["src"], u["words"]["tr"]))
        texts = ([squeezed(m["rows"][j]["text"]) for j in u["kept"]["src"]],
                 [squeezed(m["cols"][i]["text"]) for i in u["kept"]["tr"]]) if m and sizes[0] == sizes[1] else None
        if m is None:
            out.append({"merged": None, "reason": f"{v}.{t}.merged/{it['id']} has no matching"})
        elif texts != ([squeezed(x) for x in u["src_text"]], [squeezed(x) for x in u["tr_text"]]):
            out.append({"merged": None, "reason": f"layer unit {k} isn't {v}.{t}.merged/{it['id']} (its words differ)"})
        else:
            out.append({"merged": it["id"], "reason": None})
    return out


def not_shown(unit: dict) -> dict:
    """The places of a layer unit's words the site doesn't show (no text: rebuild drops them), by side as a matching
    names them: rows (source words) and cols (translation words)."""
    kept = {side: set(unit["kept"][side]) for side in ("src", "tr")}
    return {"rows": [j for j in range(unit["words"]["src"]) if j not in kept["src"]],
            "cols": [i for i in range(unit["words"]["tr"]) if i not in kept["tr"]]}


def place(made, contents: dict, c: dict, t: str, result: dict) -> None:
    """The pages as tracks of the bundle's items: V.T.pages, each from its merged unit with its words as the unit's
    matching's rows and columns, and V.T.boundaries.pages, why each starts where it does. A layer unit is the merged
    unit at its place, when it has the same words (placement): one that isn't is said in data.problems and gets no
    pages. Each placed unit's matching gets the sharpened influence and attrs.not_shown."""
    v = made.v
    merged = (made.made.get(f"{v}.{t}.merged") or {"items": []})["items"]
    units = result["units"]
    matchings = {m["id"]: m for m in contents.get(("influence", t), {}).get("matchings", [])}
    placed = placement(merged, matchings, units, v, t)
    if len(merged) != len(units):
        c["data"]["problems"] = [f"{placed[0]['reason'] if placed else 'the layer has no units'}: no pages placed"]
        return
    problems = [f"{p['reason']}: its pages aren't placed" for p in placed if p["merged"] is None]
    found = {}  # layer unit index: (merged item, its matching)
    for k, (u, it, p) in enumerate(zip(units, merged, placed)):
        if p["merged"] is None:
            continue
        found[k] = it, (m := matchings[f"{v}.{t}.unit.{it['id']}"])
        m["attrs"]["not_shown"] = not_shown(u)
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
