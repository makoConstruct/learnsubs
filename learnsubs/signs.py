"""The film's signs a job is given (its `signs` input, made by web/src/lib/subs/signs.ts): text in the picture, by
language, each set on the timeline it was read from, which job.py puts on the timeline of the layer it is stored on
(layers.with_signs)."""
import json
from pathlib import Path

from .timings import LANGUAGE, is_sign

MAX_SIGNS_BYTES = 2 << 20  # the input's upload bound (web/convex/jobs.ts UPLOAD_BYTES)
# Whose timeline a set is on: the audio's (a track of the film whose audio was extracted), or the source or
# translation subtitles' file it came from.
FROMS = ("audio", "src_subs", "tr_subs")


def read_signs(path: Path) -> tuple[dict[str, tuple[str, list[list]]], list[str]]:
    """The signs input at `path`, {language: {"from": one of FROMS, "signs": [[start ms, end ms, text], ...]}}, as
    {language: (from, signs)}, and why each set it leaves out was: one whose key isn't a language as translations name
    theirs, whose "from" isn't one of FROMS, or whose list holds anything but signs (each set stands alone). Raises
    ValueError when the input as a whole isn't one: not JSON, or not an object."""
    value = json.loads(path.read_text(encoding="utf-8"))  # raises ValueError (UnicodeDecodeError, JSONDecodeError)
    if not isinstance(value, dict):
        raise ValueError("signs aren't by language")
    out, left_out = {}, []
    for language, entry in value.items():
        if not LANGUAGE.fullmatch(language):
            left_out.append(f"signs in a language not named as translations are: {language!r:.40}")
        elif not isinstance(entry, dict) or entry.get("from") not in FROMS or not isinstance(entry.get("signs"), list):
            left_out.append(f"{language} signs aren't from one of {', '.join(FROMS)} with a list of signs")
        elif not all(map(is_sign, entry["signs"])):
            left_out.append(f"{language} signs aren't each [start ms, end ms >= start, text]")
        else:
            out[language] = entry["from"], entry["signs"]
    return out, left_out


def placed(cues: list[list], time_map) -> tuple[list[list], int]:
    """Signs moved by `time_map` (a sync.TimeMap, or None for none) as cues are (TimeMap.apply: a sign whose middle
    falls before the audio, or in a stretch it lacks, is dropped; one starting before it clamped), in order of start,
    and how many were dropped."""
    if time_map is None:
        return sorted(cues, key=lambda cue: cue[0]), 0
    out = [[*span, text] for start, end, text in cues if (span := time_map.apply(start, end)) is not None]
    return sorted(out, key=lambda cue: cue[0]), len(cues) - len(out)
