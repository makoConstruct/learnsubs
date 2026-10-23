"""Adding a translation to a sealed learnsub (serve.run_addition): the stages after alignment run again for the
new translation only, on the timed source rebuilt from the file.

The file keeps each source cue's own times and text, and each source word's aligned times as a span of its cue.
It doesn't keep the shift the aligner estimated for each cue (align.estimate_offsets), and doesn't need it: a gloss
is timed on the source cues' own times, so both sides pair on those (offset 0). Each rebuilt cue spans its own
times and its words'. On badly synced subtitle rips, an added translation's blocks may come early or linger by up to
that shift.
"""
import json
from dataclasses import asdict
from pathlib import Path

import pysubs2

from .text import Word, _core, canon, load_cues
from .timings import crc, rebuild, validate_v3


def rebuild_source(timings: dict, lang, d: Path):
    """d/src.srt and d/src_aligned.json, as the pipeline wrote them before pairing, from a v3 learnsub with its text.
    Raises ValueError if they wouldn't give back the stored source cue for cue."""
    source = timings["source"]
    texts = source.get("texts")
    if not texts or any(t is None for t in texts):
        raise ValueError("this learnsub has no source text to translate")
    subs = pysubs2.SSAFile()
    for (start, end, _), text in zip(source["cues"], texts):
        subs.append(pysubs2.SSAEvent(start=start, end=end, text=text.replace("\n", "\\N")))
    subs.save(str(d / "src.srt"), format_="srt")
    cues = load_cues(d / "src.srt", lang.clean)
    if [[c.start, c.end, crc(canon(c.raw))] for c in cues] != [list(c) for c in source["cues"]]:
        raise ValueError("the source subtitles can't be rebuilt from this learnsub")

    # Every translation's units hold every source word; the first's are as good as any.
    words: list[list[dict]] = [[] for _ in cues]
    for unit in timings["translations"][0]["units"]:
        for k, (cue, runs, start, end) in enumerate(unit["src"]):
            if not runs:
                continue  # a word the export couldn't place in its cue's text
            surface = rebuild(texts[cue], runs)
            kana, romaji = unit["read"][k] if "read" in unit else ("", "")
            # The file keeps no cores. Stripping punctuation gives the tokenizer's, except for a symbol it reads as a
            # word of its own (Japanese ％, パーセント), which is its own core.
            core = _core(surface) or surface.strip()
            words[cue].append(asdict(Word(surface, core, "", "", "", start=start, end=end, kana=kana, romaji=romaji)))
    out = []
    for c, (start, end, _), ws in zip(cues, source["cues"], words):
        starts = [w["start"] for w in ws if w["start"] is not None]
        ends = [w["end"] for w in ws if w["end"] is not None]
        out.append({"start": min([start / 1000, *starts]), "end": max([end / 1000, *ends]), "offset": 0,
                    "text": c.text, "words": ws})
    (d / "src_aligned.json").write_text(json.dumps({"lang": lang.code, "cues": out}, ensure_ascii=False))


def append(timings: dict, exported: dict) -> dict:
    """`timings` with the one translation of `exported` (timings.export of the same source) after its others."""
    [new] = exported["translations"]
    if exported["source"]["cues"] != timings["source"]["cues"]:
        raise ValueError("the new translation was made from another source")
    if any((t["kind"], t["language"]) == (new["kind"], new["language"]) for t in timings["translations"]):
        raise ValueError(f"the learnsub already has this translation ({new['kind']}, {new['language']})")
    out = {**timings, "translations": [*timings["translations"], new]}
    validate_v3(out)
    return out
