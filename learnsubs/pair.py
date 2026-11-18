"""Group spoken-language (src) and translation cues (tr.srt, in any language) into units that translate each other.

Cues are nodes, time overlap is an edge; each connected component becomes one unit. A unit can be
longer than any single original cue, but its translated text covers exactly its src text, so every
highlighted translated word has its source word on screen at the same time.
"""
import json
import math
import sys
from dataclasses import asdict
from pathlib import Path

from .extract import WORK, load_config, section_lang
from . import langs, trace
from .text import bracketed, clean_tr, load_cues, tokenize_tr

MIN_OVERLAP = 0.25  # fraction of the shorter cue
# A translation line of nothing but notes in brackets (text.bracketed) translates a source line only when more than this
# share of the source line is under it: a voice heard over a scene is said while its line is shown (Replay's [A band...?]
# over all of 밴드..부?, Band... club?; the transcript's 잡았다, Got it, under [I got it]). Text on the screen shown during
# a line of dialogue that runs on past it is not that line's translation: Alice and Steve's messages and calls were
# under 0.30 of the line in the supplied English, 0.36-0.47 of the transcript's, which was cut where they start.
SAID_UNDER = 0.5
MASK_TOLERANCE = 0.3  # s; a translation and a src cue this close in time may translate each other
LONG_UNIT_S = 15  # the trace's unit.longest_s check, informational: a unit has no length limit


def _overlap(a, b):
    return min(a[1], b[1]) - max(a[0], b[0])


def allowed_mask(tr_words, src_words, tr_cues, src_cues):
    """allowed[i][j] = 1 if translated word i's cue and src word j's cue overlap in time (± tolerance).

    Units can chain several cues together; without this, Jev happily links look-alikes across
    unrelated lines (the "1" of "condition 1" to the 01 of 初号機 two lines later)."""
    def near(e, j):
        a, b = tr_cues[e], src_cues[j]
        return min(a["end"], b["end"]) - max(a["start"], b["start"]) > -MASK_TOLERANCE
    return [[int(near(ew["cue"], sw["cue"])) for sw in src_words] for ew in tr_words]


def build_units(src_cues, tr_cues, lang, tr=None, trace_dir=None):
    """tr: the translation's langs.TrLang (None: English). trace_dir: the directory's name its trace notes give (dir),
    to tell translations paired at once apart.

    A source and a translation line are one unit's when they overlap by more than MIN_OVERLAP of the shorter; a
    translation line of nothing but notes in brackets (text.bracketed) only with a source line more than SAID_UNDER of
    which is under it, and else stands alone. Each such line some source line overlapped by more than MIN_OVERLAP is
    traced (pair.bracketed): joined or not, and how much of each of those lines was under it."""
    tr = tr or langs.translation("en")
    nodes = [("src", i, c["start"], c["end"]) for i, c in enumerate(src_cues)] + \
            [("tr", i, c["start"], c["end"]) for i, c in enumerate(tr_cues)]
    parent = list(range(len(nodes)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    notes = {i for i, c in enumerate(tr_cues) if bracketed(c["text"])}
    weighed: dict[int, list] = {}  # a bracketed line's: the source lines that overlap it as much as joins two others
    for a in range(len(nodes)):
        for b in range(a + 1, len(nodes)):
            na, nb = nodes[a], nodes[b]
            if na[0] == nb[0]:
                continue
            ov = _overlap(na[2:], nb[2:])
            if ov <= MIN_OVERLAP * min(na[3] - na[2], nb[3] - nb[2]):
                continue
            s, t = (na, nb) if na[0] == "src" else (nb, na)
            if t[1] in notes:
                under = ov / (s[3] - s[2])
                weighed.setdefault(t[1], []).append((s[1], under))
                if under <= SAID_UNDER:
                    continue
            parent[find(a)] = find(b)
    if trace.active():
        for i, found in sorted(weighed.items()):
            c, said = tr_cues[i], any(under > SAID_UNDER for _, under in found)
            trace.note("pair.bracketed", dir=trace_dir, t0=round(c["start"] * 1000), t1=round(c["end"] * 1000),
                       text=c["text"], joined=said,
                       why="a line of nothing but notes in brackets, with a source line said under it: its translation"
                       if said else "a line of nothing but notes in brackets (text on the screen, a sound) over source "
                                    "lines that run on past it: it stands alone",
                       lines=[{"text": src_cues[k]["text"], "under": round(under, 3)} for k, under in found],
                       limit={"under": SAID_UNDER})
    groups: dict[int, list] = {}
    for k in range(len(nodes)):
        groups.setdefault(find(k), []).append(nodes[k])
    units, members = [], []  # members: each unit's lines (the trace's pair.units)
    for g in groups.values():
        src = sorted(i for kind, i, *_ in g if kind == "src")
        tr_ids = sorted(i for kind, i, *_ in g if kind == "tr")
        members.append((src, tr_ids))
        words = []
        for i in src:
            cue_words = [dict(w, cue=i) for w in src_cues[i]["words"]]
            if words and cue_words:
                words[-1]["surface"] = words[-1]["surface"].rstrip() + lang.cue_sep  # visible gap between cues
            words += cue_words
        tr_words = [dict(asdict(w), cue=i) for i in tr_ids for w in tokenize_tr(tr_cues[i]["text"], tr.code)]
        units.append({
            "start": min(n[2] for n in g), "end": max(n[3] for n in g),
            "src_text": lang.cue_sep.join(src_cues[i]["text"] for i in src),
            "tr_text": tr.joiner.join(tr_cues[i]["text"].replace("\n", tr.joiner) for i in tr_ids),
            "src_words": words,
            "tr_words": tr_words,
            "allowed": allowed_mask(tr_words, words, tr_cues, src_cues),
        })
    lines = {id(u): m for u, m in zip(units, members)}
    units.sort(key=lambda u: u["start"])
    for k, u in enumerate(units):
        u["id"] = k
    if trace.active():
        trace.note("pair.units", dir=trace_dir, units=[
            {"id": u["id"], "src_cues": lines[id(u)][0], "tr_cues": lines[id(u)][1]} for u in units])
    return units


def place(aligned_cues: list[dict], tr_cues: list[dict], moved: bool) -> list[dict]:
    """The translation's lines (start, end in s, text) on the aligned source's timeline. Moved: each by its nearest
    source line's shift (`offset`, by the lines' own times), for a translation that shares the source's timing base;
    else as they are."""
    own = [(c["start"] - c["offset"], c["offset"]) for c in aligned_cues]
    placed = []
    for c in tr_cues:
        off = min(own, key=lambda x: abs(x[0] - c["start"]))[1] if moved else 0
        placed.append({"start": round(c["start"] + off, 3), "end": round(c["end"] + off, 3), "text": c["text"]})
    return placed


def choose_placement(aligned_cues: list[dict], tr_cues: list[dict]) -> tuple[bool, float, float]:
    """(moved, z moved, z as is): whether to move the translation with the source's shifts (place), by which of the
    two placements' line starts match the spoken source lines' better, sync.coarse_offset's z at zero lag between their
    onset masks. Equal scores keep the moved one. (True, 0.0, 0.0) when no line has a shift: the two are the same.

    Supplied subtitles may share the source's timing (one release's two tracks), so they are off the speech where it
    was and move with it; or be timed to the speech on their own, so moving them would put them off it. Not told apart:
    subtitles off the speech by less than sync.MIN_SHIFT_S beside a source that is on it, where neither is right."""
    from . import sync
    if not any(c["offset"] for c in aligned_cues):
        return True, 0.0, 0.0
    ms = lambda cues: [(c["start"] * 1000, c["end"] * 1000) for c in cues]
    source, moved, as_is = ms(aligned_cues), ms(place(aligned_cues, tr_cues, True)), ms(tr_cues)
    frames = math.ceil((max(end for _, end in source + moved + as_is) + 5000) / (sync.FRAME_S * 1000))
    reference = sync.onset_mask(source, frames)
    z_moved, z_as_is = (sync.coarse_offset(reference, sync.onset_mask(spans, frames))[2] for spans in (moved, as_is))
    return z_moved >= z_as_is, z_moved, z_as_is


def pair_section(d: Path, lang, aligned_name="src_aligned.json", tr=None, choose=False, gloss=False):
    """units.json from src_aligned.json and tr.srt, the translation (in tr, a langs.TrLang; None: English), moved with
    the source's shifts (place) or, with `choose`, as choose_placement decides (supplied subtitles; a gloss, written on
    the source's own lines, always moves with them). gloss: tr.srt is a gloss, read a line for each source line
    (load_cues' every_line), and each unit is marked "gloss"."""
    tr = tr or langs.translation("en")
    if not (d / "tr.srt").exists():
        sys.exit(f"{d.name}: no translation subtitles (tr.srt). Point the source's \"tr_subs\" in sections.json "
                 "at an .srt file.")
    aligned = json.loads((d / aligned_name).read_text())
    tr_cues = [{"start": c.start / 1000, "end": c.end / 1000, "text": c.text}
               for c in load_cues(d / "tr.srt", clean_tr, every_line=gloss)]
    moved = True
    if choose and any(c["offset"] for c in aligned["cues"]):
        moved, z_moved, z_as_is = choose_placement(aligned["cues"], tr_cues)
        trace.note("pair.placement", dir=d.name, moved=moved, z_moved=z_moved, z_kept=z_as_is)
        print(f"placement: moved with the source (z {z_moved:.1f}, as is {z_as_is:.1f})" if moved else
              f"placement: left as it is (z {z_as_is:.1f}, moved {z_moved:.1f})")
    elif choose:  # no line has a shift: the two placements are the same, and neither is scored
        trace.note("pair.placement", dir=d.name, moved=True, z_moved=None, z_kept=None)
    en = place(aligned["cues"], tr_cues, moved)
    units = build_units(aligned["cues"], en, lang, tr, trace_dir=d.name)
    if gloss:  # each unit says its translation is a gloss, made line by line: influence.merge_crossed never merges one
        for u in units:
            u["gloss"] = True
    longest = max((u["end"] - u["start"] for u in units), default=0)
    trace.note("check", name="unit.longest_s", dir=d.name, value=longest, op="<=", threshold=LONG_UNIT_S,
               **{"pass": longest <= LONG_UNIT_S})
    (d / "units.json").write_text(json.dumps(units, ensure_ascii=False, indent=1))
    both = sum(bool(u["src_words"]) and bool(u["tr_words"]) for u in units)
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
