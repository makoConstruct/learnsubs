"""Making a translation from a source layer (job.add_translations): the stages after alignment run for it on the timed
source rebuilt from the layer, in the job that just wrote the layer or in one that adds a translation to a stored one.

The layer (layers.source_layer) keeps each source line's own times and text, the shift the aligner found for it
(align.estimate_offsets; 0 for a transcript) and each of its words' times as a span of the line. A rebuilt line is at
its own times plus its shift, with `offset` the shift. For aligned subtitles that is what alignment wrote: pairing sees
the same spans, and moves the translation's lines as it did. A transcript's line is at its own times, where ASR timing
(source_timing.asr_section) had widened it to cover its words. No line is widened to cover its words: the aligner's
padding puts many a word just outside its line, and widened lines would join their neighbours' units.
"""
import json
from dataclasses import asdict
from pathlib import Path

import pysubs2

from .layers import VERSION
from .text import Word, _core, canon, load_cues
from .timings import crc, rebuild


def rebuild_source(source: dict, lang, d: Path):
    """d/src.srt and d/src_aligned.json, as the pipeline wrote them before pairing, from a source layer. Each word
    carries its stored `runs`, which timings.export keeps rather than finding the word in its cue again, so a
    translation's units refer to the stored words. Raises ValueError for a source of another format, and if they
    wouldn't give back the stored cues, or a word's stored times."""
    if source.get("version") != VERSION:
        raise ValueError(f"this learnsub's source isn't format {VERSION}")
    texts, shifts = source.get("texts"), source.get("shifts")
    if not texts or any(t is None for t in texts):
        raise ValueError("this learnsub has no source text to translate")
    if not isinstance(shifts, list) or len(shifts) != len(source["cues"]):
        raise ValueError("this learnsub's source doesn't have a shift for each line")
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
        # Stripping punctuation gives the tokenizer's core, except for a symbol it reads as a word of its own
        # (Japanese ％, パーセント), which is its own core. The layer has the core of a word that is neither.
        core = w["core"] if "core" in w else _core(surface) or surface.strip()
        words[cue].append({**asdict(Word(surface, core, "", "", "", start=w["start"], end=w["end"], kana=kana, romaji=romaji)),
                           "runs": runs})
    out = [{"start": round(start / 1000 + shift, 3), "end": round(end / 1000 + shift, 3), "offset": shift,
            "text": c.text, "words": ws}
           for c, (start, end, _), shift, ws in zip(cues, source["cues"], shifts, words)]
    (d / "src_aligned.json").write_text(json.dumps({"lang": lang.code, "cues": out}, ensure_ascii=False))
