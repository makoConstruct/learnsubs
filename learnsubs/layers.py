"""A learnsub as a source layer plus one layer per translation. The split validates its input as v3, then either gives
layers that assemble back to the same JSON value (key order aside) or raises, so a learnsub that doesn't fit is reported
rather than damaged. web/src/lib/learnsub/layers.ts keeps parity, and is where layers are assembled back to v3.
translation_layer makes one more translation's layer for a source already stored."""
from .timings import validate_v3

_NO_READING = ["", ""]


def _invalid(what):
    raise ValueError(f"Learnsub doesn't fit layers: {what}")


def _known(value, fields, what):
    for key in value:
        if key not in fields:
            _invalid(f"{what} field {key}")


def _texts(track, what):
    texts = track.get("texts")
    if texts is None or not all(isinstance(t, str) for t in texts):
        _invalid(f"{what} texts")
    return texts


def _identity(ref, reading):
    """A word's runs identify it. One without them isn't identified by place, so its reading is part of what it is."""
    cue, runs, start, end = ref
    return (cue, tuple(runs), start, end) if runs else (cue, (), start, end, tuple(reading))


def _translation_layer(tr, word):
    """A v3 translation as a layer, its units' words as what `word(ref, reading)` makes them."""
    _known(tr, ("kind", "language", "provenance", "cues", "texts", "units"), "translation")

    def layer_unit(unit):
        read = unit.get("read")
        if read is not None:
            if all(list(r) == _NO_READING for r in read):
                _invalid("a unit's read is all empty")
        return {**{k: v for k, v in unit.items() if k not in ("src", "read")},
                "src": [word(w, read[k] if read is not None else _NO_READING) for k, w in enumerate(unit["src"])]}

    return {"format": "learnsub-translation", "version": 4, "kind": tr["kind"], "language": tr["language"],
            "provenance": tr["provenance"], "cues": tr["cues"], "texts": _texts(tr, "translation"),
            "units": [layer_unit(u) for u in tr["units"]]}


def split(timings: dict) -> tuple[dict, list[dict]]:
    """A v3 learnsub's source layer and translation layers. Its audioTrack and subtitleOffsetSeconds stay out of them."""
    validate_v3(timings)
    _known(timings, ("format", "version", "lang", "audioTrack", "subtitleOffsetSeconds", "source", "translations"),
           "learnsub")
    _known(timings["source"], ("cues", "texts"), "source")
    words: list[dict] = []
    index: dict = {}
    placed_by: dict = {}  # cue and runs -> the translation that first gave them times

    def word(ref, reading, n):
        cue, runs, start, end = ref
        key = _identity(ref, reading)
        if key in index:
            if list(words[index[key]].get("read", _NO_READING)) != list(reading):
                _invalid(f"different readings for a word in cue {cue}")
            return index[key]
        if runs:  # words without runs say nothing about which characters they are, so can't be compared
            if placed_by.setdefault((cue, tuple(runs)), n) != n:
                _invalid(f"different times for a word in cue {cue}")
        index[key] = len(words)
        words.append({"cue": cue, "runs": runs, "start": start, "end": end,
                      **({"read": reading} if list(reading) != _NO_READING else {})})
        return index[key]

    translations = [_translation_layer(tr, lambda ref, reading, n=n: word(ref, reading, n))
                    for n, tr in enumerate(timings["translations"])]
    source = {"format": "learnsub-source", "version": 4, "lang": timings["lang"], "cues": timings["source"]["cues"],
              "texts": _texts(timings["source"], "source"), "words": words}
    return source, translations


def translation_layer(source: dict, exported: dict) -> dict:
    """The one translation of `exported` (timings.export) as a layer on `source`, a stored source layer, which doesn't
    change: its units refer to the source's words, found as split finds them. A word it doesn't have raises: exported
    from that very source, it should have them all."""
    validate_v3(exported)
    if exported["source"]["cues"] != source["cues"] or exported["source"].get("texts") != source["texts"]:
        _invalid("the translation was made from another source")
    [tr] = exported["translations"]
    index = {_identity([w["cue"], w["runs"], w["start"], w["end"]], w.get("read", _NO_READING)): i
             for i, w in enumerate(source["words"])}

    def word(ref, reading):
        at = index.get(_identity(ref, reading))
        if at is None:
            _invalid(f"a word in cue {ref[0]} isn't in its source")
        if list(source["words"][at].get("read", _NO_READING)) != list(reading):
            _invalid(f"different readings for a word in cue {ref[0]}")
        return at

    return _translation_layer(tr, word)
