"""EN<->src word influence with Jev (src: the spoken language, e.g. Japanese).

1. merge_crossed: adjacent units whose English lines borrow from each other's src lines get merged.
2. For every English word, ask (one request, one Score question per src word) how much of its
   meaning comes from each src word; and for every src word, how much it contributes to
   each English word. influence[en][src] = mean of the two directions, in 0..1.

Repeated words need disambiguation, since Jev can't count reliably. Two reference modes:
  "num":    "the" (occurrence 2 of "the" in the English text)
  "prefix": the final "the" in this excerpt of the English text: "I saw the cat and the"
  "ctx":    every word quoted with its neighbours, e.g. 「１」 (in 「全艦 第１種戦闘配置」), so look-alikes
            ("1" vs the 1 of "Unit 01") are told apart; repeats also get their ordinal.
"""
import asyncio
import json
import sys
from pathlib import Path

from .extract import WORK, load_config, section_lang
from .jev import Jev, score01

CTX = 3  # neighbours on each side quoted by the "ctx" reference mode
ORDINAL = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"]

# Question texts name the spoken language as {L} ("Japanese").
EN_FROM_SRC = [
    "None: the English word takes none of its meaning from the {L} word",
    "Slight: only a minor nuance or grammatical hint of the English word comes from the {L} word",
    "Substantial: a large part of the English word's meaning comes from the {L} word",
    "Full: the English word is a direct translation of the {L} word",
]
SRC_TO_EN = [
    "None: the {L} word contributes nothing to the English word",
    "Slight: the {L} word contributes only a minor nuance or grammatical hint to the English word",
    "Substantial: the {L} word supplies a large part of the English word's meaning",
    "Full: the English word is a direct translation of the {L} word",
]

# Appended to each question by the "note" flag: Jev otherwise scores every occurrence of a repeated word alike.
REPEAT_NOTE = ("The same word can occur more than once in a text. Judge only these specific occurrences: "
               "if this English word translates a different occurrence of the same {L} word, the answer is None.")

# Alternative src->EN phrasings (mode flag of the same name), each with its own criteria.
PHRASINGS = {
    "aligned": (
        "In a word-by-word alignment of this translation, is the English word {en} aligned with the {L} word {src}?",
        ["Not aligned: the English word aligns with a different {L} word (or a different occurrence of the "
         "same word), or with nothing",
         "Weakly aligned: only a minor part of the English word's meaning comes from here",
         "Partly aligned: a large part of the English word's meaning comes from here",
         "Aligned: this is where the English word comes from"]),
    "gloss": (
        "If this translation were laid out as an interlinear gloss, with each English word written under the {L} "
        "word it translates, would the English word {en} be written under the {L} word {src}?",
        ["No: it would go under another {L} word (or another occurrence of the same word), or nowhere",
         "Barely: only a minor nuance or grammatical hint belongs here",
         "Partly: a large part of its meaning belongs here",
         "Yes: it goes right under this {L} word"]),
}

# Terse variant: criteria are repeated in every question, so they dominate the input tokens.
SHORT = ["none", "slight hint", "substantial part", "direct translation"]


def word_refs(words: list[str], lang, mode: str) -> list[str]:
    """Human-readable reference to each word, disambiguating repeats per `mode`. lang None: English."""
    en = lang is None
    norm = [w.lower() for w in words] if en or lang.cased else list(words)
    q = (lambda s: f'"{s}"') if en else lang.q
    text_name = "English text" if en else f"{lang.name} text"
    joiner = " " if en else lang.joiner
    refs, seen = [], {}
    for i, w in enumerate(words):
        seen[norm[i]] = seen.get(norm[i], 0) + 1
        if mode == "ctx":
            k = seen[norm[i]]
            ctx = joiner.join(words[max(0, i - CTX):i + CTX + 1])
            ordinal = (f"the {ORDINAL[k - 1] if k <= 10 else str(k) + 'th'} occurrence of "
                       if norm.count(norm[i]) > 1 else "")
            refs.append(f"{ordinal}{q(w)} (as in {q(ctx)})")
        elif norm.count(norm[i]) == 1:
            refs.append(q(w))
        elif mode == "num":
            k = seen[norm[i]]
            refs.append(f"{q(w)} (the {ORDINAL[k - 1] if k <= 10 else str(k) + 'th'} occurrence of {q(w)} "
                        f"in the {text_name})")
        else:
            prefix = joiner.join(words[:i + 1])
            refs.append(f"the final {q(w)} in this excerpt from the start of the {text_name}: {q(prefix)}")
    return refs


def _cores(unit):
    src = [w["core"] for w in unit["src_words"]]
    en = [w["core"] or w["surface"] for w in unit["en_words"]]
    return src, en


async def merge_crossed(jev: Jev, units: list[dict], lang, max_gap=2.0, max_len=15.0):
    """Merge neighbours when an English line translates content of the other unit's src line."""
    L, key = lang.name, lang.name.lower()

    async def crossed(a, b):
        state = {f"{key}_line_1": a["src_text"], "english_line_1": a["en_text"],
                 f"{key}_line_2": b["src_text"], "english_line_2": b["en_text"]}
        ans = await jev.ask(state, {
            "e1j2": {"type": "noul", "instructions":
                     f"Part of English line 1 is a translation of something said only in {L} line 2."},
            "e2j1": {"type": "noul", "instructions":
                     f"Part of English line 2 is a translation of something said only in {L} line 1."},
        })
        return max(ans["e1j2"]["noul"], ans["e2j1"]["noul"])

    out = [units[0]]
    for u in units[1:]:
        p = out[-1]
        bilingual = p["src_words"] and p["en_words"] and u["src_words"] and u["en_words"]
        if bilingual and u["start"] - p["end"] < max_gap and u["end"] - p["start"] < max_len \
                and await crossed(p, u) > 0.5:
            p["src_words"][-1]["surface"] = p["src_words"][-1]["surface"].rstrip() + lang.cue_sep
            # Crossed translations: every EN word may draw on every src word of the other unit.
            nsrc_p, nsrc_u = len(p["src_words"]), len(u["src_words"])
            p["allowed"] = [row + [1] * nsrc_u for row in p["allowed"]] + \
                           [[1] * nsrc_p + row for row in u["allowed"]]
            p.update(end=max(p["end"], u["end"]), src_text=p["src_text"] + lang.cue_sep + u["src_text"],
                     en_text=p["en_text"] + " " + u["en_text"], src_words=p["src_words"] + u["src_words"],
                     en_words=p["en_words"] + u["en_words"], merged=p.get("merged", [p["id"]]) + [u["id"]])
        else:
            out.append(u)
    for k, u in enumerate(out):
        u["id"] = k
    return out


async def unit_influence(jev: Jev, unit: dict, lang, mode: str, **kw) -> list[list[float]]:
    """influence[en][src]. EN words that aren't spoken (empty core: a dialogue dash, "[door slams]") are shown
    but never asked about: their rows are 0."""
    said = [i for i, w in enumerate(unit["en_words"]) if w["core"]]
    if len(said) == len(unit["en_words"]):
        return await _influence(jev, unit, lang, mode, **kw)
    sub = dict(unit, en_words=[unit["en_words"][i] for i in said])
    if unit.get("allowed"):
        sub["allowed"] = [unit["allowed"][i] for i in said]
    rows = dict(zip(said, await _influence(jev, sub, lang, mode, **kw) if said else []))
    return [rows.get(i, [0.0] * len(unit["src_words"])) for i in range(len(unit["en_words"]))]


async def _influence(jev: Jev, unit: dict, lang, mode: str, short=False, direction="both",
                     masked=True, repeat_note=False, phrasing=None) -> list[list[float]]:
    """direction: "both" averages the two question directions; "en"/"src" use only one (half the cost).
    masked: skip word pairs whose cues don't overlap in time (unit["allowed"])."""
    L = lang.name
    src, en = _cores(unit)
    en_from_src, src_to_en = (SHORT, SHORT) if short else ([c.format(L=L) for c in EN_FROM_SRC],
                                                           [c.format(L=L) for c in SRC_TO_EN])
    src_ref, en_ref = word_refs(src, lang, mode), word_refs(en, None, mode)
    state = {L.lower(): unit["src_text"], "english": unit["en_text"]}
    # Pairs from cues that are far apart in time are never asked about (they stay 0).
    ok = unit.get("allowed") if masked else None
    allowed = (lambda i, j: ok[i][j]) if ok else (lambda i, j: True)
    tail = " " + REPEAT_NOTE.format(L=L) if repeat_note else ""
    k = lang.code  # question keys

    async def en_row(i):
        js = [j for j in range(len(src)) if allowed(i, j)]
        if not js:
            return [0.0] * len(src)
        ans = await jev.ask(state, {f"{k}{j}": {
            "type": "score", "criteria": en_from_src,
            "instructions": f"How much of the meaning of the English word {en_ref[i]} comes from the "
                            f"{L} word {src_ref[j]}?" + tail} for j in js})
        return [score01(ans[f"{k}{j}"], len(en_from_src)) if j in js else 0.0 for j in range(len(src))]

    async def src_col(j):
        is_ = [i for i in range(len(en)) if allowed(i, j)]
        if not is_:
            return [0.0] * len(en)
        if phrasing:
            tmpl, crit = PHRASINGS[phrasing]
            crit = [c.format(L=L) for c in crit]
            qs = {f"en{i}": {"type": "score", "criteria": crit,
                             "instructions": tmpl.format(L=L, src=src_ref[j], en=en_ref[i]) + tail} for i in is_}
        else:
            crit = src_to_en
            qs = {f"en{i}": {"type": "score", "criteria": crit,
                             "instructions": f"How much does the {L} word {src_ref[j]} contribute to the meaning "
                                             f"of the English word {en_ref[i]} in this translation?" + tail}
                  for i in is_}
        ans = await jev.ask(state, qs)
        return [score01(ans[f"en{i}"], len(crit)) if i in is_ else 0.0 for i in range(len(en))]

    if direction in ("both", "en"):
        rows = await asyncio.gather(*(en_row(i) for i in range(len(en))))
        if direction == "en":
            return [[round(x, 3) for x in r] for r in rows]
    cols = await asyncio.gather(*(src_col(j) for j in range(len(src))))
    if direction == "src":
        return [[round(cols[j][i], 3) for j in range(len(src))] for i in range(len(en))]
    return [[round((rows[i][j] + cols[j][i]) / 2, 3) for j in range(len(src))] for i in range(len(en))]


# src->EN questions only (as good as both directions at half the cost), phrased as word alignment: unlike
# "how much does X contribute", it makes Jev pick the right occurrence of a repeated word.
DEFAULT_MODE = "ctx_srconly_aligned"
EXPERIMENTS = ("ctx", "num", "num_nomask", "prefix", "num_short", "num_enonly", "num_srconly")


async def score_units(jev: Jev, units, lang, mode):
    ref_mode, *flags = mode.split("_")
    direction = "en" if "enonly" in flags else "src" if "srconly" in flags else "both"
    return await asyncio.gather(*(unit_influence(jev, u, lang, ref_mode, short="short" in flags,
                                                 direction=direction, masked="nomask" not in flags,
                                                 repeat_note="note" in flags,
                                                 phrasing=next((f for f in flags if f in PHRASINGS), None))
                                  for u in units))


async def run_section(d: Path, lang, modes=(DEFAULT_MODE,)):
    """modes: <ref mode>[_short|_enonly|_srconly]; each writes influence_jev_<mode>.json"""
    jev = Jev()
    try:
        units = json.loads((d / "units.json").read_text())
        units = await merge_crossed(jev, units, lang)
        merged = [u for u in units if "merged" in u]
        print(f"  merged {len(merged)} unit groups")
        (d / "units_merged.json").write_text(json.dumps(units, ensure_ascii=False, indent=1))
        for mode in modes:
            before = jev.cost_all
            todo = [u for u in units if u["src_words"] and u["en_words"]]
            mats = await score_units(jev, todo, lang, mode)
            out = {u["id"]: m for u, m in zip(todo, mats)}
            (d / f"influence_jev_{mode}.json").write_text(json.dumps(out))
            cost = jev.cost_all - before
            (d / f"influence_jev_{mode}.cost.json").write_text(json.dumps({"cost": cost}))
            print(f"  jev/{mode}: {len(todo)} units, cost ${cost:.4f}")
        print(f"  jev total: {jev.calls} calls ({jev.cached} cached), {jev.input_tokens} input tokens, "
              f"${jev.cost:.4f}")
    finally:
        await jev.close()


async def run_eval(d: Path, lang, modes):
    """Score the frozen evaluation units (eval/<section>/units_merged.json) without re-merging."""
    jev = Jev()
    try:
        units = [u for u in json.loads((d / "units_merged.json").read_text()) if u["src_words"] and u["en_words"]]
        for mode in modes:
            before = jev.cost_all
            mats = await score_units(jev, units, lang, mode)
            (d / f"influence_jev_{mode}.json").write_text(json.dumps({u["id"]: m for u, m in zip(units, mats)}))
            (d / f"influence_jev_{mode}.cost.json").write_text(json.dumps({"cost": jev.cost_all - before}))
            print(f"  eval jev/{mode}: cost ${jev.cost_all - before:.4f}")
        print(f"  new spend ${jev.cost:.4f}, {jev.calls} calls ({jev.cached} cached)")
    finally:
        await jev.close()


def main():
    cfg = load_config()
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    modes = next((a.split("=", 1)[1].split(",") for a in sys.argv if a.startswith("--modes=")), None)
    if "--eval" in sys.argv:
        for name in names:
            print("eval influence", name)
            asyncio.run(run_eval(Path("eval") / name, section_lang(cfg, name), modes or ["num"]))
        return
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            print("influence", sec["name"])
            modes = EXPERIMENTS if "--experiments" in sys.argv else modes or (DEFAULT_MODE,)
            asyncio.run(run_section(WORK / sec["name"], section_lang(cfg, sec["name"]), modes))


if __name__ == "__main__":
    main()
