"""The archive's learnsub file: timings and influences, without the subtitle text.

Words are referred to by position in the subtitle cues they came from, so the text can be rebuilt only from
the viewer's own copy of the subtitles (web/src/lib/render/rebuild.ts does this in the browser).

  {"format": "learnsub-timings", "version": 1, "lang": "ja",
   "tracks": {"src": {"cues": [[start_ms, end_ms, crc], ...]}, "en": {...}},
   "units": [{"start": s, "end": e,
              "src": [[cue, [a, b, ...], start, end], ...],   # spans [a, b) in the cue's canonical text
              "en": [[cue, [a, b, ...]], ...],
              "influence": [[...]] or null}]}

A cue is found in the viewer's subtitles by its start time and the crc32 of its canonical text (see `canon`).
The archive's copy also carries each cue's canonical text, "texts": {"src": [...], "en": [...]}, and, for languages
with learner readings (Japanese), each unit's src words as kana and romaji, "read": [[kana, romaji], ...]. It is
sealed so only a copy of the video can open it (sealed.py, DESIGN.md).
"""
import re
import zlib

from .text import _STRIP, canon, clean_en, load_cues

def crc(text: str) -> str:
    return f"{zlib.crc32(text.encode()):08x}"


def spans(surface: str, text: str, pos: int):
    """Where `surface`'s characters are in `text`, from `pos` on, as flat [a, b, ...] runs.

    Cleaning only removes characters (src speaker labels and furigana, line breaks), so a word's characters
    appear in order in the cue's text. Whitespace in the surface is kept where the text has it and skipped otherwise."""
    idx = []
    for ch in surface.strip(_STRIP):
        if ch.isspace():
            if pos < len(text) and text[pos].isspace():
                idx.append(pos)
                pos += 1
            continue
        k = text.find(ch, pos)
        if k < 0:
            return None, pos
        idx.append(k)
        pos = k + 1
    runs = []
    for k in idx:
        if runs and runs[-1] == k:
            runs[-1] = k + 1
        else:
            runs += [k, k + 1]
    return runs, pos


def rebuild(text: str, runs) -> str:
    return "".join(text[a:b] for a, b in zip(runs[::2], runs[1::2])).replace("\n", " ")


def export(d, lang, units, infl, with_text=False, *, audio_track: int | None = None):
    """The timings file for a section's units (units_merged.json) and influences, with the cues' text for the
    archive's sealed copy."""
    cues = {"src": load_cues(d / "src.srt", lang.clean), "en": load_cues(d / "en.srt", clean_en)}
    texts = {side: [canon(c.raw) for c in cs] for side, cs in cues.items()}
    cursor: dict = {}  # (side, cue) -> position of the previous word's end
    misses = []

    def ref(side, w):
        i, text = w["cue"], texts[side][w["cue"]]
        runs, cursor[side, i] = spans(w["surface"], text, cursor.get((side, i), 0))
        if runs is None or rebuild(text, runs).replace(" ", "") != re.sub(r"\s", "", w["surface"]):
            misses.append((side, i, w["surface"]))
            runs = []
        return [i, runs]

    out_units = []
    for u in units:
        out_units.append({
            "start": round(u["start"], 3), "end": round(u["end"], 3),
            "src": [ref("src", w) + [w["start"] and round(w["start"], 3), w["end"] and round(w["end"], 3)]
                    for w in u["src_words"]],
            "en": [ref("en", w) for w in u["en_words"]],
            "influence": infl.get(str(u["id"])),
        })
        if with_text and any(w.get("kana") for w in u["src_words"]):
            out_units[-1]["read"] = [[w.get("kana", ""), w.get("romaji", "")] for w in u["src_words"]]
    tracks = {side: {"cues": [[c.start, c.end, crc(t)] for c, t in zip(cs, texts[side])]} for side, cs in cues.items()}
    out = {"format": "learnsub-timings", "version": 1, "lang": lang.code, "tracks": tracks, "units": out_units}
    if audio_track is not None:
        out["audioTrack"] = audio_track
    return (out | {"texts": texts} if with_text else out), misses
