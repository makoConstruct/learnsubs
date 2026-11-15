"""Hybrid sources: a third source a run of both sources makes from the other two, by a function the user names
(python -m learnsubs.debug FILM --source=both --hybrid=module:function). The debugger ships no rule for combining
them, only this contract, its check (checked) and one example (trivial).

The function is called as

    f(subtitles: dict, transcript: dict, comparison: dict, lang) -> dict

after both variants' jobs have made their sources. `subtitles` and `transcript` are their src_aligned.json values
(job.<n>/subtitles/src_aligned.json, job.<n>/transcript/src_aligned.json: {"lang", "cues": [{"start", "end", "offset",
"text", "words": [{"surface", "core", "reading", "roman", "pos", "start", "end", "score", "above", "below"}]}], with
more the aligner or the transcript's timing noted}); `comparison` is compare.compare's of them (its pairs refer to
words by their place among all of a source's words, in order); `lang` is the run's spoken language (langs.get).
Each call gets its own copies.

It returns a source of the same shape, {"lang" (the run's, or left out), "cues": [line, ...]}, each line:

- "text": the line, as the language's cleaning leaves it, "\\n" between its rows. The runner writes src.srt from the
  lines and layers.source_layer reads it back (text.load_cues with lang.clean), so the text must be what that reading
  gives back: a line that cleaning changes, that has no letter or digit, or that reads the same as an overlapping line
  before it isn't the file's line, and the hybrid fails. The layer shows this text (what cleaning took out of a
  supplied line, a speaker's name or furigana, isn't shown).
- "start", "end": where it is shown, in seconds on the audio's timeline; "offset": its shift, in seconds, so that
  start - offset and end - offset are its own times (src.srt's, not before 0), as alignment writes a supplied line.
- "words": its words in order, each {"surface", "core", "start", "end"} and, if it has them, "above" and "below" (its
  reading aids). `surface` is found in the line's text after the word before it (timings.spans: each of its
  characters, but spaces, in order); a word that isn't is kept in the layer without a place and left out of the source
  its translations are made from. `core` is the word without its punctuation; `start` and `end` are seconds on the
  audio's timeline (kept to the ms), or None for a word without times. Anything else a word has is kept in
  src_aligned.json and not in the layer.

The runner writes the hybrid variant's src.srt and src_aligned.json from it (in job.<n>/hybrid/, a job directory like
the other variants'), publishes it as a job publishes a source (job.publish_source: the layer, its rebuild for step 2,
uploaded and reported), then makes the same translations the other variants made. A function that raises, a value
that isn't of this shape, or lines the layer or its rebuild refuse fail the hybrid variant's job (and the bundle's
`hybrid` stage) with the error; the other variants are as they were.

Standard library at module level."""
import importlib


class Unavailable(ValueError):
    """A hybrid's name that names no function."""


def load(name: str):
    """The function a hybrid's name, "module:function", names: the module imported (importlib.import_module), the
    function its attribute. Raises Unavailable, saying why, for a name that doesn't."""
    module, colon, attr = name.partition(":")
    if not colon or not module or not attr:
        raise Unavailable(f"--hybrid is module:function, not {name!r}")
    try:
        found = importlib.import_module(module)
    except Exception as e:
        raise Unavailable(f"--hybrid {name}: {module} can't be imported: {type(e).__name__}: {e}") from None
    f = getattr(found, attr, None)
    if not callable(f):
        raise Unavailable(f"--hybrid {name}: {module} has no function {attr}")
    return f


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def checked(value, lang_code: str | None = None) -> dict:
    """`value` when it is of the contract's shape (see the module's docstring), else ValueError saying what isn't. The
    lines' text and words are checked by the layer itself (layers.source_layer)."""
    if not isinstance(value, dict) or not isinstance(value.get("cues"), list):
        what = "a dict without cues" if isinstance(value, dict) else repr(value)[:60]
        raise ValueError(f"a hybrid returns a dict, src_aligned.json's shape, with a list of cues, not {what}")
    if lang_code is not None and value.get("lang", lang_code) != lang_code:
        raise ValueError(f"the hybrid's source is in {value['lang']!r}, not the run's {lang_code!r}")
    for i, line in enumerate(value["cues"]):
        if not isinstance(line, dict):
            raise ValueError(f"line {i} is {repr(line)[:60]}, not a dict")
        for field in ("start", "end", "offset"):
            if not _number(line.get(field)):
                raise ValueError(f"line {i}'s {field} is {line.get(field)!r}, not a number of seconds")
        if line["start"] - line["offset"] < 0:
            raise ValueError(f"line {i} starts before 0 on its own timeline (start {line['start']} less offset "
                             f"{line['offset']})")
        if not isinstance(line.get("text"), str):
            raise ValueError(f"line {i}'s text is {line.get('text')!r}, not a string")
        if not isinstance(line.get("words"), list):
            raise ValueError(f"line {i}'s words are {line.get('words')!r}, not a list")
        for k, w in enumerate(line["words"]):
            if not (isinstance(w, dict) and isinstance(w.get("surface"), str) and isinstance(w.get("core"), str)
                    and all(field in w and (w[field] is None or _number(w[field])) for field in ("start", "end"))):
                raise ValueError(f"line {i}'s word {k} isn't a dict with a surface and core (strings) and start and "
                                 f"end (seconds or None): {repr(w)[:80]}")
    return value


def trivial(subtitles: dict, transcript: dict, comparison: dict, lang) -> dict:
    """An example of the contract, not a recommendation: the supplied subtitles' lines and words as they are, each word
    the transcript has equal (comparison's "equal" pairs) at the transcript word's times, when it has both."""
    heard = [w for line in transcript["cues"] for w in line["words"]]
    times = {}
    for p in comparison["pairs"]:
        if p["kind"] == "equal" and (h := heard[p["heard"]]).get("start") is not None and h.get("end") is not None:
            times[p["sub"]] = (h["start"], h["end"])
    cues, k = [], 0
    for line in subtitles["cues"]:
        words = []
        for w in line["words"]:
            start, end = times.get(k, (w["start"], w["end"]))
            words.append({**w, "start": start, "end": end})
            k += 1
        cues.append({"start": line["start"], "end": line["end"], "offset": line["offset"], "text": line["text"],
                     "words": words})
    return {"lang": subtitles["lang"], "cues": cues}
