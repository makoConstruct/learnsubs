"""A learnsub as stored (format 5): a source layer, and one layer for each translation of it.

source_layer writes a source from its subtitles and what alignment made of them: each line's own times and text, the
shift alignment found for it, and every word of it. translation_layer writes one translation's layer on a source
already written, whose words its units refer to by their place in it. A translation in a language with a second
script (Serbian) also keeps its lines and its words' places in that script (`scripts`). A layer in a language whose
text may be in either of two scripts (Chinese: its entry's `scripts`) records the one it is in (`script`) and carries
its lines in the other (`scripts`, langs/han.py), each as long as its stored line, so its words' places are the same
in both. Either layer may keep the film's signs put on its timeline (`signs`, with_signs): text in the picture, by
language. Each gives a layer or raises, so what doesn't fit is reported rather than damaged; a rendering in the other
script is never a reason to raise. web/src/lib/learnsub/layers.ts reads them."""
from pathlib import Path
from typing import Callable

from . import langs, trace
from .credentials import Offline
from .langs import han, scripts
from .text import _core, canon, load_cues
from .timings import bare, crc, rebuild, signs_fit, spans, validate_v3

VERSION = 5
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


def source_layer(d: Path, lang, aligned: dict, hant: Callable[[list[str]], list[str]] | None = None) -> dict:
    """The source layer of d/src.srt and its aligned source (the value of src_aligned.json).

    A line keeps its text, as timings.export writes it, its shift (`shifts`, s: how far alignment found the file's
    timing off the audio there) and its own times: where the aligned source has it (frames.by_words: where its words
    are), less its shift. The file's own cue times aren't kept. Every word is stored, in line order, placed in its
    line's text as export places it (the same walk, so a translation exported from this aligned source finds each of
    its words here), with its times, its reading when it has one, and its core when addition.rebuild_source would get
    it wrong from the word's text. Raises ValueError when the aligned lines aren't the file's.

    Where `lang` reads one of its language's scripts (Lang.script, as job.make_source decides it for the film), the
    layer records it (`script`) and carries its lines in the other (`scripts`: {"Hans" or "Hant": {"texts"}}), where
    converting changes a line and keeps every line's length (_han_rendering). hant: simplified lines in traditional
    characters, all of a layer's at once (a job's: han_choice.chosen); None, han.to_hant of each."""
    cues, lines = load_cues(d / "src.srt", lang.clean), aligned["cues"]
    if [c.text for c in cues] != [line["text"] for line in lines]:
        raise ValueError("the aligned source's lines aren't the source subtitles' lines")
    texts, shifts = [canon(c.raw) for c in cues], [round(line["offset"], 3) for line in lines]
    words = []
    for i, (text, line) in enumerate(zip(texts, lines)):
        pos = 0  # the end of the word before, as export's cursor
        for w in line["words"]:
            runs, pos = spans(w["surface"], text, pos)
            if runs is None or bare(rebuild(text, runs)) != bare(w["surface"]):
                runs = []  # not found in its line, as export's misses
            surface, reading = rebuild(text, runs), [w.get("above", ""), w.get("below", "")]
            words.append({"cue": i, "runs": runs, "start": w["start"] and round(w["start"], 3),
                          "end": w["end"] and round(w["end"], 3),
                          **({"read": reading} if reading != _NO_READING else {}),
                          **({"core": w["core"]} if (_core(surface) or surface.strip()) != w["core"] else {})})
    layer = {"format": "learnsub-source", "version": VERSION, "lang": lang.code,
             "cues": [[*(round((line[t] - shift) * 1000) for t in ("start", "end")), crc(text)]
                      for line, shift, text in zip(lines, shifts, texts)],
             "shifts": shifts, "texts": texts, "words": words}
    if (script := getattr(lang, "script", None)) is None:  # one script, or a Lang no script was decided for
        return layer
    rendered = _han_rendering(layer, script, hant, "source")
    return {**layer, "script": script,
            **({"scripts": {rendered[0]: {"texts": rendered[1]}}} if rendered else {})}


def translation_layer(source: dict, exported: dict, hant: Callable[[list[str]], list[str]] | None = None) -> dict:
    """The one translation of `exported` (timings.export) as a layer on `source`, a source layer, which doesn't
    change: its units refer to the source's words by index, each found by its line, runs and times (one without runs,
    by its reading too). A word the source doesn't have raises: exported from that very source, it should have them
    all. A word's reading stays with the source. In a language with a second script, or with two Han scripts, the
    layer has its lines in the other too (_second_script; hant as source_layer takes it)."""
    validate_v3(exported)
    if exported["source"]["cues"] != source["cues"] or exported["source"].get("texts") != source["texts"]:
        _invalid("the translation was made from another source")
    [tr] = exported["translations"]
    _known(tr, ("kind", "language", "provenance", "cues", "texts", "units"), "translation")
    index = {_identity([w["cue"], w["runs"], w["start"], w["end"]], w.get("read", _NO_READING)): i
             for i, w in enumerate(source["words"])}

    def word(ref, reading):
        at = index.get(_identity(ref, reading))
        if at is None:
            _invalid(f"a word in cue {ref[0]} isn't in its source")
        if list(source["words"][at].get("read", _NO_READING)) != list(reading):
            _invalid(f"different readings for a word in cue {ref[0]}")
        return at

    def unit(u):
        read = u.get("read")
        if read is not None and all(list(r) == _NO_READING for r in read):
            _invalid("a unit's read is all empty")
        return {**{k: v for k, v in u.items() if k not in ("src", "read")},
                "src": [word(w, read[k] if read is not None else _NO_READING) for k, w in enumerate(u["src"])]}

    # The export's `provenance` repeats `kind`, and isn't stored.
    layer = {"format": "learnsub-translation", "version": VERSION, "kind": tr["kind"], "language": tr["language"],
             "cues": tr["cues"], "texts": _texts(tr, "translation"), "units": [unit(u) for u in tr["units"]]}
    return {**layer, **_second_script(layer, hant)}


def with_signs(layer: dict, signs: dict[str, list[list]]) -> dict:
    """`layer` with the signs put on its timeline (`signs`: by language, [start ms, end ms, text] in order of start,
    timings.signs_fit), its languages without any left out; the layer itself when none has any. Raises when they
    don't fit."""
    if not signs_fit(signs):
        _invalid("signs")
    kept = {language: cues for language, cues in signs.items() if cues}
    return {**layer, "signs": kept} if kept else layer


def check_scripts(layer: dict) -> None:
    """Raises ValueError unless each of the layer's renderings in another script (`scripts`) has as many lines as the
    layer, each a string as long in code points as its stored line: what a Han rendering holds to, since its words
    sit at the stored text's positions (and what the site's validateV3 refuses a source layer's for). Serbian's Latin
    lines have lengths of their own, with their words placed in them (`tr`), and are not held to it."""
    texts = layer["texts"]
    for code, entry in layer.get("scripts", {}).items():
        lines = entry.get("texts") if isinstance(entry, dict) else None
        if not isinstance(lines, list) or len(lines) != len(texts):
            _invalid(f"{code} texts: not one for each of the layer's {len(texts)} lines")
        for i, (line, stored) in enumerate(zip(lines, texts)):
            if not isinstance(line, str) or len(line) != len(stored):
                _invalid(f"{code} texts: line {i} isn't a line as long as its stored one")


def _han_rendering(layer: dict, script: str, hant, what: str) -> tuple[str, list[str]] | None:
    """The other script's code and the layer's lines in it (han.rendering from `script`, `hant` converting to
    traditional), checked (check_scripts); None where converting changes no line. None too, noted in the trace
    (`script.rendering`, kept False, and why), where converting changes a line's length, `hant` raises or the lines
    fail the check: a rendering is never a reason for a layer, or a job, to fail. An offline run's unsent request
    (credentials.Offline) is raised, as it is everywhere, so that the stage that needed it fails. what: the layer, in
    the note ("source", or a translation's language)."""
    texts, made = layer["texts"], []

    def converted(lines):  # kept, to say why han.rendering gave none
        made.append(hant(lines) if hant else [han.to_hant(line) for line in lines])
        return made[-1]

    def dropped(why: str) -> None:
        trace.note("script.rendering", layer=what, script=script, kept=False, why=why)

    try:
        rendered = han.rendering(texts, script, converted)
    except Offline:
        raise
    except Exception as e:
        dropped(f"{type(e).__name__}: {e}")
        return None
    if rendered is None:
        if trace.active():  # no line changed, or a length did: only the second is said
            out = made[0] if made else [han.to_hans(text) for text in texts]
            if len(out) != len(texts):
                dropped(f"converting gives {len(out)} lines for {len(texts)}")
            elif changed := sum(len(a) != len(b) for a, b in zip(texts, out)):
                dropped(f"converting changes the length of {changed} of {len(texts)} lines")
        return None
    try:
        check_scripts({"texts": texts, "scripts": {rendered[0]: {"texts": rendered[1]}}})
    except ValueError as e:
        dropped(str(e))
        return None
    return rendered


def _han_script(layer: dict, hant) -> dict:
    """The Chinese translation `layer`'s script, as its `script` field: han.script_of its lines, with the language's
    own where they don't tell (a gloss's batch in the other script is asked for again before it is a layer, so for a
    gloss it is the script the model was asked to write). And where there is one (_han_rendering), its rendering in
    the other, as the `scripts` field has a second script: every line converted, each unit's `tr` as it is (its places
    are the same in both), and where some unit has glosses, each unit's glosses converted one string at a time by
    han.to_hant or han.to_hans, never by the model, since a word's gloss has no line to judge its characters by
    (`glosses`, None for a unit without)."""
    script = han.script_of(layer["texts"], langs.info(layer["language"])["script"])
    rendered = _han_rendering(layer, script, hant, layer["language"])
    if rendered is None:
        return {"script": script}
    other, texts = rendered
    entry = {"texts": texts, "tr": [u["tr"] for u in layer["units"]]}
    if any("glosses" in u for u in layer["units"]):
        convert = han.to_hant if other == "Hant" else han.to_hans
        entry["glosses"] = [[convert(g) for g in u["glosses"]] if "glosses" in u else None for u in layer["units"]]
    return {"script": script, "scripts": {other: entry}}


def _second_script(layer: dict, hant=None) -> dict:
    """The translation `layer` in its language's second script (languages.json `second`), as the layer's `scripts`
    field: every line converted, and for each unit its `tr` references with their runs placed in the converted
    line; where some unit has glosses, each unit's glosses converted as the lines are (`glosses`, None for a unit
    without). Times, source words and influences are the layer's own and aren't repeated. Nothing where the language
    has one script, or where converting changes no line (Serbian already in Latin letters). A language whose text may
    be in either of two Han scripts (its entry's `scripts`) records which, and carries the other (_han_script)."""
    if langs.REGISTRY.get(layer["language"], {}).get("scripts"):
        return _han_script(layer, hant)
    second = langs.second(layer["language"])
    if not second:
        return {}
    converted = [scripts.convert(second["by"], text) for text in layer["texts"]]
    if all(text == was for (text, _), was in zip(converted, layer["texts"])):
        return {}

    def placed(line, runs):
        at = converted[line][1] if 0 <= line < len(converted) else []
        if any(not 0 <= r < len(at) for r in runs):
            _invalid(f"a translated word outside line {line}")
        return [line, [at[r] for r in runs]]

    entry = {"texts": [text for text, _ in converted],
             "tr": [[placed(line, runs) for line, runs in u["tr"]] for u in layer["units"]]}
    if any("glosses" in u for u in layer["units"]):
        entry["glosses"] = [[scripts.convert(second["by"], g)[0] for g in u["glosses"]] if "glosses" in u else None
                            for u in layer["units"]]
    return {"scripts": {second["script"]: entry}}
