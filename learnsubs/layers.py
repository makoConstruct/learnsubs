"""A learnsub as a source layer plus one layer per translation. The split validates its input as v3, then either gives
layers that assemble back to the same JSON value (key order aside) or raises, so a learnsub that doesn't fit is reported
rather than damaged. web/src/lib/learnsub/layers.ts keeps parity, and is where layers are assembled back to v3."""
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
        # A word's runs identify it. One without them isn't identified by place, so its reading is part of what it is.
        key = (cue, tuple(runs), start, end) if runs else (cue, (), start, end, tuple(reading))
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

    def layer_unit(unit, n):
        read = unit.get("read")
        if read is not None:
            if all(list(r) == _NO_READING for r in read):
                _invalid("a unit's read is all empty")
        return {**{k: v for k, v in unit.items() if k not in ("src", "read")},
                "src": [word(w, read[k] if read is not None else _NO_READING, n) for k, w in enumerate(unit["src"])]}

    translations = []
    for n, tr in enumerate(timings["translations"]):
        _known(tr, ("kind", "language", "provenance", "cues", "texts", "units"), "translation")
        translations.append({
            "format": "learnsub-translation", "version": 4, "kind": tr["kind"], "language": tr["language"],
            "provenance": tr["provenance"], "cues": tr["cues"], "texts": _texts(tr, "translation"),
            "units": [layer_unit(u, n) for u in tr["units"]],
        })
    source = {"format": "learnsub-source", "version": 4, "lang": timings["lang"], "cues": timings["source"]["cues"],
              "texts": _texts(timings["source"], "source"), "words": words}
    return source, translations
