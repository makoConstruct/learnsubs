"""A learnsub in one piece (version 3): shared source cues and independent translations, each a supplied
subtitle track or our gloss, in any language.

Word references retain cue indices and Unicode character spans; every translation owns
its paired units and influence matrices. export writes it: in a job, one translation's with its text (with_text), from
which layers.translation_layer writes that translation's layer; in the CLI, the file render.py draws from. Nothing
stores it: the archive holds layers (layers.py), which the browser assembles into this shape to play.
"""
import math
import re
import zlib

from .langs import REGISTRY
from .text import _STRIP, canon, clean_tr, load_cues, tokenize_tr

KINDS = ("subtitles", "gloss")  # in the order translations are listed
LANGUAGE = re.compile(r"[a-z]{2,3}")  # or "und"


def is_sign(cue) -> bool:
    """A sign (text in the picture): [start ms, end ms, text], times finite, end >= start, text a non-empty string that
    UTF-8 can hold (no lone surrogate, which JSON's \\ud800 can write)."""
    finite = lambda n: type(n) in (int, float) and math.isfinite(n)
    return (isinstance(cue, list) and len(cue) == 3 and finite(cue[0]) and finite(cue[1]) and cue[1] >= cue[0]
            and isinstance(cue[2], str) and cue[2] != "" and _utf8(cue[2]))


def _utf8(text: str) -> bool:
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def signs_fit(signs) -> bool:
    """A learnsub's or a layer's signs: by language (as translations name theirs), a list of signs in order of start.
    Parity with validateV3 (web/src/lib/learnsub/v3.ts)."""
    return isinstance(signs, dict) and all(
        isinstance(language, str) and LANGUAGE.fullmatch(language) and isinstance(cues, list)
        and all(map(is_sign, cues)) and all(a[0] <= b[0] for a, b in zip(cues, cues[1:]))
        for language, cues in signs.items())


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


def bare(s: str) -> str:
    """A word as compared with its runs: without spaces or the other characters spans() skips (a BOM)."""
    return "".join(c for c in s if not c.isspace() and c not in _STRIP)


def export(d, lang, units, infl, with_text=False, *, audio_track: int | None = None, kind="subtitles",
           language="en", region: str | None = None, groups=None, glosses=None, idioms=None):
    """The timings file (v3) for a section's units (units_merged.json) and influences, with the cues' text for
    the archive's sealed copy. Its one translation is tr.srt, of `kind` ("subtitles": supplied; "gloss": ours)
    in `language`, with its `region` where given (a gloss in the words of one of its language's regions). groups:
    {unit id: groups} (groups_jev_<mode>.json); a unit with any has them as `groups`.
    glosses: {unit id: [gloss a spoken word]} (glosses.json); a unit with one that isn't "" has them as `glosses`.
    idioms: a gloss's {unit id: {text, influence, groups?}} (idiom.py's idioms.json): each line, at its unit's gloss
    line's times, in the translation's `idioms` track, and the unit's `idiom` its words there (tokenized as idiom.py
    scored them), their influence and groups."""
    if kind not in KINDS:
        raise ValueError(f"Unknown translation kind: {kind}")
    cues = {"src": load_cues(d / "src.srt", lang.clean),
            "tr": load_cues(d / "tr.srt", clean_tr, every_line=kind == "gloss")}  # as pair_section read it
    texts = {side: [canon(c.raw) for c in cs] for side, cs in cues.items()}
    cursor: dict = {}  # (side, cue) -> position of the previous word's end
    misses = []

    def ref(side, w):
        i, text = w["cue"], texts[side][w["cue"]]
        if "runs" in w:  # a stored word (addition.rebuild_source), which is where it is
            return [i, w["runs"]]
        runs, cursor[side, i] = spans(w["surface"], text, cursor.get((side, i), 0))
        if runs is None or bare(rebuild(text, runs)) != bare(w["surface"]):
            misses.append((side, i, w["surface"]))
            runs = []
        return [i, runs]

    idiom_cues, idiom_texts = [], []
    out_units = []
    for u in units:
        out_units.append({
            "start": round(u["start"], 3), "end": round(u["end"], 3),
            "src": [ref("src", w) + [w["start"] and round(w["start"], 3), w["end"] and round(w["end"], 3)]
                    for w in u["src_words"]],
            "tr": [ref("tr", w) for w in u["tr_words"]],
            "influence": infl.get(str(u["id"])),
        })
        if groups and groups.get(str(u["id"])):
            out_units[-1]["groups"] = groups[str(u["id"])]
        if glosses and any(glosses.get(str(u["id"])) or ()):
            out_units[-1]["glosses"] = glosses[str(u["id"])]
        if with_text and any(w.get("above") or w.get("below") for w in u["src_words"]):
            out_units[-1]["read"] = [[w.get("above", ""), w.get("below", "")] for w in u["src_words"]]
        if idioms and (made := idioms.get(str(u["id"]))) and u["tr_words"]:
            n, text, at = len(idiom_cues), made["text"], cues["tr"][u["tr_words"][0]["cue"]]
            idiom_cues.append([at.start, at.end, crc(text)])
            idiom_texts.append(text)
            pos, tr_refs = 0, []
            for w in tokenize_tr(text, language):
                runs, pos = spans(w.surface, text, pos)
                if runs is None or bare(rebuild(text, runs)) != bare(w.surface):
                    misses.append(("idiom", n, w.surface))
                    runs = []
                tr_refs.append([n, runs])
            out_units[-1]["idiom"] = {"tr": tr_refs, "influence": made["influence"],
                                      **({"groups": made["groups"]} if made.get("groups") else {})}
    tracks = {side: {"cues": [[c.start, c.end, crc(t)] for c, t in zip(cs, texts[side])]} for side, cs in cues.items()}
    if with_text:
        for side in tracks:
            tracks[side]["texts"] = texts[side]
    out = {"format": "learnsub-timings", "version": 3, "lang": lang.code}
    if audio_track is not None:
        out["audioTrack"] = audio_track
    out["source"] = tracks["src"]
    out["translations"] = [{
        "kind": kind, "language": language, **({} if region is None else {"region": region}), **tracks["tr"],
        "provenance": "generated" if kind == "gloss" else "provided", "units": out_units,
    }]
    if idiom_cues:
        out["translations"][0]["idioms"] = {"cues": idiom_cues, **({"texts": idiom_texts} if with_text else {})}
    validate_v3(out)
    return out, misses


def validate_v3(data):
    """Validate the current output before publishing; keep parity with the TS v3 contract.

    Cue spans count Unicode codepoints (Python string indexing), not UTF-16 units.
    Empty spans and missing embedded text remain valid for legacy reconstruction.
    translations: a non-empty list, (kind, language, region) unique, every subtitles before any gloss: the order of a
    new job's own list. Subtitles added to a source later list after its gloss, by when they were made, and aren't
    checked here. A translation's region: optional, a gloss's only, one of its language's (languages.json `regions`:
    TW, of zh); a gloss without one is another translation than one with it.
    signs: optional, as signs_fit.
    A unit's groups: optional, as grouped; never on a unit without influence.
    A unit's glosses: optional, one string a spoken word, not all "", with or without influence.
    """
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

    def grouped(groups, counts):
        """A unit's groups: a non-empty list of [src, tr], each side a non-empty, ascending list of indices in range
        of its side's count, no word in two groups, three words or more in each."""
        if not (isinstance(groups, list) and groups):
            return False
        taken = (set(), set())
        for group in groups:
            if not (isinstance(group, list) and len(group) == 2):
                return False
            for side, count, seen in zip(group, counts, taken):
                if not (isinstance(side, list) and side and all(type(i) is int and 0 <= i < count for i in side)
                        and all(a < b for a, b in zip(side, side[1:])) and seen.isdisjoint(side)):
                    return False
                seen.update(side)
            if len(group[0]) + len(group[1]) < 3:
                return False
        return True

    def matrix_fits(matrix, ne, ns):
        return matrix is None or isinstance(matrix, list) and len(matrix) == ne and all(
            isinstance(row, list) and len(row) == ns and all(finite(v) and 0 <= v <= 1 for v in row) for row in matrix)

    def translation(value):
        """A translation's track, provenance and units. A gloss's idiom lines: optional, a track of their own
        (`idioms`), each line a unit's (`idiom`: its words in that one line, their influence on the unit's spoken
        words, and groups as a unit's), no line two units'."""
        track(value)
        require(value.get("provenance") in ("provided", "generated", "unknown"), "translation provenance")
        require(isinstance(value.get("units"), list), "units")
        if "idioms" in value:
            require(value.get("kind") == "gloss", "idioms of a translation that isn't a gloss")
            track(value["idioms"])
        idiom_lines = set()
        for unit in value["units"]:
            require(isinstance(unit, dict) and finite(unit.get("start")) and finite(unit.get("end"))
                    and unit["start"] <= unit["end"], "unit timing")
            ns, ne = refs(unit.get("src"), data["source"], True), refs(unit.get("tr"), value, False)
            require("influence" in unit, "missing influence")
            matrix = unit["influence"]
            require(matrix_fits(matrix, ne, ns), "influence dimensions or score")
            if "groups" in unit:
                require(matrix is not None and grouped(unit["groups"], (ns, ne)), "groups")
            if "idiom" in unit:
                idiom = unit["idiom"]
                require("idioms" in value and isinstance(idiom, dict) and "influence" in idiom
                        and set(idiom) <= {"tr", "influence", "groups"}, "idiom")
                ni = refs(idiom.get("tr"), value["idioms"], False)
                lines = {word[0] for word in idiom["tr"]}
                require(len(lines) == 1 and idiom_lines.isdisjoint(lines), "idiom line")
                idiom_lines.update(lines)
                require(matrix_fits(idiom["influence"], ni, ns), "idiom influence dimensions or score")
                if "groups" in idiom:
                    require(idiom["influence"] is not None and grouped(idiom["groups"], (ns, ni)), "idiom groups")
            if "glosses" in unit:
                glosses = unit["glosses"]
                require(isinstance(glosses, list) and len(glosses) == ns and all(isinstance(g, str) for g in glosses)
                        and any(glosses), "glosses")
            if "read" in unit:
                require(isinstance(unit["read"], list) and len(unit["read"]) == ns and all(
                    isinstance(reading, list) and len(reading) == 2 and all(isinstance(v, str) for v in reading)
                    for reading in unit["read"]), "readings alignment")

    require(isinstance(data, dict) and data.get("version") == 3, "version")
    require(data.get("format") == "learnsub-timings" and isinstance(data.get("lang"), str) and data["lang"],
            "format or language")
    if "audioTrack" in data:
        require(integer(data["audioTrack"]), "audio track")
    if "subtitleOffsetSeconds" in data:
        require(finite(data["subtitleOffsetSeconds"]), "timing correction")
    track(data.get("source"))
    if "signs" in data:
        require(signs_fit(data["signs"]), "signs")
    translations = data.get("translations")
    require(isinstance(translations, list) and translations, "missing translation")
    seen = set()
    for value in translations:
        require(isinstance(value, dict), "translation")
        kind, language = value.get("kind"), value.get("language")
        require(kind in KINDS, "translation kind")
        require(isinstance(language, str) and (language == "und" or LANGUAGE.fullmatch(language)),
                "translation language")
        region = value.get("region")
        if "region" in value:
            require(kind == "gloss" and isinstance(region, str)
                    and region in REGISTRY.get(language, {}).get("regions", {}), "translation region")
        require((kind, language, region) not in seen, "duplicate translation")
        seen.add((kind, language, region))
        translation(value)
    order = [KINDS.index(value["kind"]) for value in translations]
    require(order == sorted(order), "translation order")
