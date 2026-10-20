"""Group spoken-language (src) and translation cues (en.srt, in any language) into units that translate each other.

Cues are nodes, time overlap is an edge; each connected component becomes one unit. A unit can be
longer than any single original cue, but its translated text covers exactly its src text, so every
highlighted translated word has its source word on screen at the same time. (Units call the translation
side "en": en_words, en_text.)
"""
import json
import sys
from dataclasses import asdict
from pathlib import Path

from .extract import WORK, load_config, section_lang
from . import langs
from .text import clean_tr, load_cues, tokenize_tr

MIN_OVERLAP = 0.25  # fraction of the shorter cue
MASK_TOLERANCE = 0.3  # s; an EN and a src cue this close in time may translate each other


def _overlap(a, b):
    return min(a[1], b[1]) - max(a[0], b[0])


def allowed_mask(en_words, src_words, en_cues, src_cues):
    """allowed[i][j] = 1 if EN word i's cue and src word j's cue overlap in time (± tolerance).

    Units can chain several cues together; without this, Jev happily links look-alikes across
    unrelated lines (the "1" of "condition 1" to the 01 of 初号機 two lines later)."""
    def near(e, j):
        a, b = en_cues[e], src_cues[j]
        return min(a["end"], b["end"]) - max(a["start"], b["start"]) > -MASK_TOLERANCE
    return [[int(near(ew["cue"], sw["cue"])) for sw in src_words] for ew in en_words]


def build_units(src_cues, en_cues, lang, tr=None):
    """tr: the translation's langs.TrLang (None: English)."""
    tr = tr or langs.translation("en")
    nodes = [("src", i, c["start"], c["end"]) for i, c in enumerate(src_cues)] + \
            [("en", i, c["start"], c["end"]) for i, c in enumerate(en_cues)]
    parent = list(range(len(nodes)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a in range(len(nodes)):
        for b in range(a + 1, len(nodes)):
            na, nb = nodes[a], nodes[b]
            if na[0] == nb[0]:
                continue
            ov = _overlap(na[2:], nb[2:])
            if ov > MIN_OVERLAP * min(na[3] - na[2], nb[3] - nb[2]):
                parent[find(a)] = find(b)
    groups: dict[int, list] = {}
    for k in range(len(nodes)):
        groups.setdefault(find(k), []).append(nodes[k])
    units = []
    for g in groups.values():
        src = sorted(i for kind, i, *_ in g if kind == "src")
        en = sorted(i for kind, i, *_ in g if kind == "en")
        words = []
        for i in src:
            cue_words = [dict(w, cue=i) for w in src_cues[i]["words"]]
            if words and cue_words:
                words[-1]["surface"] = words[-1]["surface"].rstrip() + lang.cue_sep  # visible gap between cues
            words += cue_words
        en_words = [dict(asdict(w), cue=i) for i in en for w in tokenize_tr(en_cues[i]["text"], tr.code)]
        units.append({
            "start": min(n[2] for n in g), "end": max(n[3] for n in g),
            "src_text": lang.cue_sep.join(src_cues[i]["text"] for i in src),
            "en_text": tr.joiner.join(en_cues[i]["text"].replace("\n", tr.joiner) for i in en),
            "src_words": words,
            "en_words": en_words,
            "allowed": allowed_mask(en_words, words, en_cues, src_cues),
        })
    units.sort(key=lambda u: u["start"])
    for k, u in enumerate(units):
        u["id"] = k
    return units


def pair_section(d: Path, lang, aligned_name="src_aligned.json", tr=None):
    """units.json from src_aligned.json and en.srt, the translation (in tr, a langs.TrLang; None: English)."""
    tr = tr or langs.translation("en")
    if not (d / "en.srt").exists():
        sys.exit(f"{d.name}: no translation subtitles (en.srt). Point the source's \"en_subs\" in sections.json "
                 "at an .srt file.")
    aligned = json.loads((d / aligned_name).read_text())
    # EN shares the src track's timing base: shift each EN cue like the nearest (original-time) src cue.
    src_orig = [(c["start"] - c["offset"], c["offset"]) for c in aligned["cues"]]
    en = []
    for c in load_cues(d / "en.srt", clean_tr):
        off = min(src_orig, key=lambda x: abs(x[0] - c.start / 1000))[1]
        en.append({"start": round(c.start / 1000 + off, 3), "end": round(c.end / 1000 + off, 3), "text": c.text})
    units = build_units(aligned["cues"], en, lang, tr)
    (d / "units.json").write_text(json.dumps(units, ensure_ascii=False, indent=1))
    both = sum(bool(u["src_words"]) and bool(u["en_words"]) for u in units)
    print(f"  {len(units)} units ({both} bilingual) from {len(aligned['cues'])} {lang.code} / {len(en)} {tr.code} cues")
    return units


def main():
    cfg = load_config()
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            print("pairing", sec["name"])
            pair_section(WORK / sec["name"], section_lang(cfg, sec["name"]))


if __name__ == "__main__":
    main()
