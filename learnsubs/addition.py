"""Adding a translation to a source layer (serve.run_addition): the stages after alignment run again for the new
translation only, on the timed source rebuilt from the layer.

The layer keeps each source cue's own times and text, and each source word's aligned times as a span of its cue.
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
from .timings import crc, rebuild


def rebuild_source(source: dict, lang, d: Path):
    """d/src.srt and d/src_aligned.json, as the pipeline wrote them before pairing, from a source layer. Each word
    carries its stored `runs`, which timings.export keeps rather than finding the word in its cue again, so a
    translation's units refer to the stored words. Raises ValueError if they wouldn't give back the stored cues, or a
    word's stored times."""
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

    words: list[list[dict]] = [[] for _ in cues]
    reached = [0] * len(cues)  # the end of the last word kept in each cue
    for w in source["words"]:
        cue, runs = w["cue"], w["runs"]
        if not runs:
            continue  # a word the export couldn't place in its cue's text
        # A cue's words run forward. Earlier in its cue than that, it's another place an addition from before layers
        # found a word at: its translation still refers to it, but a new one would pair the word twice.
        if runs[0] < reached[cue]:
            continue
        reached[cue] = runs[-1]
        if any(t and round(t, 3) != t for t in (w["start"], w["end"])):  # the export rounds times to this
            raise ValueError(f"a word in cue {cue} has times a new translation couldn't refer to")
        surface = rebuild(texts[cue], runs)
        kana, romaji = w.get("read", ("", ""))
        # The file keeps no cores. Stripping punctuation gives the tokenizer's, except for a symbol it reads as a
        # word of its own (Japanese ％, パーセント), which is its own core.
        core = _core(surface) or surface.strip()
        words[cue].append({**asdict(Word(surface, core, "", "", "", start=w["start"], end=w["end"], kana=kana, romaji=romaji)),
                           "runs": runs})
    out = []
    for c, (start, end, _), ws in zip(cues, source["cues"], words):
        starts = [w["start"] for w in ws if w["start"] is not None]
        ends = [w["end"] for w in ws if w["end"] is not None]
        out.append({"start": min([start / 1000, *starts]), "end": max([end / 1000, *ends]), "offset": 0,
                    "text": c.text, "words": ws})
    (d / "src_aligned.json").write_text(json.dumps({"lang": lang.code, "cues": out}, ensure_ascii=False))
