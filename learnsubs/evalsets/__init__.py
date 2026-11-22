"""Hand-annotated word-alignment evaluation sets: which sets there are, where their files live, how they're read.

A set is units drawn at random from stored debugger runs (draw.py), annotated by two blind passes and settled into
links, against which an influence method's scores are judged. Its files sit under eval/<set>/; scratch (sheets,
passes in progress) under SCRATCH. See docs/superpowers/specs/2026-11-21-alignment-eval-sets-design.md.

    uv run python -m learnsubs.evalsets draw SET...
"""
import json
from pathlib import Path

EVAL = Path(__file__).resolve().parents[2] / "eval"  # the repository's, wherever a command is run from
RUNS = Path("/Users/jmz/git/learnsubs/work/debug")
SCRATCH = Path("/Users/jmz/git/learnsubs/work/eval-sets")
SEED = 20261121

JA_TUNE = ["gits-s01e01-ja-fixed", "gits-s01e02-ja", "hanamaru-e01-ja"]
ZH_TUNE = ["linkclick-s01e01-zh", "linkclick-s01e02-zh"]


def _main(lang, kind, tune, unseen):
    return {"lang": lang, "tr": "en", "kind": kind,
            "parts": {"tune": {"runs": tune, "n": 60}, "unseen": {"runs": [unseen], "n": 40}}}


def _made(tr):
    """A ja→tr gloss with no stored run: its units are made into SCRATCH/<set>/<source>/units.json first."""
    return {"lang": "ja", "tr": tr, "kind": "gloss", "parts": {"check": {"runs": ["gits-s01e02-ja"], "n": 30}},
            "made": True}


def _hard(base: dict, name: str) -> dict:
    """The harder units of a main set: its languages and runs, 36 tune and 24 unseen units drawn by draw.why's tests,
    none overlapping in time the main set's own units."""
    return {"lang": base["lang"], "tr": base["tr"], "kind": base["kind"], "base": name, "hard": True,
            "parts": {"tune": {"runs": base["parts"]["tune"]["runs"], "n": 36},
                      "unseen": {"runs": base["parts"]["unseen"]["runs"], "n": 24}}}


SETS = {
    "ja-en-gloss": _main("ja", "gloss", JA_TUNE, "chainsmoker-s01e01-ja"),
    "ja-en-supplied": _main("ja", "subtitles", JA_TUNE, "chainsmoker-s01e01-ja"),
    "zh-en-gloss": _main("zh", "gloss", ZH_TUNE, "linkclick-s01e03-zh"),
    "zh-en-supplied": _main("zh", "subtitles", ZH_TUNE, "linkclick-s01e03-zh"),
    "en-zh-gloss": {"lang": "en", "tr": "zh", "kind": "gloss",
                    "parts": {"check": {"runs": ["alicesteve-s01e01-en", "alicesteve-s01e02-en"], "n": 30}}},
    "ja-de-gloss": _made("de"),
    "ja-es-gloss": _made("es"),
    "ja-ko-gloss": _made("ko"),
}
SETS |= {f"{name}-x": _hard(SETS[name], name)
         for name in ("ja-en-gloss", "ja-en-supplied", "zh-en-gloss", "zh-en-supplied")}


def load(name: str, file: str) -> dict:
    """eval/<name>/<file>, as JSON."""
    return json.loads((EVAL / name / file).read_text())


def save(name: str, file: str, data: dict) -> None:
    """Write eval/<name>/<file> as JSON (non-ASCII text kept as written), making its folder."""
    path = EVAL / name / file
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")


def spoken(unit: dict) -> list[int]:
    """Indices of the unit's translated words that are spoken (have a core): the only ones annotated or scored."""
    return [i for i, w in enumerate(unit["tr_words"]) if w.get("core")]
