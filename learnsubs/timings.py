"""Current learnsub data (version 3): shared source cues and independent translations, each a supplied
subtitle track or our gloss, in any language.

Word references retain cue indices and Unicode character spans; every translation owns
its paired units and influence matrices. Sealed archive exports embed subtitle text.
The browser/admin migration registry retains older file contracts permanently. The pipeline splits this into
layers before storing it (layers.py).
"""
import math
import re
import zlib

from .text import _STRIP, canon, clean_tr, load_cues

KINDS = ("subtitles", "gloss")  # in the order translations are listed
LANGUAGE = re.compile(r"[a-z]{2,3}")  # or "und"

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


def export(d, lang, units, infl, with_text=False, *, audio_track: int | None = None, kind="subtitles",
           language="en"):
    """The timings file (v3) for a section's units (units_merged.json) and influences, with the cues' text for
    the archive's sealed copy. Its one translation is tr.srt, of `kind` ("subtitles": supplied; "gloss": ours)
    in `language`."""
    if kind not in KINDS:
        raise ValueError(f"Unknown translation kind: {kind}")
    cues = {"src": load_cues(d / "src.srt", lang.clean), "tr": load_cues(d / "tr.srt", clean_tr)}
    texts = {side: [canon(c.raw) for c in cs] for side, cs in cues.items()}
    cursor: dict = {}  # (side, cue) -> position of the previous word's end
    misses = []

    def ref(side, w):
        i, text = w["cue"], texts[side][w["cue"]]
        if "runs" in w:  # a stored word (addition.rebuild_source), which is where it is
            return [i, w["runs"]]
        runs, cursor[side, i] = spans(w["surface"], text, cursor.get((side, i), 0))
        if runs is None or re.sub(r"\s", "", rebuild(text, runs)) != re.sub(r"\s", "", w["surface"]):
            misses.append((side, i, w["surface"]))
            runs = []
        return [i, runs]

    out_units = []
    for u in units:
        out_units.append({
            "start": round(u["start"], 3), "end": round(u["end"], 3),
            "src": [ref("src", w) + [w["start"] and round(w["start"], 3), w["end"] and round(w["end"], 3)]
                    for w in u["src_words"]],
            "tr": [ref("tr", w) for w in u["tr_words"]],
            "influence": infl.get(str(u["id"])),
        })
        if with_text and any(w.get("kana") or w.get("romaji") for w in u["src_words"]):
            out_units[-1]["read"] = [[w.get("kana", ""), w.get("romaji", "")] for w in u["src_words"]]
    tracks = {side: {"cues": [[c.start, c.end, crc(t)] for c, t in zip(cs, texts[side])]} for side, cs in cues.items()}
    if with_text:
        for side in tracks:
            tracks[side]["texts"] = texts[side]
    out = {"format": "learnsub-timings", "version": 3, "lang": lang.code}
    if audio_track is not None:
        out["audioTrack"] = audio_track
    out["source"] = tracks["src"]
    out["translations"] = [{
        "kind": kind, "language": language, **tracks["tr"],
        "provenance": "generated" if kind == "gloss" else "provided", "units": out_units,
    }]
    validate_v3(out)
    return out, misses


def _checks():
    """The checks v2 and v3 share."""
    def require(ok, label):
        if not ok:
            raise ValueError(f"Invalid learnsub: {label}")

    def finite(n):
        return type(n) in (int, float) and math.isfinite(n)

    def integer(n):
        return finite(n) and n >= 0 and n <= 2**53 - 1 and int(n) == n

    def track(value):
        require(isinstance(value, dict) and isinstance(value.get("cues"), list), "cue track")
        for cue in value["cues"]:
            require(isinstance(cue, list) and len(cue) == 3 and finite(cue[0]) and finite(cue[1])
                    and cue[1] >= cue[0] and isinstance(cue[2], str), "cue")
        if "texts" in value:
            require(isinstance(value["texts"], list) and len(value["texts"]) == len(value["cues"])
                    and all(text is None or isinstance(text, str) for text in value["texts"]), "cue texts")

    def refs(words, cues, timed):
        require(isinstance(words, list), "words")
        for word in words:
            require(isinstance(word, list) and len(word) == (4 if timed else 2)
                    and integer(word[0]) and word[0] < len(cues["cues"])
                    and isinstance(word[1], list) and len(word[1]) % 2 == 0, "word reference")
            texts = cues.get("texts")
            text = texts[int(word[0])] if texts is not None else None
            previous = 0
            for a, b in zip(word[1][::2], word[1][1::2]):
                require(integer(a) and integer(b) and previous <= a <= b
                        and (text is None or b <= len(text)), "word span")
                previous = b
            if timed:
                a, b = word[2:]
                require((a is None or finite(a)) and (b is None or finite(b))
                        and (a is None or b is None or a <= b), "word timing")
        return len(words)

    def header(data, version):
        require(isinstance(data, dict) and data.get("version") == version, "version")
        require(data.get("format") == "learnsub-timings" and isinstance(data.get("lang"), str) and data["lang"],
                "format or language")
        if "audioTrack" in data:
            require(integer(data["audioTrack"]), "audio track")
        if "subtitleOffsetSeconds" in data:
            require(finite(data["subtitleOffsetSeconds"]), "timing correction")
        track(data.get("source"))

    def translation(data, value, side):
        """A translation's track, provenance and units; `side` is its units' word list key ("en" v2, "tr" v3)."""
        track(value)
        require(value.get("provenance") in ("provided", "generated", "unknown"), "translation provenance")
        require(isinstance(value.get("units"), list), "units")
        for unit in value["units"]:
            require(isinstance(unit, dict) and finite(unit.get("start")) and finite(unit.get("end"))
                    and unit["start"] <= unit["end"], "unit timing")
            ns, ne = refs(unit.get("src"), data["source"], True), refs(unit.get(side), value, False)
            require("influence" in unit, "missing influence")
            matrix = unit["influence"]
            require(matrix is None or isinstance(matrix, list) and len(matrix) == ne and all(
                isinstance(row, list) and len(row) == ns and all(finite(v) and 0 <= v <= 1 for v in row)
                for row in matrix), "influence dimensions or score")
            if "read" in unit:
                require(isinstance(unit["read"], list) and len(unit["read"]) == ns and all(
                    isinstance(reading, list) and len(reading) == 2 and all(isinstance(v, str) for v in reading)
                    for reading in unit["read"]), "readings alignment")

    return require, header, translation


def validate_v3(data):
    """Validate the current output before publishing; keep parity with the TS v3 contract.

    Cue spans count Unicode codepoints (Python string indexing), not UTF-16 units.
    Empty spans and missing embedded text remain valid for legacy reconstruction.
    translations: a non-empty list, (kind, language) pairs unique, every subtitles before any gloss.
    """
    require, header, translation = _checks()
    header(data, 3)
    translations = data.get("translations")
    require(isinstance(translations, list) and translations, "missing translation")
    seen = set()
    for value in translations:
        require(isinstance(value, dict), "translation")
        kind, language = value.get("kind"), value.get("language")
        require(kind in KINDS, "translation kind")
        require(isinstance(language, str) and (language == "und" or LANGUAGE.fullmatch(language)),
                "translation language")
        require((kind, language) not in seen, "duplicate translation")
        seen.add((kind, language))
        translation(data, value, "tr")
    order = [KINDS.index(value["kind"]) for value in translations]
    require(order == sorted(order), "translation order")


def validate_v2(data):
    """Validate a v2 file (the format older clients read); keep parity with the TS v2 contract."""
    require, header, translation = _checks()
    header(data, 2)
    require(isinstance(data.get("translations"), dict) and data["translations"], "missing translation")
    for kind, value in data["translations"].items():
        require(kind in ("english", "gloss"), "translation kind")
        translation(data, value, "en")


def to_v2(data):
    """v3 -> v2, for clients that read v2: its English translations, subtitles as "english" and the gloss as
    "gloss", units' "tr" as "en". Other languages have no place in v2."""
    validate_v3(data)
    out = {key: value for key, value in data.items() if key != "translations"}
    out["version"] = 2
    out["translations"] = {}
    for value in data["translations"]:
        if value["language"] != "en":
            continue
        units = [{("en" if key == "tr" else key): v for key, v in unit.items()} for unit in value["units"]]
        out["translations"]["english" if value["kind"] == "subtitles" else "gloss"] = {
            key: v for key, v in {**value, "units": units}.items() if key not in ("kind", "language")}
    if not out["translations"]:
        raise ValueError("Invalid learnsub: no English translation for a v2 file")
    validate_v2(out)
    return out


def legacy_v1(data):
    """Writer adapter for jobs dispatched by the old frontend during staged rollout.

    Processing stays on v3 (or takes v2). This adapter is only for publishing the older client's
    single translation contract while an updated pipeline precedes the new frontend.
    """
    if isinstance(data, dict) and data.get("version") == 3:
        data = to_v2(data)
    validate_v2(data)
    translation = data["translations"].get("english") or data["translations"]["gloss"]
    tracks = {"src": data["source"], "en": translation}
    out = {"format": "learnsub-timings", "version": 1, "lang": data["lang"],
           "tracks": {side: {"cues": track["cues"]} for side, track in tracks.items()},
           "units": translation["units"]}
    texts = {side: track["texts"] for side, track in tracks.items() if "texts" in track}
    if texts:
        out["texts"] = texts
    for key in ("audioTrack", "subtitleOffsetSeconds"):
        if key in data:
            out[key] = data[key]
    return out
