"""Jev with translations that aren't English: top-1 on short subtitle-like pairs in five directions (ja→de, ko→zh,
ar→fr, en→ja, es→ru), ten pairs each, two of them idiomatic, with an answer key (evaluate_targets.json).

Top-1 is how often the source word Jev scores highest for a keyed translated word is one the key accepts, as in
docs/language-support.md's evaluation into English. Scored as the pipeline scores (influence.DEFAULT_MODE).

    uv run --env-file .env python -m learnsubs.evaluate_targets
"""
import asyncio
import json
from pathlib import Path

from . import langs
from .influence import DEFAULT_MODE, score_units
from .jev import Jev
from .text import tokenize_tr

DATA = Path(__file__).with_name("evaluate_targets.json")


def load() -> list[dict]:
    """[{lang, tr, pairs: [{src, tr, key: {translated word: [source words it may come from]}}]}]"""
    return json.loads(DATA.read_text())


def unit(lang_code: str, tr_code: str, pair: dict) -> dict:
    """The pair as one unit, worded as the pipeline words it (pair.build_units)."""
    lang = langs.get(lang_code)
    src = [{"surface": w.surface, "core": w.core} for w in lang.tokenize(lang.clean(pair["src"]))]
    tr = [{"surface": w.surface, "core": w.core} for w in tokenize_tr(pair["tr"], tr_code) if w.core]
    return {"id": 0, "src_text": pair["src"], "tr_text": pair["tr"], "src_words": src, "tr_words": tr,
            "allowed": [[1] * len(src) for _ in tr]}


def top1(unit: dict, matrix: list[list[float]], key: dict) -> tuple[int, int]:
    """(right, keyed): translated words in the key, and those whose brightest source word the key accepts."""
    right = keyed = 0
    for w, row in zip(unit["tr_words"], matrix):
        if w["core"] not in key:
            continue
        keyed += 1
        best = max(range(len(row)), key=lambda j: row[j])
        right += unit["src_words"][best]["core"] in key[w["core"]]
    return right, keyed


async def run(jev, directions) -> list[dict]:
    results = []
    for d in directions:
        units = [unit(d["lang"], d["tr"], p) for p in d["pairs"]]
        mats = await score_units(jev, units, langs.get(d["lang"]), DEFAULT_MODE, tr=langs.translation(d["tr"]))
        scores = [top1(u, m, p["key"]) for u, m, p in zip(units, mats, d["pairs"])]
        right, words = sum(r for r, _ in scores), sum(n for _, n in scores)
        results.append({"lang": d["lang"], "tr": d["tr"], "right": right, "words": words,
                        "misses": [p["tr"] for p, (r, n) in zip(d["pairs"], scores) if r < n]})
    return results


async def main():
    jev = Jev()
    try:
        results = await run(jev, load())
    finally:
        await jev.close()
    for r in results:
        print(f"{r['lang']}→{r['tr']}: top-1 {100 * r['right'] / r['words']:.1f}% ({r['right']}/{r['words']})"
              + (f"; missed in: {' | '.join(r['misses'])}" if r["misses"] else ""))
    print(f"cost ${jev.cost:.4f} ({jev.calls} calls, {jev.cached} cached)")


if __name__ == "__main__":
    asyncio.run(main())
